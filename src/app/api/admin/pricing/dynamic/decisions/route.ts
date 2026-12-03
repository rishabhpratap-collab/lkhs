import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { guardApi } from "@/lib/auth/guards";
import { PRICE_APPROVE_ROLES } from "@/lib/auth/roles";
import {
  approveEdited, approveOrReject, DecisionError, MAX_BULK, undoDecision,
} from "@/lib/pricing/dynamic/decisions";
import { enabledPublishChannels } from "@/lib/pricing/dynamic/publishing/adapters";
import { processDueJobs, queueApprovedPrices } from "@/lib/pricing/dynamic/publishing/publisher";

/**
 * Approved prices go straight into the publishing queue when publishing is
 * switched on. The approval is already saved by now, so a hiccup here only
 * delays publishing - the worker's sweep picks the queue up again.
 */
async function publishApproved(body: { action: string; recommendationIds?: string[]; recommendationId?: string; propertyId?: string }, actorId: string) {
  if (enabledPublishChannels().length === 0) return { enabled: false };
  try {
    let propertyIds: string[];
    if (body.propertyId) {
      propertyIds = [body.propertyId];
    } else {
      const ids = body.recommendationIds ?? (body.recommendationId ? [body.recommendationId] : []);
      const recs = await db.priceRecommendation.findMany({ where: { id: { in: ids } }, select: { propertyId: true } });
      propertyIds = [...new Set(recs.map((r) => r.propertyId))];
    }
    const queued = await queueApprovedPrices({ propertyIds, actorId });
    const processed = await processDueJobs();
    return { enabled: true, queued: queued.nights, published: processed.published, failed: processed.failed + processed.retrying };
  } catch (error) {
    console.error("[pricing] publish after approval failed:", error);
    return { enabled: true, error: "Approved, but publishing hit a problem - it will retry automatically." };
  }
}

const ids = z
  .array(z.string().min(1))
  .min(1, "Select at least one night.")
  .max(MAX_BULK, `Select at most ${MAX_BULK} nights at a time.`);
const note = z.string().trim().max(500).optional();

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("APPROVE"), recommendationIds: ids, note }),
  z.object({ action: z.literal("REJECT"), recommendationIds: ids, note }),
  z.object({ action: z.literal("APPROVE_ALL"), propertyId: z.string().min(1), note }),
  z.object({
    action: z.literal("EDIT_AND_APPROVE"),
    recommendationId: z.string().min(1),
    price: z.number().positive("Enter a price above zero."),
    note,
  }),
  z.object({ action: z.literal("UNDO"), recommendationId: z.string().min(1), note }),
]);

const PAST_TENSE = {
  APPROVE: "approved",
  REJECT: "rejected",
  APPROVE_ALL: "approved",
  EDIT_AND_APPROVE: "approved at an edited price",
  UNDO: "returned to review",
} as const;

/**
 * Approve, reject, edit or undo pricing recommendations. Admin-only: this is
 * the step that allows a price to be published.
 */
export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "We couldn't read that request." },
      { status: 400 },
    );
  }
  const auth = await guardApi(PRICE_APPROVE_ROLES, "Only admins can approve prices.");
  if ("error" in auth) return auth.error;
  const { user } = auth;
  const body = parsed.data;

  try {
    let result: { decided: number; skipped: number };
    let propertyId: string | null = null;

    switch (body.action) {
      case "APPROVE":
      case "REJECT":
        result = await approveOrReject(body.action, { recommendationIds: body.recommendationIds }, user, body.note);
        break;
      case "APPROVE_ALL":
        propertyId = body.propertyId;
        result = await approveOrReject("APPROVE", { propertyId: body.propertyId, allPending: true }, user, body.note);
        break;
      case "EDIT_AND_APPROVE":
        result = await approveEdited(body.recommendationId, body.price, user, body.note);
        break;
      case "UNDO":
        result = await undoDecision(body.recommendationId, user, body.note);
        break;
    }

    if (result.decided > 0) {
      const property = propertyId
        ? await db.property.findUnique({ where: { id: propertyId }, select: { name: true } })
        : null;
      await db.auditLog.create({
        data: {
          userId: user.id,
          userName: user.name,
          action: `PRICE_${body.action}`,
          entityType: "PriceRecommendation",
          entityId: "recommendationId" in body ? body.recommendationId : null,
          summary: `${result.decided} night${result.decided === 1 ? "" : "s"} ${PAST_TENSE[body.action]}${property ? ` for ${property.name}` : ""}${"price" in body ? ` at ₹${body.price}` : ""}`,
          metadata: { request: body, result },
        },
      });
    }

    const approved = result.decided > 0 && body.action !== "REJECT" && body.action !== "UNDO";
    const publishing = approved ? await publishApproved(body, user.id) : null;
    return NextResponse.json({ ...result, publishing });
  } catch (error) {
    if (error instanceof DecisionError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("[pricing] decision failed:", error);
    return NextResponse.json({ error: "That didn't save. Refresh and try again." }, { status: 500 });
  }
}
