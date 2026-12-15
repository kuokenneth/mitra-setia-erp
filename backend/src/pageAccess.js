// Account-specific exception. Keep other STAFF accounts on their existing role policy.
const workshopAccount = "cmsir027x0000gg1uwxtqubdq";
const pages = ["/dashboard", "/material-stock", "/inventory", "/maintenance", "/purchasing", "/receipt-proof-search"];

const wennyAccount = "cmu29xdj8007nhm2c8dntadr4";

function pageAccess(user) {
  if (user.role === "STAFF" && user.id === wennyAccount) return { canApproveSupplierPayments: true };
  return user.id === workshopAccount
    ? { allowedPages: pages, canViewFleetProfitability: false, canViewPriceAnalytics: false }
    : {};
}

function allowsRequest(user, req) {
  if (!user.allowedPages) return true;
  const base = req.baseUrl.toLowerCase();
  if (["/material-stock", "/inventory", "/maintenance", "/purchasing", "/api/uploads"].includes(base)) return true;
  if (req.method !== "GET") return false;
  // Only the list lookups required by workshop and material forms.
  return base === "/uploads" || (req.path === "/" && ["/events", "/trucks", "/customers"].includes(base));
}

module.exports = { pageAccess, allowsRequest };
