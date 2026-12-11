const internalPrefix = /^(?:(?:NON_SERIAL_REPAIR_OF|REPAIR_SECOND_OF|REPAIR_SUPPLIER_ID|REPAIR_VENDOR|RETURN_OF|RETURN_ASSIGNMENT):[^\s·]+|MANUAL_REPAIR_ITEM:TRUE|MANUAL_REPAIR_COMPLETED)(?:\s*·\s*|\s*$)/;

export function stockMovementNote(note) {
  let text = String(note ?? "").trim();
  while (internalPrefix.test(text)) {
    text = text.replace(internalPrefix, "");
  }
  return text;
}
