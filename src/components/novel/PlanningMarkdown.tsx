import { Fragment, type ReactNode } from "react";
import {
  parseInlineMarkdown,
  parsePreviewMarkdown,
} from "@/lib/markdown-preview";

function inline(text: string): ReactNode[] {
  return parseInlineMarkdown(text).map((token, index) => {
    if (token.kind === "code") {
      return (
        <code
          key={index}
          className="bg-muted rounded px-1 font-mono text-[0.95em]"
        >
          {token.text}
        </code>
      );
    }
    if (token.kind === "strong") {
      return (
        <strong key={index} className="text-foreground/90 font-semibold">
          {token.text}
        </strong>
      );
    }
    if (token.kind === "emphasis") {
      return (
        <em key={index} className="text-foreground/90 italic">
          {token.text}
        </em>
      );
    }
    return <Fragment key={index}>{token.text}</Fragment>;
  });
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
