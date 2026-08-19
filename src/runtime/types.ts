export type RunStatus = "RUNNING" | "PAUSED" | "STOPPED" | "BLOCKED" | "COMPLETE" | "PARTIAL_COMPLETE";
export type StageType = "IMPLEMENT" | "VERIFY" | "AUDIT" | "REPAIR" | "FINAL_AUDIT";

export interface RunState {
  schemaVersion: 1;
  runId: string;
  projectRoot: string;
  status: RunStatus;
  phaseId: string | null;
  stage: StageType | null;
  stageExecutionId: string | null;
  activeAttemptId: string | null;
  activeSessionId: string | null;
  paused: boolean;
  stopRequested: boolean;
  createdAt: string;
  updatedAt: string;
  baselineHeadCommit: string;
  latestObservedHeadCommit: string;
  latestError: { code: string; message: string } | null;
}

export interface RuntimeEvent { timestamp: string; type: string; message: string; details?: Record<string, unknown> }
