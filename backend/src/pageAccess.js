// Account-specific exception. Keep other STAFF accounts on their existing role policy.
const workshopAccount = "cmsir027x0000gg1uwxtqubdq";
const pages = ["/dashboard", "/material-stock", "/inventory", "/maintenance", "/purchasing", "/receipt-proof-search"];

const wennyAccount = "cmu29xdj8007nhm2c8dntadr4";

function pageAccess(user) {
  const access = basePageAccess(user);
  if (user.role === "STAFF" && !access.allowedPages && process.env.WHATSAPP_EXPENSE_REVIEWERS?.split(",").map(s => s.trim()).includes(user.id)) {
    return { ...access, canReviewWhatsappExpenses: true };
  }
  return access;
}

function basePageAccess(user) {
  if (user.role === "STAFF" && user.id === wennyAccount) return { canApproveSupplierPayments: true };
  // Erwin's supplier billing account. Apply the same restrictions even if the workshop page limit is removed.
  if (user.email?.trim().toLowerCase() === "mitra.setiaa40@gmail.com" &&
      ["SPAREPART_ADMIN", "STAFF"].includes(user.role)) {
    const access = { receivablesDraftOnly: true, operationsWeightOnly: true };
    if (user.id === workshopAccount) {
      return { ...access, allowedPages: [...pages, "/receivables", "/orders", "/trips"], canViewFleetProfitability: false, canViewPriceAnalytics: false };
    }
    return access;
  }
  return user.id === workshopAccount
    ? { allowedPages: pages, canViewFleetProfitability: false, canViewPriceAnalytics: false }
    : {};
}

function allowsRequest(user, req) {
  const base = req.baseUrl.toLowerCase();
  if (base === "/receivables" && user.receivablesDraftOnly) {
    if (req.method === "PATCH") return /^\/(?:manual-)?invoices\/[^/]+\/draft$/.test(req.path);
    if (req.method === "POST" && ["/invoices", "/manual-invoices"].includes(req.path)) return true;
    return req.method === "GET" || (req.method === "POST" &&
      /^\/(invoice-handover|invoices\/[^/]+)\/print$/.test(req.path));
  }
  if (user.operationsWeightOnly && ["/orders", "/trips"].includes(base)) {
    if (req.method === "PATCH") return base === "/trips" && /^\/[^/]+\/arrival-weight\/?$/.test(req.path);
    if (req.method !== "GET" || /^\/(export|my)\/?$/i.test(req.path)) return false;
    return req.path === "/" || /^\/[^/]+(?:\/material-invoices\/print)?\/?$/.test(req.path);
  }
  if (!user.allowedPages) return true;
  if (["/material-stock", "/inventory", "/maintenance", "/purchasing", "/api/uploads"].includes(base)) return true;
  if (req.method !== "GET") return false;
  // Only the list lookups required by workshop and material forms.
  return base === "/uploads" || (req.path === "/" && ["/events", "/trucks", "/customers"].includes(base));
}

module.exports = { pageAccess, allowsRequest };
