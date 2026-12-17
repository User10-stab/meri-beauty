import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { allocateExpenseToPeriod, isDeductibleExpenseKind, parseSalonExpenseInput } from "@/lib/gestion/expenses";
import { normalizeGestionParams } from "@/lib/gestion/filters";
import { buildGestionReport } from "@/lib/gestion/build-gestion-report";

const root = fileURLToPath(new URL("../../", import.meta.url));
const source = (path) => readFileSync(`${root}${path}`, "utf8").replace(/\r\n/g, "\n");

const d = (y, m, day) => new Date(y, m - 1, day);
const endOf = (y, m, day) => new Date(y, m - 1, day, 23, 59, 59, 999);

describe("parseSalonExpenseInput", () => {
  it("accepts a monthly rent and stores the first day of each month", () => {
    const { data, errors } = parseSalonExpenseInput({
      category: "RENT",
      label: " Loyer du salon ",
      amountTtc: "1200",
      vatRate: 0,
      isRecurring: true,
      startMonth: "2026-09",
      endMonth: "2027-08",
    });
    expect(errors).toBeUndefined();
    expect(data.label).toBe("Loyer du salon");
    expect(data.amountTtc).toBe(1200);
    expect(data.date).toEqual(d(2026, 9, 1));
    expect(data.endDate).toEqual(d(2027, 8, 1));
  });

  it("stores the charge kind, defaulting to « Exact », and accepts suppliers on all charges", () => {
    const base = { category: "OTHER", label: "Comptable", amountTtc: "150", vatRate: 21, isRecurring: true, startMonth: "2026-09" };
    expect(parseSalonExpenseInput({ ...base, kind: "ESTIMATE" }).data.kind).toBe("ESTIMATE");
    expect(parseSalonExpenseInput({ ...base, kind: "WHATEVER" }).data.kind).toBe("EXACT");
    expect(parseSalonExpenseInput(base).data.kind).toBe("EXACT");

    const stock = parseSalonExpenseInput({ ...base, kind: "STOCK_PURCHASE", supplierName: " Beauté Pro " }).data;
    expect(stock.kind).toBe("STOCK_PURCHASE");
    expect(stock.supplierName).toBe("Beauté Pro");
    expect(parseSalonExpenseInput({ ...base, kind: "EXACT", supplierName: "Beauté Pro" }).data.supplierName).toBe("Beauté Pro");
  });

  it("keeps the payment deadline separate from the invoice date and rejects invalid dates", () => {
    const invoice = { category: "OTHER", label: "Facture", amountTtc: "121", vatRate: 21, date: "2026-12-15" };
    const { data } = parseSalonExpenseInput({ ...invoice, dueDate: "2027-01-15" });
    expect(data.date).toEqual(d(2026, 12, 15));
    expect(data.dueDate.toISOString()).toBe("2027-01-15T00:00:00.000Z");
    expect(parseSalonExpenseInput(invoice).data.dueDate).toBeNull();
    expect(parseSalonExpenseInput({ ...invoice, dueDate: "2027-01-00", vatRate: "" }).errors)
      .toMatchObject({ dueDate: expect.any(String), vatRate: expect.any(String) });
  });

  it("distinguishes VAT deduction pending confirmation from a confirmed zero or partial rate", () => {
    const invoice = { category: "OTHER", label: "Facture", amountTtc: "121", vatRate: 21, date: "2026-12-15" };
    expect(parseSalonExpenseInput(invoice).data).not.toHaveProperty("vatDeductionRate");
    for (const [input, stored] of [["", null], ["0", 0], ["37,50", 37.5], ["100", 100]]) {
      expect(parseSalonExpenseInput({ ...invoice, vatDeductionRate: input }).data.vatDeductionRate).toBe(stored);
    }
    for (const input of ["100,01", "15,123", -1, [10]]) {
      expect(parseSalonExpenseInput({ ...invoice, vatDeductionRate: input }).errors.vatDeductionRate).toBeDefined();
    }
    expect(parseSalonExpenseInput({ ...invoice, kind: "ESTIMATE", vatDeductionRate: 100 }).data.vatDeductionRate).toBeNull();
    expect(parseSalonExpenseInput({ ...invoice, vatRate: 0, vatDeductionRate: 100 }).data.vatDeductionRate).toBeNull();
  });

  it("never deducts a stock purchase from the profit (it is already in the cost of goods sold)", () => {
    expect(isDeductibleExpenseKind("EXACT")).toBe(true);
    expect(isDeductibleExpenseKind("ESTIMATE")).toBe(true);
    expect(isDeductibleExpenseKind("STOCK_PURCHASE")).toBe(false);
  });

  it("rejects bad amounts, unknown VAT rates, and an end month before the start", () => {
    const { errors } = parseSalonExpenseInput({
      category: "RENT",
      label: "Loyer",
      amountTtc: "-5",
      vatRate: 19,
      isRecurring: true,
      startMonth: "2026-09",
      endMonth: "2026-08",
    });
    expect(Object.keys(errors).sort()).toEqual(["amountTtc", "endMonth", "vatRate"]);
  });

  it("requires a date on a one-off bill and a known category", () => {
    const { errors } = parseSalonExpenseInput({ category: "CAR", label: "x", amountTtc: 10, vatRate: 21 });
    expect(errors.category).toBeDefined();
    expect(errors.date).toBeDefined();
  });
});

describe("allocateExpenseToPeriod", () => {
  const rent = { amountTtc: 1200, vatRate: 0, date: d(2026, 9, 1), isRecurring: true, endDate: null };

  it("counts a monthly charge once per whole month covered", () => {
    const result = allocateExpenseToPeriod(rent, d(2026, 9, 1), endOf(2026, 11, 30));
    expect(result.amountTtc).toBe(3600);
    expect(result.byMonth.map((m) => m.month)).toEqual(["2026-09", "2026-10", "2026-11"]);
  });

  it("never prorates: a month the period only partly covers still carries the whole charge", () => {
    // 1–28 September (the default "month so far" view) = the full September rent.
    expect(allocateExpenseToPeriod(rent, d(2026, 9, 1), endOf(2026, 9, 28)).amountTtc).toBe(1200);
    // 15 September → 3 October touches two months: two whole rents.
    const straddling = allocateExpenseToPeriod(rent, d(2026, 9, 15), endOf(2026, 10, 3));
    expect(straddling.amountTtc).toBe(2400);
    expect(straddling.byMonth.map((m) => m.month)).toEqual(["2026-09", "2026-10"]);
    expect(straddling).not.toHaveProperty("prorated");
  });

  it("a charge starting after the period ends counts nothing", () => {
    const later = { ...rent, date: d(2026, 10, 1) };
    expect(allocateExpenseToPeriod(later, d(2026, 9, 1), endOf(2026, 9, 30)).amountTtc).toBe(0);
  });

  it("never counts months before the start or after the end month", () => {
    const bounded = { ...rent, endDate: d(2026, 10, 1) };
    const result = allocateExpenseToPeriod(bounded, d(2026, 8, 1), endOf(2026, 12, 31));
    expect(result.byMonth.map((m) => m.month)).toEqual(["2026-09", "2026-10"]);
    expect(result.amountTtc).toBe(2400);
  });

  it("derives the HT base from the VAT rate", () => {
    const internet = { amountTtc: 60.5, vatRate: 21, date: d(2026, 9, 1), isRecurring: true, endDate: null };
    expect(allocateExpenseToPeriod(internet, d(2026, 9, 1), endOf(2026, 9, 30)).amountHt).toBe(50);
  });

  it("counts a one-off bill only when its date is inside the period", () => {
    const bill = { amountTtc: 121, vatRate: 21, date: d(2026, 9, 20), isRecurring: false, endDate: null };
    expect(allocateExpenseToPeriod(bill, d(2026, 9, 1), endOf(2026, 9, 30)).amountHt).toBe(100);
    expect(allocateExpenseToPeriod(bill, d(2026, 10, 1), endOf(2026, 10, 31)).amountTtc).toBe(0);
  });
});

describe("buildGestionReport", () => {
  function clientMock({ transactions, orderTransactions = [], cashMovements = [], expenses = [] }) {
    return {
      user: { findMany: vi.fn(() => Promise.resolve([{ id: "u_admin", staff: null }])) },
      transaction: {
        findMany: vi.fn(({ where }) => {
          // Second call: the order-cost lookup by id.
          if (where?.id?.in) return Promise.resolve(orderTransactions.filter((t) => where.id.in.includes(t.id)));
          return Promise.resolve(transactions);
        }),
      },
      cashMovement: { findMany: vi.fn(() => Promise.resolve(cashMovements)) },
      salonExpense: { findMany: vi.fn(() => Promise.resolve(expenses)) },
    };
  }

  const orderPayment = { order: { orderNumber: 1, user: null }, invoice: { number: "F-1", vatRate: 21 } };
  const servicePayment = {
    appointment: { user: null, staffService: { service: { name: "Soin" } } },
    invoice: { number: "F-2", vatRate: 21 },
  };

  it("subtracts product cost, salon charges and till expenses from HT revenue", async () => {
    const client = clientMock({
      transactions: [
        { id: "t1", amount: 121, paidAt: d(2026, 9, 3), method: "CARD", transactionType: "FINAL_PAYMENT", payment: orderPayment },
        { id: "t2", amount: 242, paidAt: d(2026, 9, 4), method: "CASH", transactionType: "FINAL_PAYMENT", payment: servicePayment },
      ],
      orderTransactions: [
        {
          id: "t1",
          amount: 121,
          payment: {
            totalAmount: 121,
            order: {
              items: [
                { quantity: 2, variantId: "v1", variant: { costPrice: 20 } },
                { quantity: 1, variantId: null, variant: null }, // ad-hoc service line — no cost
              ],
            },
          },
        },
      ],
      cashMovements: [{ id: "m1", amount: 10, label: "Dépense: sacs", pieceNumber: "D0001", occurredAt: d(2026, 9, 5) }],
      expenses: [
        { id: "e1", category: "RENT", label: "Loyer", amountTtc: 150, vatRate: 0, date: d(2026, 9, 1), isRecurring: true, endDate: null },
      ],
    });

    const report = await buildGestionReport(client, normalizeGestionParams({ from: "2026-09-01", to: "2026-09-30" }));

    expect(report.summary.revenueHt).toBe(300); // 100 + 200
    expect(report.summary.costHt).toBe(40);
    expect(report.summary.grossMarginHt).toBe(260);
    expect(report.summary.chargesHt).toBe(150);
    expect(report.summary.cashExpenses).toBe(10);
    expect(report.summary.netProfitHt).toBe(100);
    expect(report.categories.find((c) => c.category === "ORDER").marginHt).toBe(60);
    expect(report.months).toEqual([
      expect.objectContaining({ month: "2026-09", revenueHt: 300, costHt: 40, chargesHt: 150, cashExpenses: 10, netProfitHt: 100 }),
    ]);
    // TVA per month (121 + 242 TTC at 21 %) — the « Par mois » column, adding up to the total.
    expect(report.months[0]).toMatchObject({ revenueTtc: 363, revenueVat: 63 });
    expect(report.summary.revenueVat).toBe(63);
  });

  it("lists the products sold without a purchase price, once per order even when paid in several parts", async () => {
    const items = [
      { quantity: 2, variantId: "v-nocost", variant: { costPrice: 0, name: "Sunny", product: { id: "p1", name: "Builder Gel" } } },
      { quantity: 1, variantId: "v-ok", variant: { costPrice: 5, name: "Standard", product: { id: "p2", name: "Lime" } } },
    ];
    const order = { id: "o1", orderNumber: 43, items };
    const client = clientMock({
      transactions: [
        { id: "t1", amount: 60.5, paidAt: d(2026, 9, 3), method: "CARD", transactionType: "DEPOSIT", payment: orderPayment },
        { id: "t2", amount: 60.5, paidAt: d(2026, 9, 9), method: "CARD", transactionType: "FINAL_PAYMENT", payment: orderPayment },
      ],
      // Acompte + solde: two transactions of the SAME order.
      orderTransactions: ["t1", "t2"].map((id) => ({ id, amount: 60.5, payment: { totalAmount: 121, order } })),
    });

    const report = await buildGestionReport(client, normalizeGestionParams({ from: "2026-09-01", to: "2026-09-30" }));

    expect(report.summary.itemsWithoutCost).toBe(2); // not 4
    expect(report.summary.productsWithoutCost).toEqual([
      {
        variantId: "v-nocost",
        productId: "p1",
        productName: "Builder Gel",
        variantName: "Sunny",
        productDeleted: false,
        quantity: 2,
        orderNumbers: [43],
      },
    ]);
  });

  it("flags a product deleted from the catalogue since — its product page 404s (prod, SOLDE MABON)", async () => {
    const order = {
      id: "o51",
      orderNumber: 51,
      items: [{ quantity: 1, variantId: "v-gone", variant: { costPrice: 0, name: "Standard", isDeleted: true, product: { id: "p-gone", name: "SOLDE MABON", isDeleted: true } } }],
    };
    const client = clientMock({
      transactions: [{ id: "t1", amount: 12.5, paidAt: d(2026, 9, 18), method: "CASH", transactionType: "FINAL_PAYMENT", payment: orderPayment }],
      orderTransactions: [{ id: "t1", amount: 12.5, payment: { totalAmount: 12.5, order } }],
    });
    const report = await buildGestionReport(client, normalizeGestionParams({ from: "2026-09-01", to: "2026-09-30" }));
    expect(report.summary.productsWithoutCost[0]).toMatchObject({ productName: "SOLDE MABON", productDeleted: true, variantName: null });
  });

  it("the purchase price is entered on the Gestion page itself, guarded and audited — no dead product link", () => {
    const action = source("actions/dashboard/gestion.js");
    const setCost = action.slice(action.indexOf("export async function setVariantCostPrice"));
    expect(setCost).toContain("await requireGestionAccess()");
    expect(setCost).toContain("AUDIT_ACTIONS.VARIANT_COST_PRICE_SET");
    expect(setCost).toContain("value <= 0");
    // Found by id alone, deleted or not — a deleted product is exactly the case this exists for.
    expect(setCost).toContain("tx.productVariant.findUnique({\n        where: { id: variantId },");

    const client = source("components/dashboard/gestion/GestionClient.jsx");
    expect(client).toContain("setVariantCostPrice({ variantId: product.variantId, costPrice: value })");
    expect(client).toContain("product.productId && !product.productDeleted");
  });

  it("gives a refund its share of the product cost back, and prorates cost on an acompte", async () => {
    const client = clientMock({
      transactions: [
        { id: "t1", amount: 60.5, paidAt: d(2026, 9, 3), method: "CARD", transactionType: "DEPOSIT", payment: orderPayment },
        { id: "t2", amount: 60.5, paidAt: d(2026, 9, 9), method: "CARD", transactionType: "REFUND", payment: orderPayment },
      ],
      orderTransactions: ["t1", "t2"].map((id) => ({
        id,
        amount: 60.5,
        payment: { totalAmount: 121, order: { items: [{ quantity: 1, variantId: "v1", variant: { costPrice: 40 } }] } },
      })),
    });

    const report = await buildGestionReport(client, normalizeGestionParams({ from: "2026-09-01", to: "2026-09-30" }));
    expect(report.summary.revenueHt).toBe(0);
    expect(report.summary.costHt).toBe(0);
  });

  it("splits charges into exact / estimated, and lists stock purchases without deducting them", async () => {
    const client = clientMock({
      transactions: [],
      expenses: [
        { id: "e1", category: "RENT", label: "Loyer", amountTtc: 1000, vatRate: 0, date: d(2026, 9, 1), isRecurring: true, endDate: null, kind: "EXACT" },
        { id: "e2", category: "OTHER", label: "Impôts", amountTtc: 250, vatRate: 0, date: d(2026, 9, 1), isRecurring: true, endDate: null, kind: "ESTIMATE" },
        { id: "e3", category: "OTHER", label: "Achat de stock", amountTtc: 605, vatRate: 21, date: d(2026, 9, 10), isRecurring: false, endDate: null, kind: "STOCK_PURCHASE", supplierName: "Beauté Pro" },
      ],
    });
    const report = await buildGestionReport(client, normalizeGestionParams({ from: "2026-09-01", to: "2026-09-30" }));
    const { summary } = report;

    expect(summary.chargesExactHt).toBe(1000);
    expect(summary.chargesEstimatedHt).toBe(250);
    expect(summary.chargesHt).toBe(1250);
    expect(summary.stockPurchasesHt).toBe(500);
    expect(summary.stockPurchasesTtc).toBe(605);
    // The stock invoice is not in the profit, the charges by category or the month.
    expect(summary.netProfitHt).toBe(-1250);
    expect(report.months[0].chargesHt).toBe(1250);
    expect(summary.chargesByCategory.find((c) => c.category === "OTHER").amountHt).toBe(250);

    const stock = report.expenses.find((e) => e.id === "e3");
    expect(stock).toMatchObject({ kind: "STOCK_PURCHASE", deductible: false, supplierName: "Beauté Pro", periodAmountHt: 500 });
  });

  it("reconciles VAT and compares sales, stock invoices and estimated charges in HT for the period", async () => {
    const expense = { category: "OTHER", label: "Charge", date: d(2026, 9, 1), isRecurring: false };
    const client = clientMock({
      transactions: [
        { id: "sale", amount: 1210, paidAt: d(2026, 9, 3), method: "CARD", transactionType: "FINAL_PAYMENT", payment: servicePayment },
        { id: "refund", amount: 121, paidAt: d(2026, 10, 3), method: "CARD", transactionType: "REFUND", payment: servicePayment },
      ],
      expenses: [
        { ...expense, id: "stock", kind: "STOCK_PURCHASE", amountTtc: 242, vatRate: 21, vatDeductionRate: 50 },
        { ...expense, id: "monthly", kind: "EXACT", amountTtc: 121, vatRate: 21, vatDeductionRate: 100, isRecurring: true },
        { ...expense, id: "legacy", kind: "EXACT", amountTtc: 106, vatRate: 6 },
        { ...expense, id: "zero", kind: "EXACT", amountTtc: 112, vatRate: 12, vatDeductionRate: 0 },
        { ...expense, id: "estimate", kind: "ESTIMATE", amountTtc: 60.5, vatRate: 21, vatDeductionRate: 100 },
        { ...expense, id: "past", date: d(2026, 8, 30), kind: "STOCK_PURCHASE", amountTtc: 121, vatRate: 21, vatDeductionRate: 100 },
      ],
    });
    const params = normalizeGestionParams({ from: "2026-09-01", to: "2026-10-31" });
    const { summary, expenses } = await buildGestionReport(client, params);

    expect(summary).toMatchObject({ revenueHt: 900, revenueVat: 189, stockPurchasesHt: 200, chargesEstimatedHt: 50 });
    expect(summary.periodComparison).toEqual({
      supplierVat: 102, recoverableVat: 63, unconfirmedVat: 6, estimatedVatBalance: 126, vatBalance: 87, differenceHt: 650,
    });
    expect(expenses.find((entry) => entry.id === "legacy").vatDeductionRate).toBeNull();
    const filtered = await buildGestionReport(client, { ...params, category: "APPOINTMENT" });
    expect(filtered.summary.periodComparison).toBeNull();
  });

  it("splits the CA by payment method × document, every cell adding up to the CA", async () => {
    const noInvoice = { appointment: { user: null, staffService: { service: { name: "Soin" } } }, invoice: null };
    const client = clientMock({
      transactions: [
        // Cash with an invoice: Livre de caisse AND Factures — counted once.
        { id: "t1", amount: 121, paidAt: d(2026, 9, 3), method: "CASH", cashSessionId: "s1", pieceNumber: "R0001", transactionType: "FINAL_PAYMENT", payment: servicePayment },
        // Cash without an invoice: Livre de caisse + Livre de recettes.
        { id: "t2", amount: 60.5, paidAt: d(2026, 9, 4), method: "CASH", cashSessionId: "s1", pieceNumber: "R0002", transactionType: "FINAL_PAYMENT", payment: noInvoice },
        { id: "t3", amount: 242, paidAt: d(2026, 9, 5), method: "CARD", transactionType: "FINAL_PAYMENT", payment: noInvoice },
        { id: "t4", amount: 24.2, paidAt: d(2026, 9, 6), method: "CARD", transactionType: "REFUND", payment: noInvoice },
      ],
    });

    const report = await buildGestionReport(client, normalizeGestionParams({ from: "2026-09-01", to: "2026-09-30" }));
    const { lines, recettes, factures } = report.revenueSources;

    const cash = lines.find((l) => l.method === "CASH");
    expect(cash.label).toBe("Espèces — Livre de caisse");
    expect(cash.factures).toEqual({ ttc: 121, ht: 100, count: 1 });
    expect(cash.recettes).toEqual({ ttc: 60.5, ht: 50, count: 1 });
    // The refund comes off its own method and document.
    expect(lines.find((l) => l.method === "CARD").recettes).toEqual({ ttc: 217.8, ht: 180, count: 2 });
    expect(lines.map((l) => l.method)).toEqual(["CASH", "CARD"]);

    expect(recettes.ttc + factures.ttc).toBeCloseTo(report.summary.revenueTtc, 2);
    expect(report.summary.revenueTtc).toBe(399.3);

    // Résultat card: Caisse / Recettes / Factures, each payment in ONE line only —
    // the invoiced cash sale is a Facture, not Caisse.
    const { caisse, recettes: rec, factures: fac } = report.revenueOrigins;
    expect(caisse).toMatchObject({ ttc: 60.5, count: 1 });
    expect(rec).toMatchObject({ ttc: 217.8, count: 2 });
    expect(fac).toMatchObject({ ttc: 121, count: 1 });
    expect(caisse.ttc + rec.ttc + fac.ttc).toBeCloseTo(report.summary.revenueTtc, 2);

    // TVA reçue split the same way (refund included in Recettes), adding up to the total.
    expect(caisse.vat).toBe(10.5);
    expect(rec.vat).toBe(37.8);
    expect(fac.vat).toBe(21);
    expect(report.summary.revenueVat).toBe(69.3);
    expect(Math.round((caisse.vat + rec.vat + fac.vat) * 100)).toBe(Math.round(report.summary.revenueVat * 100));
  });

  it("puts salon cash taken off the till on its own line, so Espèces ties to the Livre de caisse", async () => {
    const noInvoice = { appointment: { user: null, staffService: { service: { name: "Soin" } } }, invoice: null };
    const client = clientMock({
      transactions: [
        { id: "t1", amount: 60.5, paidAt: d(2026, 9, 3), method: "CASH", cashSessionId: "s1", pieceNumber: "R0001", transactionType: "FINAL_PAYMENT", payment: noInvoice },
        { id: "t2", amount: 121, paidAt: d(2026, 9, 4), method: "CASH", cashSessionId: null, transactionType: "FINAL_PAYMENT", payment: noInvoice },
      ],
    });
    const report = await buildGestionReport(client, normalizeGestionParams({ from: "2026-09-01", to: "2026-09-30" }));
    const { lines } = report.revenueSources;
    expect(lines.map((l) => l.method)).toEqual(["CASH", "CASH_OFF_TILL"]);
    expect(lines[0].total.ttc).toBe(60.5);
    expect(lines[1].label).toBe("Espèces — hors caisse");
    expect(lines[1].total.ttc).toBe(121);
    expect(lines[0].total.ttc + lines[1].total.ttc).toBe(report.summary.revenueTtc);
  });

  it("does not compute a net profit for a single category — charges are salon-wide", async () => {
    const client = clientMock({ transactions: [] });
    const report = await buildGestionReport(
      client,
      normalizeGestionParams({ from: "2026-09-01", to: "2026-09-30", category: "APPOINTMENT" }),
    );
    expect(report.summary.netProfitHt).toBeNull();
  });

  it("reads revenue through the salon-scoped Livre de recettes, never its own query", () => {
    const builder = source("lib/gestion/build-gestion-report.js");
    expect(builder).toContain("buildRecettesJournal(client");
    expect(builder).not.toMatch(/staffId/);
  });
});

describe("Gestion wiring", () => {
  it("is OWNER/ADMIN only, on every server action", () => {
    const actions = source("actions/dashboard/gestion.js");
    expect(actions).toContain("DASHBOARD_PERMISSIONS.REPORTS");
    for (const name of ["getGestionReport", "createSalonExpense", "updateSalonExpense", "deleteSalonExpense"]) {
      const body = actions.slice(actions.indexOf(`export async function ${name}`));
      expect(body.slice(0, 300)).toContain("requireGestionAccess()");
    }
  });

  it("soft-deletes charges", () => {
    expect(source("actions/dashboard/gestion.js")).not.toContain("salonExpense.delete(");
  });

  it("sits under Ventes & paiements for admins", () => {
    expect(source("components/dashboard/Layouts/sidebar/data/index.js")).toMatch(
      /title: "Gestion", url: "\/dashboard\/gestion", roles: \[ROLES\.OWNER, ROLES\.ADMIN\]/,
    );
  });
});
