import { type CompletionIdentity, type CompletionResult } from "../completion/completion-protocol.js";
import { parseSentinelResult, type AssistantMessage } from "../completion/sentinel-parser.js";
import { newId } from "../util/hash.js";
import { type OpenCodeGateway } from "../opencode/types.js";
import { type PhasePacket } from "../project/materialize.js";
import { buildResumePrompt, buildStagePrompt, type PromptStage } from "./prompts.js";

export interface StageExecutionRequest { stage: PromptStage; phaseId: string; packet: PhasePacket; model: { providerId: string; modelId: string }; agent: string; stageExecutionId?: string; sessionId?: string }
export interface StageExecutionOutcome { stageExecutionId: string; sessionId: string; attemptId: string; result: CompletionResult | null; incomplete: boolean }

/** Executes one prompt attempt. A null result is an explicit incomplete state, never success. */
export async function executeStageAttempt(gateway: OpenCodeGateway, request: StageExecutionRequest): Promise<StageExecutionOutcome> {
  const stageExecutionId = request.stageExecutionId ?? newId();
  const attemptId = newId();
  const session = request.sessionId === undefined ? await gateway.createSession(`OPH ${request.phaseId} ${request.stage}`) : { id: request.sessionId, title: "existing" };
  const prompt = request.sessionId === undefined
    ? buildStagePrompt({ stage: request.stage, phaseId: request.phaseId, stageExecutionId, attemptId, packet: request.packet })
    : `${buildResumePrompt(request.stage)}\n\nCurrent attempt ID: ${attemptId}\nReturn an exact OPH sentinel result for this new attempt ID.`;
  await gateway.prompt({ sessionId: session.id, model: request.model, agent: request.agent, text: prompt });
  const expected: CompletionIdentity = { stageExecutionId, attemptId, stage: request.stage, phaseId: request.phaseId };
  const messages = await gateway.getSessionMessages(session.id);
  try {
    const assistantMessages = messages.map((message) => toAssistantMessage(message.raw)).filter((message): message is AssistantMessage => message !== null);
    const result = parseSentinelResult(assistantMessages, attemptId, expected);
    return { stageExecutionId, sessionId: session.id, attemptId, result, incomplete: false };
  } catch {
    return { stageExecutionId, sessionId: session.id, attemptId, result: null, incomplete: true };
  }
}

function toAssistantMessage(raw: unknown): AssistantMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as { info?: { role?: unknown }; parts?: unknown };
  if (record.info?.role !== "assistant" || !Array.isArray(record.parts)) return null;
  const parts = record.parts.flatMap((part): Array<{ type: "text"; text: string }> => {
    if (typeof part !== "object" || part === null) return [];
    const value = part as { type?: unknown; text?: unknown };
    return value.type === "text" && typeof value.text === "string" ? [{ type: "text", text: value.text }] : [];
  });
  return { role: "assistant", parts };
}
