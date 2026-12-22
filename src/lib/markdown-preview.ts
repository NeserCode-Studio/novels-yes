export type PreviewBlock =
  | { kind: "heading"; text: string; level: number }
  | { kind: "paragraph" | "quote" | "code"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: string[] };

const heading = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
const listItem = /^\s*(?:([-+*])|(\d+)[.)])\s+(.+)$/;
const fence = /^\s*(`{3,}|~{3,})/;

export function parsePreviewMarkdown(source: string): PreviewBlock[] {
  const lines = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const blocks: PreviewBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index++;
      continue;
    }
    const code = line.match(fence);
    const title = line.match(heading);
    const item = line.match(listItem);
    if (code) {
      const content: string[] = [];
      const closing = new RegExp(`^\\s*${code[1][0]}{${code[1].length},}\\s*$`);
      index++;
      while (index < lines.length && !closing.test(lines[index])) {
        content.push(lines[index++]);
      }
      if (index < lines.length) index++;
      blocks.push({ kind: "code", text: content.join("\n") });
    } else if (title) {
      blocks.push({ kind: "heading", level: title[1].length, text: title[2] });
      index++;
    } else if (item) {
      const ordered = Boolean(item[2]);
      const items: string[] = [];
      const start = ordered ? Number(item[2]) : 1;
      while (index < lines.length) {
        const next = lines[index].match(listItem);
        if (!next || Boolean(next[2]) !== ordered) break;
        let text = next[3];
        index++;
        while (
          index < lines.length &&
          /^\s{2,}\S/.test(lines[index]) &&
          !listItem.test(lines[index]) &&
          !heading.test(lines[index]) &&
          !fence.test(lines[index])
        ) {
          text += `\n${lines[index++].trim()}`;
        }
        items.push(text);
      }
      blocks.push({ kind: "list", ordered, start, items });
    } else {
      const quoted = /^\s*>\s?/.test(line);
      const content: string[] = [];
      while (index < lines.length && lines[index].trim()) {
        const next = lines[index];
        if (
          heading.test(next) ||
          listItem.test(next) ||
          fence.test(next) ||
          /^\s*>\s?/.test(next) !== quoted
        )
          break;
        content.push(quoted ? next.replace(/^\s*>\s?/, "") : next);
        index++;
      }
      blocks.push({
        kind: quoted ? "quote" : "paragraph",
        text: content.join("\n"),
      });
    }
  }
  return blocks;
}

/** 把行内 Markdown 拆成纯文本与强调片段，供预览和摘要共用。 */
export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "emphasis"; text: string }
  | { kind: "link"; text: string };

/*
 * 同一位置先认代码、粗体、删除线，再认单星号/下划线斜体与链接，
 * 避免把 `**` 误拆成两个斜体。下划线斜体要求词边界，避免误伤 snake_case。
 */
const inlinePattern =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*(?!\s)[^*\n]+(?<!\s)\*|(?<![A-Za-z0-9])_(?!\s)[^_\n]+(?<!\s)_(?![A-Za-z0-9])|!?\[[^\]\n]*\]\([^)\n]*\))/g;

export function parseInlineMarkdown(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let offset = 0;
  for (const match of text.matchAll(inlinePattern)) {
    const index = match.index ?? 0;
    if (index > offset) {
      tokens.push({ kind: "text", text: text.slice(offset, index) });
    }
    const token = match[0];
    if (token.startsWith("`")) {
      tokens.push({ kind: "code", text: token.slice(1, -1) });
    } else if (token.startsWith("**") || token.startsWith("__")) {
      tokens.push({ kind: "strong", text: token.slice(2, -2) });
    } else if (token.startsWith("~~")) {
      tokens.push({ kind: "text", text: token.slice(2, -2) });
    } else if (token.startsWith("*") || token.startsWith("_")) {
      tokens.push({ kind: "emphasis", text: token.slice(1, -1) });
    } else {
      tokens.push({
        kind: "link",
        text: token.slice(token.indexOf("[") + 1, token.indexOf("]")),
      });
    }
    offset = index + token.length;
  }
  if (offset < text.length) {
    tokens.push({ kind: "text", text: text.slice(offset) });
  }
  return tokens;
}

export function markdownSummary(source: string): string {
  const blocks = parsePreviewMarkdown(source);
  const paragraph = blocks.find((block) => block.kind === "paragraph");
  const fallback = blocks.find((block) => block.kind === "list") ?? blocks[0];
  const block = paragraph ?? fallback;
  if (!block) return "";
  const raw = block.kind === "list" ? block.items.join(" ") : block.text;
  return parseInlineMarkdown(raw)
    .map((token) => token.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}
