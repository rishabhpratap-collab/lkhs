-- CreateEnum
CREATE TYPE "PricingRunTrigger" AS ENUM ('SCHEDULED', 'MANUAL', 'BOOKING_CHANGE');

-- CreateEnum
CREATE TYPE "PricingRunStatus" AS ENUM ('RUNNING', 'SUCCESS', 'FAILED');

-- CreateEnum
CREATE TYPE "DemandLevel" AS ENUM ('LOW', 'MODERATE', 'HIGH', 'VERY_HIGH');

-- CreateEnum
CREATE TYPE "RecommendationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED', 'UNCHANGED', 'LOCKED', 'BOOKED');

-- CreateEnum
CREATE TYPE "PriceDecisionAction" AS ENUM ('APPROVE', 'EDIT_AND_APPROVE', 'REJECT', 'UNDO');

-- CreateEnum
CREATE TYPE "PriceSource" AS ENUM ('DYNAMIC', 'MANUAL', 'UNDO');

-- CreateEnum
CREATE TYPE "PricePublishStatus" AS ENUM ('QUEUED', 'SENT', 'VERIFIED', 'FAILED', 'MANUAL_PENDING', 'MANUAL_CONFIRMED');

-- CreateEnum
CREATE TYPE "PriceSyncStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'MANUAL_PENDING', 'CANCELLED');

-- CreateEnum
CREATE TYPE "EventImpact" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'VERY_HIGH');

-- CreateEnum
CREATE TYPE "Confidence" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "EventRecurrence" AS ENUM ('NONE', 'YEARLY');

-- AlterEnum
ALTER TYPE "ChannelCode" ADD VALUE 'MAKEMYTRIP';

-- AlterTable
ALTER TABLE "ChannelSyncLog" ADD COLUMN     "priceSyncJobId" TEXT;

-- CreateTable
CREATE TABLE "PricingSettings" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "minPrice" DECIMAL(12,2) NOT NULL,
    "maxPrice" DECIMAL(12,2) NOT NULL,
    "minStay" INTEGER NOT NULL DEFAULT 1,
    "roundingStep" INTEGER NOT NULL DEFAULT 50,
    "maxChangePct" DECIMAL(5,2) NOT NULL DEFAULT 15,
    "maxPremiumPct" DECIMAL(5,2) NOT NULL DEFAULT 40,
    "maxDiscountPct" DECIMAL(5,2) NOT NULL DEFAULT 30,
    "config" JSONB NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PricingRun" (
    "id" TEXT NOT NULL,
    "trigger" "PricingRunTrigger" NOT NULL,
    "status" "PricingRunStatus" NOT NULL DEFAULT 'RUNNING',
    "engineVersion" TEXT NOT NULL,
    "asOfDate" DATE NOT NULL,
    "triggeredById" TEXT,
    "summary" JSONB,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "PricingRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceRecommendation" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "basePrice" DECIMAL(12,2) NOT NULL,
    "currentPrice" DECIMAL(12,2) NOT NULL,
    "recommendedPrice" DECIMAL(12,2) NOT NULL,
    "demandScore" INTEGER NOT NULL,
    "demandLevel" "DemandLevel" NOT NULL,
    "occupancyPct" DECIMAL(5,2),
    "factors" JSONB NOT NULL,
    "inputsHash" TEXT NOT NULL,
    "status" "RecommendationStatus" NOT NULL,
    "decidedPrice" DECIMAL(12,2),
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PriceRecommendation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceDecision" (
    "id" TEXT NOT NULL,
    "recommendationId" TEXT NOT NULL,
    "action" "PriceDecisionAction" NOT NULL,
    "price" DECIMAL(12,2),
    "note" TEXT,
    "userId" TEXT,
    "userName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PriceDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceLock" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "price" DECIMAL(12,2),
    "reason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "releasedById" TEXT,

    CONSTRAINT "PriceLock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceHistory" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "channel" "ChannelCode" NOT NULL,
    "date" DATE NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "previousPrice" DECIMAL(12,2),
    "source" "PriceSource" NOT NULL,
    "recommendationId" TEXT,
    "syncJobId" TEXT,
    "publishStatus" "PricePublishStatus" NOT NULL DEFAULT 'QUEUED',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PriceHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceSyncJob" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "channel" "ChannelCode" NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "PriceSyncStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextAttemptAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PriceSyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LocalEvent" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "location" TEXT NOT NULL DEFAULT 'Indore',
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "impact" "EventImpact" NOT NULL DEFAULT 'MEDIUM',
    "adjustmentPct" DECIMAL(5,2) NOT NULL,
    "confidence" "Confidence" NOT NULL DEFAULT 'MEDIUM',
    "propertyTypes" "PropertyType"[] DEFAULT ARRAY[]::"PropertyType"[],
    "recurrence" "EventRecurrence" NOT NULL DEFAULT 'NONE',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LocalEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Competitor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "propertyType" "PropertyType" NOT NULL DEFAULT 'APARTMENT',
    "locationArea" TEXT NOT NULL,
    "maxGuests" INTEGER NOT NULL,
    "bedrooms" INTEGER,
    "listingUrl" TEXT,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Competitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetitorRate" (
    "id" TEXT NOT NULL,
    "competitorId" TEXT NOT NULL,
    "stayDate" DATE NOT NULL,
    "observedOn" DATE NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "minStay" INTEGER,
    "source" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompetitorRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PricingSettings_propertyId_key" ON "PricingSettings"("propertyId");

-- CreateIndex
CREATE INDEX "PricingRun_startedAt_idx" ON "PricingRun"("startedAt");

-- CreateIndex
CREATE INDEX "PricingRun_status_idx" ON "PricingRun"("status");

-- CreateIndex
CREATE INDEX "PriceRecommendation_propertyId_date_status_idx" ON "PriceRecommendation"("propertyId", "date", "status");

-- CreateIndex
CREATE INDEX "PriceRecommendation_status_idx" ON "PriceRecommendation"("status");

-- CreateIndex
CREATE UNIQUE INDEX "PriceRecommendation_runId_propertyId_date_key" ON "PriceRecommendation"("runId", "propertyId", "date");

-- CreateIndex
CREATE INDEX "PriceDecision_recommendationId_idx" ON "PriceDecision"("recommendationId");

-- CreateIndex
CREATE INDEX "PriceDecision_createdAt_idx" ON "PriceDecision"("createdAt");

-- CreateIndex
CREATE INDEX "PriceLock_propertyId_startDate_endDate_idx" ON "PriceLock"("propertyId", "startDate", "endDate");

-- CreateIndex
CREATE INDEX "PriceHistory_propertyId_channel_date_createdAt_idx" ON "PriceHistory"("propertyId", "channel", "date", "createdAt");

-- CreateIndex
CREATE INDEX "PriceHistory_syncJobId_idx" ON "PriceHistory"("syncJobId");

-- CreateIndex
CREATE UNIQUE INDEX "PriceSyncJob_idempotencyKey_key" ON "PriceSyncJob"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PriceSyncJob_status_nextAttemptAt_idx" ON "PriceSyncJob"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "PriceSyncJob_propertyId_idx" ON "PriceSyncJob"("propertyId");

-- CreateIndex
CREATE INDEX "LocalEvent_startDate_endDate_idx" ON "LocalEvent"("startDate", "endDate");

-- CreateIndex
CREATE INDEX "CompetitorRate_stayDate_idx" ON "CompetitorRate"("stayDate");

-- CreateIndex
CREATE UNIQUE INDEX "CompetitorRate_competitorId_stayDate_observedOn_source_key" ON "CompetitorRate"("competitorId", "stayDate", "observedOn", "source");

-- CreateIndex
CREATE INDEX "ChannelSyncLog_priceSyncJobId_idx" ON "ChannelSyncLog"("priceSyncJobId");

-- AddForeignKey
ALTER TABLE "PricingSettings" ADD CONSTRAINT "PricingSettings_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PricingSettings" ADD CONSTRAINT "PricingSettings_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PricingRun" ADD CONSTRAINT "PricingRun_triggeredById_fkey" FOREIGN KEY ("triggeredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceRecommendation" ADD CONSTRAINT "PriceRecommendation_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PricingRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceRecommendation" ADD CONSTRAINT "PriceRecommendation_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceRecommendation" ADD CONSTRAINT "PriceRecommendation_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceDecision" ADD CONSTRAINT "PriceDecision_recommendationId_fkey" FOREIGN KEY ("recommendationId") REFERENCES "PriceRecommendation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceDecision" ADD CONSTRAINT "PriceDecision_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceLock" ADD CONSTRAINT "PriceLock_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceLock" ADD CONSTRAINT "PriceLock_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceLock" ADD CONSTRAINT "PriceLock_releasedById_fkey" FOREIGN KEY ("releasedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceHistory" ADD CONSTRAINT "PriceHistory_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceHistory" ADD CONSTRAINT "PriceHistory_recommendationId_fkey" FOREIGN KEY ("recommendationId") REFERENCES "PriceRecommendation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceHistory" ADD CONSTRAINT "PriceHistory_syncJobId_fkey" FOREIGN KEY ("syncJobId") REFERENCES "PriceSyncJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceHistory" ADD CONSTRAINT "PriceHistory_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceSyncJob" ADD CONSTRAINT "PriceSyncJob_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PriceSyncJob" ADD CONSTRAINT "PriceSyncJob_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocalEvent" ADD CONSTRAINT "LocalEvent_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitorRate" ADD CONSTRAINT "CompetitorRate_competitorId_fkey" FOREIGN KEY ("competitorId") REFERENCES "Competitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitorRate" ADD CONSTRAINT "CompetitorRate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelSyncLog" ADD CONSTRAINT "ChannelSyncLog_priceSyncJobId_fkey" FOREIGN KEY ("priceSyncJobId") REFERENCES "PriceSyncJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

