ALTER TYPE "InstagramProvider" ADD VALUE 'CONNECT';
ALTER TABLE "InstagramAccount" ADD COLUMN "connectAccountId" TEXT;
CREATE TABLE "ConnectConnection" (
  "workspaceId" TEXT NOT NULL,
  "apiKey" TEXT NOT NULL,
  "webhookSecret" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConnectConnection_pkey" PRIMARY KEY ("workspaceId"),
  CONSTRAINT "ConnectConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
