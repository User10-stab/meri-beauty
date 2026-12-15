import { SALON_EXPENSE_VAT_RATES } from "@/lib/gestion/expenses";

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

const INVOICE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["isInvoice", "supplierName", "invoiceDate", "dueDate", "totalTtc", "totalHt", "vatAmount", "vatRates", "uncertain"],
  properties: {
    isInvoice: { type: "boolean", description: "true if the document is an invoice, bill or receipt." },
    supplierName: { ...nullable("string"), description: "Company that issued the invoice (the seller), never the customer." },
    invoiceDate: { ...nullable("string"), description: "Invoice issue date, YYYY-MM-DD." },
    dueDate: { ...nullable("string"), description: "Payment due date, YYYY-MM-DD. null if not printed." },
    totalTtc: { ...nullable("number"), description: "Grand total to pay, VAT included, in euros." },
    totalHt: { ...nullable("number"), description: "Total excluding VAT, in euros." },
    vatAmount: { ...nullable("number"), description: "Total VAT amount, in euros." },
    vatRates: { type: "array", items: { type: "number" }, description: "Every VAT rate (in %) applied on the invoice, e.g. [21] or [6, 21]." },
    uncertain: { type: "boolean", description: "true if any amount was hard to read or ambiguous." },
  },
};

const INSTRUCTIONS = `You read Belgian and European supplier invoices (French, Dutch or English) for a beauty salon's bookkeeping.
Extract the fields exactly as printed on the invoice. Amounts are plain numbers in euros (1.234,56 € -> 1234.56).
Use the invoice's final summary totals, never a single line item. If the invoice has several pages, use the final total.
Use null for anything not printed on the document; do not compute or guess a value that is not there.
Set uncertain to true when the scan is blurry, several different grand totals appear, or you are not sure.`;

function cents(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1_000_000 ? Math.round(value * 100) : null;
}

function isoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : value;
}

function cleanText(value) {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  return text || null;
}

/** Turns the model's raw answer into the form's { data, review }, checking the totals ourselves. */
export function invoiceFromAiAnswer(answer) {
  if (!answer || typeof answer !== "object" || answer.isInvoice === false) return null;
  const total = cents(answer.totalTtc);
  const net = cents(answer.totalHt);
  const tax = answer.vatAmount === 0 ? 0 : cents(answer.vatAmount);
  const rates = [...new Set((Array.isArray(answer.vatRates) ? answer.vatRates : []).filter((rate) => typeof rate === "number"))];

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
  const data = {
    amountTtc: total != null && !inconsistent ? (total / 100).toFixed(2) : null,
    vatRate,
    supplierName: cleanText(answer.supplierName),
    date: isoDate(answer.invoiceDate),
    dueDate: isoDate(answer.dueDate),
  };
  if (Object.values(data).every((value) => value == null)) return null;
  return {
    data,
    review: {
      ai: true,
      ocr: false,
      partial: false,
      verified: data.amountTtc != null && net != null && tax != null,
      reason,
      vatMultiple: rates.length > 1,
      candidates: total != null && inconsistent ? [{ amountTtc: (total / 100).toFixed(2), source: "Total TTC lu par l’IA", page: 1 }] : [],
    },
  };
}

/**
 * @param {Uint8Array} bytes  the PDF
 * @param {string} filename
 * @param {{ client?: object, model?: string }} [options]  client is injectable for tests
 * @returns {Promise<{ data: object, review: object } | { fallback: string }>}
 */
export async function readInvoiceWithAi(bytes, filename, { client, model } = {}) {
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
            { type: "input_text", text: "Extract this invoice's fields." },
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
    return invoiceFromAiAnswer(answer) ?? { fallback: "unreadable" };
  } catch (error) {
    console.error("[gestion] lecture IA de la facture impossible :", error?.status ?? "", error?.message ?? error);
    return { fallback: fallbackReason(error) };
  }
}
