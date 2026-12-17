import { readFile, writeFile } from "node:fs/promises";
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
} finally {
  await server.close();
}
