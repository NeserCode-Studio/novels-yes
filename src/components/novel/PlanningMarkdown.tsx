import { Fragment, type ReactNode } from "react";
import { parsePreviewMarkdown } from "@/lib/markdown-preview";

function inline(text: string): ReactNode[] {
  const pattern =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|!?\[[^\]\n]*\]\([^)\n]*\))/g;
  const result: ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index!;
    result.push(text.slice(offset, index));
    const token = match[0];
    if (token.startsWith("`")) {
      result.push(
        <code
          key={index}
          className="bg-muted rounded px-1 font-mono text-[0.95em]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**") || token.startsWith("__")) {
      result.push(
        <strong key={index} className="text-foreground/90 font-semibold">
          {token.slice(2, -2)}
        </strong>
      );
    } else {
      result.push(token.slice(token.indexOf("[") + 1, token.indexOf("]")));
    }
    offset = index + token.length;
  }
  result.push(text.slice(offset));
  return result;
}

export function PlanningMarkdown({ text }: { text: string }) {
  return (
    <div className="text-muted-foreground min-w-0 space-y-3 text-xs leading-relaxed [overflow-wrap:anywhere]">
      {parsePreviewMarkdown(text).map((block, index) => {
        if (block.kind === "heading") {
          const Tag = block.level <= 2 ? "h3" : "h4";
          return (
            <Tag
              key={index}
              className="text-foreground/90 pt-1 font-semibold first:pt-0"
            >
              {inline(block.text)}
            </Tag>
          );
        }
        if (block.kind === "list") {
          const Tag = block.ordered ? "ol" : "ul";
          return (
            <Tag
              key={index}
              start={block.ordered ? block.start : undefined}
              className={
                block.ordered
                  ? "list-decimal space-y-1.5 pl-5"
                  : "list-disc space-y-1.5 pl-4"
              }
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex} className="pl-0.5 whitespace-pre-wrap">
                  {inline(item)}
                </li>
              ))}
            </Tag>
          );
        }
        if (block.kind === "code")
          return (
            <pre
              key={index}
              className="bg-muted overflow-x-auto rounded p-2 font-mono text-[11px]"
            >
              <code>{block.text}</code>
            </pre>
          );
        if (block.kind === "quote")
          return (
            <blockquote
              key={index}
              className="border-border border-l-2 pl-2.5 whitespace-pre-wrap"
            >
              {inline(block.text)}
            </blockquote>
          );
        return (
          <p key={index} className="whitespace-pre-wrap">
            {inline(block.text).map((node, i) => (
              <Fragment key={i}>{node}</Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
