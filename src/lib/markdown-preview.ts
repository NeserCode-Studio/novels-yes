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

export function markdownSummary(source: string): string {
  const blocks = parsePreviewMarkdown(source);
  const paragraph = blocks.find((block) => block.kind === "paragraph");
  const fallback = blocks.find((block) => block.kind === "list") ?? blocks[0];
  const block = paragraph ?? fallback;
  if (!block) return "";
  return (block.kind === "list" ? block.items.join(" ") : block.text)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(`+|\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$|[，。！？；：、,.!?;:])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}
