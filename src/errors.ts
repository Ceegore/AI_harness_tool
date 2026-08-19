export type HarnessErrorCode =
  | "CONFIG_INVALID"
  | "PROJECT_MAP_INVALID"
  | "PROJECT_MAP_UNSAFE_YAML"
  | "SOURCE_SELECTOR_INVALID"
  | "PROJECT_SPEC_STALE"
  | "RUNTIME_LOCKED"
  | "RUNTIME_LOCK_UNSAFE"
  | "GIT_UNSAFE"
  | "VERIFICATION_FAILED"
  | "BLOCKED";

export class HarnessError extends Error {
  public constructor(
    public readonly code: HarnessErrorCode,
    public readonly recoverability: "retryable" | "resumable" | "fatal",
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = "HarnessError";
  }
}

export function asHarnessError(error: unknown): HarnessError {
  if (error instanceof HarnessError) return error;
  return new HarnessError(
    "BLOCKED",
    "fatal",
    error instanceof Error ? error.message : "An unknown error occurred.",
    error
  );
}
