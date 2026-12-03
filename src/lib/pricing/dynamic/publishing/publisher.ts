import { createHash } from "node:crypto";
import { Prisma, type ChannelCode, type PriceSyncJob, type User } from "@prisma/client";
import { db } from "@/lib/db";
import { addDays, toISODate } from "@/lib/dates";
import { DecisionError } from "../decisions";
import { HORIZON_DAYS } from "../config";
import { livePrices } from "../run";
import { todayInZone } from "../time";
import {
  enabledPublishChannels, getPriceAdapter, MANUAL_CHANNELS,
  type PriceChannelAdapter, type PublishContext, type PublishNight,
} from "./adapters";

/**
 * Turns approved recommendations into published prices.
 *
 * The queue is the PriceSyncJob table itself (an outbox), so nothing is lost
 * if Redis or the worker is down - the worker, the "Process now" button and
 * the approval request itself all just call processDueJobs().
 *
 * Safety rules:
 * - Only APPROVED recommendations are ever queued, and only to channels named
 *   in PRICE_PUBLISHING_CHANNELS.
 * - Each batch has an idempotency key (property + channel + nights + prices),
 *   so the same approvals can't be queued twice.
 * - A job is claimed with one conditional UPDATE before it's worked on, so two
 *   processors can't send it at the same time.
 * - A night only goes out if its price is still the newest one queued for that
 *   channel: an old job retried late can't overwrite a newer approval.
 * - Website writes are read back and only then marked Published.
 */

const MAX_ATTEMPTS = 5;
/** Wait before attempt 2, 3, 4, 5. */
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
const STALE_RUNNING_MS = 10 * 60_000;
/** Most jobs worked through in one go - a simple rate limit on publishing. */
export const PROCESS_LIMIT = 25;

type Actor = Pick<User, "id" | "name">;

function keyFor(parts: string[]) {
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

/** Channels a property can be published to: the website plus any OTA it's mapped to. */
async function targetsFor(propertyIds: string[], enabled: ChannelCode[]) {
  const links = await db.channelProperty.findMany({
    where: { propertyId: { in: propertyIds }, channel: { code: { in: MANUAL_CHANNELS } } },
    select: { propertyId: true, externalListingId: true, channel: { select: { code: true } } },
  });
  const targets = new Map<string, { channel: ChannelCode; externalListingId: string | null }[]>();
  for (const id of propertyIds) {
    const list: { channel: ChannelCode; externalListingId: string | null }[] = [];
    if (enabled.includes("WEBSITE")) list.push({ channel: "WEBSITE", externalListingId: null });
    for (const l of links.filter((x) => x.propertyId === id && enabled.includes(x.channel.code))) {
      list.push({ channel: l.channel.code, externalListingId: l.externalListingId });
    }
    targets.set(id, list);
  }
  return targets;
}

/**
 * Queues every approved, not-yet-queued price for tonight onwards. Safe to
 * call as often as you like: anything already queued is skipped.
 */
export async function queueApprovedPrices(opts: {
  propertyIds?: string[];
  actorId?: string | null;
  channels?: ChannelCode[];
} = {}) {
  const enabled = opts.channels ?? enabledPublishChannels();
  if (enabled.length === 0) return { jobs: 0, nights: 0 };
  const today = todayInZone();

  const approved = await db.priceRecommendation.findMany({
    where: {
      status: "APPROVED",
      decidedPrice: { not: null },
      date: { gte: today },
      ...(opts.propertyIds ? { propertyId: { in: opts.propertyIds } } : {}),
    },
    orderBy: { date: "asc" },
    select: { id: true, propertyId: true, date: true, decidedPrice: true, history: { select: { channel: true } } },
  });
  if (approved.length === 0) return { jobs: 0, nights: 0 };

  const propertyIds = [...new Set(approved.map((r) => r.propertyId))];
  const targets = await targetsFor(propertyIds, enabled);
  let jobs = 0;
  let nights = 0;

  for (const propertyId of propertyIds) {
    const recs = approved.filter((r) => r.propertyId === propertyId);
    const property = await db.property.findUniqueOrThrow({
      where: { id: propertyId },
      include: {
        pricingRules: { where: { isActive: true } },
        dailyRates: { where: { date: { gte: today, lte: addDays(today, HORIZON_DAYS + 1) } } },
      },
    });
    const live = livePrices(property, today, HORIZON_DAYS + 1);
    const overrides = new Map(property.dailyRates.map((d) => [toISODate(d.date), Number(d.price)]));

    for (const target of targets.get(propertyId) ?? []) {
      const pending = recs.filter((r) => !r.history.some((h) => h.channel === target.channel));
      if (pending.length === 0) continue;

      const previous = await previousPublished(propertyId, target.channel, pending.map((r) => r.date));
      const payloadNights: PublishNight[] = pending.map((r) => {
        const date = toISODate(r.date);
        return {
          date,
          price: Number(r.decidedPrice),
          recommendationId: r.id,
          previousOverride: target.channel === "WEBSITE" ? overrides.get(date) ?? null : null,
        };
      });
      const idempotencyKey = keyFor([
        propertyId, target.channel, ...payloadNights.map((n) => `${n.date}:${n.price}:${n.recommendationId}`),
      ]);
      const manual = target.channel !== "WEBSITE";

      const created = await createJob({
        propertyId,
        channel: target.channel,
        idempotencyKey,
        actorId: opts.actorId ?? null,
        payload: { externalListingId: target.externalListingId, nights: payloadNights },
        history: payloadNights.map((n) => ({
          date: n.date,
          price: n.price,
          previousPrice:
            target.channel === "WEBSITE" ? live.get(n.date) ?? null : previous.get(n.date) ?? null,
          recommendationId: n.recommendationId,
          source: "DYNAMIC" as const,
          publishStatus: manual ? ("MANUAL_PENDING" as const) : ("QUEUED" as const),
        })),
      });
      if (created) {
        jobs++;
        nights += payloadNights.length;
      }
    }
  }
  return { jobs, nights };
}

/** Last price that actually reached a channel for each night, if any. */
async function previousPublished(propertyId: string, channel: ChannelCode, dates: Date[]) {
  const rows = await db.priceHistory.findMany({
    where: { propertyId, channel, date: { in: dates }, publishStatus: { in: ["VERIFIED", "MANUAL_CONFIRMED", "SENT"] } },
    orderBy: { createdAt: "desc" },
    select: { date: true, price: true },
  });
  const out = new Map<string, number>();
  for (const r of rows) if (!out.has(toISODate(r.date))) out.set(toISODate(r.date), Number(r.price));
  return out;
}

type NewHistory = {
  date: string;
  price: number;
  previousPrice: number | null;
  recommendationId: string | null;
  source: "DYNAMIC" | "MANUAL" | "UNDO";
  publishStatus: "QUEUED" | "MANUAL_PENDING";
};

/**
 * Creates the job and its history rows together. Older prices for the same
 * nights and channel that haven't gone out yet are marked SUPERSEDED, so they
 * can never be sent after this one. Returns null if this exact batch exists.
 */
async function createJob(input: {
  propertyId: string;
  channel: ChannelCode;
  idempotencyKey: string;
  actorId: string | null;
  payload: { externalListingId: string | null; nights: PublishNight[] };
  history: NewHistory[];
}) {
  try {
    return await db.$transaction(async (tx) => {
      const dates = input.history.map((h) => new Date(`${h.date}T00:00:00Z`));
      await tx.priceHistory.updateMany({
        where: {
          propertyId: input.propertyId,
          channel: input.channel,
          date: { in: dates },
          publishStatus: { in: ["QUEUED", "FAILED", "MANUAL_PENDING"] },
        },
        data: { publishStatus: "SUPERSEDED" },
      });
      // A manual batch whose every night has just been replaced has nothing
      // left for anyone to enter - close it rather than leave it on the list.
      await tx.$executeRaw`
        UPDATE "PriceSyncJob" j SET status = 'CANCELLED', "updatedAt" = now(),
          "lastError" = 'Replaced by newer prices before it was entered.'
        WHERE j."propertyId" = ${input.propertyId}
          AND j.channel = ${input.channel}::"ChannelCode"
          AND j.status = 'MANUAL_PENDING'
          AND NOT EXISTS (
            SELECT 1 FROM "PriceHistory" h WHERE h."syncJobId" = j.id AND h."publishStatus" = 'MANUAL_PENDING'
          )`;
      const job = await tx.priceSyncJob.create({
        data: {
          propertyId: input.propertyId,
          channel: input.channel,
          idempotencyKey: input.idempotencyKey,
          payload: input.payload as unknown as Prisma.InputJsonValue,
          // Manual channels have nothing to send - the batch waits for a person.
          status: input.channel === "WEBSITE" ? "QUEUED" : "MANUAL_PENDING",
          createdById: input.actorId,
        },
      });
      await tx.priceHistory.createMany({
        data: input.history.map((h) => ({
          propertyId: input.propertyId,
          channel: input.channel,
          date: new Date(`${h.date}T00:00:00Z`),
          price: h.price,
          previousPrice: h.previousPrice,
          source: h.source,
          recommendationId: h.recommendationId,
          syncJobId: job.id,
          publishStatus: h.publishStatus,
          createdById: input.actorId,
        })),
      });
      return job;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }
}

/**
 * Works through queued jobs that are due, oldest first. Channels no longer
 * enabled are left alone (they wait, they don't go out).
 */
export async function processDueJobs(opts: {
  limit?: number;
  now?: Date;
  channels?: ChannelCode[];
  adapters?: Partial<Record<ChannelCode, PriceChannelAdapter>>;
} = {}) {
  const now = opts.now ?? new Date();
  const enabled = opts.channels ?? enabledPublishChannels();
  const result = { processed: 0, published: 0, failed: 0, retrying: 0 };
  if (enabled.length === 0) return result;

  // A job left RUNNING by a crashed process goes back in the queue.
  await db.priceSyncJob.updateMany({
    where: { status: "RUNNING", updatedAt: { lt: new Date(now.getTime() - STALE_RUNNING_MS) } },
    data: { status: "QUEUED", lastError: "Interrupted - retrying." },
  });

  const due = await db.priceSyncJob.findMany({
    where: {
      status: "QUEUED",
      channel: { in: enabled },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
    },
    orderBy: { createdAt: "asc" },
    take: opts.limit ?? PROCESS_LIMIT,
  });

  for (const candidate of due) {
    const { count } = await db.priceSyncJob.updateMany({
      where: { id: candidate.id, status: "QUEUED" },
      data: { status: "RUNNING", attempts: { increment: 1 } },
    });
    if (count === 0) continue; // someone else claimed it
    result.processed++;
    const outcome = await runJob({ ...candidate, attempts: candidate.attempts + 1 }, now, opts.adapters);
    result[outcome]++;
  }
  return result;
}

async function runJob(
  job: PriceSyncJob,
  now: Date,
  adapters?: Partial<Record<ChannelCode, PriceChannelAdapter>>,
): Promise<"published" | "failed" | "retrying"> {
  const payload = job.payload as unknown as { externalListingId: string | null; nights: PublishNight[] };
  const today = toISODate(todayInZone(now));

  // Only nights whose price is still the newest one for this channel.
  const history = await db.priceHistory.findMany({ where: { syncJobId: job.id } });
  const live = history.filter((h) => h.publishStatus === "QUEUED" || h.publishStatus === "FAILED");
  const stillCurrent = new Set<string>();
  for (const h of live) {
    const date = toISODate(h.date);
    if (date < today) continue;
    const newer = await db.priceHistory.count({
      where: { propertyId: h.propertyId, channel: h.channel, date: h.date, createdAt: { gt: h.createdAt } },
    });
    if (newer === 0) stillCurrent.add(date);
  }
  const dropped = live.filter((h) => !stillCurrent.has(toISODate(h.date))).map((h) => h.id);
  if (dropped.length) {
    await db.priceHistory.updateMany({ where: { id: { in: dropped } }, data: { publishStatus: "SUPERSEDED" } });
  }

  const nights = payload.nights.filter((n) => stillCurrent.has(n.date));
  if (nights.length === 0) {
    await db.priceSyncJob.update({
      where: { id: job.id },
      data: { status: "SUCCEEDED", lastError: "Nothing left to send - replaced by newer prices or the nights passed." },
    });
    return "published";
  }

  const ctx: PublishContext = {
    propertyId: job.propertyId,
    channel: job.channel,
    externalListingId: payload.externalListingId,
    nights,
  };
  const adapter = adapters?.[job.channel] ?? getPriceAdapter(job.channel);
  const ids = live.filter((h) => stillCurrent.has(toISODate(h.date))).map((h) => h.id);

  let message: string;
  let retryable = true;
  try {
    const outcome = await adapter.publish(ctx);
    if (outcome.kind === "manual") {
      await db.$transaction([
        db.priceSyncJob.update({ where: { id: job.id }, data: { status: "MANUAL_PENDING", lastError: null } }),
        db.priceHistory.updateMany({ where: { id: { in: ids } }, data: { publishStatus: "MANUAL_PENDING" } }),
      ]);
      await logSync(job, "SUCCESS", outcome.message);
      return "published";
    }
    if (outcome.kind === "published") {
      await db.priceHistory.updateMany({ where: { id: { in: ids } }, data: { publishStatus: "SENT" } });
      const check = adapter.verify ? await adapter.verify(ctx) : { ok: true, message: "Sent (this channel can't be read back)." };
      if (check.ok) {
        await db.$transaction([
          db.priceSyncJob.update({
            where: { id: job.id },
            data: { status: "SUCCEEDED", lastError: null, verifiedAt: adapter.verify ? new Date() : null },
          }),
          db.priceHistory.updateMany({
            where: { id: { in: ids } },
            data: { publishStatus: adapter.verify ? "VERIFIED" : "SENT" },
          }),
        ]);
        await logSync(job, "SUCCESS", `${outcome.message} ${check.message}`);
        return "published";
      }
      message = check.message;
    } else {
      message = outcome.message;
      retryable = outcome.retryable;
    }
  } catch (error) {
    message = error instanceof Error ? error.message.slice(0, 500) : "Unknown error";
  }

  const giveUp = !retryable || job.attempts >= MAX_ATTEMPTS;
  await db.$transaction([
    db.priceSyncJob.update({
      where: { id: job.id },
      data: giveUp
        ? { status: "FAILED", lastError: message, nextAttemptAt: null }
        : { status: "QUEUED", lastError: message, nextAttemptAt: new Date(now.getTime() + BACKOFF_MS[job.attempts - 1]) },
    }),
    db.priceHistory.updateMany({
      where: { id: { in: ids } },
      data: { publishStatus: giveUp ? "FAILED" : "QUEUED" },
    }),
  ]);
  await logSync(job, "ERROR", message);
  return giveUp ? "failed" : "retrying";
}

/** Mirrors the outcome into the channel's sync log when the property is mapped to it. */
async function logSync(job: PriceSyncJob, status: "SUCCESS" | "ERROR", message: string) {
  const link = await db.channelProperty.findFirst({
    where: { propertyId: job.propertyId, channel: { code: job.channel } },
    select: { id: true },
  });
  if (!link) return;
  await db.channelSyncLog.create({
    data: {
      channelPropertyId: link.id,
      direction: "PUSH",
      status,
      message: `Prices: ${message}`.slice(0, 1000),
      finishedAt: new Date(),
      priceSyncJobId: job.id,
    },
  });
}

/** Puts a job that gave up back in the queue, with a fresh set of attempts. */
export async function retryJob(jobId: string) {
  const { count } = await db.priceSyncJob.updateMany({
    where: { id: jobId, status: "FAILED" },
    data: { status: "QUEUED", attempts: 0, nextAttemptAt: null },
  });
  if (count === 0) throw new DecisionError("Only a failed job can be retried.", 409);
  await db.priceHistory.updateMany({ where: { syncJobId: jobId, publishStatus: "FAILED" }, data: { publishStatus: "QUEUED" } });
}

/** Someone has typed these prices into the channel's extranet. */
export async function confirmManualJob(jobId: string) {
  return db.$transaction(async (tx) => {
    const { count } = await tx.priceSyncJob.updateMany({
      where: { id: jobId, status: "MANUAL_PENDING" },
      data: { status: "SUCCEEDED", verifiedAt: new Date(), lastError: null },
    });
    if (count === 0) throw new DecisionError("That batch has already been confirmed.", 409);
    const { count: nights } = await tx.priceHistory.updateMany({
      where: { syncJobId: jobId, publishStatus: "MANUAL_PENDING" },
      data: { publishStatus: "MANUAL_CONFIRMED" },
    });
    return { nights };
  });
}

/**
 * Puts a night's website price back to what it was before a dynamic price
 * was published - the earlier set price, or the website's own rules if there
 * wasn't one. Goes through the same queue, verified the same way.
 */
export async function restoreWebsitePrice(recommendationId: string, actor: Actor) {
  if (!enabledPublishChannels().includes("WEBSITE")) {
    throw new DecisionError("Website publishing is switched off, so there's nothing to restore.", 409);
  }
  const published = await db.priceHistory.findFirst({
    where: { recommendationId, channel: "WEBSITE", publishStatus: "VERIFIED", source: "DYNAMIC" },
    orderBy: { createdAt: "desc" },
    include: { syncJob: { select: { payload: true } } },
  });
  if (!published) throw new DecisionError("This price hasn't been published to the website.", 409);
  if (toISODate(published.date) < toISODate(todayInZone())) throw new DecisionError("That night has already passed.", 409);
  const newer = await db.priceHistory.count({
    where: { propertyId: published.propertyId, channel: "WEBSITE", date: published.date, createdAt: { gt: published.createdAt } },
  });
  if (newer > 0) throw new DecisionError("A newer price has been set for this night since - restore isn't available.", 409);

  const date = toISODate(published.date);
  const original = (published.syncJob?.payload as unknown as { nights: PublishNight[] } | null)?.nights.find((n) => n.date === date);
  const previousOverride = original?.previousOverride ?? null;
  const restorePrice = previousOverride ?? Number(published.previousPrice ?? published.price);

  const job = await createJob({
    propertyId: published.propertyId,
    channel: "WEBSITE",
    idempotencyKey: keyFor(["restore", published.id]),
    actorId: actor.id,
    payload: {
      externalListingId: null,
      nights: [{
        date,
        price: restorePrice,
        recommendationId,
        previousOverride: Number(published.price),
        clearOverride: previousOverride === null,
      }],
    },
    history: [{
      date,
      price: restorePrice,
      previousPrice: Number(published.price),
      recommendationId,
      source: "UNDO",
      publishStatus: "QUEUED",
    }],
  });
  if (!job) throw new DecisionError("This price has already been restored.", 409);

  await db.priceDecision.create({
    data: {
      recommendationId,
      action: "UNDO",
      price: restorePrice,
      note: previousOverride === null ? "Website price restored to its pricing rules" : "Website price restored",
      userId: actor.id,
      userName: actor.name,
    },
  });
  return { jobId: job.id, price: restorePrice };
}
