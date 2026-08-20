import { type HarnessConfig } from "../config/schema.js";
import { assertCleanStart, assertGitCheckpoint, commitPhaseCheckpoint, createGitCheckpoint, discoverRepository, getGitHead } from "../git/index.js";
import { SdkOpenCodeGateway } from "../opencode/gateway.js";
import { assertSupportedOpenCodeCli, probeOpenCodeCli } from "../opencode/cli.js";
import { scanGlobalOpenCodeInstructionIsolation, scanProjectOpenCodeIsolation } from "../opencode/isolation.js";
import { verifyManagedOpenCodeBaseline } from "../opencode/verify.js";
import { startManagedServer, type ManagedServer } from "../opencode/server.js";
import { assertProjectLockFresh } from "../project/lock.js";
import { selectCompletionTransport } from "../completion/protocol-selector.js";
import { materializePhasePacket } from "../project/materialize.js";
import { type ProjectMap } from "../project/schema.js";
import { runFinalAudit } from "../final-audit/runner.js";
import { runVerification, type VerificationResult } from "../verification/runner.js";
import { acceptedLimitationId, annotateAcceptedLimitations } from "../verification/limitations.js";
import { runDirectory, runtimeRoot } from "../runtime/paths.js";
import { RuntimeStore } from "../runtime/store.js";
import { assertRunManifestFresh, createRunManifest, writeRunManifest } from "../runtime/manifest.js";
import { acquireRuntimeLock } from "../runtime/lock.js";
import { latestRun } from "../runtime/control.js";
import { type RunState } from "../runtime/types.js";
import { newId } from "../util/hash.js";
import { runPhaseController } from "./controller.js";
import { type PhaseMachineState } from "./types.js";
import { parseSentinelResult } from "../completion/sentinel-parser.js";
import { assistantMessagesFromGateway } from "../stages/executor.js";
import { recordCrossPhaseAudit, recordRegressionAudit } from "../final-audit/progress.js";

export async function runProject(projectRoot: string, config: HarnessConfig, map: ProjectMap): Promise<RunState> {
  await assertProjectLockFresh(projectRoot, config, map);
  const isolation = await scanProjectOpenCodeIsolation(projectRoot);
  if (isolation.blocked) throw new Error(`OpenCode isolation preflight blocked: ${isolation.findings.map((finding) => `${finding.code} (${finding.path})`).join(", ")}`);
  const globalInstructions = await scanGlobalOpenCodeInstructionIsolation();
  if (globalInstructions.blocked) throw new Error(`OpenCode global instruction preflight blocked: ${globalInstructions.findings.map((finding) => finding.path).join(", ")}`);
  assertSupportedOpenCodeCli(await probeOpenCodeCli());
  const repository = await assertCleanStart(projectRoot);
  const head = await getGitHead(repository);
  const runId = newId();
  const runtimeLocation = await runtimeRoot(projectRoot, config);
  const runtimeLock = await acquireRuntimeLock(runtimeLocation, runId);
  runtimeLock.startHeartbeat();
  const runLocation = runDirectory(runtimeLocation, runId);
  const store = new RuntimeStore(runLocation);
  let state: RunState = { schemaVersion: 1, runId, projectRoot, status: "RUNNING", phaseId: null, stage: null, stageExecutionId: null, activeAttemptId: null, activeSessionId: null, paused: false, stopRequested: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), baselineHeadCommit: head.commit, latestObservedHeadCommit: head.commit, latestError: null };
  let server: ManagedServer | null = null;
  let gateway: SdkOpenCodeGateway | null = null;
  try {
    await store.initialize(state);
    await writeRunManifest(runLocation, await createRunManifest(projectRoot, config, runId));
    server = await startManagedServer(projectRoot, config);
    gateway = new SdkOpenCodeGateway(server.url, projectRoot);
    await verifyManagedOpenCodeBaseline(gateway, projectRoot);
    selectCompletionTransport(config.completionProtocol, await gateway.completionCapabilities());
    const phaseRange = selectPhases(map, config);
    const phasePackets = [];
    for (const phase of phaseRange) {
      const packet = await materializePhasePacket(projectRoot, config, map, phase.id);
      phasePackets.push(packet);
      const phaseBaseline = await createGitCheckpoint(repository);
      const result = await runPhaseController({ projectRoot, config, gateway, packet, agent: "build" }, {
        checkpoint: async (phaseId) => {
          await assertGitCheckpoint(repository, phaseBaseline);
          const commit = await commitPhaseCheckpoint(repository, `${config.git.commitPrefix} ${phaseId}`);
          state = { ...state, latestObservedHeadCommit: commit };
        },
        onTransition: async (machine, event) => {
          await waitForRunControl(store);
          await assertProjectLockFresh(projectRoot, config, map);
          if (event !== "CHECKPOINT_COMPLETE") await assertGitCheckpoint(repository, phaseBaseline);
          state = { ...state, phaseId: phase.id, stage: runtimeStage(machine), updatedAt: new Date().toISOString() };
          await store.writeState(state);
          await store.event({ timestamp: new Date().toISOString(), type: event, message: machine.lastMessage ?? event });
        },
        onAttempt: async (attempt) => {
          state = { ...state, stage: attempt.stage, stageExecutionId: attempt.stageExecutionId, activeAttemptId: attempt.attemptId, activeSessionId: attempt.sessionId };
          await store.writeState(state);
          await store.event({ timestamp: new Date().toISOString(), type: "STAGE_ATTEMPT", message: `${attempt.stage} attempt started.`, details: { stageExecutionId: attempt.stageExecutionId, attemptId: attempt.attemptId, sessionId: attempt.sessionId } });
        }
      });
      if (!result.completed) { state = { ...state, status: "BLOCKED", stage: null, activeAttemptId: null, activeSessionId: null, latestError: { code: "PHASE_BLOCKED", message: result.state.blockedReason ?? "Phase controller stopped." } }; await store.writeState(state); return state; }
      state = { ...state, stage: null, stageExecutionId: null, activeAttemptId: null, activeSessionId: null };
      await store.writeState(state);
    }
    if (phaseRange.length !== map.phases.length) {
      state = { ...state, status: "PARTIAL_COMPLETE", phaseId: null, stage: null };
      await store.writeState(state);
      return state;
    }
    state = { ...state, phaseId: null, stage: "VERIFY", stageExecutionId: null, activeAttemptId: null, activeSessionId: null };
    await store.writeState(state);
    const finalVerification = annotateAcceptedLimitations(config, await runVerification(projectRoot, config, config.verification.finalProfiles), "all");
    const verificationEvidence = finalVerification.map(formatVerificationResult);
    await store.event({ timestamp: new Date().toISOString(), type: "FINAL_VERIFICATION", message: "Final verification completed.", details: { results: finalVerification } });
    if (hasUnacceptedRequiredVerificationFailure(config, finalVerification)) {
      state = { ...state, status: "BLOCKED", stage: null, latestError: { code: "FINAL_VERIFICATION_FAILED", message: "One or more required final verification commands did not pass." } };
      await store.writeState(state);
      return state;
    }
    state = { ...state, stage: "FINAL_AUDIT" };
    await store.writeState(state);
    const finalAuditBaseline = await createGitCheckpoint(repository);
    const progress = await runFinalAudit({
      projectRoot, config, projectMap: map, gateway, phasePackets, finalVerificationResults: verificationEvidence,
      onAttemptStarted: async (identity) => {
        state = { ...state, stage: "FINAL_AUDIT", stageExecutionId: identity.stageExecutionId, activeAttemptId: identity.attemptId, activeSessionId: identity.sessionId };
        await store.writeState(state);
      },
      onProgress: async (next, result) => {
        await waitForRunControl(store);
        await assertProjectLockFresh(projectRoot, config, map);
        await assertGitCheckpoint(repository, finalAuditBaseline);
        await store.writeFinalAuditProgress(next);
        await store.event({ timestamp: new Date().toISOString(), type: "FINAL_AUDIT_PROGRESS", message: `Final audit is ${next.status}.`, details: result === undefined ? { progress: next } : { progress: next, findings: result.findings, unverifiedRequiredItems: result.unverifiedRequiredItems, verdict: result.verdict } });
      }
    });
    if (progress.status !== "COMPLETE") {
      state = { ...state, status: "BLOCKED", stage: null, latestError: { code: "FINAL_AUDIT_BLOCKED", message: "Final audit found blocking findings or unverified required items." } };
      await store.writeState(state);
      return state;
    }
    state = { ...state, status: "COMPLETE", phaseId: null, stage: null };
    await store.writeState(state);
    return state;
  } catch (error) {
    if (error instanceof RunStoppedError) {
      state = { ...state, status: "STOPPED", stage: null, stopRequested: true };
      await store.writeState(state);
      return state;
    }
    state = { ...state, status: "BLOCKED", latestError: { code: "RUN_FAILURE", message: error instanceof Error ? error.message : "Unknown run error." } };
    await store.writeState(state);
    throw error;
  } finally {
    await gateway?.close().catch(() => undefined);
    await server?.stop();
    await runtimeLock.release();
  }
}

/** Resumes the persisted active phase without resetting its worktree or re-sending while a session is busy. */
export async function resumeProject(projectRoot: string, config: HarnessConfig, map: ProjectMap, runId?: string): Promise<RunState> {
  await assertProjectLockFresh(projectRoot, config, map);
  const isolation = await scanProjectOpenCodeIsolation(projectRoot);
  if (isolation.blocked) throw new Error(`OpenCode isolation preflight blocked: ${isolation.findings.map((finding) => `${finding.code} (${finding.path})`).join(", ")}`);
  const globalInstructions = await scanGlobalOpenCodeInstructionIsolation();
  if (globalInstructions.blocked) throw new Error(`OpenCode global instruction preflight blocked: ${globalInstructions.findings.map((finding) => finding.path).join(", ")}`);
  assertSupportedOpenCodeCli(await probeOpenCodeCli());
  const active = await latestRun(projectRoot, config, runId);
  await assertRunManifestFresh(active.directory, projectRoot, config, active.state.runId);
  let state = active.state;
  if (state.status !== "RUNNING" || state.stage === null) throw new Error("No active resumable stage exists for this run.");
  if (state.stage === "FINAL_AUDIT") return resumeFinalAudit(projectRoot, config, map, active.directory, state);
  if (state.phaseId === null) throw new Error("No active resumable phase exists for this run.");
  const phase = map.phases.find((item) => item.id === state.phaseId);
  if (phase === undefined) throw new Error("Persisted run phase is not present in the locked project map.");
  const repository = await discoverRepository(projectRoot);
  const runtimeLocation = await runtimeRoot(projectRoot, config);
  const lock = await acquireRuntimeLock(runtimeLocation, state.runId);
  lock.startHeartbeat();
  const store = new RuntimeStore(active.directory);
  let server: ManagedServer | null = null;
  let gateway: SdkOpenCodeGateway | null = null;
  try {
    server = await startManagedServer(projectRoot, config);
    gateway = new SdkOpenCodeGateway(server.url, projectRoot);
    await verifyManagedOpenCodeBaseline(gateway, projectRoot);
    selectCompletionTransport(config.completionProtocol, await gateway.completionCapabilities());
    let reconciledResult: import("../completion/completion-protocol.js").CompletionResult | undefined;
    if (state.activeSessionId !== null) {
      const session = await gateway.getSession(state.activeSessionId);
      if (session !== null) {
        const status = await gateway.getSessionRuntimeStatus(state.activeSessionId);
        const activeStage = state.stage;
        if (state.activeAttemptId !== null && state.stageExecutionId !== null && (activeStage === "IMPLEMENT" || activeStage === "REPAIR" || activeStage === "AUDIT")) {
          const expected = { stageExecutionId: state.stageExecutionId, attemptId: state.activeAttemptId, stage: activeStage, phaseId: state.phaseId } as const;
          const messages = assistantMessagesFromGateway(await gateway.getSessionMessages(state.activeSessionId));
          for (const message of [...messages].reverse()) {
            try { reconciledResult = parseSentinelResult([message], state.activeAttemptId, expected); break; }
            catch { /* This historical assistant message is not the persisted completion. */ }
          }
        }
        if (reconciledResult === undefined && (status === "busy" || status === "retry")) return state;
      }
    }
    const packet = await materializePhasePacket(projectRoot, config, map, phase.id);
    const phaseBaseline = await createGitCheckpoint(repository);
    const initialState: PhaseMachineState = { phaseId: phase.id, stage: state.stage, auditRounds: 0, repairRounds: 0, checkpointEligible: false, blockedReason: null, lastMessage: "Resuming persisted stage." };
    const result = await runPhaseController({ projectRoot, config, gateway, packet, agent: "build" }, {
      checkpoint: async (phaseId) => { await assertGitCheckpoint(repository, phaseBaseline); state = { ...state, latestObservedHeadCommit: await commitPhaseCheckpoint(repository, `${config.git.commitPrefix} ${phaseId}`) }; },
      onTransition: async (machine, event) => {
        await waitForRunControl(store);
        await assertProjectLockFresh(projectRoot, config, map);
        if (event !== "CHECKPOINT_COMPLETE") await assertGitCheckpoint(repository, phaseBaseline);
        state = { ...state, phaseId: phase.id, stage: runtimeStage(machine) };
        await store.writeState(state);
        await store.event({ timestamp: new Date().toISOString(), type: `RESUME_${event}`, message: machine.lastMessage ?? event });
      },
      onAttempt: async (attempt) => {
        state = { ...state, stage: attempt.stage, stageExecutionId: attempt.stageExecutionId, activeAttemptId: attempt.attemptId, activeSessionId: attempt.sessionId };
        await store.writeState(state);
      }
    }, { initialState, ...(state.activeSessionId === null ? {} : { sessionId: state.activeSessionId }), ...(state.stageExecutionId === null ? {} : { stageExecutionId: state.stageExecutionId }), ...(reconciledResult === undefined ? {} : { reconciledResult }) });
    if (!result.completed) {
      state = { ...state, status: "BLOCKED", stage: null, latestError: { code: "RESUME_BLOCKED", message: result.state.blockedReason ?? "Resumed phase did not complete." } };
      await store.writeState(state);
      return state;
    }
    state = { ...state, status: "RUNNING", phaseId: null, stage: null, stageExecutionId: null, activeAttemptId: null, activeSessionId: null };
    await store.writeState(state);
    return continueResumedRun({ projectRoot, config, map, phase, packet, gateway, repository, store, state });
  } finally {
    await gateway?.close().catch(() => undefined);
    await server?.stop();
    await lock.release();
  }
}

interface ResumeContinuationInput {
  projectRoot: string; config: HarnessConfig; map: ProjectMap; phase: ProjectMap["phases"][number];
  packet: Awaited<ReturnType<typeof materializePhasePacket>>; gateway: SdkOpenCodeGateway;
  repository: Awaited<ReturnType<typeof discoverRepository>>; store: RuntimeStore; state: RunState;
}

/** Continues a recovered phase through the remaining locked range and terminal gates. */
async function continueResumedRun(input: ResumeContinuationInput): Promise<RunState> {
  let state = input.state;
  const range = selectPhases(input.map, input.config);
  const remaining = selectRemainingPhases(input.map, input.config, input.phase.id);
  for (const phase of remaining) {
    const packet = await materializePhasePacket(input.projectRoot, input.config, input.map, phase.id);
    const baseline = await createGitCheckpoint(input.repository);
    const result = await runPhaseController({ projectRoot: input.projectRoot, config: input.config, gateway: input.gateway, packet, agent: "build" }, {
      checkpoint: async (phaseId) => { await assertGitCheckpoint(input.repository, baseline); state = { ...state, latestObservedHeadCommit: await commitPhaseCheckpoint(input.repository, `${input.config.git.commitPrefix} ${phaseId}`) }; },
      onTransition: async (machine, event) => {
        await waitForRunControl(input.store);
        await assertProjectLockFresh(input.projectRoot, input.config, input.map);
        if (event !== "CHECKPOINT_COMPLETE") await assertGitCheckpoint(input.repository, baseline);
        state = { ...state, phaseId: phase.id, stage: runtimeStage(machine) };
        await input.store.writeState(state);
        await input.store.event({ timestamp: new Date().toISOString(), type: `RESUME_${event}`, message: machine.lastMessage ?? event });
      },
      onAttempt: async (attempt) => {
        state = { ...state, phaseId: phase.id, stage: attempt.stage, stageExecutionId: attempt.stageExecutionId, activeAttemptId: attempt.attemptId, activeSessionId: attempt.sessionId };
        await input.store.writeState(state);
      }
    });
    if (!result.completed) {
      state = { ...state, status: "BLOCKED", stage: null, latestError: { code: "RESUME_BLOCKED", message: result.state.blockedReason ?? "Resumed later phase did not complete." } };
      await input.store.writeState(state);
      return state;
    }
  }
  if (range.length !== input.map.phases.length) {
    state = { ...state, status: "PARTIAL_COMPLETE", phaseId: null, stage: null, stageExecutionId: null, activeAttemptId: null, activeSessionId: null };
    await input.store.writeState(state);
    return state;
  }
  const finalPackets = await Promise.all(input.map.phases.map((phase) => materializePhasePacket(input.projectRoot, input.config, input.map, phase.id)));
  return completeFinalRun(input.projectRoot, input.config, input.map, input.gateway, input.repository, input.store, state, finalPackets, "RESUME_");
}

async function completeFinalRun(projectRoot: string, config: HarnessConfig, map: ProjectMap, gateway: SdkOpenCodeGateway, repository: Awaited<ReturnType<typeof discoverRepository>>, store: RuntimeStore, initialState: RunState, phasePackets: readonly Awaited<ReturnType<typeof materializePhasePacket>>[], eventPrefix = ""): Promise<RunState> {
  let state: RunState = { ...initialState, phaseId: null, stage: "VERIFY", stageExecutionId: null, activeAttemptId: null, activeSessionId: null };
  await store.writeState(state);
  const verification = annotateAcceptedLimitations(config, await runVerification(projectRoot, config, config.verification.finalProfiles), "all");
  await store.event({ timestamp: new Date().toISOString(), type: `${eventPrefix}FINAL_VERIFICATION`, message: "Final verification completed.", details: { results: verification } });
  if (hasUnacceptedRequiredVerificationFailure(config, verification)) {
    state = { ...state, status: "BLOCKED", stage: null, latestError: { code: "FINAL_VERIFICATION_FAILED", message: "One or more required final verification commands did not pass." } };
    await store.writeState(state);
    return state;
  }
  state = { ...state, stage: "FINAL_AUDIT" };
  await store.writeState(state);
  const baseline = await createGitCheckpoint(repository);
  const progress = await runFinalAudit({ projectRoot, config, projectMap: map, gateway, phasePackets, finalVerificationResults: verification.map(formatVerificationResult), onAttemptStarted: async (identity) => {
    state = { ...state, stage: "FINAL_AUDIT", stageExecutionId: identity.stageExecutionId, activeAttemptId: identity.attemptId, activeSessionId: identity.sessionId };
    await store.writeState(state);
  }, onProgress: async (next, result) => {
    await waitForRunControl(store);
    await assertProjectLockFresh(projectRoot, config, map);
    await assertGitCheckpoint(repository, baseline);
    await store.writeFinalAuditProgress(next);
    await store.event({ timestamp: new Date().toISOString(), type: `${eventPrefix}FINAL_AUDIT_PROGRESS`, message: `Final audit is ${next.status}.`, details: result === undefined ? { progress: next } : { progress: next, findings: result.findings, unverifiedRequiredItems: result.unverifiedRequiredItems, verdict: result.verdict } });
  } });
  state = progress.status === "COMPLETE"
    ? { ...state, status: "COMPLETE", phaseId: null, stage: null, stageExecutionId: null, activeAttemptId: null, activeSessionId: null }
    : { ...state, status: "BLOCKED", stage: null, latestError: { code: "FINAL_AUDIT_BLOCKED", message: "Final audit found blocking findings or unverified required items." } };
  await store.writeState(state);
  return state;
}

async function resumeFinalAudit(projectRoot: string, config: HarnessConfig, map: ProjectMap, directory: string, initialState: RunState): Promise<RunState> {
  const repository = await discoverRepository(projectRoot);
  const location = await runtimeRoot(projectRoot, config);
  const lock = await acquireRuntimeLock(location, initialState.runId);
  lock.startHeartbeat();
  const store = new RuntimeStore(directory);
  let state = initialState;
  let server: ManagedServer | null = null;
  let gateway: SdkOpenCodeGateway | null = null;
  try {
    server = await startManagedServer(projectRoot, config);
    gateway = new SdkOpenCodeGateway(server.url, projectRoot);
    await verifyManagedOpenCodeBaseline(gateway, projectRoot);
    selectCompletionTransport(config.completionProtocol, await gateway.completionCapabilities());
    const verification = annotateAcceptedLimitations(config, await runVerification(projectRoot, config, config.verification.finalProfiles), "all");
    if (hasUnacceptedRequiredVerificationFailure(config, verification)) {
      state = { ...state, status: "BLOCKED", stage: null, latestError: { code: "FINAL_VERIFICATION_FAILED", message: "One or more required final verification commands did not pass during audit resume." } };
      await store.writeState(state);
      return state;
    }
    const phasePackets = await Promise.all(map.phases.map((phase) => materializePhasePacket(projectRoot, config, map, phase.id)));
    const baseline = await createGitCheckpoint(repository);
    let initialProgress = await store.readFinalAuditProgress();
    let resumeAttempt: { stageExecutionId: string; attemptId: string; sessionId: string; auditKind: "PHASE_REGRESSION" | "CROSS_PHASE"; phaseId: string | null } | undefined;
    if (initialProgress !== null && state.activeSessionId !== null && state.activeAttemptId !== null && state.stageExecutionId !== null) {
      const phaseId = initialProgress.currentPhaseId;
      const auditKind: "PHASE_REGRESSION" | "CROSS_PHASE" = phaseId === null ? "CROSS_PHASE" : "PHASE_REGRESSION";
      const session = await gateway.getSession(state.activeSessionId);
      if (session !== null) {
        const expected = { stageExecutionId: state.stageExecutionId, attemptId: state.activeAttemptId, stage: "FINAL_AUDIT" as const, phaseId, auditKind };
        const messages = assistantMessagesFromGateway(await gateway.getSessionMessages(state.activeSessionId));
        let reconciled: import("../completion/final-audit.js").FinalAuditResult | undefined;
        for (const message of [...messages].reverse()) {
          try { reconciled = parseSentinelResult([message], state.activeAttemptId, expected) as import("../completion/final-audit.js").FinalAuditResult; break; }
          catch { /* This historical message is not the active final-audit completion. */ }
        }
        if (reconciled !== undefined) {
          const blocking = config.workflow.blockingSeverities ?? ["critical", "high", "medium"];
          initialProgress = auditKind === "PHASE_REGRESSION" && phaseId !== null
            ? recordRegressionAudit(initialProgress, phaseId, reconciled, blocking)
            : recordCrossPhaseAudit(initialProgress, reconciled, blocking);
          await store.writeFinalAuditProgress(initialProgress);
          await store.event({ timestamp: new Date().toISOString(), type: "FINAL_AUDIT_RECONCILED", message: "Recovered a valid final-audit completion before dispatch." });
        } else {
          const status = await gateway.getSessionRuntimeStatus(state.activeSessionId);
          if (status === "busy" || status === "retry") return state;
          resumeAttempt = { stageExecutionId: state.stageExecutionId, attemptId: state.activeAttemptId, sessionId: state.activeSessionId, auditKind, phaseId };
        }
      }
    }
    const progress = await runFinalAudit({
      projectRoot, config, projectMap: map, gateway, phasePackets,
      finalVerificationResults: verification.map(formatVerificationResult),
      ...(initialProgress === null ? {} : { initialProgress }),
      ...(resumeAttempt === undefined ? {} : { resumeAttempt }),
      onAttemptStarted: async (identity) => {
        state = { ...state, stage: "FINAL_AUDIT", stageExecutionId: identity.stageExecutionId, activeAttemptId: identity.attemptId, activeSessionId: identity.sessionId };
        await store.writeState(state);
      },
      onProgress: async (next, result) => {
        await waitForRunControl(store);
        await assertProjectLockFresh(projectRoot, config, map);
        await assertGitCheckpoint(repository, baseline);
        await store.writeFinalAuditProgress(next);
        await store.event({ timestamp: new Date().toISOString(), type: "FINAL_AUDIT_RESUME_PROGRESS", message: `Final audit is ${next.status}.`, details: result === undefined ? { progress: next } : { progress: next, findings: result.findings, unverifiedRequiredItems: result.unverifiedRequiredItems, verdict: result.verdict } });
      }
    });
    if (progress.status === "REGRESSION_SWEEP" || progress.status === "CROSS_PHASE") return state;
    state = progress.status === "COMPLETE"
      ? { ...state, status: "COMPLETE", phaseId: null, stage: null, stageExecutionId: null, activeAttemptId: null, activeSessionId: null }
      : { ...state, status: "BLOCKED", stage: null, latestError: { code: "FINAL_AUDIT_BLOCKED", message: "Final audit remained blocked after resume." } };
    await store.writeState(state);
    return state;
  } finally {
    await gateway?.close().catch(() => undefined);
    await server?.stop();
    await lock.release();
  }
}

function selectPhases(map: ProjectMap, config: HarnessConfig) {
  const all = map.phases;
  const start = config.run.startPhase === null ? 0 : all.findIndex((phase) => phase.id === config.run.startPhase);
  const end = config.run.stopAfterPhase === null ? all.length - 1 : all.findIndex((phase) => phase.id === config.run.stopAfterPhase);
  if (start < 0 || end < start) throw new Error("Configured phase range is invalid.");
  if ((start !== 0 || end !== all.length - 1) && !config.run.allowPartialRun) throw new Error("Partial phase ranges require run.allowPartialRun: true.");
  return all.slice(start, end + 1);
}

/** Returns only phases after the recovered phase, preserving the locked configured range. */
export function selectRemainingPhases(map: ProjectMap, config: HarnessConfig, recoveredPhaseId: string): ProjectMap["phases"] {
  const range = selectPhases(map, config);
  const index = range.findIndex((phase) => phase.id === recoveredPhaseId);
  if (index < 0) throw new Error("Persisted phase is outside the configured resume range.");
  return range.slice(index + 1);
}
function runtimeStage(state: PhaseMachineState): RunState["stage"] {
  return state.stage === "IMPLEMENT" || state.stage === "VERIFY" || state.stage === "AUDIT" || state.stage === "REPAIR" ? state.stage : null;
}

function formatVerificationResult(result: VerificationResult): string {
  const duration = `${Math.round(result.durationMs / 1000)}s`;
  return `${result.id}: ${result.status} (${duration})${result.timedOut ? "; timed out" : ""}${result.output ? ` — ${result.output.slice(0, 500)}` : ""}`;
}
function hasUnacceptedRequiredVerificationFailure(config: HarnessConfig, results: readonly VerificationResult[]): boolean {
  return results.some((result) => result.required && result.status !== "PASS" && acceptedLimitationId(config, result, "all") === undefined);
}

class RunStoppedError extends Error {}
async function waitForRunControl(store: RuntimeStore): Promise<void> {
  for (;;) {
    const current = await store.readState();
    if (current.status === "STOPPED" || current.stopRequested) throw new RunStoppedError("Stop was requested.");
    if (current.status !== "PAUSED" && !current.paused) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
