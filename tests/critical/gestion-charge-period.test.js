import { describe, expect, it } from "vitest";
import { chargeOutsidePeriod } from "@/lib/gestion/charge-period";

const december = { from: "2026-12-01", to: "2026-12-17" };

describe("chargeOutsidePeriod", () => {
  it("says nothing for a charge inside the period on screen", () => {
    expect(chargeOutsidePeriod({ isRecurring: false, date: "2026-12-02" }, december)).toBeNull();
    expect(chargeOutsidePeriod({ isRecurring: true, startMonth: "2026-01", endMonth: "" }, december)).toBeNull();
    expect(chargeOutsidePeriod({ isRecurring: true, startMonth: "2026-12", endMonth: "2027-03" }, december)).toBeNull();
  });

  it("points to the month of a one-off invoice dated elsewhere (the Bureau Mercier case)", () => {
    expect(chargeOutsidePeriod({ isRecurring: false, date: "2025-05-06" }, december)).toEqual({
      from: "2025-05-01",
      to: "2025-05-31",
      monthLabel: "mai 2025",
      description: "Elle est datée du 06/05/2025 : elle n’apparaît pas dans la période affichée (du 01/12/2026 au 17/12/2026).",
    });
  });

  it("handles monthly charges that start later or already ended", () => {
    expect(chargeOutsidePeriod({ isRecurring: true, startMonth: "2027-02", endMonth: "" }, december))
      .toMatchObject({ from: "2027-02-01", to: "2027-02-28", monthLabel: "février 2027" });
    expect(chargeOutsidePeriod({ isRecurring: true, startMonth: "2025-01", endMonth: "2026-06" }, december))
      .toMatchObject({ from: "2026-06-01", to: "2026-06-30", description: expect.stringContaining("terminée en juin 2026") });
  });
});
