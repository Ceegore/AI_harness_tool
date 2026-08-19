import { z } from "zod";
import { FindingSchema, UnverifiedRequiredItemSchema } from "./audit.js";

const FinalAuditBase = { schemaVersion: z.literal(1), stageExecutionId: z.string().min(1), attemptId: z.string().min(1), stage: z.literal("FINAL_AUDIT"), verdict: z.enum(["PASS", "FAIL", "BLOCKED"]), findings: z.array(FindingSchema), unverifiedRequiredItems: z.array(UnverifiedRequiredItemSchema), summary: z.string() } as const;
const withInvariants = <T extends z.ZodType>(schema: T) => schema.superRefine((value: z.output<T>, context) => {
  const record = value as { verdict: string; findings: Array<{ severity: string }>; unverifiedRequiredItems: Array<{ blocking: boolean }> };
  if (record.verdict === "PASS" && (record.findings.some((f) => ["critical", "high", "medium"].includes(f.severity)) || record.unverifiedRequiredItems.some((i) => i.blocking))) context.addIssue({ code: "custom", message: "PASS requires no blocking findings or unverified required items", path: ["verdict"] });
});
export const FinalRegressionAuditResultSchema = withInvariants(z.object({ ...FinalAuditBase, auditKind: z.literal("PHASE_REGRESSION"), phaseId: z.string().min(1) }).strict());
export const CrossPhaseAuditResultSchema = withInvariants(z.object({ ...FinalAuditBase, auditKind: z.literal("CROSS_PHASE"), phaseId: z.null() }).strict());
export const FinalAuditResultSchema = z.union([FinalRegressionAuditResultSchema, CrossPhaseAuditResultSchema]);
export type FinalAuditResult = z.output<typeof FinalAuditResultSchema>;
