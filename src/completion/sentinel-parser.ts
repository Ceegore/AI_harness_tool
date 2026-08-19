import { parseCompletionResult, type CompletionIdentity, type CompletionResult } from "./completion-protocol.js";

export type AssistantTextPart = { role: "assistant"; type?: "text"; text: string };
export type AssistantMessage = { role: string; parts: Array<{ type: "text"; text: string } | { type: string; text?: string }> };
const OPEN = "<OPH_RESULT nonce=\"";
const CLOSE = "</OPH_RESULT>";

function assistantText(input: string | AssistantTextPart[] | AssistantMessage[]): string {
  if (typeof input === "string") return input;
  return input.filter((part) => part.role === "assistant").flatMap((part) => "parts" in part ? part.parts.filter((item) => item.type === "text").map((item) => item.text) : [part.text]).join("");
}

/** Accepts only one nonce-bound result block at the end of assistant text. */
export function parseSentinelResult(input: string | AssistantTextPart[] | AssistantMessage[], nonce: string, expected: CompletionIdentity): CompletionResult {
  if (nonce.length === 0 || nonce.includes('"') || nonce.includes("\n")) throw new Error("Invalid result nonce");
  const text = assistantText(input);
  const openCount = text.split(OPEN).length - 1;
  const closeCount = text.split(CLOSE).length - 1;
  if (openCount !== 1 || closeCount !== 1) throw new Error("Sentinel result must contain exactly one result block");
  const match = text.match(new RegExp(`<OPH_RESULT nonce="([^"]*)">([\\s\\S]*)</OPH_RESULT>\\s*$`));
  if (!match || match[1] !== nonce) throw new Error("Sentinel nonce mismatch or result is not trailing");
  let payload: unknown;
  try { payload = JSON.parse(match[2]!.trim()) as unknown; } catch { throw new Error("Sentinel result contains invalid JSON"); }
  return parseCompletionResult(payload, expected);
}

export const parseSentinelCompletion = parseSentinelResult;
