import { describe, expect, it, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildRecettesJournal } from "@/lib/livre-de-recettes/build-recettes-journal";
import {
  normalizeRecettesParams,
  MAX_JOURNAL_ROWS,
  MAX_RANGE_DAYS,
  RECETTES_METHODS,
} from "@/lib/livre-de-recettes/filters";
import { groupRowsByDay } from "@/lib/livre-de-recettes/day-groups";

const root = fileURLToPath(new URL("../../", import.meta.url));
const source = (path) => readFileSync(`${root}${path}`, "utf8").replace(/\r\n/g, "\n");

// The salon, as resolveSalonScope() hands it back: the ADMIN account, plus
// Marie — whose STAFF role is exactly the trap this whole scope exists to
// avoid, and whose Staff.id is what her appointments key on.
const SALON_USERS = [
  { id: "u_admin", staff: null },
  { id: "u_marie", staff: { id: "s_marie" } },
];

function clientMock(transactions = [], salonUsers = SALON_USERS) {
  return {
    user: {
      findMany: vi.fn(() => Promise.resolve(salonUsers)),
    },
    transaction: {
      findMany: vi.fn(({ where }) => {
        let matched = transactions;
        if (where?.method) matched = matched.filter((t) => t.method === where.method);
        return Promise.resolve(matched);
      }),
    },
  };
}

const RANGE = normalizeRecettesParams({ from: "2026-08-01", to: "2026-08-31" });

function txn(overrides = {}) {
  return {
    id: overrides.id ?? "t1",
    amount: 100,
    method: "CASH",
    transactionType: "FINAL_PAYMENT",
    paidAt: new Date("2026-08-10T10:00:00Z"),
    pieceNumber: null,
    cashSessionId: null,
    manualReference: null,
    stripePaymentIntentId: null,
    payment: { order: { orderNumber: 42 } },
    ...overrides,
  };
}

describe("buildRecettesJournal", () => {
  it("excludes soft-deleted transactions in the query itself", async () => {
    const client = clientMock();
    await buildRecettesJournal(client, RANGE);
    expect(client.transaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ isDeleted: false }) })
    );
  });

  it("keeps only invoice-less payments when excludeInvoiced is set, and everything otherwise", async () => {
    const client = clientMock();
    await buildRecettesJournal(client, { ...RANGE, excludeInvoiced: true });
    expect(client.transaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ payment: { payeeStaffId: null, invoice: { is: null } } }),
      })
    );

    const plain = clientMock();
    await buildRecettesJournal(plain, RANGE);
    expect(plain.transaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ payment: { payeeStaffId: null } }) })
    );
  });

  it("the Livre de recettes action always excludes invoiced sales", () => {
    expect(source("actions/dashboard/get-recettes-journal.js")).toContain("excludeInvoiced: true");
  });

  it("windows the query on paidAt between the normalized range bounds", async () => {
    const client = clientMock();
    await buildRecettesJournal(client, RANGE);
    expect(client.transaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ paidAt: { gte: RANGE.fromDate, lte: RANGE.toDate } }),
      })
    );
  });

  it("pushes a method filter to the database, and omits it entirely for ALL", async () => {
    const cashClient = clientMock();
    await buildRecettesJournal(cashClient, { ...RANGE, method: "CASH" });
    expect(cashClient.transaction.findMany.mock.calls[0][0].where.method).toBe("CASH");

    const allClient = clientMock();
    await buildRecettesJournal(allClient, { ...RANGE, method: "ALL" });
    expect(allClient.transaction.findMany.mock.calls[0][0].where).not.toHaveProperty("method");
  });

  it("nets a refund off its own method and reduces the total, keeping it as a negative line", async () => {
    const client = clientMock([
      txn({ id: "a", amount: 100, method: "CASH", transactionType: "FINAL_PAYMENT" }),
      txn({ id: "b", amount: 200, method: "CARD", transactionType: "FINAL_PAYMENT" }),
      txn({ id: "c", amount: 30, method: "CASH", transactionType: "REFUND" }),
    ]);
    const journal = await buildRecettesJournal(client, RANGE);

    const cash = journal.summary.byMethod.find((m) => m.method === "CASH");
    expect(cash).toMatchObject({ net: 70, refunded: 30 });
    expect(journal.summary.total).toBe(270);
    expect(journal.summary.grossInflow).toBe(300);
    expect(journal.summary.refundTotal).toBe(30);

    const refundRow = journal.rows.find((r) => r.id === "c");
    expect(refundRow.isRefund).toBe(true);
    expect(refundRow.signedAmount).toBe(-30);

    // 17 Sep 2026: the PDF closes on Total hors TVA / Total TVA / Total des
    // recettes — net of refunds, and HT + TVA must add back to the total.
    expect(journal.summary.totalHt).toBeCloseTo(223.14, 2);
    expect(journal.summary.totalVat).toBeCloseTo(46.86, 2);
    expect(Math.round((journal.summary.totalHt + journal.summary.totalVat) * 100) / 100).toBe(270);
  });

  // Inverted on purpose. This journal used to include off-till cash and flag
  // it `offTill: true`, on the reasoning that it was still real revenue. It
  // is — but not the SALON's: off-till cash is by construction cash a
  // non-operator took at the counter, i.e. an independent's own takings,
  // declared under her own VAT number. Counting it here overstated the
  // salon's turnover, so the scope now keeps it out.
  it("scopes the journal to the salon, in the query, so an independent's takings can never inflate it", async () => {
    const client = clientMock();
    await buildRecettesJournal(client, RANGE);
    const where = client.transaction.findMany.mock.calls[0][0].where;

    // The payment's frozen owner (lib/payments/resolve-payee.js): null is the
    // salon — Marie's sales included — and anything else is an independent's.
    // In the `where`, so `truncated` and the totals describe what was kept.
    expect(where.payment).toEqual({ payeeStaffId: null });
  });

  it("still flags off-till cash on a row, so the divergence stays visible if the scope ever widens", async () => {
    const client = clientMock([
      txn({ id: "onTill", method: "CASH", cashSessionId: "sess_1", pieceNumber: "V0001" }),
      txn({ id: "offTill", method: "CASH", cashSessionId: null, pieceNumber: null }),
      txn({ id: "card", method: "CARD", cashSessionId: null }),
    ]);
    const journal = await buildRecettesJournal(client, RANGE);

    expect(journal.rows.find((r) => r.id === "offTill").offTill).toBe(true);
    expect(journal.rows.find((r) => r.id === "onTill").offTill).toBe(false);
    // A card payment is never "off-till" — that concept only applies to cash.
    expect(journal.rows.find((r) => r.id === "card").offTill).toBe(false);
  });

  it("a staffId can no longer swap the salon scope for an independent's lines", async () => {
    // It used to: an admin could open one practitioner's takings here. Every
    // practitioner but Marie is independent, so that view is gone.
    const client = clientMock();
    await buildRecettesJournal(client, { ...RANGE, staffId: "s_julie" });
    const where = client.transaction.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).not.toContain("s_julie");
    expect(where.payment).toEqual({ payeeStaffId: null });
  });

  it("categorizes each row by its payment source, splitting atelier from événement, with an OTHER bucket", async () => {
    const client = clientMock([
      txn({ id: "o", amount: 10, payment: { order: { orderNumber: 1 } } }),
      txn({ id: "a", amount: 10, payment: { appointment: { staffService: { service: { name: "Soin" } } } } }),
      txn({ id: "f", amount: 10, payment: { formationReservation: { session: { formation: { title: "F" } } } } }),
      txn({ id: "w", amount: 10, payment: { workshopReservation: { session: { workshop: { type: "WORKSHOP", title: "W" } } } } }),
      txn({ id: "e", amount: 10, payment: { workshopReservation: { session: { workshop: { type: "EVENT", title: "E" } } } } }),
      txn({ id: "x", amount: 10, payment: null }),
    ]);
    const journal = await buildRecettesJournal(client, RANGE);
    const byCategory = Object.fromEntries(journal.summary.byCategory.map((c) => [c.category, c.net]));
    expect(byCategory).toEqual({ ORDER: 10, APPOINTMENT: 10, FORMATION: 10, WORKSHOP: 10, EVENT: 10, OTHER: 10 });
  });

  it("applies the category filter in memory, never widening the query", async () => {
    const client = clientMock([
      txn({ id: "o", payment: { order: { orderNumber: 1 } } }),
      txn({ id: "w", payment: { workshopReservation: { session: { workshop: { type: "WORKSHOP" } } } } }),
    ]);
    const journal = await buildRecettesJournal(client, { ...RANGE, category: "ORDER" });
    expect(journal.rows.map((r) => r.id)).toEqual(["o"]);
    // The polymorphic source is unreachable from Prisma's where — the query must not try.
    const where = client.transaction.findMany.mock.calls[0][0].where;
    expect(where).not.toHaveProperty("category");
    // `where.payment` now carries the salon scope, but nothing category-shaped:
    // the category lives behind a polymorphic Payment with no Prisma path.
    expect(JSON.stringify(where.payment)).not.toContain("category");
  });

  it("backs HT and VAT out of each amount at its invoice rate once one exists", async () => {
    const client = clientMock([
      txn({ id: "a", amount: 121, payment: { order: { orderNumber: 1 }, invoice: { number: "2026-000001", vatRate: 21 } } }),
    ]);
    const journal = await buildRecettesJournal(client, RANGE);
    expect(journal.rows[0]).toMatchObject({ amountTtc: 121, amountHt: 100, amountVat: 21, vatRate: 21, vatSource: "invoice" });
  });

  it("applies the domestic 21% policy to a not-yet-invoiced payment instead of leaving HT/TVA blank", async () => {
    const client = clientMock([
      txn({ id: "a", amount: 121, method: "ONLINE", transactionType: "DEPOSIT", payment: { order: { orderNumber: 1 }, invoice: null } }),
    ]);
    const journal = await buildRecettesJournal(client, RANGE);
    expect(journal.rows[0]).toMatchObject({ amountTtc: 121, amountHt: 100, amountVat: 21, vatRate: 21, vatSource: "estimated" });
  });

  it("applies the 0% reverse-charge policy to a not-yet-invoiced payment from a VIES-validated foreign-EU company", async () => {
    const frenchCompany = {
      fullName: "Société Test",
      email: "achats@societe-test.fr",
      isCompany: true,
      vatNumber: "FR40303265045",
      vatValidatedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
    };
    const client = clientMock([
      txn({
        id: "a",
        amount: 100,
        method: "ONLINE",
        transactionType: "DEPOSIT",
        payment: { order: { orderNumber: 1, user: frenchCompany }, invoice: null },
      }),
    ]);
    const journal = await buildRecettesJournal(client, RANGE);
    expect(journal.rows[0]).toMatchObject({ amountTtc: 100, amountHt: 100, amountVat: 0, vatRate: 0, vatSource: "estimated" });
  });

  it("falls back to the service VAT policy (not the goods one) for a non-order category", async () => {
    const client = clientMock([
      txn({
        id: "a",
        amount: 121,
        payment: { appointment: { staffService: { service: { name: "Soin" } } }, invoice: null },
      }),
    ]);
    const journal = await buildRecettesJournal(client, RANGE);
    expect(journal.rows[0]).toMatchObject({ vatRate: 21, vatSource: "estimated" });
  });

  it("the last row's running total equals the summary total (ALL / ALL)", async () => {
    const client = clientMock([
      txn({ id: "a", amount: 100, method: "CASH" }),
      txn({ id: "b", amount: 210, method: "CARD" }),
      txn({ id: "c", amount: 40, method: "ONLINE", transactionType: "REFUND" }),
    ]);
    const journal = await buildRecettesJournal(client, RANGE);
    expect(journal.rows.at(-1).runningTotal).toBe(journal.summary.total);
    expect(journal.summary.total).toBe(270);
  });

  it("flags truncation when the query returns more than the cap", async () => {
    const overflow = Array.from({ length: MAX_JOURNAL_ROWS + 1 }, (_, i) => txn({ id: `t${i}` }));
    const journal = await buildRecettesJournal(clientMock(overflow), RANGE);
    expect(journal.truncated).toBe(true);
    expect(journal.rows).toHaveLength(MAX_JOURNAL_ROWS);

    const exact = Array.from({ length: MAX_JOURNAL_ROWS }, (_, i) => txn({ id: `t${i}` }));
    const full = await buildRecettesJournal(clientMock(exact), RANGE);
    expect(full.truncated).toBe(false);
  });

  it("caps the query itself so an unbounded scan is impossible", async () => {
    const client = clientMock();
    await buildRecettesJournal(client, RANGE);
    expect(client.transaction.findMany.mock.calls[0][0].take).toBe(MAX_JOURNAL_ROWS + 1);
  });

  // Regression: CUSTOMER_SELECT once shipped as { fullName, email } only.
  // The rate is derived from the customer whenever no invoice exists yet, and
  // resolveForeignEuVatPolicy reads isCompany/vatNumber/vatValidatedAt off
  // that object — omitting any of the three cannot produce a wrong 21% (that
  // is the fallback either way), it silently makes the 0% reverse charge
  // unreachable.
  //
  // This has to be asserted on the QUERY, not on a built row: clientMock
  // hands back whatever fixture it is given and never applies the select, so
  // the behavioural tests below stay green even with the fields missing.
  // Every customer path is checked — the four carry one shared constant
  // today, and narrowing it in one place only would be just as silent.
  it("selects the VAT fields the rate depends on, on every customer path", async () => {
    const client = clientMock();
    await buildRecettesJournal(client, RANGE);
    const payment = client.transaction.findMany.mock.calls[0][0].include.payment.include;
    const customerSelects = {
      order: payment.order.select.user.select,
      appointment: payment.appointment.select.user.select,
      workshopReservation: payment.workshopReservation.select.customer.select,
      formationReservation: payment.formationReservation.select.customer.select,
    };
    for (const [path, select] of Object.entries(customerSelects)) {
      expect(select, path).toMatchObject({ isCompany: true, vatNumber: true, vatValidatedAt: true });
    }
  });

  it("still charges Belgian VAT to everyone the reverse charge does not cover", async () => {
    const CASES = [
      ["a Belgian company", { isCompany: true, vatNumber: "BE0123456749", vatValidatedAt: new Date("2026-08-09T10:00:00Z") }],
      ["an EU private customer", { isCompany: false, vatNumber: null, vatValidatedAt: null }],
      ["a non-EU company", { isCompany: true, vatNumber: "CHE116281420", vatValidatedAt: new Date("2026-08-09T10:00:00Z") }],
    ];
    for (const [label, vat] of CASES) {
      const journal = await buildRecettesJournal(
        clientMock([txn({ payment: { order: { orderNumber: 42, user: { fullName: "X", email: "x@example.com", ...vat } } } })]),
        RANGE
      );
      expect(journal.rows[0].vatRate, label).toBe(21);
    }
  });
});

describe("normalizeRecettesParams — a hand-edited query string cannot widen the journal", () => {
  test("defaults to the current calendar month", () => {
    const now = new Date();
    const { from } = normalizeRecettesParams({});
    expect(from).toBe(
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`
    );
  });

  test.each([
    ["not-a-date", "junk"],
    ["2026-13-01", "an impossible month"],
    ["2026-02-30", "an impossible day"],
    ["'; DROP TABLE", "an injection attempt"],
    ["", "empty"],
  ])("%s is ignored (%s)", (bad) => {
    const def = normalizeRecettesParams({});
    expect(normalizeRecettesParams({ from: bad, to: bad }).from).toBe(def.from);
  });

  test("an over-long window is clamped to the maximum span", () => {
    const { fromDate, toDate } = normalizeRecettesParams({ from: "2000-01-01", to: "2026-08-31" });
    const spanDays = (toDate.getTime() - fromDate.getTime()) / (24 * 60 * 60 * 1000);
    expect(spanDays).toBeLessThanOrEqual(MAX_RANGE_DAYS + 1);
  });

  test("an inverted range is swapped rather than querying backwards", () => {
    const { from, to } = normalizeRecettesParams({ from: "2026-08-31", to: "2026-08-01" });
    expect(from).toBe("2026-08-01");
    expect(to).toBe("2026-08-31");
  });

  test("a 13-month period is kept as asked (Gestion 01/01/2025 → 31/01/2026)", () => {
    const { from, to } = normalizeRecettesParams({ from: "2025-01-01", to: "2026-01-31" });
    expect(from).toBe("2025-01-01");
    expect(to).toBe("2026-01-31");
  });

  test("a year typed halfway (« 0002 ») is ignored, not queried", () => {
    const def = normalizeRecettesParams({});
    expect(normalizeRecettesParams({ from: "0002-01-01" }).from).toBe(def.from);
    expect(normalizeRecettesParams({ from: "1999-12-31" }).from).toBe(def.from);
  });

  test("the end of the range includes its whole day", () => {
    const { toDate } = normalizeRecettesParams({ from: "2026-08-01", to: "2026-08-15" });
    expect(toDate.getHours()).toBe(23);
    expect(toDate.getMinutes()).toBe(59);
    expect(toDate.getSeconds()).toBe(59);
  });

  test.each([...RECETTES_METHODS, "ALL"])("%s is a valid method, anything else falls back to ALL", (method) => {
    expect(normalizeRecettesParams({ method }).method).toBe(method === "ALL" ? "ALL" : method);
    expect(normalizeRecettesParams({ method: "BANK_TRANSFER" }).method).toBe("ALL");
  });
});

describe("groupRowsByDay — shared by the screen and the PDF", () => {
  function dayRow(overrides = {}) {
    return {
      id: "r1",
      paidAt: new Date("2026-08-10T10:00:00Z"),
      isRefund: false,
      amountHt: 100,
      amountVat: 21,
      amountTtc: 121,
      runningTotal: 121,
      ...overrides,
    };
  }

  it("buckets rows into one group per Brussels-local calendar day", () => {
    const groups = groupRowsByDay([
      dayRow({ id: "a", paidAt: new Date("2026-08-10T08:00:00Z") }),
      dayRow({ id: "b", paidAt: new Date("2026-08-10T20:00:00Z") }),
      dayRow({ id: "c", paidAt: new Date("2026-08-11T08:00:00Z") }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(groups[1].rows.map((r) => r.id)).toEqual(["c"]);
  });

  it("sums a day's HT/TVA/TTC across its rows, netting a refund off the same day", () => {
    const groups = groupRowsByDay([
      dayRow({ id: "a", amountHt: 100, amountVat: 21, amountTtc: 121, runningTotal: 121 }),
      dayRow({ id: "b", isRefund: true, amountHt: 20, amountVat: 4.2, amountTtc: 24.2, runningTotal: 96.8 }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ totalHt: 80, totalVat: 16.8, totalTtc: 96.8, closingBalance: 96.8 });
  });
});

describe("wiring", () => {
  const action = source("actions/dashboard/get-recettes-journal.js");
  const page = source("app/dashboard/livre-de-recettes/page.jsx");
  const route = source("app/api/recettes/export/route.js");
  const pdfRoute = source("app/api/recettes/pdf/route.js");
  const client = source("components/dashboard/recettes/RecettesJournalClient.jsx");
  const filters = source("lib/livre-de-recettes/filters.js");

  test("the shared filter vocabulary stays out of the server action", () => {
    expect(filters.trimStart().startsWith('"use server"')).toBe(false);
    const exports = action.match(/^export .*/gm) ?? [];
    expect(exports.length).toBeGreaterThan(0);
    for (const line of exports) {
      expect(line, `"${line}" is not an async function export`).toMatch(/^export async function /);
    }
  });

  test("both the page and the action normalize params from the plain module", () => {
    expect(action).toContain('from "@/lib/livre-de-recettes/filters"');
    expect(action).toContain("normalizeRecettesParams(params)");
    expect(page).toContain("const params = await searchParams;");
    expect(page).toContain("getRecettesJournal(");
  });

  test("the page and the action are both OWNER/ADMIN-gated", () => {
    expect(page).toContain("requireRole(DASHBOARD_PERMISSIONS.REPORTS)");
    expect(action).toContain("hasPermission(session.user.role, DASHBOARD_PERMISSIONS.REPORTS)");
  });

  test("the Excel route re-runs the guarded action and streams an attachment", () => {
    expect(route).toContain("getRecettesJournal(");
    expect(route).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(route).toContain('"Content-Disposition": `attachment;');
    expect(route).toContain('"Cache-Control": "private, no-store"');
  });

  test("the client offers both a CSV download and the filtered Excel link", () => {
    expect(client).toContain("text/csv;charset=utf-8");
    expect(client).toContain("function downloadRecettesCsv(data)");
    expect(client).toContain("/api/recettes/export?");
  });

  test("the PDF route re-runs the guarded action, runs on Node, and streams inline", () => {
    expect(pdfRoute).toContain('export const runtime = "nodejs"');
    expect(pdfRoute).toContain("getRecettesJournal(");
    expect(pdfRoute).toContain("renderRecettesJournalPdf(");
    expect(pdfRoute).toContain("application/pdf");
    expect(pdfRoute).toContain('"Content-Disposition": `inline;');
    expect(pdfRoute).toContain('"Cache-Control": "private, no-store"');
  });

  test("the client's print button opens the filtered PDF route in a new tab", () => {
    expect(client).toContain("/api/recettes/pdf?");
    expect(client).toContain('target="_blank"');
  });
});
