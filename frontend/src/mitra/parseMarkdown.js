// Block-level Markdown parser used by Markdown.jsx (pure, testable).
const isTableSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function parseBlocks(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const visual = line.trim().match(/^\[\[visual:(v\d+)\]\]$/);
    if (visual) { blocks.push({ type: "visual", id: visual[1] }); i += 1; continue; }
    if (line.trim().startsWith("```")) {
      const body = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) { body.push(lines[i]); i += 1; }
      blocks.push({ type: "code", text: body.join("\n") });
      i += 1;
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) { blocks.push({ type: "heading", level: heading[1].length, text: heading[2] }); i += 1; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push({ type: "hr" }); i += 1; continue; }
    if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (/^:?-+:$/.test(c) && !/^:-+:$/.test(c) ? "right" : c.startsWith(":") && c.endsWith(":") ? "center" : "left"));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) { rows.push(cells(lines[i])); i += 1; }
      blocks.push({ type: "table", head, rows, align });
      continue;
    }
    const bullet = /^\s*[-*•]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const items = [];
      while (i < lines.length && (ordered ? numbered : bullet).test(lines[i])) {
        let item = lines[i].replace(ordered ? numbered : bullet, "");
        i += 1;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !bullet.test(lines[i]) && !numbered.test(lines[i])) { item += ` ${lines[i].trim()}`; i += 1; }
        items.push(item);
      }
      blocks.push({ type: ordered ? "ol" : "ul", items });
      continue;
    }
    const para = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !/^(#{1,4})\s/.test(lines[i]) && !bullet.test(lines[i]) && !numbered.test(lines[i]) && !lines[i].trim().startsWith("```") && !/^\[\[visual:v\d+\]\]$/.test(lines[i].trim()) && !(lines[i].includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1]))) { para.push(lines[i]); i += 1; }
    blocks.push({ type: "p", lines: para });
  }
  return blocks;
}

