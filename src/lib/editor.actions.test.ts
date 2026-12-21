import { afterEach, describe, expect, it, vi } from "vitest";
import { paste } from "./editor.actions";

const editable = { tagName: "TEXTAREA", isContentEditable: false };

interface StubOptions {
  activeElement?: unknown;
  execCommand?: ReturnType<typeof vi.fn>;
  readText?: ReturnType<typeof vi.fn>;
}

function stubGlobals(options: StubOptions = {}) {
  const execCommand = options.execCommand ?? vi.fn(() => true);
  const readText = options.readText ?? vi.fn(async () => "");
  const activeElement =
    options.activeElement === undefined ? editable : options.activeElement;

  vi.stubGlobal("document", { activeElement, execCommand });
  vi.stubGlobal("navigator", { clipboard: { readText } });
  return { execCommand, readText };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("editor.actions paste", () => {
  it("clipboard 成功时把原文传给 insertText 并返回 execCommand 结果", async () => {
    const execCommand = vi.fn().mockReturnValue(true);
    const readText = vi.fn().mockResolvedValue("hello 世界");
    stubGlobals({ execCommand, readText });

    await expect(paste()).resolves.toBe(true);
    expect(readText).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "hello 世界");
  });

  it("execCommand 返回 false 时 paste 返回 false", async () => {
    const execCommand = vi.fn().mockReturnValue(false);
    const readText = vi.fn().mockResolvedValue("text");
    stubGlobals({ execCommand, readText });

    await expect(paste()).resolves.toBe(false);
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "text");
  });

  it("剪贴板读取被拒时回退到 execCommand('paste')", async () => {
    const execCommand = vi.fn().mockReturnValue(true);
    const readText = vi.fn().mockRejectedValue(new Error("denied"));
    stubGlobals({ execCommand, readText });

    await expect(paste()).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledWith("paste", false, undefined);
  });

  it("剪贴板为空时返回 false 且不调用 insertText", async () => {
    const execCommand = vi.fn();
    const readText = vi.fn().mockResolvedValue("");
    stubGlobals({ execCommand, readText });

    await expect(paste()).resolves.toBe(false);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("焦点不在可编辑元素上时不读取剪贴板也不执行命令", async () => {
    const execCommand = vi.fn();
    const readText = vi.fn().mockResolvedValue("text");
    stubGlobals({
      activeElement: { tagName: "DIV", isContentEditable: false },
      execCommand,
      readText,
    });

    await expect(paste()).resolves.toBe(false);
    expect(readText).not.toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
  });
});
