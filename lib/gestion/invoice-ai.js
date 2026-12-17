import { SALON_EXPENSE_VAT_RATES } from "@/lib/gestion/expenses";
import { ecbEuroRate } from "@/lib/gestion/exchange-rates";

/**
 * Reads a supplier invoice PDF with an OpenAI model (GPT-6 Luna by default)
 * and returns the same { data, review } shape as the rule-based reader, so
 * the « Ajouter une charge » form is filled the same way. Nothing is saved:
 * the user still checks the fields and clicks « Ajouter ».
 *
 * Only used when OPENAI_API_KEY is set. When it cannot give an answer it
 * says why ({ fallback }), the caller then uses the rule-based reader
 * (invoice-pdf.js) and the form tells the user why the AI was not used.
 */

/** Why the AI reader was skipped — shown above the form. */
export const AI_FALLBACK_REASONS = ["no_key", "invalid_key", "quota", "unavailable", "unreadable"];

function fallbackReason(error) {
  const status = error?.status;
  if (status === 401 || status === 403) return "invalid_key";
  if (status === 429) return "quota";
  return "unavailable";
}

export const DEFAULT_INVOICE_AI_MODEL = "gpt-6-luna";
const TIMEOUT_MS = 60_000;

const nullable = (type) => ({ type: [type, "null"] });

// Field names and descriptions are deliberately language-neutral: the model
// must find each value by its meaning, whatever words the invoice uses.
const INVOICE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["isInvoice", "supplierName", "invoiceDate", "dueDate", "currency", "grandTotal", "netTotal", "taxTotal", "taxRates", "uncertain"],
  properties: {
    isInvoice: { type: "boolean", description: "true if the document is an invoice, bill or receipt, in any language." },
    supplierName: { ...nullable("string"), description: "Name of the business that issued the invoice (the seller). Never the customer/buyer." },
    invoiceDate: { ...nullable("string"), description: "Issue date of the invoice as YYYY-MM-DD." },
    dueDate: { ...nullable("string"), description: "Payment due date as YYYY-MM-DD. null if not printed." },
    currency: { ...nullable("string"), description: "ISO 4217 code of the currency the amounts are in (EUR, USD, GBP, CHF…). null only if no currency appears anywhere." },
    grandTotal: { ...nullable("number"), description: "Final invoice total including every tax, in the invoice's own currency." },
    netTotal: { ...nullable("number"), description: "Total before tax, in the invoice's own currency." },
    taxTotal: { ...nullable("number"), description: "Total tax amount (VAT, sales tax, GST…), in the invoice's own currency. 0 if the invoice explicitly charges no tax." },
    taxRates: { type: "array", items: { type: "number" }, description: "Every tax rate in % applied on the invoice, e.g. [21] or [6, 21]. Empty if none is printed." },
    uncertain: { type: "boolean", description: "true if any value was hard to read or ambiguous." },
  },
};

const INSTRUCTIONS = `You extract data from supplier invoices for the bookkeeping of a beauty salon in Belgium. The salon is always the customer.
Invoices come from any country, in any language (French, Dutch, English, German, Spanish, Italian, Chinese…) and in any currency.
Identify every field by its meaning and place on the document, never by expecting a particular wording. For example the final total can read
"Total TTC", "Totaal incl. BTW", "Total", "Grand total", "Amount due", "Total due", "Gesamtbetrag", "Importe total" or "Totale fattura";
the tax can be called TVA, BTW, VAT, MwSt, USt, IVA, GST or sales tax; the amount before tax HT, excl. BTW, subtotal, net amount, Nettobetrag…

Rules:
- Amounts are plain numbers in the invoice's own currency, exactly as printed. Never convert currencies.
  Read separators the way the invoice's locale writes them: 1.234,56 / 1 234,56 / 1,234.56 / 1'234.56 are all 1234.56.
- currency: the code or symbol printed with the totals (€ = EUR, £ = GBP, CHF, ¥…). A bare "$" is USD unless the seller's
  country shows another dollar (CAD, AUD, NZD, SGD, HKD…). If no currency is shown anywhere, return null and set uncertain.
- grandTotal: the invoice's final total after discounts, with shipping and every tax. Not a line item, not a subtotal,
  and not a remaining balance after a deposit or earlier payment. With several pages, use the final summary.
- netTotal and taxTotal: the summary totals before tax and of tax. taxTotal is 0 when the invoice explicitly charges
  no tax (exempt, reverse charge / autoliquidation, 0 %); null when it is simply not printed.
- Dates: return YYYY-MM-DD. Month names can be in any language. Read numeric dates with the convention of the seller's
  country (United States: MM/DD/YYYY; Europe and most others: DD/MM/YYYY); if a numeric date stays ambiguous, set uncertain.
- Use null for anything not printed on the document; do not compute or guess a value that is not there.
- Set uncertain to true when the scan is blurry, several different grand totals appear, the currency is unclear, or you are not sure.`;

const EUR_MAX_CENTS = 100_000_000; // 1 000 000 € — anything above is a misreading

function cents(value) {
  // Generous cap: the invoice may be in a currency with large figures (JPY, HUF…); euros are capped after conversion.
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1_000_000_000 ? Math.round(value * 100) : null;
}

function currencyCode(value) {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

const frNumber = (value, digits, maxDigits = digits) =>
  new Intl.NumberFormat("fr-BE", { minimumFractionDigits: digits, maximumFractionDigits: maxDigits }).format(value);
const frDate = (iso) => iso.split("-").reverse().join("/");

function isoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : value;
}

function cleanText(value) {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  return text || null;
}

/**
 * Turns the model's raw answer into the form's { data, review }, checking the
 * totals ourselves (in the invoice's currency, before any rounding) and
 * converting a foreign-currency total into euros.
 *
 * @param {object} answer  the model's JSON
 * @param {{ rate: number, rateDate: string } | null} [exchange]  ECB rate (1 EUR = rate × currency) for a non-euro invoice
 */
export function invoiceFromAiAnswer(answer, exchange = null) {
  if (!answer || typeof answer !== "object" || answer.isInvoice === false) return null;
  const printedCurrency = currencyCode(answer.currency);
  const currency = printedCurrency ?? "EUR";
  const foreign = currency !== "EUR";
  const total = cents(answer.grandTotal);
  const net = cents(answer.netTotal);
  const tax = answer.taxTotal === 0 ? 0 : cents(answer.taxTotal);
  const rates = [...new Set((Array.isArray(answer.taxRates) ? answer.taxRates : []).filter((rate) => typeof rate === "number"))];

  // Invoice currency → euro cents. null when the rate is unknown: never pass a foreign amount off as euros.
  const toEur = (value) => {
    if (value == null) return null;
    const eur = !foreign ? value : exchange?.rate > 0 ? Math.round(value / exchange.rate) : null;
    return eur != null && eur > 0 && eur <= EUR_MAX_CENTS ? eur : null;
  };
  const totalEur = toEur(total);

  const inconsistent = total != null && (
    (net != null && net > total) ||
    (tax != null && tax > total) ||
    (net != null && tax != null && Math.abs(net + tax - total) > 1)
  );
  const base = net ?? (tax != null && total != null ? total - tax : null);
  const vat = tax ?? (net != null && total != null ? total - net : null);
  // Only one rate on the invoice, one the app knows, and it must agree with HT × rate = TVA.
  const vatRate = rates.length === 1 && SALON_EXPENSE_VAT_RATES.includes(rates[0]) && !inconsistent &&
    (base == null || vat == null || (base > 0 && Math.abs(Math.round((base * rates[0]) / 100) - vat) <= 1))
    ? rates[0]
    : rates.length === 0 && vat === 0 && total != null ? 0 : null;

  const reason = inconsistent ? "inconsistent" : answer.uncertain ? "uncertain" : null;
  const conversion = foreign && total != null
    ? {
        currency,
        originalTotal: (total / 100).toFixed(2),
        rate: totalEur != null ? exchange.rate : null,
        rateDate: totalEur != null ? exchange.rateDate : null,
        amountEur: totalEur != null ? (totalEur / 100).toFixed(2) : null,
      }
    : null;
  const data = {
    amountTtc: totalEur != null && !inconsistent ? (totalEur / 100).toFixed(2) : null,
    vatRate,
    supplierName: cleanText(answer.supplierName),
    date: isoDate(answer.invoiceDate),
    dueDate: isoDate(answer.dueDate),
    // Keeps the original amount and the rate with the charge, for the accountant.
    note: conversion?.amountEur
      ? `Facture de ${frNumber(total / 100, 2)} ${currency} convertie au taux BCE du ${frDate(conversion.rateDate)} (1 EUR = ${frNumber(conversion.rate, 2, 6)} ${currency}).`
      : null,
  };
  if (Object.values(data).every((value) => value == null) && !conversion) return null;
  return {
    data,
    review: {
      ai: true,
      ocr: false,
      partial: false,
      verified: data.amountTtc != null && net != null && tax != null,
      reason,
      vatMultiple: rates.length > 1,
      // A tax rate that is not a Belgian one (French 20 %, US sales tax…): the user picks the rate.
      foreignTaxRate: rates.length === 1 && !SALON_EXPENSE_VAT_RATES.includes(rates[0]) ? rates[0] : null,
      currency: conversion,
      currencyAssumed: printedCurrency == null && total != null,
      candidates: totalEur != null && inconsistent
        ? [{ amountTtc: (totalEur / 100).toFixed(2), source: foreign ? `Total lu par l’IA (${frNumber(total / 100, 2)} ${currency})` : "Total TTC lu par l’IA", page: 1 }]
        : [],
    },
  };
}

/**
 * @param {Uint8Array} bytes  the PDF
 * @param {string} filename
 * @param {{ client?: object, model?: string, euroRate?: typeof ecbEuroRate }} [options]  client and euroRate are injectable for tests
 * @returns {Promise<{ data: object, review: object } | { fallback: string }>}
 */
export async function readInvoiceWithAi(bytes, filename, { client, model, euroRate = ecbEuroRate } = {}) {
  let openai = client;
  if (!openai) {
    if (!process.env.OPENAI_API_KEY) return { fallback: "no_key" };
    const { default: OpenAI } = await import("openai");
    openai = new OpenAI({ timeout: TIMEOUT_MS, maxRetries: 1 });
  }
  try {
    const response = await openai.responses.create({
      model: model ?? process.env.OPENAI_INVOICE_MODEL ?? DEFAULT_INVOICE_AI_MODEL,
      instructions: INSTRUCTIONS,
      reasoning: { effort: "low" },
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_file",
              filename: filename || "facture.pdf",
              file_data: `data:application/pdf;base64,${Buffer.from(bytes).toString("base64")}`,
            },
            { type: "input_text", text: "Extract this invoice's fields, whatever its language and currency." },
          ],
        },
      ],
      text: { format: { type: "json_schema", name: "supplier_invoice", schema: INVOICE_SCHEMA, strict: true } },
      store: false,
    });
    if (response?.status && response.status !== "completed") return { fallback: "unavailable" };
    let answer;
    try {
      answer = JSON.parse(response.output_text);
    } catch {
      return { fallback: "unavailable" };
    }
    const currency = currencyCode(answer?.currency);
    // ECB rate of the invoice date (last one published before it on a weekend/holiday).
    const exchange = currency && currency !== "EUR" && answer?.isInvoice !== false
      ? await euroRate(currency, isoDate(answer.invoiceDate))
      : null;
    return invoiceFromAiAnswer(answer, exchange) ?? { fallback: "unreadable" };
  } catch (error) {
    console.error("[gestion] lecture IA de la facture impossible :", error?.status ?? "", error?.message ?? error);
    return { fallback: fallbackReason(error) };
  }
}
