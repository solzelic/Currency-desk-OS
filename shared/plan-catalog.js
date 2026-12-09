/* Subscription prices. One list for the desk and the server.

   The stored tier ids stay basic, pro and premium, because that is what
   a tenant row already holds. The names and the dollars are the current
   list: Rates US$299, Full System US$599, AI Bundle US$749 a month.
   Annual billing is 10% off. There is no setup fee.

   A KYC check tier named Basic is a different thing and is not in here.
   The server requires this file. The desk shell loads it too. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) {
    var cdos = root.CDOS || (root.CDOS = {});
    cdos.planCatalog = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var plans = [
    {
      id: "basic",
      design: "rates",
      name: "Rates",
      monthlyUsd: 299,
      tag: "Rate board only",
      feat: ["Live buy/sell Rate Board", "Published customer storefront", "Scrolling ticker tape", "Single location", "Email support"],
      excl: ["Ledger, Transfers & Cheques", "Compliance & KYC", "AI Assistant"],
    },
    {
      id: "pro",
      design: "full",
      name: "Full System",
      monthlyUsd: 599,
      tag: "The full platform",
      feat: ["Everything in Rates", "Ledger, Transfers, Cheques & bill pay", "Clients · KYC + Compliance filings", "Dashboard, Reports & Vault", "Till, Branch network & multi-location", "Unlimited staff seats"],
      excl: ["AI Assistant"],
    },
    {
      id: "premium",
      design: "ai",
      name: "AI Bundle",
      monthlyUsd: 749,
      tag: "Everything, incl. AI",
      best: true,
      feat: ["Everything in Full System", "AI desk Assistant on your live numbers", "Priority phone & email support", "Early access to new tools"],
      excl: [],
    },
  ];

  function byId(id) {
    for (var i = 0; i < plans.length; i++) if (plans[i].id === id) return plans[i];
    return null;
  }

  function label(id) {
    var plan = byId(id);
    return plan ? plan.name : "";
  }

  /* Whole cents. Annual is twelve months with 10% off, rounded once.
     599 a month is 6469.20 a year. A setup fee is not added. */
  function toCents(usd) {
    return Math.round(Number(usd) * 100);
  }
  function annualCentsFromMonthlyCents(monthlyCents) {
    return Math.round(Number(monthlyCents) * 12 * 9 / 10);
  }
  function annualCents(monthlyUsd) {
    return annualCentsFromMonthlyCents(toCents(monthlyUsd));
  }
  function chargeUsd(monthlyUsd, cycle) {
    var cents = cycle === "annual" ? annualCents(monthlyUsd) : toCents(monthlyUsd);
    return cents / 100;
  }
  /* The year's cents spread back across twelve months, rounded once. */
  function annualPerMonthUsd(monthlyUsd) {
    return Math.round(annualCents(monthlyUsd) / 12) / 100;
  }

  return {
    currency: "USD",
    annualOff: 0.1,
    setupFeeUsd: 0,
    plans: plans,
    byId: byId,
    label: label,
    chargeUsd: chargeUsd,
    annualCents: annualCents,
    annualCentsFromMonthlyCents: annualCentsFromMonthlyCents,
    annualPerMonthUsd: annualPerMonthUsd,
    monthlyCents: function (id) {
      var plan = byId(id);
      return plan ? toCents(plan.monthlyUsd) : null;
    },
  };
});
