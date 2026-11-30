-- New audit assessment form
ALTER TABLE "AuditResponse" ADD COLUMN "auditObservation" TEXT;
ALTER TABLE "AuditResponse" ADD COLUMN "documentsAsPerStg" BOOLEAN;
ALTER TABLE "AuditResponse" ADD COLUMN "outOfPocket" BOOLEAN;
ALTER TABLE "AuditResponse" ADD COLUMN "outOfPocketAmount" DECIMAL(14,2);

-- Dropdown options: "Audit remarks" (auditResult) and "Action suggested" (finalDecision) get new values;
-- the old values and the groups no longer on the form are hidden (past audits keep their stored values).
UPDATE "MasterOption" SET "enabled" = false, "updatedAt" = CURRENT_TIMESTAMP
WHERE "group" IN ('auditResult', 'finalDecision', 'findingCategory', 'documentVerification', 'clinicalJustification', 'financialObservation');

INSERT INTO "MasterOption" ("id", "group", "value", "enabled", "sortOrder", "createdAt", "updatedAt") VALUES
  (gen_random_uuid()::text, 'auditResult', 'Abuse', true, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  (gen_random_uuid()::text, 'auditResult', 'Genuine', true, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  (gen_random_uuid()::text, 'auditResult', 'Fraud', true, 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  (gen_random_uuid()::text, 'finalDecision', 'Penalty', true, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  (gen_random_uuid()::text, 'finalDecision', 'No action required', true, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("group", "value") DO UPDATE SET "enabled" = true, "sortOrder" = EXCLUDED."sortOrder", "updatedAt" = CURRENT_TIMESTAMP;
