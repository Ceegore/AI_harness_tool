import { describe, expect, it } from "vitest";
import { executeStageAttempt } from "../../src/stages/executor.js";
import { type OpenCodeGateway, type SessionMessage, type SessionRef } from "../../src/opencode/types.js";
import { type PhasePacket } from "../../src/project/materialize.js";

type PromptInput = Parameters<OpenCodeGateway["prompt"]>[0];
type ResponseFactory = (input: PromptInput) => string;

class FakeGateway implements OpenCodeGateway {
  public readonly createdTitles: string[] = [];
  public readonly prompts: PromptInput[] = [];
  public readonly messageRequests: string[] = [];
  public constructor(private readonly response: ResponseFactory) {}

  public async health(): Promise<boolean> { return true; }
  public async projectPath(): Promise<string> { return "/project"; }
  public async listProviders(): Promise<unknown> { return []; }
  public async createSession(title: string): Promise<SessionRef> {
    this.createdTitles.push(title);
    return { id: "new-session", title };
  }
  public async getSession(id: string): Promise<SessionRef | null> {
    return { id, title: "existing" };
  }
  public async getSessionMessages(id: string): Promise<SessionMessage[]> {
    this.messageRequests.push(id);
    const prompt = this.prompts[this.prompts.length - 1];
    return [{ raw: { info: { role: "assistant" }, parts: [{ type: "text", text: this.response(prompt!) }] } }];
  }
  public async getSessionRuntimeStatus(): Promise<"idle"> { return "idle"; }
  public async prompt(input: PromptInput): Promise<void> { this.prompts.push(input); }
  public async abort(): Promise<void> {}
  public async close(): Promise<void> {}
}

const packet: PhasePacket = {
  phase: { id: "phase-1", title: "First phase", order: 1, dependsOn: [] },
  approximateTokens: 1,
  excerpts: [],
  supportMaterials: [],
  verificationProfiles: ["unit"],
  hash: "packet-hash"
};

function request(sessionId?: string) {
  return {
    stage: "IMPLEMENT" as const,
    phaseId: "phase-1",
    packet,
    model: { providerId: "provider", modelId: "model" },
    agent: "build",
    stageExecutionId: "execution-1",
    ...(sessionId === undefined ? {} : { sessionId })
  };
}

function idsFromPrompt(text: string): { execution: string; attempt: string } {
  return {
    execution: text.match(/Stage execution: ([^\n]+)/)?.[1] ?? "execution-1",
    attempt: text.match(/Attempt: ([^\n]+)/)?.[1] ?? text.match(/Current attempt ID: ([^\n]+)/)?.[1] ?? ""
  };
}

function validResult(input: PromptInput): string {
  const ids = idsFromPrompt(input.text);
  const result = {
    schemaVersion: 1,
    stageExecutionId: ids.execution,
    attemptId: ids.attempt,
    phaseId: "phase-1",
    stage: "IMPLEMENT",
    verdict: "DONE",
    summary: "complete",
    completedScope: ["scope"],
    remainingScope: [],
    knownBlockers: [],
    blockerClass: "none",
    testsClaimed: []
  };
  return `work\n<OPH_RESULT nonce="${ids.attempt}">${JSON.stringify(result)}</OPH_RESULT>`;
}

describe("stage executor", () => {
  it("creates a session and accepts an exact sentinel result", async () => {
    const gateway = new FakeGateway(validResult);
    const outcome = await executeStageAttempt(gateway, request());

    expect(gateway.createdTitles).toEqual(["OPH phase-1 IMPLEMENT"]);
    expect(gateway.prompts[0]?.sessionId).toBe("new-session");
    expect(outcome).toMatchObject({ sessionId: "new-session", stageExecutionId: "execution-1", incomplete: false });
    expect(outcome.result).toMatchObject({ verdict: "DONE", attemptId: outcome.attemptId });
  });

  it("persists the attempt identity before sending the prompt", async () => {
    const gateway = new FakeGateway(validResult);
    const observed: string[] = [];
    const outcome = await executeStageAttempt(gateway, { ...request(), onAttemptStarted: async (identity) => { observed.push(`${identity.sessionId}:${identity.stageExecutionId}:${identity.attemptId}`); expect(gateway.prompts).toHaveLength(0); } });
    expect(observed).toEqual([`new-session:execution-1:${outcome.attemptId}`]);
  });

  it("resumes an existing session without creating a new one", async () => {
    const gateway = new FakeGateway(validResult);
    const outcome = await executeStageAttempt(gateway, request("existing-session"));

    expect(gateway.createdTitles).toHaveLength(0);
    expect(gateway.prompts[0]?.sessionId).toBe("existing-session");
    expect(gateway.prompts[0]?.text).toContain("Resume the exact same stage in this session");
    expect(gateway.messageRequests).toEqual(["existing-session"]);
    expect(outcome.incomplete).toBe(false);
  });

  it.each([
    ["missing sentinel", () => "assistant text without a result"],
    ["invalid sentinel", (input: PromptInput) => `${validResult(input)} trailing text`]
  ])("marks %s output incomplete", async (_label, response) => {
    const gateway = new FakeGateway(response);
    const outcome = await executeStageAttempt(gateway, request());

    expect(outcome).toMatchObject({ result: null, incomplete: true, sessionId: "new-session" });
  });
});
