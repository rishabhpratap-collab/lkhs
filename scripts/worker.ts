import "dotenv/config";
import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import { QUEUE_NAMES, type ChannelSyncJob, type ReservationExpiryJob } from "@/lib/queue";
import { processChannelSync } from "@/lib/queue/processors/channel-sync";
import { processReservationExpiry } from "@/lib/queue/processors/reservation-expiry";
import { processRecurringExpenseRollover } from "@/lib/queue/processors/recurring-expenses";
import { processMailboxPoll } from "@/lib/queue/processors/mailbox-poll";
import { PricingRunInProgressError, runDynamicPricing } from "@/lib/pricing/dynamic/run";
import { notifyPricingFailure, notifyPricingSummary } from "@/lib/pricing/dynamic/summary";
import { processDueJobs } from "@/lib/pricing/dynamic/publishing/publisher";

/**
 * Consumer process for the queues defined in src/lib/queue/index.ts. The
 * Next.js app only ever enqueues - this is the process that actually does
 * the work. Run alongside the app (see docker-compose.yml's `worker`
 * service) with `npm run worker`.
 */

if (!process.env.REDIS_URL) {
  console.error("[worker] REDIS_URL is not set - nothing to consume, exiting.");
  process.exit(1);
}

const connection = new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null });

const channelSyncWorker = new Worker<ChannelSyncJob>(
  QUEUE_NAMES.channelSync,
  async (job) => processChannelSync(job.data),
  { connection },
);

const reservationExpiryWorker = new Worker<ReservationExpiryJob>(
  QUEUE_NAMES.reservationExpiry,
  async (job) => processReservationExpiry(job.data),
  { connection },
);

const recurringExpensesWorker = new Worker(
  QUEUE_NAMES.recurringExpenses,
  async () => processRecurringExpenseRollover(),
  { connection },
);

const mailboxPollWorker = new Worker(
  QUEUE_NAMES.mailboxPoll,
  async () => processMailboxPoll(),
  { connection },
);

/** Recommendations only - a run never publishes a price. See src/lib/pricing/dynamic/. */
const pricingRecalcWorker = new Worker(
  QUEUE_NAMES.pricingRecalc,
  async (job) => {
    if (job.name === "booking-change") {
      // A run already in progress throws, and BullMQ retries a minute later.
      const run = await runDynamicPricing({ trigger: "BOOKING_CHANGE" });
      return { runId: run.id };
    }
    try {
      const run = await runDynamicPricing({ trigger: "SCHEDULED" });
      await notifyPricingSummary(run);
      return { runId: run.id };
    } catch (error) {
      // Another run (e.g. "Recalculate now") is already producing fresh prices.
      if (error instanceof PricingRunInProgressError) return { skipped: "run in progress" };
      await notifyPricingFailure(error).catch(() => {});
      throw error;
    }
  },
  // One at a time. The daily run isn't retried (a failure is recorded and
  // flagged in the bell); booking-change jobs carry their own retries.
  { connection, concurrency: 1 },
);

/** Sends queued, approved prices and retries failed ones. The queue itself
 * lives in the database (PriceSyncJob); this only decides when to look. Does
 * nothing unless PRICE_PUBLISHING_CHANNELS is set. */
const pricePublishWorker = new Worker(
  QUEUE_NAMES.pricePublish,
  async () => processDueJobs(),
  { connection, concurrency: 1 },
);

for (const worker of [channelSyncWorker, reservationExpiryWorker, recurringExpensesWorker, mailboxPollWorker, pricingRecalcWorker, pricePublishWorker]) {
  worker.on("completed", (job) => {
    console.log(`[worker] ${job.queueName}#${job.id} completed`);
  });
  worker.on("failed", (job, err) => {
    console.error(`[worker] ${job?.queueName}#${job?.id} failed:`, err.message);
  });
}

/** Recurring expenses have no per-event trigger - they run on a schedule. */
const recurringExpensesQueue = new Queue(QUEUE_NAMES.recurringExpenses, { connection });
recurringExpensesQueue
  .upsertJobScheduler(
    "daily-rollover",
    { pattern: "0 2 * * *" }, // 02:00 server time, daily
    { name: "rollover" },
  )
  .catch((err) => {
    console.error("[worker] failed to schedule recurring-expense rollover:", err);
  });

/** Airbnb/Booking.com/Agoda have no messaging/reservation API for this
 * account - homestay@ inbox notification emails are polled instead. See
 * src/lib/mailbox/. */
const mailboxPollQueue = new Queue(QUEUE_NAMES.mailboxPoll, { connection });
mailboxPollQueue
  .upsertJobScheduler("mailbox-poll", { pattern: "*/5 * * * *" }, { name: "poll" })
  .catch((err) => {
    console.error("[worker] failed to schedule mailbox poll:", err);
  });

/** Daily pricing recommendations for the next 90 nights, 03:00 India time. */
const pricingRecalcQueue = new Queue(QUEUE_NAMES.pricingRecalc, { connection });
pricingRecalcQueue
  .upsertJobScheduler(
    "daily-pricing",
    { pattern: "0 3 * * *", tz: "Asia/Kolkata" },
    { name: "recalculate", opts: { attempts: 1 } },
  )
  .catch((err) => {
    console.error("[worker] failed to schedule daily pricing:", err);
  });

const pricePublishQueue = new Queue(QUEUE_NAMES.pricePublish, { connection });
pricePublishQueue
  .upsertJobScheduler("publish-sweep", { pattern: "*/2 * * * *" }, { name: "sweep", opts: { attempts: 1, removeOnComplete: 50, removeOnFail: 50 } })
  .catch((err) => {
    console.error("[worker] failed to schedule price publishing:", err);
  });

console.log("[worker] listening on:", Object.values(QUEUE_NAMES).join(", "));

process.on("SIGTERM", async () => {
  await Promise.all([
    channelSyncWorker.close(),
    reservationExpiryWorker.close(),
    recurringExpensesWorker.close(),
    mailboxPollWorker.close(),
    pricingRecalcWorker.close(),
    pricePublishWorker.close(),
  ]);
  process.exit(0);
});
