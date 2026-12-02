import type { Confidence, EventImpact, EventRecurrence } from "@prisma/client";

/**
 * Starting suggestions for the Indore demand calendar. Nothing here is
 * applied automatically - picking one fills in the event form and a person
 * saves it.
 *
 * Fixed-date holidays repeat every year. Festival dates follow the lunar
 * calendar and published sources disagree by a day or more (checked Dec
 * 2026 against hindupad.com, drikpanchang.com and officeholidays.com), so
 * those are flagged `checkDate` and should be confirmed against a local
 * panchang before saving.
 *
 * Impacts and percentages are deliberately modest: an event only lifts a
 * price when bookings back it up (see the engine), and they're easy to
 * change once there's real booking history around each date.
 */
export type EventSuggestion = {
  key: string;
  name: string;
  startDate: string;
  endDate: string;
  impact: EventImpact;
  adjustmentPct: number;
  confidence: Confidence;
  recurrence: EventRecurrence;
  checkDate: boolean;
  note: string;
};

export const INDORE_EVENT_SUGGESTIONS: EventSuggestion[] = [
  {
    key: "new-year",
    name: "New Year's Eve",
    startDate: "2026-12-31",
    endDate: "2027-01-01",
    impact: "HIGH",
    adjustmentPct: 20,
    confidence: "HIGH",
    recurrence: "YEARLY",
    checkDate: false,
    note: "Party and family-gathering demand.",
  },
  {
    key: "christmas",
    name: "Christmas weekend",
    startDate: "2026-12-24",
    endDate: "2026-12-26",
    impact: "MEDIUM",
    adjustmentPct: 10,
    confidence: "MEDIUM",
    recurrence: "YEARLY",
    checkDate: false,
    note: "School holidays begin around now.",
  },
  {
    key: "republic-day",
    name: "Republic Day",
    startDate: "2027-01-25",
    endDate: "2027-01-26",
    impact: "LOW",
    adjustmentPct: 5,
    confidence: "MEDIUM",
    recurrence: "YEARLY",
    checkDate: false,
    note: "Can make a long weekend.",
  },
  {
    key: "mahashivratri-2027",
    name: "Mahashivratri",
    startDate: "2027-03-06",
    endDate: "2027-03-06",
    impact: "MEDIUM",
    adjustmentPct: 10,
    confidence: "LOW",
    recurrence: "NONE",
    checkDate: true,
    note: "Pilgrim traffic towards Ujjain and Omkareshwar passes through Indore.",
  },
  {
    key: "holi-2027",
    name: "Holi",
    startDate: "2027-03-21",
    endDate: "2027-03-22",
    impact: "MEDIUM",
    adjustmentPct: 10,
    confidence: "MEDIUM",
    recurrence: "NONE",
    checkDate: true,
    note: "Holika Dahan and Holi. Most sources give 21-22 March 2027.",
  },
  {
    key: "rang-panchami-2027",
    name: "Rang Panchami (Gair procession)",
    startDate: "2027-03-26",
    endDate: "2027-03-26",
    impact: "HIGH",
    adjustmentPct: 15,
    confidence: "LOW",
    recurrence: "NONE",
    checkDate: true,
    note: "Indore's signature festival, five days after Holi - confirm the date locally.",
  },
  {
    key: "independence-day",
    name: "Independence Day",
    startDate: "2027-08-14",
    endDate: "2027-08-15",
    impact: "LOW",
    adjustmentPct: 5,
    confidence: "MEDIUM",
    recurrence: "YEARLY",
    checkDate: false,
    note: "Can make a long weekend.",
  },
  {
    key: "ganeshotsav-2027",
    name: "Ganesh Chaturthi",
    startDate: "2027-09-04",
    endDate: "2027-09-04",
    impact: "MEDIUM",
    adjustmentPct: 10,
    confidence: "LOW",
    recurrence: "NONE",
    checkDate: true,
    note: "Most sources give 4 September 2027; one gives the 3rd.",
  },
];
