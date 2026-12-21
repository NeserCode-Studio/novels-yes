/**
 * localStorage 的安全封装。
 *
 * 浏览器隐私模式、配额耗尽或磁盘异常都可能让 localStorage 抛错。
 * 记忆型状态（当前作品、迁移标记等）读不到顶多退回默认值，写不进
 * 也不应该让一次正常的数据操作失败。
 */

export function readStorageItem(key: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageItem(key: string, value: string): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorageItem(key: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(key);
  } catch {
    /* 记忆型状态，忽略写入失败 */
  }
}
