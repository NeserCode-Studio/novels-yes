import { describe, expect, it } from "vitest";

import {
  markdownSummary,
  parseInlineMarkdown,
  parsePreviewMarkdown,
} from "@/lib/markdown-preview";

describe("markdown-preview inline tokens", () => {
  it("识别单星号斜体、粗体、代码与链接", () => {
    const tokens = parseInlineMarkdown(
      "看 *斜体* 和 **粗体** 以及 `code` 与 [链接](https://example.com)"
    );
    expect(tokens).toEqual([
      { kind: "text", text: "看 " },
      { kind: "emphasis", text: "斜体" },
      { kind: "text", text: " 和 " },
      { kind: "strong", text: "粗体" },
      { kind: "text", text: " 以及 " },
      { kind: "code", text: "code" },
      { kind: "text", text: " 与 " },
      { kind: "link", text: "链接" },
    ]);
  });

  it("粗体不会被拆成两个斜体，空的星号保留为文本", () => {
    expect(parseInlineMarkdown("**重点**")).toEqual([
      { kind: "strong", text: "重点" },
    ]);
    expect(parseInlineMarkdown("2 * 3")).toEqual([
      { kind: "text", text: "2 * 3" },
    ]);
  });

  it("下划线斜体要求词边界，删除线显示为正文", () => {
    expect(parseInlineMarkdown("_强调_ 与 plot_summary 与 ~~旧~~")).toEqual([
      { kind: "emphasis", text: "强调" },
      { kind: "text", text: " 与 plot_summary 与 " },
      { kind: "text", text: "旧" },
    ]);
  });
});

describe("markdownSummary", () => {
  it("去掉斜体标记并保留正文", () => {
    expect(markdownSummary("第一段 *强调* 文本")).toBe("第一段 强调 文本");
  });

  it("优先取段落，没有段落时回退到列表", () => {
    expect(markdownSummary("- 项目 **一**\n- 项目 *二*")).toBe(
      "项目 一 项目 二"
    );
    expect(parsePreviewMarkdown("# 标题\n\n正文")).toEqual([
      { kind: "heading", level: 1, text: "标题" },
      { kind: "paragraph", text: "正文" },
    ]);
  });
});
