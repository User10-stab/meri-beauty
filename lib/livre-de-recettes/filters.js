/**
 * Filter vocabulary for the Livre de recettes, shared by the page, the
 * server action and the Excel route.
 *
 * Deliberately NOT in the "use server" action file: Next.js requires every
 * export of such a module to be an async function, and exporting a plain
 * constant there silently drops ALL of that module's exports at build time
 * (same trap as lib/reports-filters.js / lib/reservation-errors.js).
 */

import { METHOD_LABELS } from "@/lib/reports-filters";
import { PAYMENT_CATEGORY_LABELS } from "@/lib/payments/payment-category";

export { METHOD_LABELS };

/** The ways money actually arrives — the `TransactionMethod` enum. */
export const RECETTES_METHODS = ["CASH", "CARD", "ONLINE", "TRANSFER"];

/** Revenue categories, matching categoryForPayment()'s return values. */
export const RECETTES_CATEGORIES = ["ORDER", "APPOINTMENT", "WORKSHOP", "EVENT", "FORMATION", "STAFF_RENT"];

export const RECETTES_CATEGORY_LABELS = {
  ...PAYMENT_CATEGORY_LABELS,
  OTHER: "Autres / non catégorisé",
};

/**
 * A single revenue journal load is the whole period at once (the running
 * "Solde cumulé" column needs every prior row), so the period has to be
 * bounded. Past this many rows the builder stops and the screen says so.
 */
export const MAX_JOURNAL_ROWS = 5000;

/**
 * Longest window the journal will query, in days: 5 years. It was 366 days,
 * which silently moved the start of a 13-month Gestion period (01/01/2025 →
 * 31/01/2026 became 30/01/2025). MAX_JOURNAL_ROWS is the real safety bound;
 * the salon records a few hundred transactions a year.
 */
export const MAX_RANGE_DAYS = 1827;

/** Dates outside these years are typing accidents (« 0002-01-01 » while a year is being typed). */
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Parses "YYYY-MM-DD" to a Brussels-local midnight Date, or null. */
function parseDateOnly(value) {
  if (typeof value !== "string" || !DATE_ONLY.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  // Process TZ is pinned to Europe/Brussels (instrumentation.js), so this is
  // a Brussels-local midnight.
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime()) || date.getMonth() !== month - 1) return null;
  return date;
}

function toDateOnlyString(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Coerces raw query-string values to a safe, bounded window and the two
 * whitelisted filters. A hand-edited URL can never widen the scan: an
 * invalid or missing range falls back to the current calendar month, dates in
 * the wrong order are swapped, and an over-long range is clamped to
 * MAX_RANGE_DAYS (the filter bar tells the user when that happens).
 *
 * @returns {{ from: string, to: string, fromDate: Date, toDate: Date,
 *   method: "ALL"|"CASH"|"CARD"|"ONLINE", category: "ALL"|string }}
 */
export function normalizeRecettesParams({ from, to, method, category } = {}) {
  const now = new Date();
  const defaultFrom = new Date(now.getFullYear(), now.getMonth(), 1);
  const defaultTo = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  let fromDate = parseDateOnly(from) ?? defaultFrom;
  let toDate = parseDateOnly(to) ?? defaultTo;

  // Dates picked in the wrong order (« du » after « au »): the user meant the same period, swap them.
  if (toDate.getTime() < fromDate.getTime()) {
    [fromDate, toDate] = [toDate, fromDate];
  }

  // Clamp an over-long window from the start, keeping the end the user asked for.
  if (toDate.getTime() - fromDate.getTime() > MAX_RANGE_DAYS * DAY_MS) {
    fromDate = new Date(toDate.getTime() - MAX_RANGE_DAYS * DAY_MS);
  }

  const fromStr = toDateOnlyString(fromDate);
  const toStr = toDateOnlyString(toDate);

  // "to 31 March" means through the whole 31st; midnight would drop that day.
  const toEndOfDay = new Date(toDate);
  toEndOfDay.setHours(23, 59, 59, 999);

  return {
    from: fromStr,
    to: toStr,
    fromDate,
    toDate: toEndOfDay,
    method: RECETTES_METHODS.includes(method) ? method : "ALL",
    category: RECETTES_CATEGORIES.includes(category) ? category : "ALL",
  };
}
