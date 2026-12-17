import { SALON_EXPENSE_VAT_RATES } from "@/lib/gestion/expenses";
import { invoiceRowsFromText, readPdfInvoicePage } from "@/lib/gestion/invoice-layout";
import { readInvoiceWithAi } from "@/lib/gestion/invoice-ai";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_PAGES = 12;
const MAX_TEXT_LENGTH = 100_000;
// Labels are matched on accent-free lower-case text. French, Dutch and English
// first, then the common German / Spanish / Italian wordings. The AI reader
// (invoice-ai.js) does not depend on any of these: they only serve the fallback.
const TAX_WORD = "(?:tva|btw|vat|mwst|ust|iva|gst|sales tax|tax)";
const TTC_LABEL = new RegExp(String.raw`^(?:(?:montant |total )(?:ttc|tvac|toutes taxes comprises)|(?:total|totaal|gesamt|totale|importe total) (?:incl(?:usief|uding|\.)?\.? ${TAX_WORD}|${TAX_WORD} (?:included|inbegrepen|inkl\.?)|iva incluida|iva inclusa)|bruttobetrag|gesamtbetrag brutto)\b`, "iu");
const SHORT_TTC_LABEL = /^(?:ttc|tvac)\b/iu;
const TOTAL_LABEL = /^(?:montant total|total (?:de la )?facture|total general|invoice total|grand total|total amount|total due|amount due|factuurtotaal|totaal factuur|te betalen bedrag|gesamtbetrag|rechnungsbetrag|endbetrag|importe total|total factura|totale (?:fattura|documento|da pagare))\b/iu;
const HT_LABEL = /^(?:(?:montant |total |base |sous-total )?(?:hors taxes|ht)|total ex(?:cl)?\.? (?:vat|tax)|totaal excl\.? btw|sub-?total|sub total|net amount|amount before tax|nettobetrag|zwischensumme|base imponible|imponibile)\b/iu;
const VAT_AMOUNT_LABEL = /^(?:total (?:de )?(?:tva|vat|btw|tax)|montant (?:de (?:la )?)?tva|vat amount|tax amount|btw-bedrag|sales tax|mwst\.?|ust\.?|iva|gst|tva|vat|btw|tax)\b(?!\s*[:–-]?\s*\d[\d.,]*\s*%)/iu;
const TAX_AT_RATE_LABEL = new RegExp(String.raw`^${TAX_WORD}\.?\s+\d{1,2}(?:[,.]\d{1,3})?\s*%`, "iu");
const DATE_LABEL = /^(?:date (?:de (?:la )?facture|de facturation|d['’]emission)|invoice date|date of issue|issue date|factuurdatum|rechnungsdatum|fecha(?: de (?:la )?factura)?|data (?:della )?fattura|date(?=\s*:))\b/iu;
const DUE_LABEL = /^(?:date (?:limite )?(?:d['’]echeance|de paiement)|echeance(?: de paiement)?|(?:a )?payer (?:avant(?: le)?|au plus tard le)|due date|payment due(?: date)?|due by|pay by|vervaldatum|te betalen voor|falligkeitsdatum|fallig (?:am|bis)|zahlbar bis|fecha de vencimiento|vencimiento|scadenza)\b/iu;
const SUPPLIER_LABEL = /^(?:nom du fournisseur|fournisseur|[ée]metteur|vendeur|supplier|seller|vendor|leverancier|lieferant|verkaufer|proveedor|fornitore)(?=\s|:|$)/iu;
const COMPANY_NAME = /\b(?:s\.?r\.?l\.?|s\.?p\.?r\.?l\.?|s\.?a\.?r\.?l\.?|s\.?a\.?s\.?|s\.?a\.?|b\.?v\.?|n\.?v\.?|ltd|limited|llc|inc|corp|gmbh|ag|s\.?l\.?|s\.?p\.?a\.?)\.?$/iu;
const VAT_CONTEXT = /\b(?:tva|btw|vat|mwst|ust|iva|gst|tax)\b/i;
// A currency sign or code other than the euro, read when the invoice shows no € / EUR at all.
const FOREIGN_CURRENCY = /[$£¥₹₩₺]|\b(?:usd|gbp|chf|cad|aud|nzd|jpy|cny|rmb|hkd|sgd|sek|nok|dkk|pln|czk|huf|ron|bgn|try|inr|zar|mad|aed|brl|mxn)\b/iu;
const EURO_CURRENCY = /€|\beur(?:os?)?\b/iu;
const VAT_RATE_TOKEN = /(?<![\d.,])(\d{1,2}(?:[,.]\d{1,2})?)\s*%/g;
const PRODUCT_COLUMN = /^(?:articles?|produits?|designation|description|reference|quantite|qte|prix unitaire|items?|qty|quantity|unit price|artikel|omschrijving|aantal)\b/i;
// Month names (accent-free) → month number, in the languages supplier invoices come in.
const MONTHS = new Map(
  [
    "janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre",
    "january february march april may june july august september october november december",
    "jan feb mar apr may jun jul aug sep oct nov dec",
    "januari februari maart april mei juni juli augustus september oktober november december",
    "januar februar marz april mai juni juli august september oktober november dezember",
    "enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre",
    "gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre",
  ].flatMap((names) => names.split(" ").map((name, index) => [name, index + 1])),
);
MONTHS.set("sept", 9);

function normalize(value) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").replace(/[\u00a0\u202f]/g, " ").toLowerCase();
}

function cellBelow(row, index, next) {
  if (!next || next.page !== row.page || (next.y != null && next.y - row.y > 36)) return null;
  if (row.cells.length === next.cells.length) return next.cells[index];

  const cell = row.cells[index];
  if (cell?.left == null) return null;
  const distance = (other) => Math.min(Math.abs(cell.left - other.left), Math.abs(cell.right - other.right));
  const aligned = next.cells.filter((other) => distance(other) <= 26);
  return aligned.length === 1 ? aligned[0] : null;
}

function labeledValues(rows, label, read, { raw = false, includeRow = () => true } = {}) {
  const fieldText = (value) => raw ? value : normalize(value);
  const fieldValue = (value) => value.trimStart().replace(/^:\s*/, "");
  return rows.flatMap((row, index) => !includeRow(row) ? [] : row.cells.flatMap((cell, column) => {
    const text = fieldText(cell.text);
    const match = label.exec(text);
    if (!match) return [];
    const tail = fieldValue(text.slice(match[0].length));
    let source = cell.text;
    let value = read(tail);
    if (value == null && /^(?:\(?eur\)?|€)?$/i.test(tail)) {
      // A separate table cell can start with the punctuation that ends the label.
      const after = row.cells.slice(column + 1).find((other) => fieldValue(other.text));
      const below = cellBelow(row, column, rows[index + 1]);
      const candidate = [after, below].find((other) => other && read(fieldValue(fieldText(other.text))) != null);
      if (candidate) {
        value = read(fieldValue(fieldText(candidate.text)));
        source += " · " + candidate.text;
      }
    }
    return value == null ? [] : [{ value, source: source.slice(0, 160), page: row.page }];
  }));
}

function uniqueValue(values) {
  return new Set(values).size === 1 ? values[0] : null;
}

function uniqueField(matches) {
  return uniqueValue(matches.map(({ value }) => value));
}

function readMoney(value) {
  const match = /^(?:(?:eur|€|\(eur\))\s*)?((?:\d{1,3}(?:[ .,'’]\d{3})+|\d+)(?:[,.]\d{2})?)(?![\d.,/])\s*(%|€|[a-z]{3}\b)?/i.exec(value);
  if (!match || (match[2] && !/^(?:€|eur)$/i.test(match[2])) || /^\s*\d/.test(value.slice(match[0].length))) return null;
  const decimal = /[,.](\d{2})$/.exec(match[1]);
  const digits = (decimal ? match[1].slice(0, -3) : match[1]).replace(/[ .,'’]/g, "");
  const cents = Number(digits) * 100 + Number(decimal?.[1] ?? 0);
  return Number.isSafeInteger(cents) ? cents : null;
}

function readDate(value) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(value);
  const numeric = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?!\d)/.exec(value);
  // « 1 décembre 2026 », « 1st December 2026 », « 1. Dezember 2026 », « 1 de diciembre de 2026 »
  const named = /^(\d{1,2})(?:er|st|nd|rd|th)?\.?\s+(?:de\s+)?([a-z]+)\.?,?\s+(?:de\s+)?(\d{4})(?!\d)/.exec(value);
  // « December 1, 2026 », « Dec. 1st 2026 »
  const monthFirst = /^([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)/.exec(value);
  let year, month, day;
  if (iso) [, year, month, day] = iso.map(Number);
  else if (numeric) {
    [, day, month, year] = numeric.map(Number);
    // European day/month first; « 12/31/2026 » can only be an American month/day.
    if (month > 12 && day <= 12) [day, month] = [month, day];
  } else if (named) [day, month, year] = [Number(named[1]), MONTHS.get(named[2]), Number(named[3])];
  else if (monthFirst) [month, day, year] = [MONTHS.get(monthFirst[1]), Number(monthFirst[2]), Number(monthFirst[3])];
  if (!year || !month || !day) return null;

  const result = String(year) + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
  const date = new Date(result + "T00:00:00Z");
  return Number(year) >= 1900 && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === result ? result : null;
}

function readSupplier(rows) {
  const readName = (value) => {
    const name = value.split(/\s{2,}/, 1)[0].trim();
    return name.length <= 200 && /^\p{L}/u.test(name) && !/^(?:client|factur|date|adress|tva|btw|vat)\b/i.test(name) ? name : null;
  };
  const labeled = labeledValues(rows, SUPPLIER_LABEL, readName, { raw: true });
  if (labeled.length > 0) return uniqueField(labeled);

  // Look only at the seller header, above any billing recipient or address block.
  const lines = rows.filter((row) => row.page === 1).map((row) => row.cells[0]?.text ?? "");
  const headerEnd = lines.findIndex((line) => /^(?:client|facture a|facture pour|facture n|billing|customer|afnemer)\b/i.test(normalize(line)));
  const header = lines.slice(0, headerEnd >= 0 ? Math.min(headerEnd, 8) : 8);
  return uniqueValue(header.map(readName).filter((name) => name && COMPANY_NAME.test(name)));
}

function invoiceVatRates(rows) {
  const rates = new Set();
  const readRates = (value) => Array.from(value.matchAll(VAT_RATE_TOKEN), ([, rate]) => Number(rate.replace(",", ".")));
  for (const [index, row] of rows.entries()) {
    const line = normalize(row.cells.map(({ text }) => text).join(" "));
    if (!VAT_CONTEXT.test(line)) continue;
    readRates(line).forEach((rate) => rates.add(rate));

    const rateColumn = row.cells.findIndex(({ text }) => /^(?:taux(?: de)?(?: tva)?|vat rate|btw-tarief)$/i.test(normalize(text)));
    if (rateColumn < 0) continue;
    let previous = row;
    for (const next of rows.slice(index + 1, index + 9)) {
      const cell = cellBelow(previous, rateColumn, next);
      const values = cell && readRates(cell.text);
      if (!values?.length) break;
      values.forEach((rate) => rates.add(rate));
      previous = next;
    }
  }
  return rates;
}

function inspectInvoiceRows(rows, { ocr = false, partial = false } = {}) {
  // An item table may have a « Total TTC » column of its own. Only the
  // invoice summary can supply the amount of the charge.
  const summaryRow = (row) => !row.cells.some(({ text }) => PRODUCT_COLUMN.test(normalize(text)));
  const amounts = (label, includeRow = summaryRow) => labeledValues(rows, label, readMoney, { includeRow });
  const explicitTotals = amounts(TTC_LABEL);
  const otherTotals = explicitTotals.length ? [] : amounts(TOTAL_LABEL);
  const compactTotals = explicitTotals.length || otherTotals.length ? [] : amounts(SHORT_TTC_LABEL, (row) =>
    summaryRow(row) && row.cells.some(({ text }) => HT_LABEL.test(normalize(text))) &&
    row.cells.some(({ text }) => VAT_AMOUNT_LABEL.test(normalize(text))),
  );
  const totalMatches = [...explicitTotals, ...otherTotals, ...compactTotals]
    .filter(({ value }) => value > 0 && value <= 100_000_000);
  const total = uniqueField(totalMatches);
  const netMatches = amounts(HT_LABEL);
  const net = uniqueField(netMatches);
  const explicitRates = invoiceVatRates(rows);
  const totalTax = amounts(VAT_AMOUNT_LABEL);
  const taxMatches = totalTax.length || explicitRates.size !== 1 ? totalTax : amounts(TAX_AT_RATE_LABEL);
  const vatAmount = uniqueField(taxMatches);
  const invalidTotal = total != null && (
    (net != null && net > total) ||
    (vatAmount != null && vatAmount > total) ||
    (net != null && vatAmount != null && Math.abs(net + vatAmount - total) > 1)
  );
  const totalsDisagree = (netMatches.length > 0 && net == null) ||
    (taxMatches.length > 0 && vatAmount == null) || invalidTotal;
  // This reader cannot convert currencies: a total in dollars, pounds… must never be taken for euros.
  const allText = rows.map((row) => row.cells.map(({ text }) => text).join(" ")).join("\n");
  const foreignCurrency = FOREIGN_CURRENCY.test(allText) && !EURO_CURRENCY.test(allText);
  const reason = foreignCurrency ? "foreign_currency"
    : totalMatches.length > 0 && total == null ? "competing" : totalsDisagree ? "inconsistent" : partial ? "partial" : null;
  const amountTtc = total != null && reason == null ? (total / 100).toFixed(2) : null;
  const tax = vatAmount ?? (net != null && total != null ? total - net : null);
  const base = net ?? (tax != null && total != null ? total - tax : null);
  const compatibleRates = SALON_EXPENSE_VAT_RATES.filter((rate) =>
    (explicitRates.size === 0 || explicitRates.has(rate)) &&
    (base == null || tax == null || base > 0 && Math.abs(Math.round(base * rate / 100) - tax) <= 1),
  );
  const vatRate = explicitRates.size <= 1 && !totalsDisagree && !partial ? uniqueValue(compatibleRates) : null;
  const verified = amountTtc != null && net != null && vatAmount != null;
  const candidates = [...new Map(totalMatches.map((match) => [match.value, match])).values()].slice(0, 4);

  return {
    data: {
      amountTtc,
      vatRate,
      supplierName: readSupplier(rows),
      date: uniqueField(labeledValues(rows, DATE_LABEL, readDate)),
      dueDate: uniqueField(labeledValues(rows, DUE_LABEL, readDate)),
    },
    review: {
      ocr,
      partial,
      verified,
      reason,
      vatMultiple: explicitRates.size > 1,
      candidates: foreignCurrency ? [] : candidates.map(({ value, source, page }) => ({ amountTtc: (value / 100).toFixed(2), source, page })),
    },
  };
}

export function parseSalonExpenseInvoiceText(text) {
  return inspectInvoiceRows(invoiceRowsFromText(text)).data;
}

export async function readSalonExpenseInvoice(file) {
  if (!(file instanceof File) || file.size === 0) {
    return { success: false, message: "Sélectionnez une facture PDF." };
  }
  if (file.size > MAX_BYTES) {
    return { success: false, message: "Le PDF doit faire 5 Mo maximum." };
  }
  const header = await file.slice(0, 1024).text();
  if (!header.includes("%PDF-")) {
    return { success: false, message: "Le fichier sélectionné n’est pas un PDF." };
  }

  // Why the AI reader was not used, if it was not (« no_key », « quota »…): shown in the form.
  let aiFallback = null;
  try {
    const { getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()), { isEvalSupported: false, verbosity: 0 });
    try {
      if (pdf.numPages > MAX_PAGES) {
        return { success: false, message: "Le PDF doit contenir 12 pages maximum." };
      }
      // AI reader first (when OPENAI_API_KEY is set); the rules below are the fallback.
      const ai = await readInvoiceWithAi(new Uint8Array(await file.arrayBuffer()), file.name);
      if (!ai.fallback) return { success: true, ...ai };
      aiFallback = ai.fallback;
      const rows = [];
      const scannedPages = [];
      for (let page = 1; page <= pdf.numPages; page++) {
        const pageRows = await readPdfInvoicePage(pdf, page);
        rows.push(...pageRows);
        const letters = pageRows.flatMap((row) => row.cells).map(({ text }) => text).join("").match(/\p{L}/gu);
        if ((letters?.length ?? 0) < 20) scannedPages.push(page);
      }
      let ocr = false;
      let partial = false;
      if (scannedPages.length) {
        try {
          const { readScannedInvoicePages } = await import("@/lib/gestion/invoice-ocr");
          const scanned = await readScannedInvoicePages(new Uint8Array(await file.arrayBuffer()), scannedPages);
          const scannedWithText = new Set(scanned.rows.map((row) => row.page));
          rows.push(...scanned.rows);
          ocr = scannedWithText.size > 0;
          partial = scanned.partial || scannedWithText.size < scannedPages.length;
        } catch {
          if (rows.length === 0) {
            return { success: false, aiFallback, message: "La lecture OCR a échoué. Réessayez ou saisissez la charge manuellement." };
          }
          partial = true;
        }
      }
      rows.sort((a, b) => a.page - b.page || a.y - b.y);
      let textLength = 0;
      const bounded = rows.filter((row) => {
        textLength += row.cells.reduce((length, cell) => length + cell.text.length, 0);
        return textLength <= MAX_TEXT_LENGTH;
      });
      const { data, review } = inspectInvoiceRows(bounded, { ocr, partial: partial || bounded.length < rows.length });
      if (Object.values(data).every((value) => value == null) && review.candidates.length === 0) {
        return { success: false, aiFallback, message: "Aucune donnée de facture n’a été reconnue. Vous pouvez saisir la charge manuellement." };
      }
      return { success: true, data, review: { ...review, aiFallback } };
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch (error) {
    const message = error?.name === "PasswordException"
      ? "Ce PDF est protégé par un mot de passe. Utilisez une copie déverrouillée."
      : "Impossible de lire ce PDF. Vous pouvez saisir la charge manuellement.";
    return { success: false, aiFallback, message };
  }
}
