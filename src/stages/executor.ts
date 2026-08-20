import { type CompletionIdentity, type CompletionResult } from "../completion/completion-protocol.js";
import { type FinalAuditResult } from "../completion/final-audit.js";
import { parseSentinelResult, type AssistantMessage } from "../completion/sentinel-parser.js";
import { newId } from "../util/hash.js";
import { type OpenCodeGateway } from "../opencode/types.js";
import { type PhasePacket } from "../project/materialize.js";
import { buildResumePrompt, buildStagePrompt, type PromptStage } from "./prompts.js";

export interface StageExecutionRequest { stage: PromptStage; phaseId: string; packet: PhasePacket; model: { providerId: string; modelId: string }; agent: string; stageExecutionId?: string; sessionId?: string; onAttemptStarted?: (identity: { stageExecutionId: string; attemptId: string; sessionId: string }) => Promise<void> }
export interface StageExecutionOutcome { stageExecutionId: string; sessionId: string; attemptId: string; result: CompletionResult | null; incomplete: boolean }
export interface FinalAuditExecutionRequest { auditKind: "PHASE_REGRESSION" | "CROSS_PHASE"; phaseId: string | null; prompt: (identity: { stageExecutionId: string; attemptId: string }) => string; model: { providerId: string; modelId: string }; agent: string; stageExecutionId?: string; attemptId?: string; sessionId?: string; onAttemptStarted?: (identity: { stageExecutionId: string; attemptId: string; sessionId: string }) => Promise<void> }
export interface FinalAuditExecutionOutcome { stageExecutionId: string; sessionId: string; attemptId: string; result: FinalAuditResult | null; incomplete: boolean; waiting?: boolean }

/** Executes one prompt attempt. A null result is an explicit incomplete state, never success. */
export async function executeStageAttempt(gateway: OpenCodeGateway, request: StageExecutionRequest): Promise<StageExecutionOutcome> {
  const stageExecutionId = request.stageExecutionId ?? newId();
  const attemptId = newId();
  const session = request.sessionId === undefined ? await gateway.createSession(`OPH ${request.phaseId} ${request.stage}`) : { id: request.sessionId, title: "existing" };
  const prompt = request.sessionId === undefined
    ? buildStagePrompt({ stage: request.stage, phaseId: request.phaseId, stageExecutionId, attemptId, packet: request.packet })
    : `${buildResumePrompt(request.stage)}\n\nCurrent attempt ID: ${attemptId}\nReturn an exact OPH sentinel result for this new attempt ID.`;
  await request.onAttemptStarted?.({ stageExecutionId, attemptId, sessionId: session.id });
  await gateway.prompt({ sessionId: session.id, model: request.model, agent: request.agent, text: prompt });
  const expected: CompletionIdentity = { stageExecutionId, attemptId, stage: request.stage, phaseId: request.phaseId };
  const messages = await gateway.getSessionMessages(session.id);
  try {
    const assistantMessages = assistantMessagesFromGateway(messages);
    const result = parseSentinelResult(assistantMessages, attemptId, expected);
    return { stageExecutionId, sessionId: session.id, attemptId, result, incomplete: false };
  } catch {
    return { stageExecutionId, sessionId: session.id, attemptId, result: null, incomplete: true };
  }
}

export async function executeFinalAuditAttempt(gateway: OpenCodeGateway, request: FinalAuditExecutionRequest): Promise<FinalAuditExecutionOutcome> {
  const stageExecutionId = request.stageExecutionId ?? newId();
  const attemptId = request.attemptId ?? newId();
  const session = request.sessionId === undefined ? await gateway.createSession(`OPH FINAL AUDIT ${request.auditKind}`) : { id: request.sessionId, title: "existing" };
  const expected: CompletionIdentity = { stageExecutionId, attemptId, stage: "FINAL_AUDIT", phaseId: request.phaseId, auditKind: request.auditKind };
  if (request.sessionId !== undefined) {
    const messages = assistantMessagesFromGateway(await gateway.getSessionMessages(session.id));
    for (const message of [...messages].reverse()) {
      try {
        const result = parseSentinelResult([message], attemptId, expected);
        return result.stage === "FINAL_AUDIT" ? { stageExecutionId, sessionId: session.id, attemptId, result, incomplete: false } : { stageExecutionId, sessionId: session.id, attemptId, result: null, incomplete: true };
      } catch { /* The older message is not this exact final-audit attempt. */ }
    }
    const status = await gateway.getSessionRuntimeStatus(session.id);
    if (status === "busy" || status === "retry") return { stageExecutionId, sessionId: session.id, attemptId, result: null, incomplete: true, waiting: true };
  }
  await request.onAttemptStarted?.({ stageExecutionId, attemptId, sessionId: session.id });
  await gateway.prompt({ sessionId: session.id, model: request.model, agent: request.agent, text: request.prompt({ stageExecutionId, attemptId }) });
  try {
    const result = parseSentinelResult(assistantMessagesFromGateway(await gateway.getSessionMessages(session.id)), attemptId, expected);
    return result.stage === "FINAL_AUDIT" ? { stageExecutionId, sessionId: session.id, attemptId, result, incomplete: false } : { stageExecutionId, sessionId: session.id, attemptId, result: null, incomplete: true };
  } catch { return { stageExecutionId, sessionId: session.id, attemptId, result: null, incomplete: true }; }
}

export function assistantMessagesFromGateway(messages: ReadonlyArray<{ raw: unknown }>): AssistantMessage[] {
  return messages.map((message) => toAssistantMessage(message.raw)).filter((message): message is AssistantMessage => message !== null);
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
