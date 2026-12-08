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

  /* What a shop is charged for one period, in US dollars. Annual is
     twelve months with the discount taken off. A setup fee is not added. */
  function chargeUsd(monthlyUsd, cycle) {
    var monthly = Number(monthlyUsd);
    if (cycle === "annual") return monthly * 12 * (1 - 0.1);
    return monthly;
  }

  return {
    currency: "USD",
    annualOff: 0.1,
    setupFeeUsd: 0,
    plans: plans,
    byId: byId,
    label: label,
    chargeUsd: chargeUsd,
    monthlyCents: function (id) {
      var plan = byId(id);
      return plan ? plan.monthlyUsd * 100 : null;
    },
  };
});
