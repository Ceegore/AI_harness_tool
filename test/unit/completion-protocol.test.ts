import { describe, expect, it } from "vitest";
import { parseCompletionResult } from "../../src/completion/completion-protocol.js";
import { ImplementResultSchema } from "../../src/completion/implement.js";
import { parseSentinelResult } from "../../src/completion/sentinel-parser.js";

const identity = { stageExecutionId: "exec-1", attemptId: "attempt-1", stage: "IMPLEMENT" as const, phaseId: "phase-1" };
const done = { schemaVersion: 1, stageExecutionId: "exec-1", attemptId: "attempt-1", phaseId: "phase-1", stage: "IMPLEMENT", verdict: "DONE", summary: "complete", completedScope: ["scope"], remainingScope: [], knownBlockers: [], blockerClass: "none", testsClaimed: [] };

describe("completion protocol", () => {
  it("enforces implementation DONE invariants", () => {
    expect(ImplementResultSchema.safeParse({ ...done, remainingScope: ["unfinished"] }).success).toBe(false);
    expect(parseCompletionResult(done, identity)).toMatchObject({ verdict: "DONE" });
  });

  it("rejects stale result identity", () => {
    expect(() => parseCompletionResult({ ...done, attemptId: "old" }, identity)).toThrow(/attemptId/);
  });

  it("accepts one exact nonce-bound trailing sentinel", () => {
    const text = `Progress text\n<OPH_RESULT nonce="attempt-1">${JSON.stringify(done)}</OPH_RESULT>  \n`;
    expect(parseSentinelResult(text, "attempt-1", identity)).toMatchObject({ stage: "IMPLEMENT" });
  });

  it("rejects old nonce, duplicate blocks, and non-trailing blocks", () => {
    const block = `<OPH_RESULT nonce="attempt-1">${JSON.stringify(done)}</OPH_RESULT>`;
    expect(() => parseSentinelResult(block, "old", identity)).toThrow();
    expect(() => parseSentinelResult(`${block}${block}`, "attempt-1", identity)).toThrow();
    expect(() => parseSentinelResult(`${block}\nextra`, "attempt-1", identity)).toThrow();
  });

  it("only consumes assistant text parts", () => {
    const parts = [{ role: "tool", type: "text", text: `<OPH_RESULT nonce="attempt-1">${JSON.stringify(done)}</OPH_RESULT>` }, { role: "assistant", parts: [{ type: "text" as const, text: "<OPH_RESULT nonce=\"attempt-1\">" + JSON.stringify(done) + "</OPH_RESULT>" }] }];
    expect(parseSentinelResult(parts, "attempt-1", identity)).toMatchObject({ stage: "IMPLEMENT" });
  });
});
