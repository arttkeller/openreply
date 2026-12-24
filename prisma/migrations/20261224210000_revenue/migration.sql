-- CreateEnum
CREATE TYPE "RevenueSource" AS ENUM ('INSTAGRAM', 'META_ADS', 'YOUTUBE', 'X', 'FACEBOOK', 'LINKEDIN', 'OTHER', 'DIRECT');

-- CreateEnum
CREATE TYPE "ConversionType" AS ENUM ('LEAD', 'CALL', 'PURCHASE', 'RENEWAL', 'UPGRADE', 'REFUND', 'DISPUTE');

-- CreateTable
CREATE TABLE "Funnel" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "siteUrl" TEXT NOT NULL,
    "instagramAccountId" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'BRL',
    "siteSecret" TEXT NOT NULL,
    "stripeWebhookSecret" TEXT,
    "stripeProductIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excludedContacts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastSiteEventAt" TIMESTAMP(3),
    "lastStripeEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Funnel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Content" (
    "id" TEXT NOT NULL,
    "funnelId" TEXT NOT NULL,
    "source" "RevenueSource" NOT NULL,
    "channel" TEXT,
    "key" TEXT NOT NULL,
    "externalIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "title" TEXT NOT NULL,
    "thumbnailUrl" TEXT,
    "permalink" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Content_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContentMetric" (
    "contentId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "views" INTEGER,
    "reach" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "saved" INTEGER,
    "shares" INTEGER,
    "clicks" INTEGER,
    "spendCents" INTEGER,

    CONSTRAINT "ContentMetric_pkey" PRIMARY KEY ("contentId","date")
);

-- CreateTable
CREATE TABLE "Contact" (
    "id" TEXT NOT NULL,
    "funnelId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "firstSource" "RevenueSource" NOT NULL,
    "firstContentId" TEXT,
    "firstTouchAt" TIMESTAMP(3),
    "lastSource" "RevenueSource" NOT NULL,
    "lastContentId" TEXT,
    "lastTouchAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conversion" (
    "id" TEXT NOT NULL,
    "funnelId" TEXT NOT NULL,
    "contactId" TEXT,
    "type" "ConversionType" NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "subscriptionId" TEXT,
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "amountCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "firstSource" "RevenueSource" NOT NULL,
    "firstContentId" TEXT,
    "lastSource" "RevenueSource" NOT NULL,
    "lastContentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Conversion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StripePayment" (
    "funnelId" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "paymentRef" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StripePayment_pkey" PRIMARY KEY ("funnelId","invoiceId","paymentRef")
);

-- CreateIndex
CREATE INDEX "Funnel_workspaceId_idx" ON "Funnel"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Content_funnelId_source_key_key" ON "Content"("funnelId", "source", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_funnelId_externalId_key" ON "Contact"("funnelId", "externalId");

-- CreateIndex
CREATE INDEX "Conversion_funnelId_occurredAt_idx" ON "Conversion"("funnelId", "occurredAt");

-- CreateIndex
CREATE INDEX "Conversion_funnelId_subscriptionId_idx" ON "Conversion"("funnelId", "subscriptionId");

-- CreateIndex
CREATE INDEX "Conversion_contactId_idx" ON "Conversion"("contactId");

-- CreateIndex
CREATE UNIQUE INDEX "Conversion_funnelId_provider_externalId_key" ON "Conversion"("funnelId", "provider", "externalId");

-- CreateIndex
CREATE INDEX "StripePayment_funnelId_paymentRef_idx" ON "StripePayment"("funnelId", "paymentRef");

-- AddForeignKey
ALTER TABLE "Funnel" ADD CONSTRAINT "Funnel_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Funnel" ADD CONSTRAINT "Funnel_instagramAccountId_fkey" FOREIGN KEY ("instagramAccountId") REFERENCES "InstagramAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Content" ADD CONSTRAINT "Content_funnelId_fkey" FOREIGN KEY ("funnelId") REFERENCES "Funnel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContentMetric" ADD CONSTRAINT "ContentMetric_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "Content"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_funnelId_fkey" FOREIGN KEY ("funnelId") REFERENCES "Funnel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_firstContentId_fkey" FOREIGN KEY ("firstContentId") REFERENCES "Content"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_lastContentId_fkey" FOREIGN KEY ("lastContentId") REFERENCES "Content"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversion" ADD CONSTRAINT "Conversion_funnelId_fkey" FOREIGN KEY ("funnelId") REFERENCES "Funnel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversion" ADD CONSTRAINT "Conversion_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversion" ADD CONSTRAINT "Conversion_firstContentId_fkey" FOREIGN KEY ("firstContentId") REFERENCES "Content"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversion" ADD CONSTRAINT "Conversion_lastContentId_fkey" FOREIGN KEY ("lastContentId") REFERENCES "Content"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StripePayment" ADD CONSTRAINT "StripePayment_funnelId_fkey" FOREIGN KEY ("funnelId") REFERENCES "Funnel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
