import { describe, expect, it } from "vitest";
import { DEFAULT_RECOVERY_STATE, RecoveryController, type PersistedStageIdentity, type RecoveryExecutor, type RecoveryGateway } from "../../src/recovery/controller.js";
import type { SessionMessage, SessionRef, SessionRuntimeStatus } from "../../src/opencode/types.js";

const identity: PersistedStageIdentity = { phaseId: "p1", stage: "IMPLEMENT", stageExecutionId: "exec-1", attemptId: "attempt-1", sessionId: "session-1" };

class FakeGateway implements RecoveryGateway {
  public session: SessionRef | null = { id: identity.sessionId, title: "stage" };
  public status: SessionRuntimeStatus = "idle";
  public messages: SessionMessage[] = [];
  public async getSession(): Promise<SessionRef | null> { return this.session; }
  public async getSessionMessages(): Promise<SessionMessage[]> { return this.messages; }
  public async getSessionRuntimeStatus(): Promise<SessionRuntimeStatus> { return this.status; }
}

class FakeExecutor implements RecoveryExecutor {
  public continuations: string[] = [];
  public recoveries: string[] = [];
  public result: Parameters<RecoveryExecutor["continueSameSession"]>[1] extends never ? never : { outcome: "completed" | "incomplete" | "blocked"; progressToken?: string; sessionId?: string } = { outcome: "incomplete" };
  public async continueSameSession(_identity: PersistedStageIdentity, operationKey: string) { this.continuations.push(operationKey); return this.result; }
  public async recover(_identity: PersistedStageIdentity, operationKey: string) { this.recoveries.push(operationKey); return this.result; }
}

describe("RecoveryController", () => {
  it("waits while the existing session is busy and does not prompt", async () => {
    const gateway = new FakeGateway(); gateway.status = "busy";
    const executor = new FakeExecutor();
    const result = await new RecoveryController(gateway, executor).reconcile(identity);
    expect(result.kind).toBe("waiting"); expect(executor.continuations).toHaveLength(0);
  });

  it("detects a durable completion before attempting continuation", async () => {
    const gateway = new FakeGateway(); gateway.messages = [{ raw: { role: "assistant", text: `OPH_RESULT ${identity.stageExecutionId} ${identity.attemptId}` } }];
    const executor = new FakeExecutor();
    const result = await new RecoveryController(gateway, executor).reconcile(identity);
    expect(result.kind).toBe("completed"); expect(executor.continuations).toHaveLength(0);
  });

  it("prefers same-session continuation and supplies an idempotency key", async () => {
    const gateway = new FakeGateway(); const executor = new FakeExecutor();
    const result = await new RecoveryController(gateway, executor).reconcile(identity);
    expect(result.kind).toBe("continued"); expect(executor.continuations).toEqual(["continue:exec-1:attempt-1:1"]);
  });

  it("recovers a lost session, then blocks at the recovery bound", async () => {
    const gateway = new FakeGateway(); gateway.session = null;
    const executor = new FakeExecutor(); const controller = new RecoveryController(gateway, executor, { limits: { maxRecoveries: 1 } });
    const first = await controller.reconcile(identity);
    expect(first.kind).toBe("recovered"); expect(executor.recoveries).toEqual(["recover:exec-1:attempt-1:1"]);
    const second = await controller.reconcile(identity, first.state);
    expect(second.kind).toBe("blocked"); expect(executor.recoveries).toHaveLength(1);
  });

  it("blocks repeated incomplete executions with no progress", async () => {
    const gateway = new FakeGateway(); const executor = new FakeExecutor();
    const controller = new RecoveryController(gateway, executor, { limits: { maxNoProgress: 2 } });
    const first = await controller.reconcile(identity, DEFAULT_RECOVERY_STATE);
    expect(first.kind).toBe("continued");
    const second = await controller.reconcile(identity, first.state);
    expect(second.kind).toBe("blocked"); expect(executor.continuations).toHaveLength(2);
  });
});
