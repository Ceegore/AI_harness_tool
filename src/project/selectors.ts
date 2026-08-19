import { readFile } from "node:fs/promises";
import { unified } from "unified";
import remarkParse from "remark-parse";
import { HarnessError } from "../errors.js";
import { type Selector } from "./schema.js";

interface Position { start: { offset?: number }; end: { offset?: number } }
interface HeadingNode { type: "heading"; depth: number; children: Array<{ type: string; value?: string }>; position?: Position }
interface RootNode { children: Array<{ type: string; position?: Position; depth?: number; children?: HeadingNode["children"] }> }

export interface ExtractedSource { content: string; selectorDescription: string }

export async function extractSource(sourcePath: string, sourceType: "markdown" | "file" | "directory", selector: Selector): Promise<ExtractedSource> {
  if (sourceType === "directory") throw invalid("Directories cannot be selected as source text.");
  const text = await readText(sourcePath);
  if (selector.type === "whole_file") return { content: text, selectorDescription: "whole_file" };
  if (selector.type === "anchor_range") return extractAnchorRange(text, selector);
  if (sourceType !== "markdown") throw invalid("Heading selectors require a Markdown source.");
  return extractHeading(text, selector.headingPath);
}

async function readText(sourcePath: string): Promise<string> {
  const bytes = await readFile(sourcePath);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw invalid("Text sources must not contain NUL bytes.");
  return text;
}

function extractHeading(text: string, headingPath: string[]): ExtractedSource {
  const tree = unified().use(remarkParse).parse(text) as unknown as RootNode;
  const stack: Array<{ node: HeadingNode; path: string[] }> = [];
  const matches: Array<{ node: HeadingNode; path: string[] }> = [];
  for (const raw of tree.children) {
    if (raw.type !== "heading" || typeof raw.depth !== "number" || !raw.children) continue;
    const node = raw as HeadingNode;
    while (stack.length > 0 && stack.at(-1)!.node.depth >= node.depth) stack.pop();
    const currentPath = [...(stack.at(-1)?.path ?? []), headingText(node)];
    if (samePath(currentPath, headingPath)) matches.push({ node, path: currentPath });
    stack.push({ node, path: currentPath });
  }
  if (matches.length !== 1) throw invalid(matches.length === 0 ? `Heading path was not found: ${headingPath.join(" > ")}` : `Heading path is ambiguous: ${headingPath.join(" > ")}`);
  const target = matches[0]!.node;
  const start = offset(target.position?.start);
  const headings = tree.children.filter((node): node is HeadingNode => node.type === "heading" && typeof node.depth === "number");
  const following = headings.find((node) => offset(node.position?.start) > start && node.depth <= target.depth);
  const end = following === undefined ? text.length : offset(following.position?.start);
  return { content: text.slice(start, end), selectorDescription: `heading > ${headingPath.join(" > ")}` };
}

function extractAnchorRange(text: string, selector: Extract<Selector, { type: "anchor_range" }>): ExtractedSource {
  const starts = findAll(text, selector.start);
  const ends = findAll(text, selector.end);
  if (starts.length !== 1 || ends.length !== 1 || starts[0]! >= ends[0]!) throw invalid("Anchor range boundaries must each occur exactly once and be ordered.");
  const start = selector.includeStart ? starts[0]! : starts[0]! + selector.start.length;
  const end = selector.includeEnd ? ends[0]! + selector.end.length : ends[0]!;
  return { content: text.slice(start, end), selectorDescription: "anchor_range" };
}

function findAll(text: string, needle: string): number[] {
  const positions: number[] = [];
  let index = text.indexOf(needle);
  while (index !== -1) { positions.push(index); index = text.indexOf(needle, index + needle.length); }
  return positions;
}

function headingText(node: HeadingNode): string {
  return node.children.map((child) => child.value ?? "").join("").replace(/\s+/g, " ").trim();
}

function samePath(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function offset(position: Position["start"] | undefined): number {
  if (position?.offset === undefined) throw invalid("Markdown parser did not provide source positions.");
  return position.offset;
}

function invalid(message: string): HarnessError {
  return new HarnessError("SOURCE_SELECTOR_INVALID", "fatal", message);
}
