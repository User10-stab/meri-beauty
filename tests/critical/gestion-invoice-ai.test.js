import { describe, expect, it, vi } from "vitest";
import { DEFAULT_INVOICE_AI_MODEL, invoiceFromAiAnswer, readInvoiceWithAi } from "@/lib/gestion/invoice-ai";

const answer = (patch = {}) => ({
  isInvoice: true,
  supplierName: "Beauté Pro SRL",
  invoiceDate: "2026-12-01",
  dueDate: "2026-12-31",
  currency: "EUR",
  grandTotal: 121,
  netTotal: 100,
  taxTotal: 21,
  taxRates: [21],
  uncertain: false,
  ...patch,
});

function fakeClient(output, status = "completed") {
  const create = vi.fn().mockResolvedValue({ status, output_text: JSON.stringify(output) });
  return { client: { responses: { create } }, create };
}

describe("invoiceFromAiAnswer", () => {
  it("fills the form fields and marks a consistent total as verified", () => {
    expect(invoiceFromAiAnswer(answer())).toEqual({
      data: { amountTtc: "121.00", vatRate: 21, supplierName: "Beauté Pro SRL", date: "2026-12-01", dueDate: "2026-12-31", note: null },
      review: {
        ai: true, ocr: false, partial: false, verified: true, reason: null, vatMultiple: false,
        foreignTaxRate: null, currency: null, currencyAssumed: false, candidates: [],
      },
    });
  });

  it("refuses totals that do not add up and offers the amount to check", () => {
    const result = invoiceFromAiAnswer(answer({ grandTotal: 150 }));
    expect(result.data.amountTtc).toBeNull();
    expect(result.data.vatRate).toBeNull();
    expect(result.review.reason).toBe("inconsistent");
    expect(result.review.candidates).toEqual([{ amountTtc: "150.00", source: "Total TTC lu par l’IA", page: 1 }]);
  });

  it("leaves the VAT rate empty with several rates or a rate the app does not know", () => {
    expect(invoiceFromAiAnswer(answer({ taxRates: [6, 21], netTotal: null, taxTotal: null })).data.vatRate).toBeNull();
    expect(invoiceFromAiAnswer(answer({ taxRates: [6, 21] })).review.vatMultiple).toBe(true);
    const french = invoiceFromAiAnswer(answer({ taxRates: [20], netTotal: null, taxTotal: null }));
    expect(french.data.vatRate).toBeNull();
    expect(french.review.foreignTaxRate).toBe(20);
  });

  it("rejects a VAT rate that contradicts HT and TVA", () => {
    expect(invoiceFromAiAnswer(answer({ taxRates: [6] })).data.vatRate).toBeNull();
  });

  it("keeps a 0 % invoice", () => {
    const result = invoiceFromAiAnswer(answer({ grandTotal: 50, netTotal: 50, taxTotal: 0, taxRates: [] }));
    expect(result.data).toMatchObject({ amountTtc: "50.00", vatRate: 0 });
  });

  it("converts a foreign-currency invoice into euros at the ECB rate and keeps the original in the note", () => {
    // An American invoice: $130 + 0 tax, 1 EUR = 1.0855 USD on the invoice date.
    const result = invoiceFromAiAnswer(
      answer({ currency: "usd", grandTotal: 130, netTotal: 130, taxTotal: 0, taxRates: [], invoiceDate: "2026-12-10" }),
      { rate: 1.0855, rateDate: "2026-12-10" },
    );
    expect(result.data).toMatchObject({ amountTtc: "119.76", vatRate: 0, date: "2026-12-10" });
    expect(result.data.note).toBe("Facture de 130,00 USD convertie au taux BCE du 10/12/2026 (1 EUR = 1,0855 USD).");
    expect(result.review.currency).toEqual({
      currency: "USD", originalTotal: "130.00", rate: 1.0855, rateDate: "2026-12-10", amountEur: "119.76",
    });
    expect(result.review.verified).toBe(true);
  });

  it("checks the totals in the invoice currency and offers the converted amount when they disagree", () => {
    const result = invoiceFromAiAnswer(answer({ currency: "GBP", grandTotal: 150, netTotal: 100, taxTotal: 20 }), { rate: 0.8, rateDate: "2026-12-01" });
    expect(result.data.amountTtc).toBeNull();
    expect(result.review.reason).toBe("inconsistent");
    expect(result.review.candidates).toEqual([{ amountTtc: "187.50", source: "Total lu par l’IA (150,00 GBP)", page: 1 }]);
  });

  it("writes the exact ECB rate in the note (ECB publishes up to 5 decimals)", () => {
    // Live GPT-6 Luna answer for a UK invoice, 2026-12-17 test on the VPS.
    const result = invoiceFromAiAnswer(
      answer({ supplierName: "Glow Aesthetics Ltd", currency: "GBP", grandTotal: 480, netTotal: 400, taxTotal: 80, taxRates: [20] }),
      { rate: 0.83543, rateDate: "2026-12-01" },
    );
    expect(result.data).toMatchObject({ amountTtc: "574.55", vatRate: null });
    expect(result.data.note).toBe("Facture de 480,00 GBP convertie au taux BCE du 01/12/2026 (1 EUR = 0,83543 GBP).");
    expect(result.review.foreignTaxRate).toBe(20);
  });

  it("never passes a foreign amount off as euros when no rate is available", () => {
    const result = invoiceFromAiAnswer(answer({ currency: "USD", grandTotal: 130, netTotal: null, taxTotal: null }), null);
    expect(result.data.amountTtc).toBeNull();
    expect(result.data.note).toBeNull();
    expect(result.review.currency).toEqual({ currency: "USD", originalTotal: "130.00", rate: null, rateDate: null, amountEur: null });
    expect(result.review.candidates).toEqual([]);
  });

  it("assumes euros but says so when the invoice prints no currency", () => {
    const result = invoiceFromAiAnswer(answer({ currency: null }));
    expect(result.data.amountTtc).toBe("121.00");
    expect(result.review.currencyAssumed).toBe(true);
    expect(result.review.currency).toBeNull();
  });

  it("drops invalid dates and flags an unsure reading", () => {
    const result = invoiceFromAiAnswer(answer({ invoiceDate: "2026-02-30", dueDate: "31/12/2026", uncertain: true }));
    expect(result.data.date).toBeNull();
    expect(result.data.dueDate).toBeNull();
    expect(result.review.reason).toBe("uncertain");
  });

  it("returns null for a document that is not an invoice or has nothing readable", () => {
    expect(invoiceFromAiAnswer(answer({ isInvoice: false }))).toBeNull();
    expect(invoiceFromAiAnswer(answer({ supplierName: null, invoiceDate: null, dueDate: null, grandTotal: null, netTotal: null, taxTotal: null, taxRates: [] }))).toBeNull();
  });
});

describe("readInvoiceWithAi", () => {
  const pdf = new TextEncoder().encode("%PDF-1.7 test");

  it("sends the PDF as a file with a strict JSON schema to GPT-6 Luna", async () => {
    const { client, create } = fakeClient(answer());
    const result = await readInvoiceWithAi(pdf, "f.pdf", { client });
    expect(result.data.amountTtc).toBe("121.00");
    const request = create.mock.calls[0][0];
    expect(request.model).toBe(DEFAULT_INVOICE_AI_MODEL);
    expect(DEFAULT_INVOICE_AI_MODEL).toBe("gpt-6-luna");
    expect(request.store).toBe(false);
    expect(request.text.format).toMatchObject({ type: "json_schema", strict: true });
    const file = request.input[0].content[0];
    expect(file).toMatchObject({ type: "input_file", filename: "f.pdf" });
    expect(file.file_data).toBe(`data:application/pdf;base64,${Buffer.from(pdf).toString("base64")}`);
    // The model reports the currency and never converts; nothing in the request assumes euros or French.
    expect(request.text.format.schema.required).toContain("currency");
    expect(request.instructions).toMatch(/any language/);
    expect(request.instructions).toMatch(/Never convert currencies/);
  });

  it("looks up the ECB rate of the invoice date for a non-euro invoice only", async () => {
    const euroRate = vi.fn().mockResolvedValue({ rate: 1.0855, rateDate: "2026-12-10" });
    const usd = fakeClient(answer({ currency: "USD", grandTotal: 130, netTotal: null, taxTotal: null, taxRates: [], invoiceDate: "2026-12-12" }));
    const result = await readInvoiceWithAi(pdf, "f.pdf", { client: usd.client, euroRate });
    expect(euroRate).toHaveBeenCalledWith("USD", "2026-12-12");
    expect(result.data.amountTtc).toBe("119.76");

    euroRate.mockClear();
    await readInvoiceWithAi(pdf, "f.pdf", { client: fakeClient(answer()).client, euroRate });
    expect(euroRate).not.toHaveBeenCalled();
  });

  it("says why it fell back to the OCR reader on an API error", async () => {
    const failingWith = (status) => ({
      responses: { create: vi.fn().mockRejectedValue(Object.assign(new Error("boom"), { status })) },
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await readInvoiceWithAi(pdf, "f.pdf", { client: failingWith(401) })).toEqual({ fallback: "invalid_key" });
    expect(await readInvoiceWithAi(pdf, "f.pdf", { client: failingWith(429) })).toEqual({ fallback: "quota" });
    expect(await readInvoiceWithAi(pdf, "f.pdf", { client: failingWith(500) })).toEqual({ fallback: "unavailable" });
    expect(await readInvoiceWithAi(pdf, "f.pdf", { client: failingWith(undefined) })).toEqual({ fallback: "unavailable" });
    spy.mockRestore();
  });

  it("falls back on an unfinished, malformed or empty answer", async () => {
    expect(await readInvoiceWithAi(pdf, "f.pdf", { client: fakeClient(answer(), "incomplete").client })).toEqual({ fallback: "unavailable" });
    const garbled = { responses: { create: vi.fn().mockResolvedValue({ status: "completed", output_text: "{not json" }) } };
    expect(await readInvoiceWithAi(pdf, "f.pdf", { client: garbled })).toEqual({ fallback: "unavailable" });
    expect(await readInvoiceWithAi(pdf, "f.pdf", { client: fakeClient(answer({ isInvoice: false })).client })).toEqual({ fallback: "unreadable" });
  });

  it("does nothing without an API key", async () => {
    const saved = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    expect(await readInvoiceWithAi(pdf, "f.pdf")).toEqual({ fallback: "no_key" });
    if (saved !== undefined) process.env.OPENAI_API_KEY = saved;
  });
});
