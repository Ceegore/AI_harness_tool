import { readFile } from "node:fs/promises";
import { isAlias, isMap, isNode, isScalar, isSeq, parseDocument } from "yaml";
import { HarnessError } from "../errors.js";

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_NODES = 100_000;

export async function readSafeYaml(path: string): Promise<unknown> {
  const bytes = await readFile(path);
  if (bytes.byteLength > MAX_BYTES) throw unsafe("YAML exceeds the 16 MiB limit.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw unsafe("YAML must not contain NUL bytes.");
  const document = parseDocument(text, {
    schema: "core",
    uniqueKeys: true,
    prettyErrors: false,
    strict: true
  });
  if (document.errors.length > 0) throw unsafe(document.errors.map(String).join("; "));
  if (document.contents === null) throw unsafe("YAML document must not be empty.");
  validateAst(document.contents, 0, { count: 0 });
  return document.toJS({ maxAliasCount: 0 });
}

function validateAst(node: unknown, depth: number, counter: { count: number }): void {
  if (!isNode(node)) return;
  counter.count += 1;
  if (counter.count > MAX_NODES || depth > MAX_DEPTH) throw unsafe("YAML exceeds structural resource limits.");
  if (isAlias(node) || node.anchor !== undefined || node.tag !== undefined) throw unsafe("YAML aliases, anchors, and tags are not allowed.");
  if (isScalar(node)) return;
  if (isSeq(node)) {
    for (const item of node.items) validateAst(item, depth + 1, counter);
    return;
  }
  if (isMap(node)) {
    for (const pair of node.items) {
      if (isScalar(pair.key) && pair.key.value === "<<") throw unsafe("YAML merge keys are not allowed.");
      validateAst(pair.key, depth + 1, counter);
      validateAst(pair.value, depth + 1, counter);
    }
  }
}

function unsafe(message: string): HarnessError {
  return new HarnessError("PROJECT_MAP_UNSAFE_YAML", "fatal", message);
}
