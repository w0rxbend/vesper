import { memo, type ReactNode } from "react";
import { parseMarkdown, type Block, type Inline } from "./parse.ts";

/** Renders message markdown as React elements. Text is always a text node, never HTML. */
export const Markdown = memo(function Markdown({ source }: { readonly source: string }) {
  const blocks = parseMarkdown(source);
  return <>{blocks.map(renderBlock)}</>;
});

function renderBlock(block: Block, key: number): ReactNode {
  switch (block.kind) {
    case "paragraph":
      return (
        <p key={key} className="m-0 [&+*]:mt-2">
          {block.children.map(renderInline)}
        </p>
      );
    case "list": {
      const items = block.items.map((item, index) => <li key={index}>{item.map(renderInline)}</li>);
      return block.ordered ? (
        <ol key={key} className="m-0 list-decimal ps-5 [&+*]:mt-2">
          {items}
        </ol>
      ) : (
        <ul key={key} className="m-0 list-disc ps-5 [&+*]:mt-2">
          {items}
        </ul>
      );
    }
    case "codeBlock":
      return (
        <pre
          key={key}
          className="m-0 overflow-x-auto rounded-[10px] bg-black/35 px-3 py-2 font-mono text-[13px] leading-relaxed [&+*]:mt-2"
        >
          <code>{block.text}</code>
        </pre>
      );
  }
}

function renderInline(node: Inline, key: number): ReactNode {
  switch (node.kind) {
    case "text":
      return node.text;
    case "break":
      return <br key={key} />;
    case "strong":
      return <strong key={key}>{node.children.map(renderInline)}</strong>;
    case "em":
      return <em key={key}>{node.children.map(renderInline)}</em>;
    case "strike":
      return <s key={key}>{node.children.map(renderInline)}</s>;
    case "code":
      return (
        <code key={key} className="rounded-md bg-black/35 px-1.5 py-0.5 font-mono text-[0.9em]">
          {node.text}
        </code>
      );
    case "link":
      return (
        <a
          key={key}
          href={node.href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="underline decoration-1 underline-offset-2 [overflow-wrap:anywhere]"
        >
          {node.children.map(renderInline)}
        </a>
      );
  }
}
