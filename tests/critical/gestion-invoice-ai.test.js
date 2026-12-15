import { describe, expect, it, vi } from "vitest";
import { DEFAULT_INVOICE_AI_MODEL, invoiceFromAiAnswer, readInvoiceWithAi } from "@/lib/gestion/invoice-ai";

const answer = (patch = {}) => ({
  isInvoice: true,
  supplierName: "Beauté Pro SRL",
  invoiceDate: "2026-12-01",
  dueDate: "2026-12-31",
  totalTtc: 121,
  totalHt: 100,
  vatAmount: 21,
  vatRates: [21],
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
      data: { amountTtc: "121.00", vatRate: 21, supplierName: "Beauté Pro SRL", date: "2026-12-01", dueDate: "2026-12-31" },
      review: { ai: true, ocr: false, partial: false, verified: true, reason: null, vatMultiple: false, candidates: [] },
    });
  });

  it("refuses totals that do not add up and offers the amount to check", () => {
    const result = invoiceFromAiAnswer(answer({ totalTtc: 150 }));
    expect(result.data.amountTtc).toBeNull();
    expect(result.data.vatRate).toBeNull();
    expect(result.review.reason).toBe("inconsistent");
    expect(result.review.candidates).toEqual([{ amountTtc: "150.00", source: "Total TTC lu par l’IA", page: 1 }]);
  });

  it("leaves the VAT rate empty with several rates or a rate the app does not know", () => {
    expect(invoiceFromAiAnswer(answer({ vatRates: [6, 21], totalHt: null, vatAmount: null })).data.vatRate).toBeNull();
    expect(invoiceFromAiAnswer(answer({ vatRates: [6, 21] })).review.vatMultiple).toBe(true);
    expect(invoiceFromAiAnswer(answer({ vatRates: [20], totalHt: null, vatAmount: null })).data.vatRate).toBeNull();
  });

  it("rejects a VAT rate that contradicts HT and TVA", () => {
    expect(invoiceFromAiAnswer(answer({ vatRates: [6] })).data.vatRate).toBeNull();
  });

  it("keeps a 0 % invoice", () => {
    const result = invoiceFromAiAnswer(answer({ totalTtc: 50, totalHt: 50, vatAmount: 0, vatRates: [] }));
    expect(result.data).toMatchObject({ amountTtc: "50.00", vatRate: 0 });
  });

  it("drops invalid dates and flags an unsure reading", () => {
    const result = invoiceFromAiAnswer(answer({ invoiceDate: "2026-02-30", dueDate: "31/12/2026", uncertain: true }));
    expect(result.data.date).toBeNull();
    expect(result.data.dueDate).toBeNull();
    expect(result.review.reason).toBe("uncertain");
  });

  it("returns null for a document that is not an invoice or has nothing readable", () => {
    expect(invoiceFromAiAnswer(answer({ isInvoice: false }))).toBeNull();
    expect(invoiceFromAiAnswer(answer({ supplierName: null, invoiceDate: null, dueDate: null, totalTtc: null, totalHt: null, vatAmount: null, vatRates: [] }))).toBeNull();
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
