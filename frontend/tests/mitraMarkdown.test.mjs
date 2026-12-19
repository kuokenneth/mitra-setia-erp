// Run from frontend/: node --test tests/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlocks } from "../src/mitra/parseMarkdown.js";
import { plainText, formatValue } from "../src/mitra/format.js";

test("parses headings, lists, tables with alignment and visual markers", () => {
  const blocks = parseBlocks("**Judul**\n\n[[visual:v1]]\n\n- a\n- b\n\n| A | B |\n|---|---:|\n| x | 1 |\n\n1. satu\n2. dua");
  assert.deepEqual(blocks.map((b) => b.type), ["p", "visual", "ul", "table", "ol"]);
  assert.equal(blocks[1].id, "v1");
  assert.deepEqual(blocks[3].align, ["left", "right"]);
  assert.deepEqual(blocks[3].rows, [["x", "1"]]);
});

test("raw HTML stays plain text (rendered as text nodes, never markup)", () => {
  const blocks = parseBlocks("<script>alert(1)</script>");
  assert.equal(blocks[0].type, "p");
  assert.equal(blocks[0].lines[0], "<script>alert(1)</script>");
});

test("copy text drops visual markers, bold markers and link targets", () => {
  assert.equal(plainText("**Total Rp1.000**\n\n[[visual:v1]]\nLihat [Pengeluaran](/expenses)."), "Total Rp1.000\n\nLihat Pengeluaran.");
});

test("formats Rupiah and percent", () => {
  assert.equal(formatValue(18450000, "rupiah"), "Rp18.450.000");
  assert.equal(formatValue(12.4, "percent"), "+12,4%");
  assert.equal(formatValue(null, "rupiah"), "—");
});

test("follow-up suggestions are split from the answer, also mid-stream", async () => {
  const { splitSuggestions } = await import("../src/mitra/format.js");
  const done = splitSuggestions("**Total Rp1.000**\n\n_Data diambil: x_\n\n[[saran: Bandingkan bulan lalu | Mobil paling boros? | Unduh laporan Excel]]");
  assert.equal(done.body, "**Total Rp1.000**\n\n_Data diambil: x_");
  assert.deepEqual(done.suggestions, ["Bandingkan bulan lalu", "Mobil paling boros?", "Unduh laporan Excel"]);
  assert.equal(splitSuggestions("Jawaban\n\n[[saran: Bandingkan bul").body, "Jawaban");
  assert.equal(splitSuggestions("Jawaban\n\n[[sa").body, "Jawaban");
  assert.equal(splitSuggestions("Lihat [[visual:v1]]").body, "Lihat [[visual:v1]]");
  assert.equal(plainText("A\n\n[[saran: x | y]]"), "A");
});
