import type { OpenCodeGateway, SessionMessage, SessionRuntimeStatus } from "../opencode/types.js";

/** The durable identity of the stage whose execution is being resumed. */
export interface PersistedStageIdentity {
  readonly phaseId: string;
  readonly stage: string;
  readonly stageExecutionId: string;
  readonly attemptId: string;
  readonly sessionId: string;
}

export interface RecoveryState {
  readonly continuations: number;
  readonly recoveries: number;
  readonly noProgress: number;
  readonly lastProgressToken: string | null;
}

export const DEFAULT_RECOVERY_STATE: RecoveryState = {
  continuations: 0,
  recoveries: 0,
  noProgress: 0,
  lastProgressToken: null,
};

export interface RecoveryLimits {
  readonly maxContinuations: number;
  readonly maxRecoveries: number;
  readonly maxNoProgress: number;
}

export const DEFAULT_RECOVERY_LIMITS: RecoveryLimits = {
  maxContinuations: 3,
  maxRecoveries: 2,
  maxNoProgress: 3,
};

export interface RecoveryExecutionResult {
  readonly outcome: "completed" | "incomplete" | "blocked";
  /** A stable token identifying newly observed progress, when available. */
  readonly progressToken?: string;
  readonly sessionId?: string;
  readonly message?: string;
}

export interface RecoveryExecutor {
  /** Continue the existing session. The operation key must be used for idempotency. */
  continueSameSession(identity: PersistedStageIdentity, operationKey: string): Promise<RecoveryExecutionResult>;
  /** Start a fresh session after the old session is no longer available. */
  recover(identity: PersistedStageIdentity, operationKey: string): Promise<RecoveryExecutionResult>;
}

export interface RecoveryGateway {
  getSession(id: string): ReturnType<OpenCodeGateway["getSession"]>;
  getSessionMessages(id: string): ReturnType<OpenCodeGateway["getSessionMessages"]>;
  getSessionRuntimeStatus(id: string): ReturnType<OpenCodeGateway["getSessionRuntimeStatus"]>;
}

export type RecoveryDecision =
  | { readonly kind: "completed"; readonly state: RecoveryState; readonly sessionId: string }
  | { readonly kind: "waiting"; readonly reason: "busy" | "retry"; readonly state: RecoveryState; readonly sessionId: string }
  | { readonly kind: "continued" | "recovered"; readonly state: RecoveryState; readonly execution: RecoveryExecutionResult }
  | { readonly kind: "blocked"; readonly state: RecoveryState; readonly reason: string };

export interface RecoveryControllerOptions {
  readonly limits?: Partial<RecoveryLimits>;
  /** Override completion detection for a gateway's message shape. */
  readonly isComplete?: (messages: readonly SessionMessage[], identity: PersistedStageIdentity) => boolean;
}

/**
 * Reconciles one persisted stage without guessing or issuing duplicate prompts.
 * The caller persists the returned state before invoking this controller again.
 */
export class RecoveryController {
  private readonly limits: RecoveryLimits;
  private readonly isComplete: (messages: readonly SessionMessage[], identity: PersistedStageIdentity) => boolean;

  public constructor(private readonly gateway: RecoveryGateway, private readonly executor: RecoveryExecutor, options: RecoveryControllerOptions = {}) {
    this.limits = { ...DEFAULT_RECOVERY_LIMITS, ...options.limits };
    this.isComplete = options.isComplete ?? defaultCompletion;
    validateLimits(this.limits);
  }

  public async reconcile(identity: PersistedStageIdentity, state: RecoveryState = DEFAULT_RECOVERY_STATE): Promise<RecoveryDecision> {
    validateState(state);
    const session = await this.gateway.getSession(identity.sessionId);
    if (session === null) return this.recoverLost(identity, state);

    const messages = await this.gateway.getSessionMessages(identity.sessionId);
    if (this.isComplete(messages, identity)) return { kind: "completed", state, sessionId: identity.sessionId };

    const status = await this.gateway.getSessionRuntimeStatus(identity.sessionId);
    if (status === "busy" || status === "retry") return { kind: "waiting", reason: status, state, sessionId: identity.sessionId };
    if (status === "unknown") return this.recoverLost(identity, state);
    return this.continue(identity, state);
  }

  private async continue(identity: PersistedStageIdentity, state: RecoveryState): Promise<RecoveryDecision> {
    if (state.continuations >= this.limits.maxContinuations) return this.block(state, "Same-session continuation limit reached.");
    const nextState = { ...state, continuations: state.continuations + 1 };
    const execution = await this.executor.continueSameSession(identity, operationKey("continue", identity, nextState.continuations));
    const updated = this.afterExecution(nextState, execution);
    if (execution.outcome === "completed") return { kind: "completed", state: updated, sessionId: execution.sessionId ?? identity.sessionId };
    if (execution.outcome === "blocked") return this.block(updated, execution.message ?? "Same-session continuation was blocked.");
    if (updated.noProgress >= this.limits.maxNoProgress) return this.block(updated, "No-progress limit reached during recovery.");
    return { kind: "continued", state: updated, execution };
  }

  private async recoverLost(identity: PersistedStageIdentity, state: RecoveryState): Promise<RecoveryDecision> {
    if (state.recoveries >= this.limits.maxRecoveries) return this.block(state, "Session recovery limit reached.");
    const nextState = { ...state, recoveries: state.recoveries + 1 };
    const execution = await this.executor.recover(identity, operationKey("recover", identity, nextState.recoveries));
    const updated = this.afterExecution(nextState, execution);
    if (execution.outcome === "completed") return { kind: "completed", state: updated, sessionId: execution.sessionId ?? identity.sessionId };
    if (execution.outcome === "blocked") return this.block(updated, execution.message ?? "Session recovery was blocked.");
    if (updated.noProgress >= this.limits.maxNoProgress) return this.block(updated, "No-progress limit reached during recovery.");
    return { kind: "recovered", state: updated, execution };
  }

  private afterExecution(state: RecoveryState, execution: RecoveryExecutionResult): RecoveryState {
    if (execution.progressToken === undefined || execution.progressToken === state.lastProgressToken) return { ...state, noProgress: state.noProgress + 1 };
    return { ...state, noProgress: 0, lastProgressToken: execution.progressToken };
  }

  private block(state: RecoveryState, reason: string): RecoveryDecision { return { kind: "blocked", state, reason }; }
}

function operationKey(kind: "continue" | "recover", identity: PersistedStageIdentity, count: number): string {
  return `${kind}:${identity.stageExecutionId}:${identity.attemptId}:${count}`;
}

function defaultCompletion(messages: readonly SessionMessage[], identity: PersistedStageIdentity): boolean {
  return messages.some((message) => {
    const text = JSON.stringify(message.raw);
    return text.includes(identity.stageExecutionId) && text.includes(identity.attemptId) && text.includes("OPH_RESULT");
  });
}

function validateLimits(limits: RecoveryLimits): void {
  if (![limits.maxContinuations, limits.maxRecoveries, limits.maxNoProgress].every((value) => Number.isInteger(value) && value >= 0)) throw new Error("Recovery limits must be non-negative integers.");
}

function validateState(state: RecoveryState): void {
  if (![state.continuations, state.recoveries, state.noProgress].every((value) => Number.isInteger(value) && value >= 0)) throw new Error("Recovery state counters must be non-negative integers.");
}

export type { SessionRuntimeStatus };
