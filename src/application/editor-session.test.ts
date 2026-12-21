import { afterEach, describe, expect, it } from "vitest";
import {
  clearEditorSession,
  flushPendingWork,
  getEditorSession,
  registerAppFlush,
  registerEditorFlush,
  setEditorSession,
} from "./editor-session";

describe("editor-session", () => {
  afterEach(() => {
    clearEditorSession();
    registerEditorFlush(null);
  });

  it("flushPendingWork 依次冲刷编辑器和页面注册的处理器", async () => {
    const order: string[] = [];
    registerEditorFlush(async () => {
      order.push("editor");
    });
    const dispose = registerAppFlush(async () => {
      order.push("outline");
    });
    await flushPendingWork();
    expect(order).toEqual(["editor", "outline"]);
    dispose();
    await flushPendingWork();
    expect(order).toEqual(["editor", "outline", "editor"]);
  });

  it("任一处理器失败都会让 flushPendingWork 抛错，且其余处理仍会执行", async () => {
    const calls: string[] = [];
    registerEditorFlush(async () => {
      calls.push("editor");
      throw new Error("save failed");
    });
    registerAppFlush(async () => {
      calls.push("outline");
    });
    await expect(flushPendingWork()).rejects.toThrow("save failed");
    expect(calls).toEqual(["editor", "outline"]);
  });

  it("clearEditorSession 仅在 chapterId 匹配或未指定时清空", () => {
    setEditorSession({
      workId: "w",
      chapterId: "c1",
      dirty: true,
      saving: false,
    });
    clearEditorSession("c2");
    expect(getEditorSession().chapterId).toBe("c1");
    clearEditorSession("c1");
    expect(getEditorSession().chapterId).toBeNull();
  });
});
