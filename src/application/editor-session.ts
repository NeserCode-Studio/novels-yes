export interface EditorSessionSnapshot {
  workId: string | null;
  chapterId: string | null;
  dirty: boolean;
  saving: boolean;
}

type FlushHandler = () => Promise<void>;

let snapshot: EditorSessionSnapshot = {
  workId: null,
  chapterId: null,
  dirty: false,
  saving: false,
};
let flushHandler: FlushHandler | null = null;
const appFlushHandlers = new Set<FlushHandler>();

export function setEditorSession(next: EditorSessionSnapshot): void {
  snapshot = next;
}

export function clearEditorSession(chapterId?: string): void {
  if (chapterId && snapshot.chapterId !== chapterId) return;
  snapshot = {
    workId: null,
    chapterId: null,
    dirty: false,
    saving: false,
  };
  flushHandler = null;
}

export function registerEditorFlush(handler: FlushHandler | null): void {
  flushHandler = handler;
}

/** 页面级待保存内容（如大纲设计的防抖草稿）的冲刷入口。 */
export function registerAppFlush(handler: FlushHandler): () => void {
  appFlushHandlers.add(handler);
  return () => {
    appFlushHandlers.delete(handler);
  };
}

export function getEditorSession(): EditorSessionSnapshot {
  return snapshot;
}

export async function flushCurrentChapter(): Promise<void> {
  if (flushHandler) await flushHandler();
}

/**
 * 退出前冲刷所有待保存内容。
 *
 * 编辑器与页面级草稿都要尝试落盘；任一失败都会抛出，调用方据此取消关闭，
 * 不能把"没保存完"当成"可以退出"。
 */
export async function flushPendingWork(): Promise<void> {
  const failures: unknown[] = [];
  if (flushHandler) {
    try {
      await flushHandler();
    } catch (err) {
      failures.push(err);
    }
  }
  for (const handler of Array.from(appFlushHandlers)) {
    try {
      await handler();
    } catch (err) {
      failures.push(err);
    }
  }
  if (failures.length > 0) {
    throw failures[0];
  }
}
