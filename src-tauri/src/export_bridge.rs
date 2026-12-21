//! 导出 / 导入桥：与用户选定的系统文件对话框绑定。
//!
//! 与 `fs_bridge` 的关键区别：那条桥被限制在工作区之内，因为它是应用
//! 读写自身数据的通道；导出与导入则面向工作区之外——用户要把成品放到
//! 自己的文档目录、U 盘或网盘同步目录，目标由系统保存 / 打开对话框给出。
//!
//! 安全边界在于：**绝对路径只由 Rust 侧的系统对话框产生**，前端既不能
//! 传任意绝对路径写入（旧的 `fs_write_export` 已移除），也不能让 Rust
//! 读取任意绝对路径（旧的 `fs_read_text_auto` 已移除）。因此渲染进程即使
//! 被注入脚本，也只能让「用户亲手选中的文件」发生读写，且仍受系统对话框
//! 的可见确认约束。

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use tauri_plugin_dialog::DialogExt;

static EXPORT_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// 导出成功后的结果。`path` 仅用于界面展示，不参与后续写入。
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExportSaveResult {
    pub path: String,
    pub bytes: u64,
}

/// 导入选中文件后读取到的内容。
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportPickResult {
    /// 用户选中的文件路径，用于界面展示与标题推导。
    pub path: String,
    pub file_name: String,
    pub content: String,
    /// 实际编码：`utf-8` / `utf-8-bom` / `gb18030`。
    pub encoding: String,
    pub had_bom: bool,
}

/// 弹出保存对话框并写入导出文本。
///
/// 返回 `Ok(None)` 表示用户取消。`format` 只接受 `txt` / `md`，
/// 过滤器的扩展名由它决定，不接受前端任意扩展名。
#[tauri::command]
pub async fn export_save_file(
    app: tauri::AppHandle,
    title: String,
    file_name: String,
    content: String,
    format: String,
) -> Result<Option<ExportSaveResult>, String> {
    let (filter_name, extension) = match format.as_str() {
        "md" => ("Markdown", "md"),
        "txt" => ("Text", "txt"),
        other => return Err(format!("unsupported export format: {}", other)),
    };
    let suggested = sanitize_default_name(&file_name, extension);
    let picked = app
        .dialog()
        .file()
        .set_title(title)
        .set_file_name(suggested)
        .add_filter(filter_name, &[extension])
        .blocking_save_file();
    let Some(file) = picked else {
        return Ok(None);
    };
    let target = file
        .into_path()
        .map_err(|e| format!("export path is not a local file: {}", e))?;
    let bytes = write_export_to(&target, &content)?;
    Ok(Some(ExportSaveResult {
        path: target.to_string_lossy().into_owned(),
        bytes,
    }))
}

/// 弹出打开对话框并读取所选 txt / md 文件。
///
/// 返回 `Ok(None)` 表示用户取消。编码探测与字节读取都在 Rust 侧完成，
/// 前端只拿到解码后的文本，不接触文件路径对应的任意读写能力。
#[tauri::command]
pub async fn import_pick_file(
    app: tauri::AppHandle,
    title: String,
    filter_name: String,
) -> Result<Option<ImportPickResult>, String> {
    let picked = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter(filter_name, &["txt", "md"])
        .blocking_pick_file();
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file
        .into_path()
        .map_err(|e| format!("import path is not a local file: {}", e))?;
    let display = path.to_string_lossy().into_owned();
    let bytes = fs::read(&path).map_err(|e| format!("read failed: {} ({})", display, e))?;
    let read = read_bytes_auto(bytes).map_err(|e| format!("{} ({})", e, display))?;
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| display.clone());
    Ok(Some(ImportPickResult {
        path: display,
        file_name,
        content: read.content,
        encoding: read.encoding,
        had_bom: read.had_bom,
    }))
}

/// 默认文件名只保留最后一段并限制长度，避免把路径分隔符带进对话框。
fn sanitize_default_name(file_name: &str, extension: &str) -> String {
    let base = file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(file_name)
        .trim()
        .trim_end_matches(['.', ' ']);
    let base = if base.is_empty() { "novel" } else { base };
    let truncated: String = base.chars().take(120).collect();
    if truncated.to_ascii_lowercase().ends_with(&format!(".{}", extension)) {
        truncated
    } else {
        format!("{}.{}", truncated, extension)
    }
}

/// 写入单个导出文件并返回字节数。
///
/// 只允许写入已存在的父目录，不代替用户创建目录；目标不能是目录；
/// 换行风格由前端拼接时决定，这里按字节原样写入，不做平台转换。
/// 采用同目录临时文件 + sync_all + rename，崩溃时不会留下半截文件；
/// `pub(crate)` 供测试直接调用（系统对话框无法在单元测试中弹出）。
pub(crate) fn write_export_to(target: &Path, content: &str) -> Result<u64, String> {
    let display = target.to_string_lossy();
    if !target.is_absolute() {
        return Err(format!("export path must be absolute: {}", display));
    }
    match target.parent() {
        Some(dir) if dir.is_dir() => {}
        Some(dir) => {
            return Err(format!(
                "export directory does not exist: {}",
                dir.display()
            ))
        }
        None => return Err("export path has no parent".into()),
    }
    if target.is_dir() {
        return Err(format!("export target is a directory: {}", display));
    }
    let bytes = content.as_bytes();
    atomic_write_external(target, bytes)
        .map_err(|e| format!("export write failed: {} ({})", display, e))?;
    Ok(bytes.len() as u64)
}

fn atomic_write_external(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?
        .to_string_lossy()
        .into_owned();
    let seq = EXPORT_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp: PathBuf = parent.join(format!(
        ".{}.tmp-{}-{}",
        name,
        std::process::id(),
        seq
    ));

    let result = (|| -> io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        match fs::rename(&temp, path) {
            Ok(()) => Ok(()),
            Err(first) => {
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

#[derive(Debug)]
pub struct AutoReadResult {
    pub content: String,
    /// 实际编码：`utf-8` / `utf-8-bom` / `gb18030`。
    pub encoding: String,
    /// 是否检测到 BOM 并已剥离。
    pub had_bom: bool,
}

/// 以 UTF-8 读取任意文本文件，返回内容与实际使用的编码名。
///
/// 用于导入既有文稿：国内积累的 txt 小说相当一部分是 GBK / GB18030，
/// 直接按 UTF-8 解码会得到满屏替换字符（U+FFFD），而且**原文件不会被改写**，
/// 用户看不出哪里错了。这里做一次探测并转码，交给上层决定是否落盘。
///
/// 探测顺序：
/// 1. UTF-8 BOM —— 最明确，直接信任；
/// 2. 严格 UTF-8 —— 合法即 UTF-8（`from_utf8` 严格校验，不用容错解码）；
/// 3. GB18030 —— 超集，覆盖 GBK 与 GB2312，是中文文本的实际兜底。
///
/// 两者都不成立时返回错误而不是猜：宁可告诉用户"无法识别编码"，
/// 也不要静默产出一堆替换字符让用户去逐字校对。
fn read_bytes_auto(bytes: Vec<u8>) -> Result<AutoReadResult, String> {
    // 1) UTF-8 BOM
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let body = &bytes[3..];
        let content = String::from_utf8(body.to_vec())
            .map_err(|_| "file claims utf-8 bom but body is invalid utf-8".to_string())?;
        return Ok(AutoReadResult {
            content,
            encoding: "utf-8-bom".into(),
            had_bom: true,
        });
    }
    // 2) 严格 UTF-8
    if let Ok(content) = std::str::from_utf8(&bytes) {
        return Ok(AutoReadResult {
            content: content.to_string(),
            encoding: "utf-8".into(),
            had_bom: false,
        });
    }
    /*
     * 3) GB18030。它是 GBK / GB2312 的超集，能覆盖国内旧文稿的常见编码。
     *
     * 解码前先挡掉明显的二进制文件：GB18030 的码位空间很大，若直接喂给
     * 解码器，很多二进制流也会被"成功"解成一串无意义字符。NUL 与高频控制
     * 字符是比编码启发式更可靠的边界。
     */
    if looks_binary(&bytes) {
        return Err(
            "file looks like binary data; convert it to utf-8 or gb18030 text before importing"
                .into(),
        );
    }
    let (content, had_errors) = encoding_rs::GB18030.decode_without_bom_handling(&bytes);
    if !had_errors {
        return Ok(AutoReadResult {
            content: content.into_owned(),
            encoding: "gb18030".into(),
            had_bom: false,
        });
    }
    /* 解码失败才使用启发式提示，避免把"无法识别"说成确定的 GBK。 */
    let hint = detect_cjk_legacy(&bytes);
    Err(hint.into())
}

/** 明显的二进制内容：含 NUL，或不可打印控制字符比例过高。 */
fn looks_binary(bytes: &[u8]) -> bool {
    if bytes.contains(&0) {
        return true;
    }
    let controls = bytes
        .iter()
        .filter(|&&b| b < 0x20 && !matches!(b, b'\n' | b'\r' | b'\t' | 0x0C))
        .count();
    controls * 100 > bytes.len() * 2
}

/**
 * 启发式判断非 UTF-8 内容是否像 GBK / GB18030。
 *
 * GBK 系编码的汉字占两个字节：首字节 0x81–0xFE，次字节 0x40–0xFE
 * （排除 0x7F）。这里统计"按此规则能成对切分、且切分后没有落单字节"
 * 的比例。比例够高就基本可以断定是 GBK 系编码。
 *
 * 这不是解码器：即使判断成立也**不产出文本**，只用于给用户一句能照做的提示。
 * 猜着解码的风险太大——一旦判错就是满屏乱码落进用户的作品目录，
 * 而报错只需要用户多做一个动作就能避免。
 */
fn detect_cjk_legacy(bytes: &[u8]) -> &'static str {
    let mut pairs = 0usize;
    let mut consumed = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b < 0x80 {
            i += 1;
            consumed += 1;
            continue;
        }
        let next = bytes.get(i + 1).copied();
        match next {
            /*
             * 首字节必须落在 0x81–0xFE：GBK 的首字节区间不含 0x80，
             * 而二进制数据里 0x80 很常见。这一条能把不少二进制流挡在外面。
             */
            Some(t) if (0x81..=0xFE).contains(&b) && (0x40..=0xFE).contains(&t) && t != 0x7F => {
                pairs += 1;
                i += 2;
                consumed += 2;
            }
            // 落单的高位字节：不符合 GBK 结构。
            _ => {
                i += 1;
                consumed += 1;
            }
        }
    }
    if consumed == 0 {
        return "file is not valid utf-8 and looks like binary data; please convert it to utf-8 before importing";
    }
    /*
     * 双字节占比：成对字节数 ÷ 总字节数。
     * 注意分子要乘 2——pairs 数的是"双字节组"，consumed 数的是"字节"，
     * 直接相除上限只有 0.5，全是中文的 GBK 文件反而永远判不出来。
     */
    let ratio = (pairs * 2) as f64 / consumed as f64;
    if ratio > 0.7 {
        "file looks like GBK/GB18030 text that the decoder rejected; please convert it to utf-8 before importing"
    } else {
        "file could not be decoded as utf-8 or gb18030; please convert it to utf-8 before importing"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_export_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "novels-yes-export-test-{}-{}-{}",
            label,
            std::process::id(),
            EXPORT_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn detects_gbk_like_bytes() {
        /* "中文" 的 GBK 编码：0xD6 0xD0 0xCE 0xC4。 */
        let gbk: Vec<u8> = vec![0xD6, 0xD0, 0xCE, 0xC4];
        assert!(detect_cjk_legacy(&gbk).contains("GBK"));
    }

    #[test]
    fn plain_binary_is_not_called_gbk() {
        /* 落单高位字节，不成对，不该被误判成中文编码。 */
        let bin: Vec<u8> = vec![0x80, 0x41, 0xFF, 0x80, 0x80, 0x41];
        assert!(!detect_cjk_legacy(&bin).contains("GBK"));
    }

    #[test]
    fn utf8_never_reaches_the_legacy_branch() {
        let r = read_bytes_auto("中文".as_bytes().to_vec());
        assert!(r.is_ok());
    }

    #[test]
    fn rejects_relative_path() {
        assert!(write_export_to(Path::new("out.txt"), "x").is_err());
    }

    #[test]
    fn rejects_missing_directory() {
        let p = std::env::temp_dir().join("novels-yes-no-such-dir-xyz/out.txt");
        assert!(write_export_to(&p, "x").is_err());
    }

    #[test]
    fn rejects_directory_target() {
        let dir = unique_export_dir("target-is-dir");
        assert!(write_export_to(&dir, "x").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_file_and_returns_size() {
        let dir = unique_export_dir("size");
        let p = dir.join("out.txt");
        let n = write_export_to(&p, "\u{4f60}\u{597d}").unwrap();
        // 两个汉字在 UTF-8 下各占 3 字节。
        assert_eq!(n, 6);
        assert_eq!(fs::read_to_string(&p).unwrap(), "\u{4f60}\u{597d}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_crlf_verbatim() {
        let dir = unique_export_dir("crlf");
        let p = dir.join("crlf.txt");
        write_export_to(&p, "a\r\nb").unwrap();
        // 换行风格必须原样保留，不能被平台改写。
        assert_eq!(fs::read_to_string(&p).unwrap(), "a\r\nb");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn overwrites_existing_file_without_leaving_temp_files() {
        let dir = unique_export_dir("overwrite");
        let p = dir.join("out.txt");
        write_export_to(&p, "first").unwrap();
        write_export_to(&p, "second").unwrap();
        assert_eq!(fs::read_to_string(&p).unwrap(), "second");
        let leftovers = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .count();
        assert_eq!(leftovers, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitize_default_name_strips_separators_and_appends_extension() {
        assert_eq!(sanitize_default_name("我的小说", "txt"), "我的小说.txt");
        assert_eq!(sanitize_default_name("a/b/c.md", "md"), "c.md");
        assert_eq!(sanitize_default_name("", "txt"), "novel.txt");
        assert_eq!(sanitize_default_name("name.", "md"), "name.md");
        assert_eq!(sanitize_default_name("name.txt", "md"), "name.txt.md");
    }

    #[test]
    fn auto_read_strips_utf8_bom() {
        let r = read_bytes_auto(vec![0xEF, 0xBB, 0xBF, b'h', b'i']).unwrap();
        assert_eq!(r.content, "hi");
        assert_eq!(r.encoding, "utf-8-bom");
        assert!(r.had_bom);
    }

    #[test]
    fn auto_read_plain_utf8() {
        let r = read_bytes_auto("\u{4f60}\u{597d}".as_bytes().to_vec()).unwrap();
        assert_eq!(r.content, "\u{4f60}\u{597d}");
        assert_eq!(r.encoding, "utf-8");
        assert!(!r.had_bom);
    }

    #[test]
    fn auto_read_decodes_gbk_as_gb18030() {
        // "中文"的 GBK 编码：非法 UTF-8 序列。
        let gbk = vec![0xD6u8, 0xD0, 0xCE, 0xC4];
        let r = read_bytes_auto(gbk).unwrap();
        assert_eq!(r.content, "\u{4e2d}\u{6587}");
        assert_eq!(r.encoding, "gb18030");
        assert!(!r.had_bom);
    }

    #[test]
    fn auto_read_rejects_binary_instead_of_decoding_noise() {
        let err = read_bytes_auto(vec![0x00, 0x01, 0x02, 0xFF]).unwrap_err();
        assert!(err.contains("binary"), "unexpected error: {}", err);
    }
}
