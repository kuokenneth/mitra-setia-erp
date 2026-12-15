import { openPrintDocument } from "../api";
export function printReview(params, onError) {
  openPrintDocument("/expenses/review-print?" + new URLSearchParams(params)).catch((e) => onError(e.message));
}
