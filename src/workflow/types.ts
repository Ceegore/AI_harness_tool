export const PHASE_STAGES = ["IMPLEMENT", "VERIFY", "AUDIT", "REPAIR", "PHASE_PASS", "CHECKPOINT", "BLOCKED"] as const;

export type PhaseStage = (typeof PHASE_STAGES)[number];
export type VerificationVerdict = "PASS" | "FAIL" | "BLOCKED";
export type AuditVerdict = "PASS" | "FAIL" | "BLOCKED";
export type FindingSeverity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export interface PhaseMachineLimits {
  readonly maxAuditRounds: number;
  readonly maxRepairRounds: number;
  readonly blockingSeverities: readonly FindingSeverity[];
}

export interface PhaseMachineState {
  readonly phaseId: string;
  readonly stage: PhaseStage;
  readonly auditRounds: number;
  readonly repairRounds: number;
  readonly checkpointEligible: boolean;
  readonly blockedReason: string | null;
  readonly lastMessage: string | null;
}

export interface ImplementTransition {
  readonly type: "IMPLEMENT_RESULT";
  readonly verdict: "DONE" | "INCOMPLETE" | "BLOCKED";
  readonly message?: string;
}

export interface VerifyTransition {
  readonly type: "VERIFY_RESULT";
  readonly verdict: VerificationVerdict;
  readonly message?: string;
}

export interface AuditTransition {
  readonly type: "AUDIT_RESULT";
  readonly verdict: AuditVerdict;
  readonly findings?: readonly FindingSeverity[];
  readonly message?: string;
}

export interface RepairTransition {
  readonly type: "REPAIR_RESULT";
  readonly verdict: "DONE" | "INCOMPLETE" | "BLOCKED";
  readonly message?: string;
}

export interface CheckpointTransition {
  readonly type: "CHECKPOINT_RESULT";
  readonly success: boolean;
  readonly message?: string;
}

export interface StartNextPhaseTransition {
  readonly type: "START_NEXT_PHASE";
  readonly phaseId: string;
}

export type PhaseTransitionInput =
  | ImplementTransition
  | VerifyTransition
  | AuditTransition
  | RepairTransition
  | CheckpointTransition
  | StartNextPhaseTransition;

export type PhaseTransitionResult =
  | { readonly accepted: true; readonly state: PhaseMachineState; readonly event: string }
  | { readonly accepted: false; readonly state: PhaseMachineState; readonly reason: string };

export const DEFAULT_PHASE_MACHINE_LIMITS: PhaseMachineLimits = {
  maxAuditRounds: 10,
  maxRepairRounds: 12,
  blockingSeverities: ["MEDIUM", "HIGH", "CRITICAL"],
};
