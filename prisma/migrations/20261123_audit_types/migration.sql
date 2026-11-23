-- Audit types and case dates (for year / month filtering)
CREATE TYPE "AuditType" AS ENUM ('MEDICAL_AUDIT', 'MORTALITY_AUDIT', 'TELE_AUDIT', 'PRE_AUTH_AUDIT', 'CPD_AUDIT', 'HOSPITAL_CASE_AUDIT');

ALTER TABLE "AuditBatch" ADD COLUMN "type" "AuditType" NOT NULL DEFAULT 'MEDICAL_AUDIT';
ALTER TABLE "AuditCase" ADD COLUMN "auditType" "AuditType" NOT NULL DEFAULT 'MEDICAL_AUDIT';
ALTER TABLE "AuditCase" ADD COLUMN "caseDate" DATE;

CREATE INDEX "AuditBatch_type_uploadedAt_idx" ON "AuditBatch"("type", "uploadedAt");
CREATE INDEX "AuditCase_auditType_caseDate_idx" ON "AuditCase"("auditType", "caseDate");
CREATE INDEX "AuditCase_doctorId_auditType_caseDate_idx" ON "AuditCase"("doctorId", "auditType", "caseDate");

-- Assignments: N cases of one audit type given to one doctor, with a due date
CREATE TABLE "CaseAssignment" (
    "id" TEXT NOT NULL,
    "auditType" "AuditType" NOT NULL,
    "doctorId" TEXT NOT NULL,
    "caseCount" INTEGER NOT NULL,
    "dueDate" DATE NOT NULL,
    "reason" TEXT,
    "fromDoctorId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CaseAssignment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CaseAssignment_auditType_doctorId_idx" ON "CaseAssignment"("auditType", "doctorId");
CREATE INDEX "CaseAssignment_doctorId_dueDate_idx" ON "CaseAssignment"("doctorId", "dueDate");
ALTER TABLE "CaseAssignment" ADD CONSTRAINT "CaseAssignment_doctorId_fkey" FOREIGN KEY ("doctorId") REFERENCES "Doctor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CaseAssignment" ADD CONSTRAINT "CaseAssignment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AuditCase" ADD COLUMN "assignmentId" TEXT;
ALTER TABLE "AuditCase" ADD COLUMN "dueDate" DATE;
CREATE INDEX "AuditCase_assignmentId_idx" ON "AuditCase"("assignmentId");
ALTER TABLE "AuditCase" ADD CONSTRAINT "AuditCase_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "CaseAssignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
