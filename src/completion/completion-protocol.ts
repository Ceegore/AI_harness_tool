import { z } from "zod";
import { AuditResultSchema, type AuditResult } from "./audit.js";
import { FinalAuditResultSchema, type FinalAuditResult } from "./final-audit.js";
import { ImplementResultSchema, type ImplementResult } from "./implement.js";
import { RepairResultSchema, type RepairResult } from "./repair.js";

export const CompletionResultSchema = z.union([ImplementResultSchema, RepairResultSchema, AuditResultSchema, FinalAuditResultSchema]);
export type CompletionResult = ImplementResult | RepairResult | AuditResult | FinalAuditResult;

export type CompletionIdentity = {
  stageExecutionId: string;
  attemptId: string;
  stage: "IMPLEMENT" | "REPAIR" | "AUDIT" | "FINAL_AUDIT";
  phaseId?: string | null;
  auditKind?: "PHASE_REGRESSION" | "CROSS_PHASE";
};

/** Parses and verifies a result, including its binding to the currently active attempt. */
export function parseCompletionResult(input: unknown, expected: CompletionIdentity): CompletionResult {
  const result = CompletionResultSchema.parse(input);
  const mismatches: string[] = [];
  if (result.stageExecutionId !== expected.stageExecutionId) mismatches.push("stageExecutionId");
  if (result.attemptId !== expected.attemptId) mismatches.push("attemptId");
  if (result.stage !== expected.stage) mismatches.push("stage");
  if (expected.stage !== "FINAL_AUDIT" && "phaseId" in result && result.phaseId !== expected.phaseId) mismatches.push("phaseId");
  if (expected.stage === "FINAL_AUDIT") {
    const finalResult = result as FinalAuditResult;
    if (expected.auditKind === undefined || finalResult.auditKind !== expected.auditKind) mismatches.push("auditKind");
    const expectedPhase = expected.phaseId ?? null;
    if (finalResult.phaseId !== expectedPhase) mismatches.push("phaseId");
  }
  if (mismatches.length > 0) throw new z.ZodError(mismatches.map((path) => ({ code: "custom", message: `Completion identity mismatch: ${path}`, path: [path] })));
  return result;
}

export type CompletionValidation = { success: true; data: CompletionResult } | { success: false; error: z.ZodError };
export function validateCompletionResult(input: unknown, expected: CompletionIdentity): CompletionValidation {
  try { return { success: true, data: parseCompletionResult(input, expected) }; }
  catch (error) { return { success: false, error: error instanceof z.ZodError ? error : new z.ZodError([{ code: "custom", message: "Invalid completion result", path: [] }]) }; }
}
