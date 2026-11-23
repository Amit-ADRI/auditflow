-- Assignment time and return count per case (used by analytics)
ALTER TABLE "AuditCase" ADD COLUMN "assignedAt" TIMESTAMP(3);
ALTER TABLE "AuditCase" ADD COLUMN "returnCount" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "AuditCase_status_dueDate_idx" ON "AuditCase"("status", "dueDate");

-- Organization settings
CREATE TABLE "Setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Setting_pkey" PRIMARY KEY ("key")
);

-- Reminders already sent
CREATE TABLE "ReminderSent" (
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReminderSent_pkey" PRIMARY KEY ("key")
);
