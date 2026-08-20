import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { transitionRuntimeState } from "../../src/runtime/resume.js";
import { RuntimeStore } from "../../src/runtime/store.js";
import type { RunState } from "../../src/runtime/types.js";

function state(status: RunState["status"] = "RUNNING"): RunState {
  const now = new Date().toISOString();
  return { schemaVersion: 1, runId: "run-1", projectRoot: "/project", status, phaseId: "phase-1", stage: "IMPLEMENT", stageExecutionId: "stage-1", activeAttemptId: "attempt-1", activeSessionId: "session-1", paused: status === "PAUSED", stopRequested: false, createdAt: now, updatedAt: now, baselineHeadCommit: "a", latestObservedHeadCommit: "a", latestError: null };
}

describe("runtime resume primitives", () => {
  it("persists pause and resume transitions atomically and clears control", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "oph-resume-"));
    try {
      const store = new RuntimeStore(directory);
      await store.initialize(state());
      await store.requestControl("pause");
      const paused = await transitionRuntimeState({ state: state(), directory }, "pause");
      expect(paused.status).toBe("PAUSED");
      expect(paused.paused).toBe(true);
      await expect(readFile(path.join(directory, "control.json"))).rejects.toThrow();
      const resumed = await transitionRuntimeState({ state: paused, directory }, "resume");
      expect(resumed.status).toBe("RUNNING");
      expect(resumed.paused).toBe(false);
      expect(JSON.parse(await readFile(path.join(directory, "state.json"), "utf8")).status).toBe("RUNNING");
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("stops active runs and rejects resuming terminal runs", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "oph-resume-"));
    try {
      await new RuntimeStore(directory).initialize(state("PAUSED"));
      const stopped = await transitionRuntimeState({ state: state("PAUSED"), directory }, "stop");
      expect(stopped.status).toBe("STOPPED");
      expect(stopped.stopRequested).toBe(true);
      await expect(transitionRuntimeState({ state: stopped, directory }, "resume")).rejects.toThrow("Cannot resume");
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("keeps an interrupted running run recoverable", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "oph-resume-"));
    try {
      const store = new RuntimeStore(directory);
      await store.initialize(state());
      const resumed = await transitionRuntimeState({ state: state(), directory }, "resume");
      expect(resumed).toMatchObject({ status: "RUNNING", paused: false });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("persists final-audit progress atomically for a later resume", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "oph-resume-"));
    try {
      const store = new RuntimeStore(directory);
      await store.initialize(state());
      expect(await store.readFinalAuditProgress()).toBeNull();
      const progress = { schemaVersion: 1 as const, phaseIds: ["phase-1"], regressionAudits: [{ phaseId: "phase-1", status: "PASSED" as const, result: { verdict: "PASS" as const, findings: [], unverifiedRequiredItems: [] } }], crossPhase: "RUNNING" as const, status: "CROSS_PHASE" as const, currentPhaseId: null };
      await store.writeFinalAuditProgress(progress);
      await expect(store.readFinalAuditProgress()).resolves.toEqual(progress);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
