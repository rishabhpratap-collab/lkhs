# Dynamic pricing

Recommends a nightly price for every active property for the next 90 days,
explains each one, and publishes a price only after an admin approves it.
Lives in the back office under **Pricing**. Rule-based and deterministic: no
machine learning, no paid APIs.

## The flow

```
03:00 IST nightly run ─┐
booking made/changed ──┼─► runDynamicPricing()  ─► PriceRecommendation (PENDING)
"Recalculate now" ─────┘        (engine)                    │
                                                            ▼
                                     admin approves / edits / rejects / locks
                                                            │ APPROVED
                                                            ▼
                     PRICE_PUBLISHING_CHANNELS set? ── no ─► stays approved, not sent
                                     │ yes
                                     ▼
                         PriceSyncJob + PriceHistory (outbox)
                          ├─ WEBSITE   → DailyRate written, read back → VERIFIED
                          └─ OTAs      → MANUAL_PENDING → CSV → "Mark as entered"
```

Nothing reaches a guest or a booking site unless it was approved **and** its
channel is listed in `PRICE_PUBLISHING_CHANNELS`.

## Code map

| Path | What |
|---|---|
| `src/lib/pricing/dynamic/engine.ts` | Pure engine: one night in, one explained price out |
| `src/lib/pricing/dynamic/signals.ts` | Occupancy, booking pace, events, competitor inputs |
| `src/lib/pricing/dynamic/config.ts` | Settings schema, defaults, `ENGINE_VERSION` |
| `src/lib/pricing/dynamic/run.ts` | Loads data, runs the engine, stores a `PricingRun` |
| `src/lib/pricing/dynamic/decisions.ts` | Approve / edit / reject / undo / lock |
| `src/lib/pricing/dynamic/publishing/` | Adapters, outbox queue, CSV, restore |
| `src/lib/pricing/dynamic/backtest.ts` | Replays the engine over past nights |
| `src/lib/pricing/dynamic/time.ts` | "Today" in Asia/Kolkata |
| `src/app/admin/pricing/` | Calendar, Market, Analytics, Publishing, History, Settings, Website rules |
| `scripts/worker.ts` | 03:00 IST run, booking-change runs, publish sweep every 2 min |

## How a price is worked out

For each property and night (see `engine.ts`; every step is stored in the
recommendation's `factors`):

1. **Demand score 0-100** from six signals, weighted 25/20/15/15/15/10:
   occupancy, booking pace, day of week, events, competitor prices, lead time.
   A signal without data is left out and its weight shared among the rest - it
   is never counted as zero demand.
2. **Adjustments** that apply (Friday +10%, Saturday +20%, high occupancy +15%,
   last-minute -15%, ...), each with its reason. All configurable per property.
3. **Combined, then capped** (default -30% to +40%) - rules don't stack blindly.
4. **Base price × (1 + total)**.
5. **Change limit**: at most ±15% from the current live price per run.
6. **Rounded** to the property's step (default ₹50).
7. **Min / max** applied last, rounding inward - never breached.

Details worth knowing:

- Every property has one unit, so "occupancy" blends the whole portfolio that
  night with this property's neighbouring nights.
- Low-occupancy discounts only apply within 14 days; empty far-out dates are
  normal.
- An event's premium applies only when bookings back it up (high-confidence
  events get half until then).
- Bookings typed in after the stay began have no trustworthy booking date and
  are ignored for pace.
- Same inputs → same output. Each recommendation stores a hash of its inputs and
  the engine version; each run stores the settings it used.

## Data model

All new tables are append-only history except where noted. Money is
`Decimal(12,2)`.

| Table | Purpose |
|---|---|
| `PricingSettings` | One per property: on/off, limits, config JSON (editable) |
| `PricingRun` | Each calculation run, its trigger, version and summary |
| `PriceRecommendation` | One per property/night/run. A night has exactly one non-`SUPERSEDED` row |
| `PriceDecision` | Every approve / edit / reject / undo, with who and when |
| `PriceLock` | Locked night ranges (released, never deleted) |
| `PriceHistory` | Every price sent or queued, per channel, with publish status |
| `PriceSyncJob` | Outbox: one batch per property and channel, idempotency key |
| `LocalEvent`, `Competitor`, `CompetitorRate` | Market data, entered by staff |

Existing tables reused: `Property` (base price, cleaning fee, capacity),
`InventoryNight` / `Reservation` (occupancy, pace, outcomes), `DailyRate` (the
website price), `Channel*`, `AuditLog`, `Notification`.

## Settings

| Env var | Where | Meaning |
|---|---|---|
| `PRICE_PUBLISHING_CHANNELS` | App **and** worker | Comma list of `WEBSITE`, `AIRBNB`, `BOOKING_COM`, `AGODA`, `MAKEMYTRIP`. Empty = recommendation-only |
| `REDIS_URL` | App and worker | Existing. Needed for schedules and booking-triggered runs; manual runs and publishing work without it |

Roles: Super Admin and Admin approve, lock, publish and restore
(`PRICE_APPROVE_ROLES`). Managers view everything, edit settings and market
data, and can mark manual entries as done.

## Going live

1. Push. Migrations run on deploy (they only add tables, enum values and one
   nullable column). Redeploy the Railway worker so it picks up the schedules.
2. **Settings tab**: set min/max for each property and switch it on.
3. **Market tab**: add Indore events (confirm festival dates first) and, if
   available, competitor rates.
4. Run in recommendation-only mode for 2-3 weeks. Review and approve prices
   daily; watch the **Analytics → Backtest** demand scores.
5. When the **Publishing → Launch checklist** is green, set
   `PRICE_PUBLISHING_CHANNELS=WEBSITE` on Vercel and Railway and redeploy.
   Prices approved before this are *not* sent automatically - use "Publish
   earlier approvals" after checking them.
6. Map OTA listings on **Booking sites**, then add `AIRBNB` etc. to the list to
   get CSVs for manual entry.

## Runbook

| Symptom | What to do |
|---|---|
| Wrong prices going out | Remove channels from `PRICE_PUBLISHING_CHANNELS` and redeploy - queued jobs wait, nothing new is sent. Restore affected nights from the calendar (website) |
| No 3 am run | Launch checklist says so. Check the Railway worker is up and `REDIS_URL` is set. "Recalculate now" works meanwhile |
| "A recalculation is already running" | Another run is in progress; a run stuck for 15 minutes is marked failed automatically |
| Publishing failed | Publishing tab shows the error; jobs retry 5 times (1 min → 1 h), then Retry by hand |
| A price must not change | Lock the night (fixed price or live price) |
| Undo a published website price | Night panel → "Restore previous website price" (back to the earlier set price, or to website rules) |

## Integrations

No OTA here has an API LKS may use, so OTA prices are exported as CSV and
entered by hand; nothing is scraped or automated in a browser. To add a channel
manager, implement `PriceChannelAdapter` in `publishing/adapters.ts` and return
it from `getPriceAdapter` for the channels it covers - queueing, retries,
idempotency and verification are shared. OTA availability sync
(`queue/processors/channel-sync.ts`) only ever sends approved, published prices.

## Towards a multi-client product

Kept in mind but not built: every pricing table hangs off `Property`, so adding
an account/tenant id to `Property` (and scoping queries by it) is the main step.
Engine, signals and backtest are pure and tenant-agnostic. Timezone and
currency are fixed to Asia/Kolkata and INR in `time.ts` and the formatters -
these would move onto the account.

## Tests

`npm test`. Engine, signals, CSV and backtest tests are pure; decision and
publishing tests need a database (like the existing booking tests) and cover
duplicate prevention, concurrency, retries, stale-price protection, restore and
manual confirmation.
