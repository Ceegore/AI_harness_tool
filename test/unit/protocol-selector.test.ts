import { describe, expect, it } from "vitest";
import { selectCompletionTransport } from "../../src/completion/protocol-selector.js";

describe("completion transport selection", () => {
  it("uses structured output only when the pinned adapter verifies it", () => {
    expect(selectCompletionTransport({ mode: "auto", allowSentinelFallback: true }, { structuredOutput: true })).toBe("structured");
    expect(selectCompletionTransport({ mode: "auto", allowSentinelFallback: true }, { structuredOutput: false })).toBe("sentinel");
  });

  it("fails closed when structured mode is explicitly required", () => {
    expect(() => selectCompletionTransport({ mode: "structured", allowSentinelFallback: true }, { structuredOutput: false })).toThrow(/unavailable/i);
  });
});
