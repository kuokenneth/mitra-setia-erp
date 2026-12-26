const test = require("node:test");
const assert = require("node:assert/strict");
const { parseChat, matchSource, mergeForms, inbound } = require("../src/services/expenseIntake");
const { pageAccess } = require("../src/pageAccess");
const trucks = ["8771", "8772"].map((id) => ({ id, plateNumber: "BK " + id + " XX" }));

test("split default, explicit and per-truck amounts preserve the transfer total", () => {
  for (const [text, expected] of [
    ["Panjar 8 jt 8771 8772", [4000000, 4000000]],
    ["8771 3jt 8772 5jt", [3000000, 5000000]],
    ["8771 dan 8772 masing-masing 2,5jt", [2500000, 2500000]],
    ["8771 8772 @8jt", [8000000, 8000000]],
    ["10 jt 8771 8772 8891", [3333334, 3333333, 3333333]],
  ]) {
    const form = parseChat(text, trucks);
    assert.deepEqual(
      form.rows.map((r) => r.amount),
      expected,
    );
    assert.equal(
      form.total,
      expected.reduce((a, b) => a + b, 0),
    );
    assert.deepEqual(
      form.rows.slice(0, 2).map((r) => r.truckId),
      ["8771", "8772"],
    );
  }
});
test("account and later trip request can be joined, preserving the chat amount and Jakarta date", () => {
  const bank = parseChat("Bri.1234 5678 9123 456\nAn penerima contoh", trucks, new Date("2026-12-25T18:00:00Z"));
  const form = mergeForms(bank, parseChat("Sisa u jl. Pt arm bk 8891=2.5 jt"));
  assert.equal(form.expenseDate, "2026-12-26");
  assert.equal(form.accountNumber, "123456789123456");
  assert.equal(form.accountName, "penerima contoh");
  assert.equal(form.rows[0].category, "REMAINING_TRIP_ALLOWANCE");
  assert.equal(form.rows[0].clientName, "PT ARM");
  assert.equal(form.total, 2500000);
});
test("ambiguous receipts and ambiguous plate numbers require a reviewer", () => {
  const form = parseChat("Panjar 8jt 8771", [...trucks, { id: "other", plateNumber: "BK 8771 YY" }]);
  assert.equal(form.rows[0].truckId, "");
  const d = { form, sources: [{ proofs: [], messageId: "a" }] };
  const proof = { proofs: [{}], receipt: { amount: 8000000, success: true, plate: "8771" } };
  assert.equal(matchSource([d], proof), d);
  assert.equal(matchSource([d, d], proof), undefined);
  assert.equal(matchSource([d], { receipt: { amount: 8000000, success: true } }), undefined);
  assert.equal(matchSource([d], { proofs: [{}], replyTo: "a" }), d);
});
test("unauthorized groups, direct messages and senders are ignored before database or media calls", async () => {
  process.env.WHATSAPP_EXPENSE_GROUP_ID = "group";
  process.env.WHATSAPP_EXPENSE_SENDERS = "1234";
  process.env.WHATSAPP_EXPENSE_DIRECT = "false";
  const message = { id: "test", type: "image", from: "1234", image: { id: "test" } };
  await inbound(message);
  await inbound({ ...message, group_id: "different" });
  await inbound({ ...message, group_id: "group", from: "5678" });
});
test("staff review access must be granted separately", () => {
  process.env.WHATSAPP_EXPENSE_REVIEWERS = "finance";
  assert.ok(pageAccess({ id: "finance", role: "STAFF" }).canReviewWhatsappExpenses);
  assert.ok(!pageAccess({ id: "other", role: "STAFF" }).canReviewWhatsappExpenses);
});
