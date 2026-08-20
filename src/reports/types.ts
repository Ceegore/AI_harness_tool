import type { Finding, UnverifiedRequiredItem } from "../completion/audit.js";
import type { RunState, RuntimeEvent } from "../runtime/types.js";
import type { VerificationResult } from "../verification/runner.js";

export interface ReportInput {
  readonly state: RunState;
  readonly events: readonly RuntimeEvent[];
  readonly finalFindings: readonly Finding[];
  readonly unverifiedRequiredItems?: readonly UnverifiedRequiredItem[];
  readonly verificationResults?: readonly VerificationResult[];
}

export interface RunSummary {
  readonly runId: string;
  readonly projectRoot: string;
  readonly status: RunState["status"];
  readonly phaseId: string | null;
  readonly stage: RunState["stage"];
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly eventCount: number;
  readonly eventTypeCounts: Readonly<Record<string, number>>;
  readonly findingCounts: Readonly<Record<Finding["severity"], number>>;
  readonly blockingFindingCount: number;
  readonly humanRequiredCount: number;
  readonly latestError: RunState["latestError"];
  readonly lastEvent: RuntimeEvent | null;
  readonly verificationResults: readonly VerificationResult[];
  readonly acceptedLimitationIds: readonly string[];
  readonly completionQualifier: "COMPLETE" | "COMPLETE WITH ACCEPTED LIMITATIONS" | null;
}

export interface HumanRequiredReport {
  readonly runId: string;
  readonly status: RunState["status"];
  readonly items: readonly HumanRequiredItem[];
}

export interface HumanRequiredItem {
  readonly kind: "finding" | "unverified-required-item";
  readonly id: string;
  readonly title: string;
  readonly severity: Finding["severity"] | "blocking";
  readonly reason: string;
  readonly evidence: readonly string[];
  readonly remediationOutcome: string;
}
