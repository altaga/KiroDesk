"use client";

import { Fragment, useState, type ReactNode } from "react";

import { CheckIcon, CopyIcon } from "@/components/Icons";

import {
  parseInline,
  parseMarkdownBlocks,
  type MdBlock,
  type MdInline,
  type MdListBlock,
} from "./markdown-parse";

/**
 * Dependency-free Markdown renderer backed by structured AST nodes (never raw HTML), so model
 * output cannot inject markup while supporting formatted tables, code blocks, quotes, and lists.
 */

function renderInlineNodes(nodes: MdInline[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.value}</Fragment>;
      case "code":
        return (
          <code key={key} className="md-code">
            {node.value}
          </code>
        );
      case "strong":
        return <strong key={key}>{renderInlineNodes(node.children, key)}</strong>;
      case "em":
        return <em key={key}>{renderInlineNodes(node.children, key)}</em>;
      case "del":
        return (
          <del key={key} className="md-del">
            {renderInlineNodes(node.children, key)}
          </del>
        );
      case "link":
        return (
          <a key={key} href={node.href} target="_blank" rel="noopener noreferrer nofollow">
            {node.label}
          </a>
        );
    }
  });
}

function inlineText(text: string, keyPrefix: string): ReactNode[] {
  return renderInlineNodes(parseInline(text), keyPrefix);
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard unavailable */
    }
  }

  return (
    <div className="md-codeblock">
      <div className="md-codeblock-head">
        <span>{lang || "code"}</span>
        <button
          type="button"
          className="kd-ghost-btn md-codeblock-copy"
          onClick={() => void copy()}
          aria-live="polite"
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="code-viewer">{code}</pre>
    </div>
  );
}

function Heading({ level, text, keyPrefix }: { level: 1 | 2 | 3 | 4; text: string; keyPrefix: string }) {
  const content = inlineText(text, keyPrefix);
  const className = `md-h md-h${level}`;
  switch (level) {
    case 1:
      return <h2 className={className}>{content}</h2>;
    case 2:
      return <h3 className={className}>{content}</h3>;
    case 3:
      return <h4 className={className}>{content}</h4>;
    case 4:
      return <h5 className={className}>{content}</h5>;
  }
}

function ListBlock({ block, keyPrefix }: { block: MdListBlock; keyPrefix: string }) {
  const hasTasks = block.items.some((item) => item.checked !== undefined);
  const className = hasTasks ? "md-list md-list--task" : "md-list";
  const children = block.items.map((item, idx) => {
    const itemKey = `${keyPrefix}-${idx}`;
    if (item.checked !== undefined) {
      return (
        <li key={itemKey} className="md-task-item">
          <span
            className="md-task-box"
            data-checked={item.checked ? "true" : "false"}
            role="img"
            aria-label={item.checked ? "Completed" : "Pending"}
          >
            {item.checked ? <CheckIcon /> : null}
          </span>
          <div className="md-task-body">
            <span>{inlineText(item.text, itemKey)}</span>
            {item.children ? <ListBlock block={item.children} keyPrefix={`${itemKey}c`} /> : null}
          </div>
        </li>
      );
    }
    return (
      <li key={itemKey}>
        {inlineText(item.text, itemKey)}
        {item.children ? <ListBlock block={item.children} keyPrefix={`${itemKey}c`} /> : null}
      </li>
    );
  });

  if (block.ordered) {
    return (
      <ol className={className} start={block.start}>
        {children}
      </ol>
    );
  }
  return <ul className={className}>{children}</ul>;
}

function renderBlock(block: MdBlock, index: number): ReactNode {
  const key = `b${index}`;
  switch (block.type) {
    case "code":
      return <CodeBlock key={key} lang={block.lang} code={block.code} />;
    case "heading":
      return <Heading key={key} level={block.level} text={block.text} keyPrefix={`h${index}`} />;
    case "hr":
      return <hr key={key} className="md-hr" />;
    case "quote":
      return (
        <blockquote key={key} className="md-quote">
          {block.lines.map((line, idx) => (
            <Fragment key={idx}>
              {idx > 0 ? <br /> : null}
              {inlineText(line, `q${index}-${idx}`)}
            </Fragment>
          ))}
        </blockquote>
      );
    case "list":
      return <ListBlock key={key} block={block} keyPrefix={`l${index}`} />;
    case "table":
      return (
        <div key={key} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {block.headers.map((cell, idx) => (
                  <th key={idx} scope="col" className={`md-align-${block.align[idx] ?? "start"}`}>
                    {inlineText(cell, `${key}h${idx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, idx) => (
                    <td key={idx} className={`md-align-${block.align[idx] ?? "start"}`}>
                      {inlineText(cell, `${key}r${r}c${idx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "para":
      return (
        <p key={key} className="md-para">
          {block.lines.map((line, idx) => (
            <Fragment key={idx}>
              {idx > 0 ? <br /> : null}
              {inlineText(line, `p${index}-${idx}`)}
            </Fragment>
          ))}
        </p>
      );
  }
}

export function Markdown({ text }: { text: string }) {
  const blocks = parseMarkdownBlocks(text);
  return <div className="md">{blocks.map((block, index) => renderBlock(block, index))}</div>;
}
