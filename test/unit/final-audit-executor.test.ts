import { describe, expect, it } from "vitest";
import { executeFinalAuditAttempt } from "../../src/stages/executor.js";
import { type OpenCodeGateway, type SessionMessage } from "../../src/opencode/types.js";

class Gateway implements OpenCodeGateway {
  public prompts = 0;
  public constructor(private readonly status: "idle" | "busy", private readonly existing?: string) {}
  public async health(): Promise<boolean> { return true; }
  public async projectPath(): Promise<string> { return "/project"; }
  public async listProviders(): Promise<unknown> { return []; }
  public async effectiveState(): Promise<never> { throw new Error("unused"); }
  public async completionCapabilities(): Promise<{ structuredOutput: boolean }> { return { structuredOutput: false }; }
  public async createSession() { return { id: "new", title: "new" }; }
  public async getSession(id: string) { return { id, title: "existing" }; }
  public async getSessionMessages(): Promise<SessionMessage[]> { return this.existing === undefined ? [] : [{ raw: { info: { role: "assistant" }, parts: [{ type: "text", text: this.existing }] } }]; }
  public async getSessionRuntimeStatus() { return this.status; }
  public async prompt(): Promise<void> { this.prompts += 1; }
  public async abort(): Promise<void> {}
  public async close(): Promise<void> {}
}

function result(attemptId: string): string {
  return `<OPH_RESULT nonce="${attemptId}">${JSON.stringify({ schemaVersion: 1, stageExecutionId: "exec", attemptId, phaseId: "phase", stage: "FINAL_AUDIT", auditKind: "PHASE_REGRESSION", verdict: "PASS", findings: [], unverifiedRequiredItems: [], summary: "pass" })}</OPH_RESULT>`;
}

function request(gateway: OpenCodeGateway, attemptId = "attempt") {
  return executeFinalAuditAttempt(gateway, { auditKind: "PHASE_REGRESSION", phaseId: "phase", model: { providerId: "provider", modelId: "model" }, agent: "audit", stageExecutionId: "exec", attemptId, sessionId: "existing", prompt: () => "continue" });
}

describe("final-audit executor recovery", () => {
  it("reconciles an existing exact completion without prompting", async () => {
    const gateway = new Gateway("idle", result("attempt"));
    const outcome = await request(gateway);
    expect(outcome).toMatchObject({ incomplete: false, result: { verdict: "PASS" } });
    expect(gateway.prompts).toBe(0);
  });

  it("does not prompt a busy resumed session", async () => {
    const gateway = new Gateway("busy");
    const outcome = await request(gateway);
    expect(outcome).toMatchObject({ incomplete: true, waiting: true });
    expect(gateway.prompts).toBe(0);
  });
});
