/**
 * 内存版 Tauri fs 桥，供 Vitest 验证 services 层的读写与索引逻辑。
 *
 * 只实现 fs_bridge 暴露的 8 个命令；每次写入递增修改时间，
 * 测试可注入下一次写失败来验证回滚路径。
 */

type FileEntry = { content: string; modified: number };

export interface TauriFsMock {
  files: Map<string, FileEntry>;
  writeFailures: Map<string, Error>;
  invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
  put: (root: string, rel: string, content: string) => void;
  read: (root: string, rel: string) => string | undefined;
  failNextWrite: (root: string, rel: string, error?: Error) => void;
}

function keyOf(root: string, rel: string): string {
  return `${root}\u0000${rel}`;
}

export function createTauriFsMock(): TauriFsMock {
  const files = new Map<string, FileEntry>();
  const writeFailures = new Map<string, Error>();
  let clock = 1000;

  const splitKey = (key: string) => {
    const [root, rel] = key.split("\u0000");
    return { root, rel };
  };

  const invoke = async (cmd: string, args: Record<string, unknown>) => {
    const root = String(args.root ?? "");
    const rel = String(args.rel ?? "");
    const key = keyOf(root, rel);
    switch (cmd) {
      case "fs_read_text": {
        const entry = files.get(key);
        if (!entry) throw new Error(`read failed: ${rel}`);
        return entry.content;
      }
      case "fs_write_text": {
        const failure = writeFailures.get(key);
        if (failure) {
          writeFailures.delete(key);
          throw failure;
        }
        files.set(key, {
          content: String(args.content ?? ""),
          modified: ++clock,
        });
        return undefined;
      }
      case "fs_read_dir": {
        const prefix = rel ? `${rel}/` : "";
        const names = new Set<string>();
        for (const fileKey of files.keys()) {
          const parsed = splitKey(fileKey);
          if (parsed.root !== root || !parsed.rel.startsWith(prefix)) continue;
          const rest = parsed.rel.slice(prefix.length);
          const slash = rest.indexOf("/");
          names.add(slash >= 0 ? rest.slice(0, slash) : rest);
        }
        return Array.from(names).sort();
      }
      case "fs_create_dir":
        return undefined;
      case "fs_remove": {
        files.delete(key);
        return undefined;
      }
      case "fs_rename": {
        const from = keyOf(root, String(args.from ?? ""));
        const entry = files.get(from);
        if (!entry) throw new Error("rename source missing");
        files.set(keyOf(root, String(args.to ?? "")), entry);
        files.delete(from);
        return undefined;
      }
      case "fs_exists": {
        if (files.has(key)) return true;
        const prefix = rel ? `${rel}/` : "";
        return Array.from(files.keys()).some((fileKey) => {
          const parsed = splitKey(fileKey);
          return parsed.root === root && parsed.rel.startsWith(prefix);
        });
      }
      case "fs_stat": {
        const entry = files.get(key);
        if (!entry) throw new Error(`stat failed: ${rel}`);
        return {
          isDir: false,
          size: entry.content.length,
          modified: entry.modified,
        };
      }
      default:
        throw new Error(`Unsupported fs command: ${cmd}`);
    }
  };

  return {
    files,
    writeFailures,
    invoke,
    put(root, rel, content) {
      files.set(keyOf(root, rel), { content, modified: ++clock });
    },
    read(root, rel) {
      return files.get(keyOf(root, rel))?.content;
    },
    failNextWrite(root, rel, error = new Error("disk full")) {
      writeFailures.set(keyOf(root, rel), error);
    },
  };
}
