import { copyFile, mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import eng from "@tesseract.js-data/eng";
import fra from "@tesseract.js-data/fra";
import nld from "@tesseract.js-data/nld";
import { invoiceRowsFromBoxes, invoiceRowsFromText } from "@/lib/gestion/invoice-layout";

const MAX_SCAN_PAGES = 4;
const OCR_TIMEOUT_MS = 25_000;
const LANGUAGES = [fra, nld, eng];
let scanInProgress = false;

export async function readScannedInvoicePages(bytes, pageNumbers) {
  if (scanInProgress) throw new Error("Invoice OCR is busy");
  scanInProgress = true;
  let worker;
  let pdf;
  let timer;
  let cancelled = false;
  let languageDirectory;
  try {
    const [{ createWorker, PSM }, { createIsomorphicCanvasFactory, getDocumentProxy, renderPageAsImage }] = await Promise.all([
      import("tesseract.js"),
      import("unpdf"),
    ]);
    const canvasImport = () => import("@napi-rs/canvas");
    const CanvasFactory = await createIsomorphicCanvasFactory(canvasImport);
    pdf = await getDocumentProxy(bytes, { CanvasFactory, isEvalSupported: false, verbosity: 0 });
    // Packaged language files keep customer documents and OCR processing on the server.
    languageDirectory = await mkdtemp(join(tmpdir(), "meri-invoice-ocr-"));
    for (const { code, langPath } of LANGUAGES) {
      const file = code + ".traineddata.gz";
      await copyFile(join(langPath, "..", "4.0.0_best_int", file), join(languageDirectory, file));
    }
    const operation = (async () => {
      const started = await createWorker(LANGUAGES.map(({ code }) => code), 1, {
        langPath: languageDirectory, cacheMethod: "none", errorHandler: () => {},
      });
      if (cancelled) {
        await started.terminate();
        throw new Error("Invoice OCR was cancelled");
      }
      worker = started;
      await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
      const pages = pageNumbers.length <= MAX_SCAN_PAGES
        ? pageNumbers
        : [...pageNumbers.slice(0, 2), ...pageNumbers.slice(-2)];
      const rows = [];
      for (const number of pages) {
        const page = await pdf.getPage(number);
        const { width, height } = page.getViewport({ scale: 1 });
        const scale = Math.min(3, 2200 / Math.max(width, height));
        const image = await renderPageAsImage(pdf, number, { scale, canvasImport });
        if (cancelled) throw new Error("Invoice OCR was cancelled");
        const { data } = await worker.recognize(Buffer.from(image), {}, { blocks: true, text: true });
        const words = (data.blocks ?? []).flatMap((block) =>
          block.paragraphs.flatMap((paragraph) => paragraph.lines.flatMap((line) => line.words)),
        );
        const pageRows = words.length ? invoiceRowsFromBoxes(words.map(({ text, bbox }) => ({
          text,
          left: bbox.x0 / scale,
          right: bbox.x1 / scale,
          y: bbox.y1 / scale,
          height: (bbox.y1 - bbox.y0) / scale,
        })), number) : invoiceRowsFromText(data.text, number);
        console.log('OCR test text', JSON.stringify(data.text));
        console.log('OCR test rows', JSON.stringify(pageRows));
        rows.push(...pageRows);
      }
      return { rows, partial: pages.length < pageNumbers.length };
    })();
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Invoice OCR timed out")), OCR_TIMEOUT_MS);
      }),
    ]);
  } finally {
    cancelled = true;
    clearTimeout(timer);
    try {
      await Promise.allSettled([worker?.terminate(), pdf?.loadingTask.destroy()]);
    } finally {
      scanInProgress = false;
      if (languageDirectory) {
        await Promise.allSettled(LANGUAGES.map(({ code }) => rm(join(languageDirectory, code + ".traineddata.gz"), { force: true })));
        await rmdir(languageDirectory).catch(() => {});
      }
    }
  }
}
