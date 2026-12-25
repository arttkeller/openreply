-- Only adds: the read-only role, the workspace each person opened last and the
-- address of the public panel of a business.
ALTER TYPE "WorkspaceRole" ADD VALUE 'VIEWER';

ALTER TABLE "WorkspaceMember" ADD COLUMN "openedAt" TIMESTAMP(3);

ALTER TABLE "Funnel" ADD COLUMN "publicToken" TEXT;

CREATE UNIQUE INDEX "Funnel_publicToken_key" ON "Funnel"("publicToken");
