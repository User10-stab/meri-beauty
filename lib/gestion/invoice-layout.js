// PDF text fragments and OCR words share page coordinates, in PDF points.
export function invoiceRowsFromBoxes(boxes, page) {
  const rows = [];
  for (const box of boxes.filter((box) => box.text.trim()).sort((a, b) => a.y - b.y)) {
    const last = rows.at(-1);
    if (last && Math.abs(box.y - last.y) <= 3) last.boxes.push(box);
    else rows.push({ y: box.y, boxes: [box] });
  }
  return rows.map(({ y, boxes }) => {
    const cells = [];
    for (const box of boxes.sort((a, b) => a.left - b.left)) {
      const text = box.text.trim();
      const previous = cells.at(-1);
      const gap = previous ? box.left - previous.right : Infinity;
      if (gap > Math.max(10, box.height * 1.3)) cells.push({ text, left: box.left, right: box.right });
      else {
        previous.text += (gap > 1.25 || /^\s/.test(box.text) ? " " : "") + text;
        previous.right = Math.max(previous.right, box.right);
      }
    }
    return { page, y, cells };
  });
}

export async function readPdfInvoicePage(pdf, pageNumber) {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  const boxes = items.filter((item) => item.str?.trim()).map((item) => {
    const [left, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const [right] = viewport.convertToViewportPoint(item.transform[4] + item.width, item.transform[5]);
    return { text: item.str, left, right, y, height: item.height };
  });
  // Widely rotated text can still be read in the PDF's native text order.
  if (viewport.rotation % 360 !== 0) {
    const text = items.map((item) => (item.str ?? "") + (item.hasEOL ? "\n" : "")).join("");
    return invoiceRowsFromText(text, pageNumber);
  }
  return invoiceRowsFromBoxes(boxes, pageNumber);
}

export function invoiceRowsFromText(text, page = 1) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => ({
    page,
    y: null,
    cells: line.split(/[ \t]{2,}|\t/).map((value) => ({ text: value.trim(), left: null, right: null })).filter((cell) => cell.text),
  }));
}
