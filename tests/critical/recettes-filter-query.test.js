import { describe, expect, it } from "vitest";
import { buildFilterQuery } from "@/lib/livre-de-recettes/filter-query";

describe("buildFilterQuery", () => {
  it("keeps the first of two quick changes when the second is built on the pending query", () => {
    // On screen: December. The user picks « Du » 01/01/2025, then « Au » 31/01/2026 before the page reloads.
    const onScreen = "from=2026-12-01&to=2026-12-17&category=ALL";
    const first = buildFilterQuery(onScreen, { from: "2025-01-01" });
    const second = buildFilterQuery(first, { to: "2026-01-31" });
    expect(new URLSearchParams(second).get("from")).toBe("2025-01-01");
    expect(new URLSearchParams(second).get("to")).toBe("2026-01-31");

    // What the bar used to do: build the second change from the URL still on screen — « Du » was lost.
    const old = buildFilterQuery(onScreen, { to: "2026-01-31" });
    expect(new URLSearchParams(old).get("from")).toBe("2026-12-01");
  });

  it("drops empty and « ALL » values and keeps the other filters", () => {
    expect(buildFilterQuery("from=2026-01-01&category=PRODUITS&topBy=count", { category: "ALL", method: "" }))
      .toBe("from=2026-01-01&topBy=count");
    expect(buildFilterQuery("", { from: "2025-01-01" })).toBe("from=2025-01-01");
  });
});
