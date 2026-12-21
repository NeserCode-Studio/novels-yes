/**
 * 领域级数据失效信号。
 *
 * MCP 写入、回收站恢复、深度扫描等路径绕过 React 状态直接改盘。相比
 * 一个全局 dataVersion，这里把"哪类数据变了、哪部作品/哪一章"一起传出去，
 * 订阅方只重载自己关心的范围。service 层可安全调用：非浏览器环境直接跳过。
 */

export type DataInvalidationDomain =
  | "workspace"
  | "works"
  | "outline"
  | "chapters"
  | "stats"
  | "codex"
  | "timeline"
  | "trash"
  | "drafts"
  | "settings";

export type DataInvalidationSource = "ui" | "mcp" | "maintenance";

export interface DataInvalidation {
  domains: readonly DataInvalidationDomain[];
  /** 触发变更的工作区根；订阅方可用来忽略旧工作区的事件。 */
  root?: string | null;
  /** 受影响的作品；null/缺省表示不限定作品。 */
  workId?: string | null;
  /** 受影响的章节；null/缺省表示整部作品或不限定。 */
  chapterId?: string | null;
  source?: DataInvalidationSource;
}

export const DATA_INVALIDATED_EVENT = "novels-yes:data-invalidated";

function hasWindow(): boolean {
  return typeof window !== "undefined" && typeof window.dispatchEvent === "function";
}

/** 广播一次领域失效；不等待订阅者的异步重载。 */
export function notifyDataInvalidated(detail: DataInvalidation): void {
  if (!hasWindow() || typeof CustomEvent === "undefined") return;
  window.dispatchEvent(new CustomEvent(DATA_INVALIDATED_EVENT, { detail }));
}

/** 订阅领域失效，返回取消订阅函数。 */
export function subscribeDataInvalidated(
  listener: (detail: DataInvalidation) => void
): () => void {
  if (
    typeof window === "undefined" ||
    typeof window.addEventListener !== "function"
  ) {
    return () => undefined;
  }
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<DataInvalidation>).detail;
    if (detail && Array.isArray(detail.domains)) listener(detail);
  };
  window.addEventListener(DATA_INVALIDATED_EVENT, handler);
  return () => window.removeEventListener(DATA_INVALIDATED_EVENT, handler);
}

export interface DataInvalidationFilter {
  domains: readonly DataInvalidationDomain[];
  root?: string | null;
  workId?: string | null;
  chapterId?: string | null;
  sources?: readonly DataInvalidationSource[];
}

/** 判断一条失效事件是否命中订阅方关心的范围。 */
export function matchesInvalidation(
  detail: DataInvalidation,
  filter: DataInvalidationFilter
): boolean {
  if (!filter.domains.some((domain) => detail.domains.includes(domain))) {
    return false;
  }
  if (filter.root && detail.root && filter.root !== detail.root) return false;
  if (filter.workId && detail.workId && filter.workId !== detail.workId) {
    return false;
  }
  if (
    filter.chapterId &&
    detail.chapterId &&
    filter.chapterId !== detail.chapterId
  ) {
    return false;
  }
  if (filter.sources && detail.source && !filter.sources.includes(detail.source)) {
    return false;
  }
  return true;
}
