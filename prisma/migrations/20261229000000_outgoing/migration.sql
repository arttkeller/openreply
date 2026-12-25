-- AlterTable
ALTER TABLE "Funnel" ADD COLUMN "outgoingUrl" TEXT,
ADD COLUMN "outgoingSecret" TEXT,
ADD COLUMN "lastSentAt" TIMESTAMP(3);
