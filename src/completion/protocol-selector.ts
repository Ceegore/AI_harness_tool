import { HarnessError } from "../errors.js";

export type CompletionTransport = "structured" | "sentinel";
export interface CompletionProtocolConfig { mode: "auto" | "structured" | "sentinel"; allowSentinelFallback: boolean }
export interface CompletionProtocolCapabilities { structuredOutput: boolean }

/** Chooses a transport from verified adapter capability rather than provider assumptions. */
export function selectCompletionTransport(config: CompletionProtocolConfig, capabilities: CompletionProtocolCapabilities): CompletionTransport {
  if (config.mode === "sentinel") return "sentinel";
  if (config.mode === "structured" && capabilities.structuredOutput) return "structured";
  if (config.mode === "auto" && capabilities.structuredOutput) return "structured";
  if (config.mode !== "structured" && config.allowSentinelFallback) return "sentinel";
  throw new HarnessError("BLOCKED", "fatal", "Structured completion output is unavailable and sentinel fallback is disabled.");
}
