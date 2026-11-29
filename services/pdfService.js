const fs = require("fs");
const pdfjs = require("pdfjs-dist/legacy/build/pdf.js");

async function extractText(filePath) {
  const data = new Uint8Array(fs.readFileSync(filePath));
  const loadingTask = pdfjs.getDocument({
    data,
    disableRange: true,
    disableStream: true,
  });
  const pdf = await loadingTask.promise;
  const maxPages = parseInt(process.env.MAX_PDF_PAGES || "50", 10);
  if (pdf.numPages > maxPages) {
    const err = new Error(`PDF exceeds maximum allowed page count of ${maxPages} pages (detected: ${pdf.numPages} pages).`);
    err.code = "PAGE_LIMIT_EXCEEDED";
    err.numPages = pdf.numPages;
    throw err;
  }
  let text = "";
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    text += content.items.map((s) => s.str).join(" ") + "\n";
  }
  return text.trim();
}

async function extractTextPages(filePath) {
  const data = new Uint8Array(fs.readFileSync(filePath));
  const loadingTask = pdfjs.getDocument({
    data,
    disableRange: true,
    disableStream: true,
  });
  const pdf = await loadingTask.promise;
  let pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items.map((s) => s.str).join(" ");
    pages.push(pageText.trim());
  }
  return pages;
}

module.exports = {
  extractText,
  extractTextPages,
};
