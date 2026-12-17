import { afterEach, describe, expect, it, vi } from "vitest";
import { clearEcbRateCache, ecbEuroRate, parseEcbCsv } from "@/lib/gestion/exchange-rates";

// The ECB « csvdata » answer, as data-api.ecb.europa.eu returns it.
const csv = (rows) => [
  "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE",
  ...rows.map(([date, rate]) => `EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,${date},${rate}`),
].join("\n");

const respond = (body, ok = true) => vi.fn().mockResolvedValue({ ok, text: () => Promise.resolve(body) });

afterEach(() => clearEcbRateCache());

describe("parseEcbCsv", () => {
  it("reads date and rate columns and ignores junk", () => {
    expect(parseEcbCsv(csv([["2026-12-11", "1.082"], ["2026-12-10", "1.0855"], ["bad", "x"]]))).toEqual([
      { date: "2026-12-10", rate: 1.0855 },
      { date: "2026-12-11", rate: 1.082 },
    ]);
    expect(parseEcbCsv("")).toEqual([]);
    expect(parseEcbCsv("<html>error</html>")).toEqual([]);
  });
});

describe("ecbEuroRate", () => {
  it("asks the ECB for the invoice date and a few days before it", async () => {
    const fetchImpl = respond(csv([["2026-12-09", "1.088"], ["2026-12-10", "1.0855"]]));
    await expect(ecbEuroRate("USD", "2026-12-10", { fetchImpl })).resolves.toEqual({ rate: 1.0855, rateDate: "2026-12-10" });
    const [url] = fetchImpl.mock.calls[0];
    expect(url).toContain("/EXR/D.USD.EUR.SP00.A?");
    expect(url).toContain("startPeriod=2026-11-30");
    expect(url).toContain("endPeriod=2026-12-10");
  });

  it("uses the last rate published before a weekend or holiday", async () => {
    const fetchImpl = respond(csv([["2026-12-10", "1.0855"], ["2026-12-11", "1.082"]]));
    await expect(ecbEuroRate("USD", "2026-12-13", { fetchImpl })).resolves.toEqual({ rate: 1.082, rateDate: "2026-12-11" });
  });

  it("caches a past day's rate", async () => {
    const fetchImpl = respond(csv([["2026-12-10", "1.0855"]]));
    await ecbEuroRate("USD", "2026-12-10", { fetchImpl });
    await ecbEuroRate("USD", "2026-12-10", { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns null for euros, a bad code, an unknown currency or an unreachable ECB", async () => {
    const fetchImpl = respond(csv([["2026-12-10", "1.0855"]]));
    await expect(ecbEuroRate("EUR", "2026-12-10", { fetchImpl })).resolves.toBeNull();
    await expect(ecbEuroRate("dollars", "2026-12-10", { fetchImpl })).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    // The ECB answers 200 with an empty body for a currency it does not publish (MAD…).
    await expect(ecbEuroRate("MAD", "2026-12-10", { fetchImpl: respond("") })).resolves.toBeNull();
    await expect(ecbEuroRate("USD", "2026-12-10", { fetchImpl: respond("", false) })).resolves.toBeNull();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = vi.fn().mockRejectedValue(new Error("timeout"));
    await expect(ecbEuroRate("USD", "2026-12-10", { fetchImpl: down })).resolves.toBeNull();
    expect(down).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  it("retries once when the first query times out", async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ ok: true, text: () => Promise.resolve(csv([["2026-12-10", "1.0855"]])) });
    await expect(ecbEuroRate("USD", "2026-12-10", { fetchImpl })).resolves.toEqual({ rate: 1.0855, rateDate: "2026-12-10" });
  });

  it("uses today's rate for a missing or future invoice date", async () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Brussels" });
    const fetchImpl = respond(csv([["2026-01-02", "1.1"]]));
    await ecbEuroRate("USD", "2999-01-01", { fetchImpl });
    await ecbEuroRate("CHF", null, { fetchImpl });
    expect(fetchImpl.mock.calls.every(([url]) => url.includes(`endPeriod=${today}`))).toBe(true);
  });
});
