import { type HarnessConfig } from "../config/schema.js";
import { assertCleanStart, assertGitCheckpoint, commitPhaseCheckpoint, createGitCheckpoint, getGitHead } from "../git/index.js";
import { SdkOpenCodeGateway } from "../opencode/gateway.js";
import { assertSupportedOpenCodeCli, probeOpenCodeCli } from "../opencode/cli.js";
import { scanProjectOpenCodeIsolation } from "../opencode/isolation.js";
import { verifyManagedOpenCodeBaseline } from "../opencode/verify.js";
import { startManagedServer, type ManagedServer } from "../opencode/server.js";
import { assertProjectLockFresh } from "../project/lock.js";
import { materializePhasePacket } from "../project/materialize.js";
import { type ProjectMap } from "../project/schema.js";
import { runDirectory, runtimeRoot } from "../runtime/paths.js";
import { RuntimeStore } from "../runtime/store.js";
import { acquireRuntimeLock } from "../runtime/lock.js";
import { type RunState } from "../runtime/types.js";
import { newId } from "../util/hash.js";
import { runPhaseController } from "./controller.js";
import { type PhaseMachineState } from "./types.js";

export async function runProject(projectRoot: string, config: HarnessConfig, map: ProjectMap): Promise<RunState> {
  await assertProjectLockFresh(projectRoot, config, map);
  const isolation = await scanProjectOpenCodeIsolation(projectRoot);
  if (isolation.blocked) throw new Error(`OpenCode isolation preflight blocked: ${isolation.findings.map((finding) => `${finding.code} (${finding.path})`).join(", ")}`);
  assertSupportedOpenCodeCli(await probeOpenCodeCli());
  const repository = await assertCleanStart(projectRoot);
  const head = await getGitHead(repository);
  const runId = newId();
  const runtimeLocation = await runtimeRoot(projectRoot, config);
  const runtimeLock = await acquireRuntimeLock(runtimeLocation, runId);
  runtimeLock.startHeartbeat();
  const store = new RuntimeStore(runDirectory(runtimeLocation, runId));
  let state: RunState = { schemaVersion: 1, runId, projectRoot, status: "RUNNING", phaseId: null, stage: null, stageExecutionId: null, activeAttemptId: null, activeSessionId: null, paused: false, stopRequested: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), baselineHeadCommit: head.commit, latestObservedHeadCommit: head.commit, latestError: null };
  let server: ManagedServer | null = null;
  let gateway: SdkOpenCodeGateway | null = null;
  try {
    await store.initialize(state);
    server = await startManagedServer(projectRoot, config);
    gateway = new SdkOpenCodeGateway(server.url, projectRoot);
    await verifyManagedOpenCodeBaseline(gateway, projectRoot);
    const phaseRange = selectPhases(map, config);
    for (const phase of phaseRange) {
      const packet = await materializePhasePacket(projectRoot, config, map, phase.id);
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
    state = { ...state, status: config.run.stopAfterPhase === null ? "COMPLETE" : "PARTIAL_COMPLETE", phaseId: null, stage: null };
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

function selectPhases(map: ProjectMap, config: HarnessConfig) {
  const all = map.phases;
  const start = config.run.startPhase === null ? 0 : all.findIndex((phase) => phase.id === config.run.startPhase);
  const end = config.run.stopAfterPhase === null ? all.length - 1 : all.findIndex((phase) => phase.id === config.run.stopAfterPhase);
  if (start < 0 || end < start) throw new Error("Configured phase range is invalid.");
  if ((start !== 0 || end !== all.length - 1) && !config.run.allowPartialRun) throw new Error("Partial phase ranges require run.allowPartialRun: true.");
  return all.slice(start, end + 1);
}
function runtimeStage(state: PhaseMachineState): RunState["stage"] {
  return state.stage === "IMPLEMENT" || state.stage === "VERIFY" || state.stage === "AUDIT" || state.stage === "REPAIR" ? state.stage : null;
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
