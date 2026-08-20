import { type HarnessConfig } from "../config/schema.js";
import { type VerificationResult } from "./runner.js";

/** Returns the reviewed limitation that covers one deterministic unavailable check. */
export function acceptedLimitationId(config: HarnessConfig, result: VerificationResult, scope: string): string | undefined {
  if (result.status !== "DEFERRED" || result.deferredReason !== "UNAVAILABLE") return undefined;
  return config.acceptedLimitations.find((limitation) => limitation.effect === "defer_if_unavailable" && limitation.verificationCommands.includes(result.id) && (limitation.scope === "all" || limitation.scope.includes(scope)))?.id;
}

/** Adds reportable limitation IDs without ever upgrading a deferred result to PASS. */
export function annotateAcceptedLimitations(config: HarnessConfig, results: readonly VerificationResult[], scope: string): VerificationResult[] {
  return results.map((result) => {
    const limitationId = acceptedLimitationId(config, result, scope);
    return limitationId === undefined ? result : { ...result, deferredByLimitationId: limitationId };
  });
}
