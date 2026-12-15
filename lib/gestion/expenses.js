/**
 * The salon's own running costs (model SalonExpense): vocabulary, input
 * validation and how a charge is spread over a reporting period.
 *
 * Pure and framework-free — shared by the Gestion server actions, the report
 * builder and the client form, and unit-tested against plain objects. Not a
 * "use server" module (see lib/livre-de-recettes/filters.js for that trap).
 */

import { roundMoney, calculateVatTotals } from "@/lib/tax-policy";

export const SALON_EXPENSE_CATEGORIES = ["RENT", "ELECTRICITY", "WATER", "INTERNET", "OTHER"];

export const SALON_EXPENSE_CATEGORY_LABELS = {
  RENT: "Loyer du salon",
  ELECTRICITY: "Électricité",
  WATER: "Eau",
  INTERNET: "Internet",
  OTHER: "Autre",
};

/**
 * What kind of charge it is. EXACT and ESTIMATE are both subtracted from the
 * net profit (only their reliability differs). STOCK_PURCHASE — a supplier
 * invoice for boutique stock — is listed but NEVER subtracted: the products'
 * purchase price already counts as « coût des produits vendus » when they
 * sell, so subtracting the invoice too would count them twice.
 */
export const SALON_EXPENSE_KINDS = ["EXACT", "ESTIMATE", "STOCK_PURCHASE"];

export const SALON_EXPENSE_KIND_LABELS = {
  EXACT: "Exact",
  ESTIMATE: "Estimé",
  STOCK_PURCHASE: "Achat de stock",
};

/** True when the charge reduces the net profit (everything but stock purchases). */
export function isDeductibleExpenseKind(kind) {
  return kind !== "STOCK_PURCHASE";
}

/** Belgian VAT rates a bill can carry (a lease is usually 0 %). */
export const SALON_EXPENSE_VAT_RATES = [0, 6, 12, 21];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_ONLY = /^\d{4}-\d{2}$/;

function parseDateOnly(value) {
  if (typeof value !== "string" || !DATE_ONLY.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  // Process TZ is Europe/Brussels (instrumentation.js): a Brussels-local midnight.
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

function parseMonth(value) {
  if (typeof value !== "string" || !MONTH_ONLY.test(value)) return null;
  const [year, month] = value.split("-").map(Number);
  if (month < 1 || month > 12) return null;
  return new Date(year, month - 1, 1);
}

/**
 * Validates the Gestion form. A one-off charge is dated by `date`
 * ("YYYY-MM-DD"); a recurring one runs monthly from `startMonth` through
 * `endMonth` ("YYYY-MM", optional = still running). Both are stored as the
 * first day of their month — the whole month is what a monthly charge covers.
 *
 * @returns {{ data?: object, errors?: Record<string, string> }}
 */
export function parseSalonExpenseInput(input = {}) {
  const errors = {};

  const category = SALON_EXPENSE_CATEGORIES.includes(input.category) ? input.category : null;
  if (!category) errors.category = "Choisissez un type de charge.";

  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label) errors.label = "Indiquez un libellé.";
  else if (label.length > 200) errors.label = "Le libellé ne peut pas dépasser 200 caractères.";

  const amount = Number(input.amountTtc);
  if (!Number.isFinite(amount) || amount <= 0) errors.amountTtc = "Le montant doit être strictement positif.";
  else if (amount > 1_000_000) errors.amountTtc = "Montant trop élevé.";

  const vatRate = Number(input.vatRate);
  if (input.vatRate == null || input.vatRate === "" || !SALON_EXPENSE_VAT_RATES.includes(vatRate)) {
    errors.vatRate = "Choisissez un taux de TVA valide.";
  }

  const isRecurring = input.isRecurring === true;
  const kind = SALON_EXPENSE_KINDS.includes(input.kind) ? input.kind : "EXACT";

  let vatDeductionRate = null;
  if (kind !== "ESTIMATE" && vatRate > 0) {
    const value = input.vatDeductionRate;
    if (value === undefined) vatDeductionRate = undefined;
    else if (value != null && value !== "") {
      const rate = String(value).trim().replace(",", ".");
      if (!["string", "number"].includes(typeof value) || !/^\d{1,3}(\.\d{1,2})?$/.test(rate) || Number(rate) > 100) {
        errors.vatDeductionRate = "Indiquez un pourcentage entre 0 et 100, avec deux décimales maximum.";
      } else {
        vatDeductionRate = Number(rate);
      }
    }
  }

  const supplierName = typeof input.supplierName === "string" ? input.supplierName.trim() : "";
  if (supplierName.length > 200) errors.supplierName = "Le nom du fournisseur ne peut pas dépasser 200 caractères.";
  let date = null;
  let endDate = null;
  let dueDate = null;

  if (isRecurring) {
    date = parseMonth(input.startMonth);
    if (!date) errors.startMonth = "Indiquez le premier mois.";
    if (input.endMonth) {
      endDate = parseMonth(input.endMonth);
      if (!endDate) errors.endMonth = "Mois de fin invalide.";
      else if (date && endDate < date) errors.endMonth = "Le mois de fin précède le premier mois.";
    }
  } else {
    date = parseDateOnly(input.date);
    if (!date) errors.date = "Indiquez la date de la facture.";
    if (input.dueDate) {
      if (parseDateOnly(input.dueDate)) dueDate = new Date(`${input.dueDate}T00:00:00Z`);
      else errors.dueDate = "Indiquez une date d’échéance valide.";
    }
  }

  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > 500) errors.note = "La note ne peut pas dépasser 500 caractères.";

  if (Object.keys(errors).length > 0) return { errors };

  return {
    data: {
      category,
      label,
      amountTtc: roundMoney(amount),
      vatRate,
      ...(vatDeductionRate === undefined ? {} : { vatDeductionRate }),
      date,
      dueDate,
      isRecurring,
      endDate,
      kind,
      supplierName: supplierName || null,
      note: note || null,
    },
  };
}

/** "YYYY-MM" of a local date — the key months are grouped by. */
export function monthKeyOf(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * How much of one charge falls inside [fromDate, toDate], split by month.
 *
 * A one-off charge counts in full if its date is inside the period, else not
 * at all. A monthly charge counts in FULL for every month the period touches
 * while it runs — never prorated by day (user's call, 2026-09-28: a rent is
 * owed for the whole month, so 1–28 September still carries the whole
 * September rent).
 *
 * @param {{ amountTtc: number|string, vatRate: number|string, date: Date|string,
 *   isRecurring: boolean, endDate?: Date|string|null }} expense
 * @returns {{ amountTtc: number, amountHt: number,
 *   byMonth: Array<{ month: string, amountTtc: number, amountHt: number }> }}
 */
export function allocateExpenseToPeriod(expense, fromDate, toDate) {
  const monthly = roundMoney(Number(expense.amountTtc));
  const monthlyHt = calculateVatTotals(monthly, Number(expense.vatRate)).totalExclVat;
  const date = new Date(expense.date);
  const byMonth = [];

  if (!expense.isRecurring) {
    if (date < fromDate || date > toDate) return { amountTtc: 0, amountHt: 0, byMonth };
    byMonth.push({ month: monthKeyOf(date), amountTtc: monthly, amountHt: monthlyHt });
    return { amountTtc: monthly, amountHt: monthlyHt, byMonth };
  }

  // Month granularity throughout: first day of the charge's first month,
  // first day of its last month (open-ended when null).
  const firstMonth = new Date(date.getFullYear(), date.getMonth(), 1);
  const end = expense.endDate ? new Date(expense.endDate) : null;
  const lastMonth = end ? new Date(end.getFullYear(), end.getMonth(), 1) : null;
  const periodFirstMonth = new Date(fromDate.getFullYear(), fromDate.getMonth(), 1);

  let cursor = firstMonth > periodFirstMonth ? firstMonth : periodFirstMonth;
  while (cursor <= toDate && (!lastMonth || cursor <= lastMonth)) {
    byMonth.push({ month: monthKeyOf(cursor), amountTtc: monthly, amountHt: monthlyHt });
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
  }

  return {
    amountTtc: roundMoney(monthly * byMonth.length),
    amountHt: roundMoney(monthlyHt * byMonth.length),
    byMonth,
  };
}
