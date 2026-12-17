import { roundMoney } from "@/lib/tax-policy";
import { SALON_PAYMENT_WHERE } from "@/lib/authorization/salon-scope";
import { buildRecettesJournal } from "@/lib/livre-de-recettes/build-recettes-journal";
import { RECETTES_CATEGORIES, RECETTES_CATEGORY_LABELS, RECETTES_METHODS, METHOD_LABELS } from "@/lib/livre-de-recettes/filters";
import { buildTopClients } from "@/lib/gestion/top-clients";
import {
  allocateExpenseToPeriod,
  isDeductibleExpenseKind,
  monthKeyOf,
  SALON_EXPENSE_CATEGORY_LABELS,
  SALON_EXPENSE_KIND_LABELS,
} from "@/lib/gestion/expenses";

/**
 * The Gestion report: what the salon actually earned over a period, HT.
 *
 *   Chiffre d'affaires HT           ← the Livre de recettes, net of refunds
 * − Coût d'achat des produits vendus ← ProductVariant.costPrice (HT)
 * = Marge brute
 * − Charges du salon               ← SalonExpense (électricité, eau, loyer…)
 * − Dépenses de caisse             ← CashMovement EXPENSE from the Livre de caisse
 * = Bénéfice net
 *
 * Revenue is taken from buildRecettesJournal rather than re-queried, so the
 * turnover here is the Livre de recettes' turnover, to the cent — same salon
 * scope (never an independent's sale), same refund netting, same HT/TVA split.
 *
 * Product cost is today's `costPrice` (OrderItem keeps no cost snapshot),
 * spread over an order's transactions in proportion to the amount each one
 * carries: an acompte carries its share of the cost, and a refund takes its
 * share back out. Ad-hoc service lines have no variant and so no cost.
 *
 * Till expenses carry no VAT breakdown, so their full amount is subtracted —
 * the prudent side of the estimate.
 *
 * With a category filter, the salon-wide costs (charges, till expenses)
 * cannot be attributed to one category: they are still listed, but the net
 * profit is only computed for "Toutes les catégories".
 *
 * @param {import("@prisma/client").PrismaClient} client
 * @param {{ from: string, to: string, fromDate: Date, toDate: Date, category: "ALL"|string, topBy?: "amount"|"count" }} params
 */
export async function buildGestionReport(client, { from, to, fromDate, toDate, category, topBy = "amount" }) {
  const journal = await buildRecettesJournal(client, { from, to, fromDate, toDate, method: "ALL", category });

  const [orderTransactions, cashExpenseRows, expenseRows] = await Promise.all([
    category === "ALL" || category === "ORDER"
      ? client.transaction.findMany({
          where: {
            id: { in: journal.rows.filter((row) => row.category === "ORDER").map((row) => row.id) },
          },
          select: {
            id: true,
            amount: true,
            payment: {
              select: {
                totalAmount: true,
                order: {
                  select: {
                    id: true,
                    orderNumber: true,
                    items: {
                      select: {
                        quantity: true,
                        variantId: true,
                        variant: {
                          select: {
                            costPrice: true,
                            name: true,
                            isDeleted: true,
                            product: { select: { id: true, name: true, isDeleted: true } },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        })
      : [],
    client.cashMovement.findMany({
      where: { type: "EXPENSE", occurredAt: { gte: fromDate, lte: toDate } },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
      select: { id: true, amount: true, label: true, pieceNumber: true, occurredAt: true },
    }),
    client.salonExpense.findMany({
      where: {
        isDeleted: false,
        OR: [
          { isRecurring: false, date: { gte: fromDate, lte: toDate } },
          { isRecurring: true, date: { lte: toDate }, OR: [{ endDate: null }, { endDate: { gte: startOfMonth(fromDate) } }] },
        ],
      },
      orderBy: [{ date: "asc" }, { createdAt: "asc" }],
      include: { createdBy: { select: { fullName: true } } },
    }),
  ]);

  // ── Product cost, per transaction ────────────────────────────────────────
  const costByTransaction = new Map();
  // Products sold with no purchase price, listed so an admin can fix them.
  // Counted once per ORDER: an order paid in two parts (acompte + solde) or
  // later refunded has several transactions, and used to count its items
  // once per transaction.
  const missingCost = new Map();
  const ordersCountedForMissingCost = new Set();
  for (const transaction of orderTransactions) {
    const order = transaction.payment?.order;
    const items = order?.items ?? [];
    const orderKey = order?.id ?? transaction.id;
    const firstSeen = !ordersCountedForMissingCost.has(orderKey);
    ordersCountedForMissingCost.add(orderKey);
    let orderCost = 0;
    for (const item of items) {
      if (!item.variantId) continue; // ad-hoc service line — no stock, no purchase cost
      const unitCost = Number(item.variant?.costPrice ?? 0);
      if (!(unitCost > 0) && firstSeen) {
        const entry = missingCost.get(item.variantId) ?? {
          variantId: item.variantId,
          productId: item.variant?.product?.id ?? null,
          productName: item.variant?.product?.name ?? "Produit",
          variantName: item.variant?.name && item.variant.name !== "Standard" ? item.variant.name : null,
          // Deleted from the catalogue since (e.g. a one-off sale product):
          // its product page no longer opens, so the price is entered from
          // the Gestion page itself (setVariantCostPrice).
          productDeleted: Boolean(item.variant?.isDeleted || item.variant?.product?.isDeleted),
          quantity: 0,
          orderNumbers: [],
        };
        entry.quantity += item.quantity;
        if (order?.orderNumber != null && !entry.orderNumbers.includes(order.orderNumber)) entry.orderNumbers.push(order.orderNumber);
        missingCost.set(item.variantId, entry);
      }
      orderCost += unitCost * item.quantity;
    }
    const orderTotal = Number(transaction.payment?.totalAmount ?? 0);
    const share = orderTotal > 0 ? Math.min(Number(transaction.amount) / orderTotal, 1) : 0;
    costByTransaction.set(transaction.id, orderCost * share);
  }

  // ── Revenue and cost, per category and per month ─────────────────────────
  const byCategory = new Map();
  const byMonth = new Map();
  const monthBucket = (key) => {
    let bucket = byMonth.get(key);
    if (!bucket) {
      bucket = { month: key, revenueHt: 0, revenueTtc: 0, costHt: 0, chargesHt: 0, cashExpenses: 0 };
      byMonth.set(key, bucket);
    }
    return bucket;
  };

  let revenueHt = 0;
  let revenueTtc = 0;
  let costHt = 0;

  // ── Where the CA comes from ──────────────────────────────────────────────
  // Two independent splits of the same total, each adding up to it exactly:
  //   document — Factures (the payment has an invoice) vs Livre de recettes
  //              (no invoice: that page lists only those, `excludeInvoiced`);
  //   method   — Espèces split in two: on a till session (= the Livre de
  //              caisse, to the cent) and off the till (salon cash taken
  //              without going through the caisse — it happened before the
  //              till was opened to staff, Sept. 2026), then Carte, En ligne,
  //              Virement.
  // A cash sale with an invoice is in BOTH the Livre de caisse and Factures,
  // so the two are shown as a matrix, never as three lines that would add up
  // to more than the CA.
  const emptyCell = () => ({ ttc: 0, ht: 0, count: 0 });
  const SOURCE_KEYS = RECETTES_METHODS.flatMap((m) => (m === "CASH" ? ["CASH", CASH_OFF_TILL] : [m]));
  const sourceMatrix = new Map(SOURCE_KEYS.map((m) => [m, { RECETTES: emptyCell(), FACTURES: emptyCell() }]));

  for (const row of journal.rows) {
    const sign = row.isRefund ? -1 : 1;
    const ht = sign * row.amountHt;
    const ttc = sign * row.amountTtc;
    const cost = sign * (costByTransaction.get(row.id) ?? 0);

    revenueHt += ht;
    revenueTtc += ttc;
    costHt += cost;

    const document = row.invoiceNumber != null ? "FACTURES" : "RECETTES";
    const sourceKey = row.method === "CASH" && row.offTill ? CASH_OFF_TILL : row.method;
    let methodCells = sourceMatrix.get(sourceKey);
    if (!methodCells) {
      methodCells = { RECETTES: emptyCell(), FACTURES: emptyCell() };
      sourceMatrix.set(sourceKey, methodCells);
    }
    methodCells[document].ttc += ttc;
    methodCells[document].ht += ht;
    methodCells[document].count += 1;

    let cat = byCategory.get(row.category);
    if (!cat) {
      cat = { category: row.category, label: row.categoryLabel, revenueHt: 0, revenueTtc: 0, costHt: 0, count: 0 };
      byCategory.set(row.category, cat);
    }
    cat.revenueHt += ht;
    cat.revenueTtc += ttc;
    cat.costHt += cost;
    cat.count += 1;

    const month = monthBucket(monthKeyOf(row.paidAt));
    month.revenueHt += ht;
    month.revenueTtc += ttc;
    month.costHt += cost;
  }

  // ── Salon charges ────────────────────────────────────────────────────────
  const expenses = [];
  let chargesHt = 0;
  let chargesTtc = 0;
  let chargesExactHt = 0;
  let chargesEstimatedHt = 0;
  // Supplier stock invoices: shown, never subtracted (see SALON_EXPENSE_KINDS).
  let stockPurchasesHt = 0;
  let stockPurchasesTtc = 0;
  let supplierVat = 0;
  let recoverableVat = 0;
  let unconfirmedVat = 0;
  const chargesByCategory = {};
  for (const expense of expenseRows) {
    const allocation = allocateExpenseToPeriod(expense, fromDate, toDate);
    if (allocation.amountTtc <= 0) continue;
    const kind = expense.kind ?? "EXACT";
    const vatDeductionRate = expense.vatDeductionRate == null ? null : Number(expense.vatDeductionRate);
    if (kind !== "ESTIMATE") {
      const amountVat = roundMoney(allocation.amountTtc - allocation.amountHt);
      supplierVat += amountVat;
      if (vatDeductionRate == null) unconfirmedVat += amountVat;
      else {
        // Round the deductible amount per invoice or recurring month before summing.
        for (const part of allocation.byMonth) {
          const partVat = roundMoney(part.amountTtc - part.amountHt);
          recoverableVat += roundMoney(partVat * vatDeductionRate / 100);
        }
      }
    }
    if (isDeductibleExpenseKind(kind)) {
      chargesHt += allocation.amountHt;
      chargesTtc += allocation.amountTtc;
      if (kind === "ESTIMATE") chargesEstimatedHt += allocation.amountHt;
      else chargesExactHt += allocation.amountHt;
      chargesByCategory[expense.category] = (chargesByCategory[expense.category] ?? 0) + allocation.amountHt;
      for (const part of allocation.byMonth) monthBucket(part.month).chargesHt += part.amountHt;
    } else {
      stockPurchasesHt += allocation.amountHt;
      stockPurchasesTtc += allocation.amountTtc;
    }

    expenses.push({
      id: expense.id,
      category: expense.category,
      categoryLabel: SALON_EXPENSE_CATEGORY_LABELS[expense.category] ?? expense.category,
      label: expense.label,
      amountTtc: Number(expense.amountTtc),
      vatRate: Number(expense.vatRate),
      vatDeductionRate,
      date: expense.date,
      dueDate: expense.dueDate ?? null,
      isRecurring: expense.isRecurring,
      endDate: expense.endDate,
      kind,
      kindLabel: SALON_EXPENSE_KIND_LABELS[kind] ?? kind,
      deductible: isDeductibleExpenseKind(kind),
      supplierName: expense.supplierName ?? null,
      note: expense.note,
      createdByName: expense.createdBy?.fullName ?? null,
      periodAmountTtc: allocation.amountTtc,
      periodAmountHt: allocation.amountHt,
    });
  }

  // ── Till expenses ────────────────────────────────────────────────────────
  let cashExpenses = 0;
  const cashExpenseList = cashExpenseRows.map((movement) => {
    const amount = Number(movement.amount);
    cashExpenses += amount;
    monthBucket(monthKeyOf(movement.occurredAt)).cashExpenses += amount;
    return {
      id: movement.id,
      pieceNumber: movement.pieceNumber,
      label: movement.label,
      occurredAt: movement.occurredAt,
      amount,
    };
  });

  revenueHt = roundMoney(revenueHt);
  revenueTtc = roundMoney(revenueTtc);
  costHt = roundMoney(costHt);
  chargesHt = roundMoney(chargesHt);
  chargesTtc = roundMoney(chargesTtc);
  cashExpenses = roundMoney(cashExpenses);

  const grossMarginHt = roundMoney(revenueHt - costHt);
  const revenueVat = roundMoney(revenueTtc - revenueHt);
  const isWholeSalon = category === "ALL";
  const netProfitHt = isWholeSalon ? roundMoney(grossMarginHt - chargesHt - cashExpenses) : null;
  const periodComparison = isWholeSalon ? {
    supplierVat: roundMoney(supplierVat),
    recoverableVat: roundMoney(recoverableVat),
    unconfirmedVat: roundMoney(unconfirmedVat),
    estimatedVatBalance: roundMoney(revenueVat - roundMoney(recoverableVat)),
    // TVA reçue sur les ventes − TVA payée aux fournisseurs (the Résultat card).
    vatBalance: roundMoney(revenueVat - roundMoney(supplierVat)),
    differenceHt: roundMoney(revenueHt - roundMoney(stockPurchasesHt) - roundMoney(chargesEstimatedHt)),
  } : null;

  const roundCell = (cell) => ({ ttc: roundMoney(cell.ttc), ht: roundMoney(cell.ht), count: cell.count });
  const documentTotals = { RECETTES: emptyCell(), FACTURES: emptyCell() };
  const revenueSources = [...sourceMatrix.entries()]
    .map(([method, cells]) => {
      for (const doc of ["RECETTES", "FACTURES"]) {
        documentTotals[doc].ttc += cells[doc].ttc;
        documentTotals[doc].ht += cells[doc].ht;
        documentTotals[doc].count += cells[doc].count;
      }
      return {
        method,
        label: SOURCE_LABELS[method] ?? METHOD_LABELS[method] ?? method,
        recettes: roundCell(cells.RECETTES),
        factures: roundCell(cells.FACTURES),
        total: roundCell({
          ttc: cells.RECETTES.ttc + cells.FACTURES.ttc,
          ht: cells.RECETTES.ht + cells.FACTURES.ht,
          count: cells.RECETTES.count + cells.FACTURES.count,
        }),
      };
    })
    .filter((line) => line.total.count > 0);

  // The three lines under « Chiffre d'affaires TTC » on the Résultat card.
  // Each payment lands in exactly ONE of them, so they add up to the CA:
  //   factures — every payment for an invoiced sale, whatever the method;
  //   caisse   — cash through the till (Livre de caisse), no invoice;
  //   recettes — everything else with no invoice: card, online, virement,
  //              cash taken outside the till.
  const originCell = () => ({ ttc: 0, ht: 0, count: 0, methods: [] });
  const origins = { caisse: originCell(), recettes: originCell(), factures: originCell() };
  const addOrigin = (bucket, label, cell) => {
    if (!cell.count) return;
    bucket.ttc += cell.ttc;
    bucket.ht += cell.ht;
    bucket.count += cell.count;
    bucket.methods.push({ label, ttc: roundMoney(cell.ttc) });
  };
  for (const [method, cells] of sourceMatrix.entries()) {
    const label = ORIGIN_METHOD_LABELS[method] ?? METHOD_LABELS[method] ?? method;
    addOrigin(method === "CASH" ? origins.caisse : origins.recettes, label, cells.RECETTES);
    addOrigin(origins.factures, label, cells.FACTURES);
  }
  // TVA received per origin (TTC − HT of that origin). Each payment is in one
  // origin only, so the three add up to « TVA reçue sur les ventes »; a cent
  // lost to rounding goes to the largest one so the lines always tie.
  const originVat = Object.fromEntries(Object.entries(origins).map(([key, o]) => [key, roundMoney(o.ttc - o.ht)]));
  const vatGap = roundMoney(revenueVat - Object.values(originVat).reduce((sum, vat) => sum + vat, 0));
  if (vatGap !== 0 && Math.abs(vatGap) <= 0.05) {
    const largest = Object.keys(originVat).reduce((a, b) => (Math.abs(originVat[b]) > Math.abs(originVat[a]) ? b : a));
    originVat[largest] = roundMoney(originVat[largest] + vatGap);
  }
  const revenueOrigins = Object.fromEntries(
    Object.entries(origins).map(([key, o]) => [key, { ...roundCell(o), vat: originVat[key], methods: o.methods }])
  );

  const categoryOrder = RECETTES_CATEGORIES.concat("OTHER");
  const categories = [...byCategory.values()]
    .sort((a, b) => categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category))
    .map((cat) => {
      const marginHt = roundMoney(cat.revenueHt - cat.costHt);
      return {
        category: cat.category,
        label: cat.label ?? RECETTES_CATEGORY_LABELS[cat.category] ?? cat.category,
        count: cat.count,
        revenueHt: roundMoney(cat.revenueHt),
        revenueTtc: roundMoney(cat.revenueTtc),
        costHt: roundMoney(cat.costHt),
        marginHt,
        marginRate: rate(marginHt, cat.revenueHt),
      };
    });

  const months = [...byMonth.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => {
      const grossHt = roundMoney(m.revenueHt - m.costHt);
      return {
        month: m.month,
        revenueHt: roundMoney(m.revenueHt),
        revenueTtc: roundMoney(m.revenueTtc),
        // Same derivation as summary.revenueVat, so the column adds up to it.
        revenueVat: roundMoney(roundMoney(m.revenueTtc) - roundMoney(m.revenueHt)),
        costHt: roundMoney(m.costHt),
        grossMarginHt: grossHt,
        chargesHt: roundMoney(m.chargesHt),
        cashExpenses: roundMoney(m.cashExpenses),
        netProfitHt: isWholeSalon ? roundMoney(grossHt - m.chargesHt - m.cashExpenses) : null,
      };
    });

  return {
    filters: {
      from,
      to,
      category,
      categoryLabel: category === "ALL" ? "Toutes les catégories" : RECETTES_CATEGORY_LABELS[category] ?? category,
      topBy,
    },
    generatedAt: new Date(),
    truncated: journal.truncated,
    summary: {
      revenueHt,
      revenueTtc,
      revenueVat,
      costHt,
      grossMarginHt,
      grossMarginRate: rate(grossMarginHt, revenueHt),
      chargesHt,
      chargesTtc,
      chargesExactHt: roundMoney(chargesExactHt),
      chargesEstimatedHt: roundMoney(chargesEstimatedHt),
      stockPurchasesHt: roundMoney(stockPurchasesHt),
      stockPurchasesTtc: roundMoney(stockPurchasesTtc),
      cashExpenses,
      netProfitHt,
      periodComparison,
      netMarginRate: netProfitHt == null ? null : rate(netProfitHt, revenueHt),
      itemsWithoutCost: [...missingCost.values()].reduce((sum, entry) => sum + entry.quantity, 0),
      // One row per variant, most units first — what the Gestion page lists
      // with a link to the product editor.
      productsWithoutCost: [...missingCost.values()].sort(
        (a, b) => b.quantity - a.quantity || a.productName.localeCompare(b.productName, "fr")
      ),
      chargesByCategory: Object.entries(chargesByCategory).map(([key, amountHt]) => ({
        category: key,
        label: SALON_EXPENSE_CATEGORY_LABELS[key] ?? key,
        amountHt: roundMoney(amountHt),
      })),
    },
    // CA split by payment method × document (see "Where the CA comes from").
    revenueSources: {
      lines: revenueSources,
      recettes: roundCell(documentTotals.RECETTES),
      factures: roundCell(documentTotals.FACTURES),
    },
    revenueOrigins,
    categories,
    // Best clients per category (products, RDV, formations, ateliers,
    // événements), for targeted promos — lib/gestion/top-clients.js.
    topClients: buildTopClients(journal.rows, category, { sortBy: topBy }),
    months,
    expenses,
    cashExpenses: cashExpenseList,
  };
}

// Cash on a till session is the Livre de caisse; cash with no session never
// reached it, so it gets its own line — the Espèces line then ties to the
// cash book to the cent.
const CASH_OFF_TILL = "CASH_OFF_TILL";
const SOURCE_LABELS = {
  CASH: "Espèces — Livre de caisse",
  [CASH_OFF_TILL]: "Espèces — hors caisse",
};
const ORIGIN_METHOD_LABELS = {
  CASH: "Espèces",
  [CASH_OFF_TILL]: "Espèces hors caisse",
};

function startOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

/** Margin as a % of revenue, one decimal; null when there is no revenue to divide by. */
function rate(part, whole) {
  if (!whole || Math.abs(whole) < 0.005) return null;
  return Math.round((part / whole) * 1000) / 10;
}
