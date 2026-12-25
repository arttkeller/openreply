-- CreateTable
CREATE TABLE "Visit" (
    "id" TEXT NOT NULL,
    "funnelId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "path" TEXT NOT NULL,
    "source" "RevenueSource" NOT NULL,
    "contentId" TEXT,
    "referrerHost" TEXT,
    "visitorId" TEXT,
    "arrivedAt" TIMESTAMP(3),

    CONSTRAINT "Visit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Visit_funnelId_date_idx" ON "Visit"("funnelId", "date");

-- CreateIndex
CREATE INDEX "Visit_contentId_idx" ON "Visit"("contentId");

-- CreateIndex
CREATE INDEX "Visit_visitorId_idx" ON "Visit"("visitorId");

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN "visitorId" TEXT;

-- CreateIndex
CREATE INDEX "Contact_visitorId_idx" ON "Contact"("visitorId");

-- AddForeignKey
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_funnelId_fkey" FOREIGN KEY ("funnelId") REFERENCES "Funnel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "Content"("id") ON DELETE SET NULL ON UPDATE CASCADE;

