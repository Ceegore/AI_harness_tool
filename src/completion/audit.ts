import { z } from "zod";

export const FindingSchema = z.object({
  id: z.string().min(1), severity: z.enum(["critical", "high", "medium", "low"]), title: z.string(), requirement: z.string(),
  evidence: z.array(z.string()), observed: z.string(), expected: z.string(), remediationOutcome: z.string()
}).strict();
export const UnverifiedRequiredItemSchema = z.object({ item: z.string().min(1), blocking: z.boolean(), reason: z.string() }).strict();
const AuditFields = { schemaVersion: z.literal(1), stageExecutionId: z.string().min(1), attemptId: z.string().min(1), phaseId: z.string().min(1), stage: z.literal("AUDIT"), verdict: z.enum(["PASS", "FAIL", "BLOCKED"]), findings: z.array(FindingSchema), unverifiedRequiredItems: z.array(UnverifiedRequiredItemSchema), summary: z.string() } as const;
export const AuditResultSchema = z.object(AuditFields).strict().superRefine((value, context) => {
  const blocking = value.unverifiedRequiredItems.some((item) => item.blocking);
  const severe = value.findings.some((finding) => ["critical", "high", "medium"].includes(finding.severity));
  if (value.verdict === "PASS" && (blocking || severe)) context.addIssue({ code: "custom", message: "PASS requires no blocking unverified items or critical/high/medium findings", path: ["verdict"] });
});
export type Finding = z.output<typeof FindingSchema>;
export type UnverifiedRequiredItem = z.output<typeof UnverifiedRequiredItemSchema>;
export type AuditResult = z.output<typeof AuditResultSchema>;
