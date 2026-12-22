//! 工作区内文件读写桥。
//!
//! 所有命令都接收「相对工作区根」的相对路径，Rust 侧负责拼接并校验：
//! - 解析后必须仍位于工作区根目录之内（拒绝 `..` 逃逸与 `.` 段）；
//! - 拒绝符号链接（避免通过软链越界）；
//! - 写入统一走同目录临时文件 + fsync + rename 的原子替换；
//! - 删除只允许清理可再生的派生文件与回收站条目，关键元数据一律拒绝。
//! 越界或非法路径一律返回 Error，绝不静默读写工作区之外的文件。

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// 工作区根解析结果。
#[derive(Serialize)]
pub struct FileStat {
    pub is_dir: bool,
    pub size: u64,
    pub modified: i64,
}

/// 工作区迁移结果。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMigrationResult {
    /// 迁移后的新工作区根目录。
    pub root: String,
    /// 旧目录是否已成功移除。跨磁盘复制后若旧目录被占用，这里会是 false。
    pub source_removed: bool,
}

/// 去掉 Windows verbatim 前缀（`\\?\`），让 canonicalize 的结果
/// 与调用方传入的普通路径可比较。UNC 前缀（`\\?\UNC\`）单独还原。
fn normalize(path: &Path) -> PathBuf {
    let s = path.as_os_str().to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", rest));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

fn canonical_root(root: &Path) -> Result<PathBuf, String> {
    Ok(normalize(
        &fs::canonicalize(root).map_err(|e| format!("resolve root failed: {}", e))?,
    ))
}

/// 将相对路径解析为工作区内的绝对路径，并做越界 / 软链校验。
///
/// `rel` 必须是相对路径（以工作区根为基准）。空串表示工作区根自身，
/// 仅供列举目录等只读用途；写 / 删类命令必须自行拒绝空串与根路径。
/// 返回的绝对路径保证以 `root` 为前缀，否则返回错误。
fn resolve_inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let real_root = canonical_root(root)?;
    if rel.is_empty() {
        return Ok(real_root);
    }
    // 显式拒绝包含父目录回退的写法，作为第一道防线。
    if rel.contains("..") {
        return Err(format!("path escapes workspace: {}", rel));
    }

    // 解析所有中间组件，确认没有任何 Component 是 ParentDir / 根 / 前缀 / `.`。
    // 注意：Path::components() 不会做 OS 级解析，这里再用 canonicalize
    // 兜底一次，并把结果重新校验前缀。
    let mut checked = root.to_path_buf();
    for comp in Path::new(rel).components() {
        match comp {
            Component::ParentDir => {
                return Err(format!("path escapes workspace: {}", rel));
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(format!("absolute path not allowed: {}", rel));
            }
            Component::CurDir => {
                return Err(format!("current-directory segment not allowed: {}", rel));
            }
            Component::Normal(_) => {}
        }
        checked.push(comp);
    }

    // canonicalize 会把软链解析成真实路径；若文件尚不存在则跳过（写场景）。
    //
    // 注意：Windows 上 canonicalize 返回 `\\?\Z:\...` 这类 verbatim 前缀路径，
    // 与调用方传入的 `Z:\...` 直接比较必然不相等。因此必须先把 root 也
    // canonicalize 成同一种形式，再比较前缀，否则所有路径都会被误判为越界。
    if let Ok(real) = fs::canonicalize(&checked) {
        let real = normalize(&real);
        if !real.starts_with(&real_root) {
            return Err(format!("path escapes workspace: {}", rel));
        }
        return Ok(real);
    }

    // 目标尚不存在（写入新文件的常见情形）。逐级向上找到第一个已存在的
    // 祖先目录，在那里做越界校验：新建 `works/abc/work.json` 时中间目录
    // 也可能尚未创建，直接 canonicalize 整条路径会失败。
    let mut ancestor = checked.parent();
    while let Some(dir) = ancestor {
        if dir.exists() {
            let real = normalize(
                &fs::canonicalize(dir).map_err(|e| format!("resolve failed: {} ({})", rel, e))?,
            );
            if !real.starts_with(&real_root) {
                return Err(format!("path escapes workspace: {}", rel));
            }
            break;
        }
        ancestor = dir.parent();
    }

    Ok(checked)
}

fn is_workspace_root(path: &Path, root: &Path, real_root: &Path) -> bool {
    path == root || path == real_root
}

/// 写类命令的路径守卫：拒绝空路径与工作区根自身。
fn resolve_writable(root: &Path, rel: &str) -> Result<PathBuf, String> {
    if rel.trim().is_empty() {
        return Err("empty path".into());
    }
    let real_root = canonical_root(root)?;
    let path = resolve_inside(root, rel)?;
    if is_workspace_root(&path, root, &real_root) {
        return Err(format!("refusing to modify the workspace root: {}", rel));
    }
    Ok(path)
}

/// 原子写：同目录唯一临时文件 → 写入 → sync_all → rename 覆盖。
///
/// rename 是原子替换，崩溃时目标文件要么是旧内容、要么是新内容，
/// 不会出现半截 JSON。失败时清理临时文件，不污染目录。
fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?
        .to_string_lossy()
        .into_owned();
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!(".{}.tmp-{}-{}", name, std::process::id(), seq));

    let result = (|| -> io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        match fs::rename(&temp, path) {
            Ok(()) => Ok(()),
            Err(first) => {
                // 某些平台 / 文件系统不允许 rename 覆盖已存在目标，退化为先删后改名。
                if path.exists() {
                    fs::remove_file(path)?;
                    fs::rename(&temp, path).map_err(|_| first)
                } else {
                    Err(first)
                }
            }
        }
    })();

    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// 校验并规范化工作区根目录。
///
/// 删除与迁移都是不可轻率执行的操作，因此只接受真实存在、带
/// `novels-yes.json` 的目录，并拒绝磁盘根目录。
fn validated_workspace_root(root: &str) -> Result<PathBuf, String> {
    if root.trim().is_empty() {
        return Err("workspace root is empty".into());
    }
    let raw = PathBuf::from(root);
    let root = normalize(
        &fs::canonicalize(&raw)
            .map_err(|e| format!("resolve workspace root failed: {} ({})", root, e))?,
    );
    if root.parent().is_none() || root.file_name().is_none() {
        return Err("refusing to operate on a filesystem root".into());
    }
    if !root.join("novels-yes.json").is_file() {
        return Err(format!(
            "refusing to operate on a non-workspace directory: {}",
            root.display()
        ));
    }
    Ok(root)
}

/// 允许删除的路径白名单（按工作区相对路径的组件判断）。
///
/// `fs_remove` 只服务于可再生的派生文件与回收站条目：
/// - `works/<id>/chapters/<file>`、`texts/<file>`、`zhuque/<file>`
/// - `codex/entries/<file>`
/// - `.trash/<file>`（不含 `index.json`）
/// 清单、结构树、作品元数据、索引、素材关系等关键文件一律拒绝，
/// 防止被篡改的渲染进程删掉整部作品的数据。
fn removal_allowed(rel: &str) -> bool {
    let parts: Vec<String> = Path::new(rel)
        .components()
        .filter_map(|c| match c {
            Component::Normal(value) => Some(value.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    match parts.as_slice() {
        [trash, name] if trash == ".trash" => name != "index.json",
        [codex, entries, _] if codex == "codex" && entries == "entries" => true,
        [works, _work_id, dir, _] if works == "works" => {
            matches!(dir.as_str(), "chapters" | "texts" | "zhuque")
        }
        _ => false,
    }
}

/// 递归复制工作区内容。符号链接会被拒绝，避免通过工作区内的链接越界复制。
fn copy_dir_contents(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let target = dst.join(entry.file_name());
        if file_type.is_symlink() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("symlink is not supported: {}", entry.path().display()),
            ));
        }
        if file_type.is_dir() {
            copy_dir_contents(&entry.path(), &target)?;
        } else if file_type.is_file() {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

fn files_equal(a: &Path, b: &Path) -> io::Result<bool> {
    let mut left = fs::File::open(a)?;
    let mut right = fs::File::open(b)?;
    let mut left_buf = [0u8; 64 * 1024];
    let mut right_buf = [0u8; 64 * 1024];
    loop {
        let n = left.read(&mut left_buf)?;
        if n == 0 {
            return Ok(right.read(&mut right_buf)? == 0);
        }
        let mut filled = 0;
        while filled < n {
            let m = right.read(&mut right_buf[filled..n])?;
            if m == 0 {
                return Ok(false);
            }
            filled += m;
        }
        if left_buf[..n] != right_buf[..n] {
            return Ok(false);
        }
    }
}

/// 递归校验目标副本与源目录逐文件一致（目录结构 + 文件内容）。
fn verify_copy(src: &Path, dst: &Path) -> io::Result<()> {
    if !dst.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!("missing directory: {}", dst.display()),
        ));
    }
    let mut source_names = Vec::new();
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        source_names.push(entry.file_name());
        let target = dst.join(entry.file_name());
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            verify_copy(&entry.path(), &target)?;
        } else if file_type.is_file() {
            if !target.is_file() {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!("missing file: {}", target.display()),
                ));
            }
            let src_len = fs::metadata(entry.path())?.len();
            let dst_len = fs::metadata(&target)?.len();
            if src_len != dst_len || !files_equal(&entry.path(), &target)? {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("file content mismatch: {}", target.display()),
                ));
            }
        } else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("unsupported entry: {}", entry.path().display()),
            ));
        }
    }
    let mut target_count = 0usize;
    for entry in fs::read_dir(dst)? {
        let entry = entry?;
        target_count += 1;
        if !source_names.contains(&entry.file_name()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("unexpected entry in copy: {}", entry.path().display()),
            ));
        }
    }
    if target_count != source_names.len() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("entry count mismatch: {}", dst.display()),
        ));
    }
    Ok(())
}

#[tauri::command]
pub fn fs_read_text(root: String, rel: String) -> Result<String, String> {
    let root = PathBuf::from(root);
    let path = resolve_inside(&root, &rel)?;
    fs::read_to_string(&path).map_err(|e| format!("read failed: {} ({})", rel, e))
}

#[tauri::command]
pub fn fs_write_text(root: String, rel: String, content: String) -> Result<(), String> {
    let root = PathBuf::from(root);
    let path = resolve_writable(&root, &rel)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: ({})", e))?;
    }
    atomic_write(&path, content.as_bytes()).map_err(|e| format!("write failed: {} ({})", rel, e))
}

#[tauri::command]
pub fn fs_read_dir(root: String, rel: String) -> Result<Vec<String>, String> {
    let root = PathBuf::from(root);
    let path = resolve_inside(&root, &rel)?;
    let mut out = Vec::new();
    for entry in fs::read_dir(&path).map_err(|e| format!("read_dir failed: {} ({})", rel, e))? {
        let entry = entry.map_err(|e| format!("read_dir entry failed: ({})", e))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        out.push(name);
    }
    out.sort();
    Ok(out)
}

#[tauri::command]
pub fn fs_create_dir(root: String, rel: String) -> Result<(), String> {
    let root = PathBuf::from(root);
    let path = resolve_writable(&root, &rel)?;
    fs::create_dir_all(&path).map_err(|e| format!("create_dir failed: {} ({})", rel, e))
}

#[tauri::command]
pub fn fs_remove(root: String, rel: String) -> Result<(), String> {
    let root = PathBuf::from(root);
    if rel.trim().is_empty() || rel == "." {
        return Err("refusing to remove the workspace root".into());
    }
    let real_root = canonical_root(&root)?;
    let path = resolve_inside(&root, &rel)?;
    if is_workspace_root(&path, &root, &real_root) {
        return Err(format!("refusing to remove the workspace root: {}", rel));
    }
    if !removal_allowed(&rel) {
        return Err(format!("refusing to remove protected path: {}", rel));
    }
    if !path.exists() {
        return Ok(());
    }
    if path.is_dir() {
        fs::remove_dir_all(&path).map_err(|e| format!("remove_dir failed: {} ({})", rel, e))
    } else {
        fs::remove_file(&path).map_err(|e| format!("remove_file failed: {} ({})", rel, e))
    }
}

#[tauri::command]
pub fn fs_rename(root: String, from: String, to: String) -> Result<(), String> {
    let root = PathBuf::from(root);
    let src = resolve_writable(&root, &from)?;
    let dst = resolve_writable(&root, &to)?;
    if dst.exists() {
        return Err(format!("rename destination already exists: {}", to));
    }
    fs::rename(&src, &dst).map_err(|e| format!("rename failed: {} -> {} ({})", from, to, e))
}

#[tauri::command]
pub fn fs_exists(root: String, rel: String) -> Result<bool, String> {
    let root = PathBuf::from(root);
    let path = resolve_inside(&root, &rel)?;
    Ok(path.exists())
}

#[tauri::command]
pub fn fs_stat(root: String, rel: String) -> Result<FileStat, String> {
    let root = PathBuf::from(root);
    let path = resolve_inside(&root, &rel)?;
    let meta = fs::metadata(&path).map_err(|e| format!("stat failed: {} ({})", rel, e))?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Ok(FileStat {
        is_dir: meta.is_dir(),
        size: meta.len(),
        modified,
    })
}

/// 永久删除整个工作区目录。
///
/// 工作区删除与作品 / 章节删除语义不同：作品删除有回收站，而工作区本身
/// 被删除后连回收站也一并消失，因此这里不提供恢复路径。
#[tauri::command]
pub fn workspace_delete(root: String) -> Result<(), String> {
    let root = validated_workspace_root(&root)?;
    fs::remove_dir_all(&root)
        .map_err(|e| format!("workspace delete failed: {} ({})", root.display(), e))
}

/// 把整个工作区迁移到用户选择的目标目录。
///
/// 目标必须是空目录。优先使用同盘 rename 保留文件时间；跨盘时退化为
/// 递归复制，复制并逐文件校验完整后才删除旧目录。校验失败会清理目标并
/// 保留源目录；若旧目录删除失败，仍返回新根路径，由前端提示用户手动清理。
#[tauri::command]
pub fn workspace_migrate(root: String, target: String) -> Result<WorkspaceMigrationResult, String> {
    let source = validated_workspace_root(&root)?;
    let target = normalize(
        &fs::canonicalize(&target)
            .map_err(|e| format!("resolve migration target failed: {} ({})", target, e))?,
    );
    if !target.is_dir() {
        return Err(format!(
            "migration target is not a directory: {}",
            target.display()
        ));
    }
    if source == target {
        return Err("migration target must differ from the current workspace".into());
    }
    if target.starts_with(&source) || source.starts_with(&target) {
        return Err("migration target must not contain or be inside the current workspace".into());
    }
    if fs::read_dir(&target)
        .map_err(|e| format!("read migration target failed: {} ({})", target.display(), e))?
        .next()
        .is_some()
    {
        return Err("migration target must be empty".into());
    }

    /*
     * 同一磁盘上先尝试直接改名：这是最快且保留全部文件元数据的路径。
     * 目录选择器只会返回已存在目录，所以先移除这个空目标目录。
     * rename 失败时立即重建空目标目录，源目录始终原封不动，
     * 后续复制路径才有落点，用户选定的目录也不会凭空消失。
     */
    if fs::remove_dir(&target).is_ok() {
        if fs::rename(&source, &target).is_ok() {
            return Ok(WorkspaceMigrationResult {
                root: target.display().to_string(),
                source_removed: true,
            });
        }
        let _ = fs::create_dir_all(&target);
    }

    if let Err(err) = copy_dir_contents(&source, &target) {
        let _ = fs::remove_dir_all(&target);
        let _ = fs::create_dir_all(&target);
        return Err(format!(
            "workspace copy failed: {} -> {} ({})",
            source.display(),
            target.display(),
            err
        ));
    }

    if let Err(err) = verify_copy(&source, &target) {
        let _ = fs::remove_dir_all(&target);
        let _ = fs::create_dir_all(&target);
        return Err(format!(
            "workspace copy verification failed: {} -> {} ({})",
            source.display(),
            target.display(),
            err
        ));
    }

    let source_removed = fs::remove_dir_all(&source).is_ok();
    Ok(WorkspaceMigrationResult {
        root: target.display().to_string(),
        source_removed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "novels-yes-fs-test-{}-{}-{}",
            label,
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 父目录回退必须被拒绝，无论它是否真的能解析到工作区内。
    #[test]
    fn rejects_parent_traversal() {
        let root = std::env::temp_dir();
        let err = resolve_inside(&root, "../outside.txt");
        assert!(err.is_err(), "expected traversal to be rejected");
    }

    /// 绝对路径输入必须被拒绝（命令约定只接受相对路径）。
    #[test]
    fn rejects_absolute_path() {
        let root = std::env::temp_dir();
        #[cfg(windows)]
        let child = root.join("outside.txt");
        #[cfg(not(windows))]
        let child = Path::new("/etc/hosts").to_path_buf();
        let err = resolve_inside(&root, &child.to_string_lossy());
        assert!(err.is_err(), "expected absolute path to be rejected");
    }

    /// 空路径对写类命令必须被拒绝。
    #[test]
    fn rejects_empty_path_for_writes() {
        let root = std::env::temp_dir();
        assert!(resolve_writable(&root, "").is_err());
    }

    /// 开头的 `.` 段（当前目录语义）必须被拒绝，不能解析成工作区根。
    /// 中间的 `.` 由 `Path::components()` 自身规范化掉，结果仍落在工作区内，不构成越界。
    #[test]
    fn rejects_current_dir_segment() {
        let root = std::env::temp_dir();
        assert!(resolve_inside(&root, ".").is_err());
        assert!(resolve_inside(&root, "./works").is_err());
        assert!(resolve_writable(&root, ".").is_err());
        assert!(resolve_inside(&root, "works/./a").is_ok());
    }

    /// 空串只读解析为根目录，供 readDir("") 列举根条目。
    #[test]
    fn empty_path_resolves_to_root_for_reads() {
        let root = std::env::temp_dir();
        let resolved = resolve_inside(&root, "").expect("empty read path should resolve");
        assert_eq!(resolved, normalize(&fs::canonicalize(&root).unwrap()));
    }

    /// 正常相对路径应当能解析出，且位于工作区之内。
    #[test]
    fn resolves_normal_relative_path() {
        let root = std::env::temp_dir();
        let path = resolve_inside(&root, "works/abc/work.json").expect("should resolve");
        assert!(path.starts_with(normalize(&fs::canonicalize(&root).unwrap())));
    }

    /// Windows 下 canonicalize 返回 `\\?\` 前缀，normalize 应当剥掉它，
    /// 使其与普通路径可比较（这正是"创建后看不到文件"那个 bug 的根因）。
    #[test]
    fn normalize_strips_verbatim_prefix() {
        let p = PathBuf::from(r"\\?\C:\Users\test");
        assert_eq!(normalize(&p), PathBuf::from(r"C:\Users\test"));

        let unc = PathBuf::from(r"\\?\UNC\server\share");
        assert_eq!(normalize(&unc), PathBuf::from(r"\\server\share"));
    }

    #[test]
    fn atomic_write_replaces_content_without_leaving_temp_files() {
        let dir = unique_temp_dir("atomic");
        let file = dir.join("data.json");
        atomic_write(&file, b"first").unwrap();
        atomic_write(&file, b"second").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "second");
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty(), "temp files left: {:?}", leftovers);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_text_is_atomic_and_creates_parents() {
        let root = unique_temp_dir("write");
        fs::write(root.join("novels-yes.json"), "{}").unwrap();
        fs_write_text(
            root.to_string_lossy().into(),
            "works/w1/chapters/c1.json".into(),
            "{\"id\":\"c1\"}".into(),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(root.join("works/w1/chapters/c1.json")).unwrap(),
            "{\"id\":\"c1\"}"
        );
        // 写工作区根自身必须被拒绝。
        assert!(fs_write_text(root.to_string_lossy().into(), "".into(), "x".into()).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn remove_rejects_workspace_root_and_protected_metadata() {
        let root = unique_temp_dir("protect");
        fs::write(root.join("novels-yes.json"), "{}").unwrap();
        fs::create_dir_all(root.join("works/w1/chapters")).unwrap();
        fs::write(root.join("works/w1/outline.json"), "{}").unwrap();
        fs::write(root.join("works/w1/chapters/c1.json"), "{}").unwrap();
        let root_s = root.to_string_lossy().into_owned();

        for rel in [
            "",
            ".",
            "novels-yes.json",
            "works/w1/outline.json",
            "works/w1",
            "works",
        ] {
            assert!(
                fs_remove(root_s.clone(), rel.into()).is_err(),
                "expected protected path to be rejected: {}",
                rel
            );
        }
        assert!(root.join("novels-yes.json").exists());
        assert!(root.join("works/w1/outline.json").exists());

        // 派生文件与回收站条目允许删除。
        fs_remove(root_s.clone(), "works/w1/chapters/c1.json".into()).unwrap();
        assert!(!root.join("works/w1/chapters/c1.json").exists());

        fs::create_dir_all(root.join("codex/entries")).unwrap();
        fs::write(root.join("codex/entries/e1.json"), "{}").unwrap();
        fs_remove(root_s.clone(), "codex/entries/e1.json".into()).unwrap();
        assert!(!root.join("codex/entries/e1.json").exists());

        fs::create_dir_all(root.join(".trash")).unwrap();
        fs::write(root.join(".trash/index.json"), "{}").unwrap();
        fs::write(root.join(".trash/item.0"), "x").unwrap();
        assert!(fs_remove(root_s.clone(), ".trash/index.json".into()).is_err());
        fs_remove(root_s.clone(), ".trash/item.0".into()).unwrap();
        assert!(!root.join(".trash/item.0").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_refuses_to_overwrite_existing_destination() {
        let root = unique_temp_dir("rename");
        fs::write(root.join("a.txt"), "a").unwrap();
        fs::write(root.join("b.txt"), "b").unwrap();
        let root_s = root.to_string_lossy().into_owned();
        assert!(fs_rename(root_s.clone(), "a.txt".into(), "b.txt".into()).is_err());
        assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "b");
        fs_rename(root_s, "a.txt".into(), "c.txt".into()).unwrap();
        assert!(root.join("c.txt").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn workspace_migrate_moves_files_and_verifies_copy() {
        let source = unique_temp_dir("migrate-src");
        fs::write(source.join("novels-yes.json"), "{\"version\":1}").unwrap();
        fs::create_dir_all(source.join("works/w1")).unwrap();
        fs::write(source.join("works/w1/work.json"), "{\"title\":\"t\"}").unwrap();
        let target = unique_temp_dir("migrate-dst");

        let result = workspace_migrate(
            source.to_string_lossy().into(),
            target.to_string_lossy().into(),
        );
        match result {
            Ok(result) => {
                assert_eq!(PathBuf::from(&result.root), normalize(&fs::canonicalize(&target).unwrap()));
                assert!(result.source_removed);
                assert_eq!(
                    fs::read_to_string(target.join("works/w1/work.json")).unwrap(),
                    "{\"title\":\"t\"}"
                );
                assert!(!source.exists());
            }
            Err(err) => panic!("workspace_migrate should succeed: {}", err),
        }
        let _ = fs::remove_dir_all(&target);
    }
}
