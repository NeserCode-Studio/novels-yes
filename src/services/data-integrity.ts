/**
 * 数据完整性辅助：损坏的 JSON 文件不静默丢弃，而是先留一份原样备份，
 * 再以 data_corrupt 错误中止读取或写入，避免空对象覆盖用户数据。
 */

import { AppError, errorMessage } from "@/application/errors";
import { createFs } from "./fs";
import { createLogger } from "@/lib/logger";

const log = createLogger("DataIntegrity");

export interface DataFailureInfo {
  code: string;
  message: string;
  file: string | null;
  backup: string | null;
  corrupt: boolean;
}

/**
 * 在损坏文件旁保留一份原始内容。
 *
 * 备份名带源文件的修改时间，因此重复读取同一份坏文件不会反复复制；
 * 内容相同则复用已有备份，内容不同再追加序号。
 */
export async function backupCorruptFile(
  root: string,
  rel: string,
  raw?: string
): Promise<string | null> {
  const fs2 = createFs(root);
  try {
    const content = raw ?? (await fs2.readText(rel));
    const stat = await fs2.stat(rel).catch(() => null);
    const stamp = stat && stat.modified > 0 ? stat.modified : Date.now();
    const base = `${rel}.corrupt-${stamp}`;
    let dest = base;
    for (let index = 1; index <= 100; index += 1) {
      if (!(await fs2.exists(dest))) {
        await fs2.writeText(dest, content);
        return dest;
      }
      const existing = await fs2.readText(dest).catch(() => null);
      if (existing === content) return dest;
      dest = `${base}-${index}`;
    }
    const fallback = `${rel}.corrupt-${Date.now()}`;
    await fs2.writeText(fallback, content);
    return fallback;
  } catch (err) {
    log.warn("corrupt file backup failed", { rel, err });
    return null;
  }
}

export function corruptDataError(
  file: string,
  cause: unknown,
  backup: string | null = null
): AppError {
  const message = backup
    ? `Data file "${file}" is damaged and could not be read. The original file was left untouched; a backup copy was saved to "${backup}".`
    : `Data file "${file}" is damaged and could not be read. The original file was left untouched.`;
  return new AppError("data_corrupt", message, {
    file,
    backup,
    reason: errorMessage(cause).slice(0, 300),
  });
}

export async function failCorruptFile(
  root: string,
  rel: string,
  cause: unknown,
  raw?: string,
  options: { backup?: boolean } = {}
): Promise<never> {
  const backup =
    options.backup === false
      ? null
      : await backupCorruptFile(root, rel, raw);
  log.error("corrupt data file detected", { file: rel, backup, err: cause });
  throw corruptDataError(rel, cause, backup);
}

export function describeDataFailure(err: unknown): DataFailureInfo {
  if (err instanceof AppError) {
    const details =
      err.details && typeof err.details === "object"
        ? (err.details as { file?: unknown; backup?: unknown })
        : {};
    return {
      code: err.code,
      message: err.message,
      file: typeof details.file === "string" ? details.file : null,
      backup: typeof details.backup === "string" ? details.backup : null,
      corrupt: err.code === "data_corrupt",
    };
  }
  return {
    code: "operation_failed",
    message: errorMessage(err),
    file: null,
    backup: null,
    corrupt: false,
  };
}
