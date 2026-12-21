async function renderPdf(html, { preparePage } = {}) {
  const puppeteer = require("puppeteer");
  const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setContent(html, { waitUntil: "load", timeout: 60000 });
    if (preparePage) await preparePage(page);
    return Buffer.from(await page.pdf({ displayHeaderFooter: false, format: "A4", printBackground: true, preferCSSPageSize: true }));
  } finally {
    await browser.close();
  }
}

module.exports = { renderPdf };
