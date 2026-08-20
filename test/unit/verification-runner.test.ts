import { describe, expect, it } from "vitest";
import { runVerification } from "../../src/verification/runner.js";
import { type HarnessConfig } from "../../src/config/schema.js";

function config(commands: unknown[]): HarnessConfig {
  return { timeouts: { verificationCommandMinutes: 1 }, verification: { profiles: { default: commands } } } as unknown as HarnessConfig;
}

describe("verification runner", () => {
  it("captures stdout and classifies successful and failed commands", async () => {
    const results = await runVerification(process.cwd(), config([
      { id: "pass", name: "pass", command: "node -e \"console.log('ok')\"", required: true },
      { id: "fail", name: "fail", command: "node -e \"console.error('bad'); process.exit(3)\"", required: true }
    ]), ["default"]);
    expect(results[0]).toMatchObject({ status: "PASS", outcome: "PASS", exitCode: 0, output: "ok", timedOut: false });
    expect(results[1]).toMatchObject({ status: "FAIL", outcome: "FAIL", exitCode: 3, output: "bad", timedOut: false });
  });

  it("captures output and marks timed-out commands", async () => {
    const [result] = await runVerification(process.cwd(), config([
      { id: "slow", name: "slow", command: "node -e \"console.log('before'); setTimeout(() => {}, 1000)\"", required: true, timeoutMinutes: 0.001 }
    ]), ["default"]);
    expect(result).toMatchObject({ status: "FAIL", outcome: "FAIL", timedOut: true });
    expect(typeof result?.output).toBe("string");
  }, 10_000);

  it("defers unavailable executables and deduplicates command IDs", async () => {
    const results = await runVerification(process.cwd(), config([
      { id: "missing", name: "missing", command: "node -e \"\"", required: false, availability: { type: "executable", executable: "oph-definitely-missing" } },
      { id: "missing", name: "duplicate", command: "node -e \"\"", required: false }
    ]), ["default"]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: "DEFERRED", outcome: "FAIL", exitCode: null });
  });

  it("defers only configured unavailable availability-command exits", async () => {
    const results = await runVerification(process.cwd(), config([
      { id: "unavailable", name: "unavailable", command: "node -e \"\"", required: true, availability: { type: "command", command: "node -e \"process.exit(42)\"", unavailableExitCodes: [42] } },
      { id: "broken", name: "broken", command: "node -e \"\"", required: true, availability: { type: "command", command: "node -e \"process.exit(7)\"", unavailableExitCodes: [42] } }
    ]), ["default"]);
    expect(results[0]).toMatchObject({ status: "DEFERRED", deferredReason: "UNAVAILABLE" });
    expect(results[1]).toMatchObject({ status: "FAIL" });
    expect(results[1]).not.toHaveProperty("deferredReason");
  });
});
