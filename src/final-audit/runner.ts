import { type HarnessConfig } from "../config/schema.js";
import { type FinalAuditResult } from "../completion/final-audit.js";
import { executeFinalAuditAttempt } from "../stages/executor.js";
import { buildCrossPhaseAuditPrompt, buildFinalRegressionAuditPrompt, type FinalAuditPhaseSummary } from "../stages/final-audit-prompts.js";
import { type OpenCodeGateway } from "../opencode/types.js";
import { materializeLockedAuditExcerpts, materializeCrossPhaseAuditPacket } from "../project/cross-phase.js";
import { type PhasePacket } from "../project/materialize.js";
import { type ProjectMap } from "../project/schema.js";
import { beginCrossPhaseAudit, beginRegressionAudit, createFinalAuditProgress, recordCrossPhaseAudit, recordRegressionAudit, type FinalAuditProgress } from "./progress.js";

export interface FinalAuditRunnerInput {
  readonly projectRoot: string;
  readonly config: HarnessConfig;
  readonly projectMap: ProjectMap;
  readonly gateway: OpenCodeGateway;
  readonly phasePackets: readonly PhasePacket[];
  readonly finalVerificationResults: readonly string[];
  readonly initialProgress?: FinalAuditProgress;
  readonly resumeAttempt?: { stageExecutionId: string; attemptId: string; sessionId: string; auditKind: "PHASE_REGRESSION" | "CROSS_PHASE"; phaseId: string | null };
  readonly onAttemptStarted?: (identity: { stageExecutionId: string; attemptId: string; sessionId: string }) => Promise<void>;
  readonly onProgress: (progress: FinalAuditProgress, result?: FinalAuditResult) => Promise<void>;
}

/** Executes every final audit in locked order; any incomplete or blocking outcome stops the run. */
export async function runFinalAudit(input: FinalAuditRunnerInput): Promise<FinalAuditProgress> {
  const blockingSeverities = input.config.workflow.blockingSeverities ?? ["critical", "high", "medium"];
  const expectedIds = input.phasePackets.map((packet) => packet.phase.id);
  let progress = input.initialProgress ?? createFinalAuditProgress(expectedIds);
  assertPhaseOrder(progress, expectedIds);
  while (progress.status === "REGRESSION_SWEEP") {
    const phaseId = progress.currentPhaseId;
    if (phaseId === null) throw new Error("Final-audit regression sweep is missing its active phase.");
    const packet = input.phasePackets.find((item) => item.phase.id === phaseId);
    if (packet === undefined) throw new Error(`Final-audit phase packet is missing: ${phaseId}`);
    progress = beginRegressionAudit(progress, phaseId);
    await input.onProgress(progress);
    const outcome = await executeFinalAuditAttempt(input.gateway, {
      auditKind: "PHASE_REGRESSION", phaseId, model: input.config.models.finalAudit, agent: "audit",
      ...(matchesResumeAttempt(input.resumeAttempt, "PHASE_REGRESSION", phaseId) ? { stageExecutionId: input.resumeAttempt.stageExecutionId, attemptId: input.resumeAttempt.attemptId, sessionId: input.resumeAttempt.sessionId } : {}),
      ...(input.onAttemptStarted === undefined ? {} : { onAttemptStarted: input.onAttemptStarted }),
      prompt: (identity) => buildFinalRegressionAuditPrompt({ ...identity, packet, finalVerificationResults: input.finalVerificationResults })
    });
    if (outcome.waiting) return progress;
    if (outcome.incomplete || outcome.result === null) throw new Error(`Final regression audit for ${phaseId} returned no valid completion result.`);
    progress = recordRegressionAudit(progress, phaseId, outcome.result, blockingSeverities);
    await input.onProgress(progress, outcome.result);
  }
  if (progress.status !== "CROSS_PHASE") return progress;
  progress = beginCrossPhaseAudit(progress);
  await input.onProgress(progress);
  const [globalContext, crossPacket] = await Promise.all([
    materializeLockedAuditExcerpts(input.projectRoot, input.config, input.projectMap.globalContext),
    materializeCrossPhaseAuditPacket(input.projectRoot, input.config, input.projectMap)
  ]);
  const verificationResult = input.finalVerificationResults.join("; ");
  const phases: FinalAuditPhaseSummary[] = input.phasePackets.map((packet) => ({
    ...packet.phase,
    packetHash: packet.hash,
    ...(verificationResult === "" ? {} : { verificationResult })
  }));
  const outcome = await executeFinalAuditAttempt(input.gateway, {
    auditKind: "CROSS_PHASE", phaseId: null, model: input.config.models.finalAudit, agent: "audit",
    ...(matchesResumeAttempt(input.resumeAttempt, "CROSS_PHASE", null) ? { stageExecutionId: input.resumeAttempt.stageExecutionId, attemptId: input.resumeAttempt.attemptId, sessionId: input.resumeAttempt.sessionId } : {}),
    ...(input.onAttemptStarted === undefined ? {} : { onAttemptStarted: input.onAttemptStarted }),
    prompt: (identity) => buildCrossPhaseAuditPrompt({ ...identity, authorityPolicy: input.config.projectSpec.authorityPolicy, globalContext, crossPhaseAuditContext: crossPacket.excerpts, phases, finalVerificationResults: input.finalVerificationResults, inspectablePaths: input.phasePackets.flatMap((packet) => packet.supportMaterials) })
  });
  if (outcome.waiting) return progress;
  if (outcome.incomplete || outcome.result === null) throw new Error("Cross-phase final audit returned no valid completion result.");
  progress = recordCrossPhaseAudit(progress, outcome.result, blockingSeverities);
  await input.onProgress(progress, outcome.result);
  return progress;
}

function matchesResumeAttempt(value: FinalAuditRunnerInput["resumeAttempt"], auditKind: "PHASE_REGRESSION" | "CROSS_PHASE", phaseId: string | null): value is NonNullable<FinalAuditRunnerInput["resumeAttempt"]> {
  return value !== undefined && value.auditKind === auditKind && value.phaseId === phaseId;
}

function assertPhaseOrder(progress: FinalAuditProgress, expectedIds: readonly string[]): void {
  if (progress.phaseIds.length !== expectedIds.length || progress.phaseIds.some((id, index) => id !== expectedIds[index])) {
    throw new Error("Persisted final-audit progress does not match the locked completed phase order.");
  }
}
