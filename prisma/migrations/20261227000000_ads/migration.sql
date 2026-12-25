-- AlterTable
ALTER TABLE "Funnel" ADD COLUMN "adsAccountId" TEXT,
ADD COLUMN "adsToken" TEXT,
ADD COLUMN "lastAdsReadAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "AdMetric" (
    "funnelId" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "contentId" TEXT NOT NULL,
    "spendCents" INTEGER NOT NULL,
    "impressions" INTEGER NOT NULL,
    "clicks" INTEGER NOT NULL,

    CONSTRAINT "AdMetric_pkey" PRIMARY KEY ("funnelId","adId","date")
);

-- CreateIndex
CREATE INDEX "AdMetric_contentId_idx" ON "AdMetric"("contentId");

-- AddForeignKey
ALTER TABLE "AdMetric" ADD CONSTRAINT "AdMetric_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "Content"("id") ON DELETE CASCADE ON UPDATE CASCADE;
