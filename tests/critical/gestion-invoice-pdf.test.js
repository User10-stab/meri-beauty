import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { Document, Image, Page, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { parseSalonExpenseInvoiceText, readSalonExpenseInvoice } from "@/lib/gestion/invoice-pdf";

describe("Salon expense invoice PDF", () => {
  it("reads the five editable fields from a PDF with selectable text", async () => {
    const lines = [
      "Fournisseur : Atelier Lumière SRL",
      "Date de la facture : 15/12/2026",
      "Échéance : 15/01/2027",
      "Total HT : 1 000,00 EUR",
      "TVA 21 % : 210,00 EUR",
      "Total TTC : 1 210,00 EUR",
      "Solde à payer : 210,00 EUR",
    ];
    const page = createElement(Page, { size: "A4" }, lines.map((line) => createElement(Text, { key: line }, line)));
    const buffer = await renderToBuffer(createElement(Document, null, page));
    await expect(readSalonExpenseInvoice(new File([buffer], "facture.pdf", { type: "application/pdf" }))).resolves.toMatchObject({
      success: true,
      data: {
        amountTtc: "1210.00",
        vatRate: 21,
        supplierName: "Atelier Lumière SRL",
        date: "2026-12-15",
        dueDate: "2027-01-15",
      },
      // No OPENAI_API_KEY in tests: the built-in reader runs and the form is told why.
      review: { verified: true, aiFallback: "no_key", candidates: [{ source: expect.stringContaining("Total TTC"), page: 1 }] },
    });
  });

  it("leaves mixed VAT and a missing due date for manual entry", () => {
    expect(parseSalonExpenseInvoiceText([
      "Exemple SRL", "Facture n° 100", "Date d’émission : 3 décembre 2026", "TVA 6 % : 6,00 EUR",
      "TVA 21 % : 21,00 EUR", "Total TTC : 227,00 EUR", "Date de facture de référence : 02/12/2026",
    ].join("\n"))).toEqual({ amountTtc: "227.00", vatRate: null, supplierName: "Exemple SRL", date: "2026-12-03", dueDate: null });
  });

  it("infers a single VAT rate from consistent totals and leaves the rate unset when totals disagree", () => {
    const totals = "Total TTC : 1 210,00 EUR\nTotal HT : 1 000,00 EUR\n";
    expect(parseSalonExpenseInvoiceText(totals + "Total TVA : 210,00 EUR").vatRate).toBe(21);
    expect(parseSalonExpenseInvoiceText(totals + "Total TVA : 60,00 EUR")).toMatchObject({ amountTtc: null, vatRate: null });
    expect(parseSalonExpenseInvoiceText(totals + "TVA 21 %   : 60,00 EUR").amountTtc).toBeNull();
    expect(parseSalonExpenseInvoiceText(totals + "TVA 21 %   :   60,00 EUR").amountTtc).toBeNull();
  });

  it("reads English and German invoices without any French label", () => {
    expect(parseSalonExpenseInvoiceText([
      "Glow Supplies Ltd", "Invoice no. 4411", "Invoice date: December 1, 2026", "Due date: 12/31/2026",
      "Subtotal: 100.00 EUR", "VAT 21%: 21.00 EUR", "Total due: 121.00 EUR",
    ].join("\n"))).toEqual({ amountTtc: "121.00", vatRate: 21, supplierName: "Glow Supplies Ltd", date: "2026-12-01", dueDate: "2026-12-31" });

    expect(parseSalonExpenseInvoiceText([
      "Kosmetik Handel GmbH", "Rechnungsdatum: 3. Dezember 2026", "Zahlbar bis: 17.12.2026",
      "Nettobetrag: 200,00 €", "MwSt 21 %: 42,00 €", "Gesamtbetrag: 242,00 €",
    ].join("\n"))).toEqual({ amountTtc: "242.00", vatRate: 21, supplierName: "Kosmetik Handel GmbH", date: "2026-12-03", dueDate: "2026-12-17" });
  });

  it("never takes a total in another currency for euros", () => {
    const usd = parseSalonExpenseInvoiceText([
      "Beauty Tools Inc", "Invoice date: 11/30/2026", "All amounts in USD", "Subtotal: 100.00", "Total due: 108.00",
    ].join("\n"));
    expect(usd.amountTtc).toBeNull();
    expect(usd.date).toBe("2026-11-30");
    // A euro invoice that merely mentions a dollar figure is still read.
    expect(parseSalonExpenseInvoiceText("Total TTC : 121,00 EUR\nTaux indicatif : 1 EUR = 1,08 USD").amountTtc).toBe("121.00");
  });

  it("reads a footer laid out as columns, with product prices and a lower outstanding balance above it", async () => {
    const table = [
      ["Produit", "Quantité", "Montant HT", "Total TTC"],
      ["Shampooing", "2", "20,00 EUR", "24,20 EUR"],
      ["Traitement", "1", "50,00 EUR", "53,00 EUR"],
      ["Reste à payer", "", "27,20 EUR"],
      ["Total HT", "Total TVA", "Total TTC"],
      ["70,00 EUR", "7,20 EUR", "77,20 EUR"],
    ];
    const page = createElement(Page, { size: "A4", style: { fontSize: 12, padding: 40 } }, table.map((cells) =>
      createElement(View, { key: cells[0], style: { flexDirection: "row", marginBottom: 5 } }, cells.map((value, index) =>
        createElement(Text, { key: index, style: { width: 120 } }, value),
      )),
    ));
    const buffer = await renderToBuffer(createElement(Document, null, page));
    await expect(readSalonExpenseInvoice(new File([buffer], "tableau.pdf"))).resolves.toMatchObject({
      success: true,
      data: { amountTtc: "77.20" },
      review: {
        verified: true,
        candidates: [{ amountTtc: "77.20", page: 1, source: expect.stringContaining("Total TTC") }],
      },
    });
  });

  it("offers competing TTC candidates for review with the field left blank", async () => {
    const page = createElement(Page, { size: "A4" }, ["Total TTC : 541,00 EUR", "Total TTC : 522,00 EUR"].map((line) =>
      createElement(Text, { key: line }, line),
    ));
    const buffer = await renderToBuffer(createElement(Document, null, page));
    await expect(readSalonExpenseInvoice(new File([buffer], "ambigue.pdf"))).resolves.toMatchObject({
      success: true,
      data: { amountTtc: null },
      review: {
        reason: "competing",
        candidates: [{ amountTtc: "541.00" }, { amountTtc: "522.00" }],
      },
    });
  });

  it("reads a raster-only invoice with local OCR and verifies its totals", async () => {
    const { createCanvas, GlobalFonts } = await import("@napi-rs/canvas");
    const font = fileURLToPath(new URL("../../public/fonts/Satoshi-Regular.ttf", import.meta.url));
    // Rasterize identical glyphs on Windows and the Linux CI runner.
    expect(GlobalFonts.registerFromPath(font, "Invoice Test Satoshi")).toBeTruthy();
    const canvas = createCanvas(1200, 1600);
    const context = canvas.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "black";
    context.font = '36px "Invoice Test Satoshi"';
    const lines = [
      "Fournisseur : Atelier Lumière SRL", "Date de la facture : 15/12/2026", "Échéance : 15/01/2027",
      "Total HT : 1 000,00 EUR", "TVA 21 % : 210,00 EUR", "Total TTC : 1 210,00 EUR",
    ];
    lines.forEach((line, index) => context.fillText(line, 80, 120 + index * 75));
    const page = createElement(Page, { size: "A4" }, createElement(Image, {
      src: canvas.toBuffer("image/png"),
      style: { width: 595, height: 793 },
    }));
    const buffer = await renderToBuffer(createElement(Document, null, page));
    await expect(readSalonExpenseInvoice(new File([buffer], "scan.pdf"))).resolves.toMatchObject({
      success: true,
      data: { amountTtc: "1210.00", vatRate: 21, date: "2026-12-15", dueDate: "2027-01-15" },
      review: { ocr: true, partial: false, verified: true },
    });
  }, 35_000);

  it("rejects a blank document or a mislabeled file without inventing values", async () => {
    const buffer = await renderToBuffer(createElement(Document, null, createElement(Page, { size: "A4" })));
    await expect(readSalonExpenseInvoice(new File([buffer], "scan.pdf"))).resolves.toMatchObject({
      success: false,
      message: expect.stringContaining("Aucune donnée"),
    });
    await expect(readSalonExpenseInvoice(new File(["texte"], "faux.pdf", { type: "application/pdf" }))).resolves.toMatchObject({
      success: false,
      message: expect.stringContaining("pas un PDF"),
    });
  }, 35_000);
});
