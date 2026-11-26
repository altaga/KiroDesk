/**
 * Zero-dependency Markdown normalizer, block AST parser, and safe inline tokenizer.
 * Produces typed data structures (never raw HTML) and repairs common LLM formatting glitches
 * such as single-line collapsed pipe tables before rendering.
 */

export type TableAlign = "start" | "center" | "end";

export type MdInline =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "strong"; children: MdInline[] }
  | { type: "em"; children: MdInline[] }
  | { type: "del"; children: MdInline[] }
  | { type: "link"; label: string; href: string };

export interface MdListItem {
  text: string;
  checked?: boolean;
  children?: MdListBlock;
}

export interface MdListBlock {
  type: "list";
  ordered: boolean;
  start?: number;
  items: MdListItem[];
}

export type MdBlock =
  | { type: "code"; lang: string; code: string }
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "hr" }
  | { type: "quote"; lines: string[] }
  | { type: "table"; headers: string[]; align: TableAlign[]; rows: string[][] }
  | MdListBlock
  | { type: "para"; lines: string[] };

export const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const SEP_CELL_RE = /^:?-{2,}:?$/;
const BARE_PIPES_RE = /^\s*\|+\s*$/;
const EMBEDDED_SEP_RE = /(?:\|\s*:?-{2,}:?\s*){2,}\|?|\|\s*:?-{2,}:?\s*\|/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const HEADING_RE = /^(#{1,4})\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const UL_RE = /^(\s*)([-*+])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const OL_RE = /^(\s*)(\d+)[.)]\s+(?:\[([ xX])\]\s+)?(.*)$/;
const WORD_CHAR_RE = /[A-Za-z0-9]/;

function isEscapedPipeAtEnd(s: string): boolean {
  let backslashes = 0;
  for (let i = s.length - 2; i >= 0 && s[i] === "\\"; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/**
 * Split a Markdown pipe-table row into trimmed cells while preserving `\|` escapes
 * and pipes inside inline backtick code spans.
 */
export function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !isEscapedPipeAtEnd(s)) {
    s = s.slice(0, -1);
  }

  const cells: string[] = [];
  let cur = "";
  let inCode = false;

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "`" && (i === 0 || s[i - 1] !== "\\")) {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (!inCode && ch === "\\" && i + 1 < s.length && s[i + 1] === "|") {
      cur += "|";
      i += 1;
      continue;
    }
    if (!inCode && ch === "|") {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function uncollapseSinglePipeTable(line: string): string[] | null {
  const cells = splitTableRow(line);
  if (cells.length < 4) return null;

  let sepStart = -1;
  let sepEnd = -1;
  for (let i = 0; i < cells.length; i += 1) {
    if (SEP_CELL_RE.test(cells[i])) {
      let end = i;
      while (end < cells.length && SEP_CELL_RE.test(cells[end])) end += 1;
      if (end - i >= 2) {
        sepStart = i;
        sepEnd = end;
        break;
      }
      i = end - 1;
    }
  }
  if (sepStart < 1) return null;

  const colCount = sepEnd - sepStart;
  const headerSlice = cells.slice(0, sepStart).filter((c, idx, arr) => {
    if (c !== "") return true;
    // Drop trailing empty spacer cell when LLM concatenated with `| |`.
    return arr.length <= colCount || idx < arr.length - 1;
  });
  if (headerSlice.length < colCount) return null;

  const head = headerSlice.slice(-colCount);
  const lead = headerSlice.slice(0, headerSlice.length - colCount).join(" ").trim();
  const sep = cells.slice(sepStart, sepEnd);

  const rawBody = cells.slice(sepEnd);
  const cleanedBody: string[] = [];
  for (let i = 0; i < rawBody.length; i += 1) {
    if (rawBody[i] === "" && cleanedBody.length % colCount === 0 && rawBody.length - i > 1) {
      continue;
    }
    cleanedBody.push(rawBody[i]);
  }

  const out: string[] = [];
  if (lead) out.push(lead);
  out.push(`| ${head.join(" | ")} |`);
  out.push(`| ${sep.join(" | ")} |`);
  for (let i = 0; i < cleanedBody.length; i += colCount) {
    const row = cleanedBody.slice(i, i + colCount);
    if (row.every((c) => c === "")) continue;
    while (row.length < colCount) row.push("");
    out.push(`| ${row.join(" | ")} |`);
  }
  return out;
}

function uncollapseTableLine(line: string): string[] {
  if (TABLE_SEP.test(line) || !EMBEDDED_SEP_RE.test(line)) {
    return [line];
  }

  const prefix: string[] = [];
  let work = line;
  const firstPipe = work.indexOf("|");
  if (firstPipe > 0) {
    const before = work.slice(0, firstPipe).trim();
    if (before && /[:.!?]$/.test(before)) {
      prefix.push(before);
      work = work.slice(firstPipe);
    }
  }

  // Split triple-pipe row breaks (`| | |`) and strip trailing empty spacer pipe (`| |`).
  work = work.replace(/\|\s*\|\s*\|+/g, "|\n|").replace(/\|\s+\|\s*$/, "|");

  const splitPieces: string[] = [];
  for (const part of work.split("\n")) {
    const trimmed = part.trim();
    if (!trimmed || BARE_PIPES_RE.test(trimmed)) continue;

    if (!TABLE_SEP.test(trimmed) && EMBEDDED_SEP_RE.test(trimmed)) {
      const dblSplit = trimmed
        .replace(/\|\s+\|/g, "|\n|")
        .replace(/\|\s+\|\s*$/, "|")
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s && !BARE_PIPES_RE.test(s));

      for (const candidate of dblSplit) {
        if (!TABLE_SEP.test(candidate) && EMBEDDED_SEP_RE.test(candidate)) {
          const chunked = uncollapseSinglePipeTable(candidate);
          if (chunked) {
            splitPieces.push(...chunked);
            continue;
          }
        }
        splitPieces.push(candidate);
      }
      continue;
    }

    splitPieces.push(trimmed);
  }

  return [...prefix, ...splitPieces];
}

/**
 * Normalize line endings and uncollapse malformed single-line pipe tables outside fenced code blocks.
 */
export function normalizeMarkdown(raw: string): string {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let inFence = false;

  for (const line of lines) {
    if (line.trimStart().startsWith("```")) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    if (BARE_PIPES_RE.test(line)) {
      continue;
    }
    if (line.includes("|") && !TABLE_SEP.test(line) && EMBEDDED_SEP_RE.test(line)) {
      out.push(...uncollapseTableLine(line));
      continue;
    }
    out.push(line);
  }

  return out.join("\n");
}

function parseAlignment(cell: string): TableAlign {
  const s = cell.trim();
  const left = s.startsWith(":");
  const right = s.endsWith(":");
  if (left && right) return "center";
  if (right) return "end";
  return "start";
}

function findTableSeparatorIndex(lines: string[], headerIndex: number): number {
  const headerLine = lines[headerIndex];
  if (!headerLine.includes("|") || BARE_PIPES_RE.test(headerLine)) return -1;

  const head = splitTableRow(headerLine);
  if (head.length === 0) return -1;

  for (const offset of [1, 2]) {
    const idx = headerIndex + offset;
    if (idx >= lines.length) break;
    if (offset === 2) {
      const gap = lines[headerIndex + 1];
      if (gap.trim() !== "" && !BARE_PIPES_RE.test(gap)) break;
    }
    const sepLine = lines[idx];
    if (!TABLE_SEP.test(sepLine)) continue;
    // Prevent `"A | B\n---"` (horizontal rule) from matching as a multi-column table.
    if (!sepLine.includes("|") && head.length > 1) continue;
    return idx;
  }

  return -1;
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index];
  if (line.trim() === "") return true;
  if (line.trimStart().startsWith("```")) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (UL_RE.test(line) || OL_RE.test(line)) return true;
  if (findTableSeparatorIndex(lines, index) !== -1) return true;
  return false;
}

function matchListLine(
  line: string,
): { indent: number; ordered: boolean; start: number; checked?: boolean; text: string } | null {
  const ul = UL_RE.exec(line);
  if (ul) {
    return {
      indent: ul[1].replace(/\t/g, "  ").length,
      ordered: false,
      start: 1,
      ...(ul[3] !== undefined ? { checked: ul[3].toLowerCase() === "x" } : {}),
      text: ul[4],
    };
  }
  const ol = OL_RE.exec(line);
  if (ol) {
    return {
      indent: ol[1].replace(/\t/g, "  ").length,
      ordered: true,
      start: Number(ol[2]),
      ...(ol[3] !== undefined ? { checked: ol[3].toLowerCase() === "x" } : {}),
      text: ol[4],
    };
  }
  return null;
}

function parseListBlock(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  depth = 0,
): { block: MdListBlock; nextIndex: number } {
  const first = matchListLine(lines[startIdx])!;
  const ordered = first.ordered;
  const start = first.start;
  const items: MdListItem[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const parsed = matchListLine(lines[i]);
    if (parsed) {
      if (parsed.indent < baseIndent) break;
      if (parsed.indent >= baseIndent + 2 && items.length > 0 && depth < 2) {
        const child = parseListBlock(lines, i, parsed.indent, depth + 1);
        items[items.length - 1].children = child.block;
        i = child.nextIndex;
        continue;
      }
      if (parsed.ordered !== ordered && parsed.indent === baseIndent) break;
      items.push({
        text: parsed.text,
        ...(parsed.checked !== undefined ? { checked: parsed.checked } : {}),
      });
      i += 1;
      continue;
    }

    // Preserve a blank line separating numbered items in the same list.
    if (lines[i].trim() === "") {
      let next = i;
      while (next < lines.length && lines[next].trim() === "") next += 1;
      const ahead = next < lines.length ? matchListLine(lines[next]) : null;
      if (
        ahead &&
        ((ordered && ahead.ordered && ahead.indent === baseIndent) ||
          (ahead.indent >= baseIndent + 2 && items.length > 0 && depth < 2))
      ) {
        i = next;
        continue;
      }
    }
    break;
  }

  return {
    block: {
      type: "list",
      ordered,
      ...(ordered && start > 1 ? { start } : {}),
      items,
    },
    nextIndex: i,
  };
}

/**
 * Parse Markdown text into typed block AST nodes. Safe for partial streaming text.
 */
export function parseMarkdownBlocks(raw: string): MdBlock[] {
  const lines = normalizeMarkdown(raw).split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trimStart().startsWith("```")) {
      const lang = line.trimStart().slice(3).trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
        code.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trimStart().startsWith("```")) {
        i += 1;
      }
      blocks.push({ type: "code", lang, code: code.join("\n") });
      continue;
    }

    const sepIdx = findTableSeparatorIndex(lines, i);
    if (sepIdx !== -1) {
      const headers = splitTableRow(lines[i]);
      const rawAlign = splitTableRow(lines[sepIdx]).map(parseAlignment);
      const align: TableAlign[] = headers.map((_, idx) => rawAlign[idx] ?? "start");
      i = sepIdx + 1;

      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i];
        if (BARE_PIPES_RE.test(rowLine)) {
          i += 1;
          continue;
        }
        if (rowLine.trim() === "" || !rowLine.includes("|")) break;
        if (
          rowLine.trimStart().startsWith("```") ||
          HEADING_RE.test(rowLine) ||
          QUOTE_RE.test(rowLine) ||
          UL_RE.test(rowLine) ||
          OL_RE.test(rowLine)
        ) {
          break;
        }
        const cells = splitTableRow(rowLine);
        const normalized = cells.slice(0, headers.length);
        while (normalized.length < headers.length) normalized.push("");
        rows.push(normalized);
        i += 1;
      }

      blocks.push({ type: "table", headers, align, rows });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length as 1 | 2 | 3 | 4,
        text: heading[2],
      });
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const q = QUOTE_RE.exec(lines[i]);
        if (!q) break;
        quoteLines.push(q[1]);
        i += 1;
      }
      blocks.push({ type: "quote", lines: quoteLines });
      continue;
    }

    const listStart = matchListLine(line);
    if (listStart) {
      const parsed = parseListBlock(lines, i, listStart.indent, 0);
      blocks.push(parsed.block);
      i = parsed.nextIndex;
      continue;
    }

    if (line.trim() === "") {
      i += 1;
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "para", lines: paraLines });
    } else {
      i += 1;
    }
  }

  return blocks;
}

function pushText(out: MdInline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === "text") {
    last.value += text;
  } else {
    out.push({ type: "text", value: text });
  }
}

function findClosingDelimiter(text: string, from: number, delim: string, wordBoundary: boolean): number {
  let idx = from;
  while (idx <= text.length - delim.length) {
    if (text.startsWith(delim, idx) && text[idx - 1] !== "\\") {
      if (wordBoundary) {
        const before = idx > 0 ? text[idx - 1] : "";
        const after = idx + delim.length < text.length ? text[idx + delim.length] : "";
        if (!/\s/.test(before) && !WORD_CHAR_RE.test(after)) {
          return idx;
        }
      } else if (!/\s/.test(text[idx - 1] ?? "")) {
        return idx;
      }
    }
    idx += 1;
  }
  return -1;
}

/**
 * Parse inline formatting into safe tokens. Preserves snake_case identifiers (`kiro_specs`)
 * and rejects non-HTTP(S) link schemes.
 */
export function parseInline(text: string): MdInline[] {
  const out: MdInline[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // 1. Inline code span
    if (ch === "`" && (i === 0 || text[i - 1] !== "\\")) {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        out.push({ type: "code", value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // 2. HTTP/HTTPS Markdown links only (reject javascript:, data:, etc.)
    if (ch === "[") {
      const linkMatch = /^\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/.exec(text.slice(i));
      if (linkMatch) {
        out.push({ type: "link", label: linkMatch[1], href: linkMatch[2] });
        i += linkMatch[0].length;
        continue;
      }
    }

    // 3. Strong (**...** or __...__)
    if (text.startsWith("**", i) || text.startsWith("__", i)) {
      const delim = text.slice(i, i + 2);
      const isUnderscore = delim === "__";
      const prev = i > 0 ? text[i - 1] : "";
      const next = i + 2 < text.length ? text[i + 2] : "";
      const validOpen = next !== "" && !/\s/.test(next) && (!isUnderscore || !WORD_CHAR_RE.test(prev));
      if (validOpen) {
        const close = findClosingDelimiter(text, i + 2, delim, isUnderscore);
        if (close > i + 2) {
          out.push({ type: "strong", children: parseInline(text.slice(i + 2, close)) });
          i = close + 2;
          continue;
        }
      }
    }

    // 4. Strikethrough (~~...~~)
    if (text.startsWith("~~", i)) {
      const next = i + 2 < text.length ? text[i + 2] : "";
      if (next !== "" && !/\s/.test(next)) {
        const close = findClosingDelimiter(text, i + 2, "~~", false);
        if (close > i + 2) {
          out.push({ type: "del", children: parseInline(text.slice(i + 2, close)) });
          i = close + 2;
          continue;
        }
      }
    }

    // 5. Emphasis (*...* or word-boundary _..._)
    if ((ch === "*" || ch === "_") && (i === 0 || text[i - 1] !== "\\")) {
      const isUnderscore = ch === "_";
      const prev = i > 0 ? text[i - 1] : "";
      const next = i + 1 < text.length ? text[i + 1] : "";
      const validOpen =
        next !== "" && next !== ch && !/\s/.test(next) && (!isUnderscore || !WORD_CHAR_RE.test(prev));
      if (validOpen) {
        const close = findClosingDelimiter(text, i + 1, ch, isUnderscore);
        if (close > i + 1) {
          out.push({ type: "em", children: parseInline(text.slice(i + 1, close)) });
          i = close + 1;
          continue;
        }
      }
    }

    pushText(out, ch);
    i += 1;
  }

  return out;
}
