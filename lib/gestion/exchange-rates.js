/**
 * Euro reference exchange rates of the European Central Bank (free, no key),
 * used to turn a supplier invoice in another currency into euros.
 *
 * The ECB publishes one rate per working day around 16:00 CET, quoted as
 * « 1 EUR = x USD ». For a date without a rate (weekend, holiday, today
 * before publication) the last rate published before it is used, as is
 * customary in bookkeeping.
 */

const ECB_URL = "https://data-api.ecb.europa.eu/service/data/EXR/D";
const LOOKBACK_DAYS = 10;
const TIMEOUT_MS = 15_000;

/** Past rates never change: kept for the life of the server process. */
const cache = new Map();

function todayInBrussels() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Brussels" });
}

function shiftDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Reads the ECB « csvdata » answer: [{ date, rate }] in date order. */
export function parseEcbCsv(text) {
  const [header, ...lines] = String(text ?? "").trim().split(/\r?\n/);
  const columns = header?.split(",") ?? [];
  const dateColumn = columns.indexOf("TIME_PERIOD");
  const valueColumn = columns.indexOf("OBS_VALUE");
  if (dateColumn < 0 || valueColumn < 0) return [];
  return lines
    .map((line) => line.split(","))
    .map((cells) => ({ date: cells[dateColumn], rate: Number(cells[valueColumn]) }))
    .filter(({ date, rate }) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(rate) && rate > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * @param {string} currency  ISO 4217 code, e.g. "USD"
 * @param {string|null} date  YYYY-MM-DD (the invoice date); today when missing or in the future
 * @param {{ fetchImpl?: typeof fetch }} [options]  fetchImpl is injectable for tests
 * @returns {Promise<{ rate: number, rateDate: string } | null>}  1 EUR = rate × currency; null when unknown
 */
export async function ecbEuroRate(currency, date, { fetchImpl = fetch } = {}) {
  if (!/^[A-Z]{3}$/.test(currency ?? "") || currency === "EUR") return null;
  const today = todayInBrussels();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") && date <= today ? date : today;
  const key = `${currency}:${day}`;
  if (cache.has(key)) return cache.get(key);

  const url = `${ECB_URL}.${currency}.EUR.SP00.A?startPeriod=${shiftDays(day, -LOOKBACK_DAYS)}&endPeriod=${day}&format=csvdata&detail=dataonly`;
  // The ECB API is sometimes slow on a first (uncached) query: one retry.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "text/csv" } });
      if (!response.ok) {
        if (response.status >= 500 && attempt === 1) continue;
        return null;
      }
      const rows = parseEcbCsv(await response.text()).filter((row) => row.date <= day);
      const last = rows.at(-1);
      if (!last) return null;
      const result = { rate: last.rate, rateDate: last.date };
      // Today's rate may still be published later today: cache only a settled day.
      if (day < today || last.date === day) cache.set(key, result);
      return result;
    } catch (error) {
      if (attempt === 2) console.error("[gestion] taux de change BCE indisponible :", currency, day, error?.message ?? error);
    }
  }
  return null;
}

/** Test helper: forget cached rates. */
export function clearEcbRateCache() {
  cache.clear();
}
