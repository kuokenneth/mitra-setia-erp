import { guides } from "../src/pages/landing/guides.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { createServer } from "vite";

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  esbuild: { jsx: "automatic" },
  ssr: { noExternal: ["gsap"] },
});
try {
  const { default: Landing } = await server.ssrLoadModule("/src/pages/Landing.jsx");
  const html = await readFile("dist/index.html", "utf8");
  const root = '<div id="root"></div>';
  if (!html.includes(root)) throw new Error("Missing landing page root");
  const body = renderToString(createElement(MemoryRouter, null, createElement(Landing)));
  // Keep the public homepage out of the ERP route fallback.
  const portal = html.replace(/<title>[\s\S]*?<\/title>/, '<title>Portal CV. Mitra Setia</title><meta name="robots" content="noindex">')
    .replace(/<link rel="canonical"[^>]*>|<meta (?:property="og:|name="description")[^>]*>|<script type="application\/ld\+json">[\s\S]*?<\/script>/g, "");
  await writeFile("dist/portal.html", portal);
  await writeFile("dist/index.html", html.replace(root, () => `<div id="root">${body}</div>`));
  const { default: Guide } = await server.ssrLoadModule("/src/pages/Guide.jsx");
  const base = "https://mitrasetia.co.id/";
  const privacyUrl = base + "privacy-policy/";
  const urls = [base, privacyUrl];
  // Serve the notice independently of portal authentication, scripts and external fonts.
  const { default: PrivacyPolicy } = await server.ssrLoadModule("/src/pages/PrivacyPolicy.jsx");
  const privacyCss = await readFile("src/pages/PrivacyPolicy.css", "utf8");
  await mkdir("dist/privacy-policy", { recursive: true });
  await writeFile("dist/privacy-policy/index.html", `<!doctype html>
<html lang="id"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kebijakan Privasi | CV. Mitra Setia</title>
<meta name="description" content="Penggunaan dan pelindungan data pribadi di CV. Mitra Setia, termasuk WhatsApp, Mitra AI, dan cara meminta penghapusan data.">
<link rel="canonical" href="${privacyUrl}">
<link rel="icon" href="/logo3.png">
<style>body{margin:0}${privacyCss}</style>
</head><body>${renderToString(createElement(PrivacyPolicy))}</body></html>`);
  const escape = text => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  for (const guide of guides) {
    const { slug, intro } = guide;
    const url = base + slug + "/";
    if (!/^[a-z0-9-]+$/.test(slug) || urls.includes(url)) throw new Error("Invalid route " + slug);
    urls.push(url);
    const title = escape(guide.title + " | Mitra Setia");
    const content = renderToString(createElement(Guide, { guide }));
    const page = html
      .replace(/<title>.*?<\/title>/, () => `<title>${title}</title>`)
      .replace(/(<meta property="og:title" content=")[^"]*/, (_, prefix) => prefix + title)
      .replace(/(<meta (?:name="description"|property="og:description") content=")[^"]*/g, (_, prefix) => prefix + escape(intro))
      .replace(/(<link rel="canonical" href="|<meta property="og:url" content=")[^"]*/g, (_, prefix) => prefix + url)
      .replace(root, () => `<div id="root">${content}</div>`);
    await mkdir(`dist/${slug}`, { recursive: true });
    await writeFile(`dist/${slug}/index.html`, page);
  }
  await writeFile("dist/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(url => `  <url><loc>${url}</loc></url>`).join("\n")}
</urlset>
`);
} finally {
  await server.close();
}
