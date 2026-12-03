import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { guardApi } from "@/lib/auth/guards";
import { INVENTORY_ROLES, PRICE_APPROVE_ROLES } from "@/lib/auth/roles";
import { DecisionError } from "@/lib/pricing/dynamic/decisions";
import { CHANNEL_NAMES, enabledPublishChannels } from "@/lib/pricing/dynamic/publishing/adapters";
import {
  confirmManualJob, processDueJobs, queueApprovedPrices, restoreWebsitePrice, retryJob,
} from "@/lib/pricing/dynamic/publishing/publisher";

export const maxDuration = 60;

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("QUEUE_APPROVED") }),
  z.object({ action: z.literal("PROCESS") }),
  z.object({ action: z.literal("RETRY"), jobId: z.string().min(1) }),
  z.object({ action: z.literal("CONFIRM_MANUAL"), jobId: z.string().min(1) }),
  z.object({ action: z.literal("RESTORE"), recommendationId: z.string().min(1) }),
]);

/**
 * Publishing controls. Confirming a manual batch only records that someone
 * typed prices into an extranet, so managers can do it; everything that
 * sends or changes a price is admin-only.
 */
export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "We couldn't read that request." }, { status: 400 });
  const body = parsed.data;

  const auth = await guardApi(
    body.action === "CONFIRM_MANUAL" ? INVENTORY_ROLES : PRICE_APPROVE_ROLES,
    "Only admins can publish prices.",
  );
  if ("error" in auth) return auth.error;
  const { user, scope } = auth;
  if (scope) return NextResponse.json({ error: "Publishing is managed portfolio-wide." }, { status: 403 });

  if (body.action !== "CONFIRM_MANUAL" && enabledPublishChannels().length === 0) {
    return NextResponse.json({ error: "Publishing is switched off (PRICE_PUBLISHING_CHANNELS isn't set)." }, { status: 409 });
  }

  try {
    let summary: string;
    let result: Record<string, unknown>;
    let entityId: string | null = null;

    switch (body.action) {
      case "QUEUE_APPROVED": {
        const queued = await queueApprovedPrices({ actorId: user.id });
        const processed = await processDueJobs();
        result = { ...queued, ...processed };
        summary = `Queued ${queued.nights} approved price${queued.nights === 1 ? "" : "s"} in ${queued.jobs} batch${queued.jobs === 1 ? "" : "es"}`;
        break;
      }
      case "PROCESS": {
        result = await processDueJobs();
        summary = `Processed the publishing queue (${result.published} sent, ${result.failed} failed)`;
        break;
      }
      case "RETRY": {
        await retryJob(body.jobId);
        result = await processDueJobs();
        entityId = body.jobId;
        summary = "Retried a failed publishing batch";
        break;
      }
      case "CONFIRM_MANUAL": {
        const job = await db.priceSyncJob.findUnique({
          where: { id: body.jobId },
          select: { channel: true, property: { select: { name: true } } },
        });
        if (!job) return NextResponse.json({ error: "That batch no longer exists." }, { status: 404 });
        const confirmed = await confirmManualJob(body.jobId);
        result = confirmed;
        entityId = body.jobId;
        summary = `${confirmed.nights} ${CHANNEL_NAMES[job.channel]} price${confirmed.nights === 1 ? "" : "s"} for ${job.property.name} marked as entered by ${user.name}`;
        break;
      }
      case "RESTORE": {
        const restored = await restoreWebsitePrice(body.recommendationId, user);
        const processed = await processDueJobs();
        result = { ...restored, ...processed };
        entityId = body.recommendationId;
        summary = `Website price restored to ₹${restored.price}`;
        break;
      }
    }

    await db.auditLog.create({
      data: {
        userId: user.id,
        userName: user.name,
        action: `PRICE_PUBLISH_${body.action}`,
        entityType: body.action === "RESTORE" ? "PriceRecommendation" : "PriceSyncJob",
        entityId,
        summary,
        metadata: JSON.parse(JSON.stringify(result)),
      },
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof DecisionError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("[pricing] publish action failed:", error);
    return NextResponse.json({ error: "That didn't work. It's been logged - try again shortly." }, { status: 500 });
  }
}
