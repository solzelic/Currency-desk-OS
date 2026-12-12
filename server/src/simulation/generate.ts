/* Simulated shops (CD-323), first slice: one shop's day of deals.
   Everything here is planned data, made from a seed, so the same seed
   always plans the same day. The plan is driven through the real API
   by the harness test, never written to the books directly.

   Every simulated customer's name starts with SIM_PREFIX, so a simulated
   record can never be mistaken for a real one, in a list or a report.

   A plan carries its plants: problems put there on purpose, with the
   customer they belong to, so a check can say whether the desk caught
   each one. This slice plants structuring (cash deals each under the
   reporting line from one customer, together over it). */

export const SIM_PREFIX = "SIM ";

export type SimDirection = "customer_buy_foreign" | "customer_sell_foreign";

export type SimCustomer = {
  key: string;
  name: string;
};

export type SimDeal = {
  customerKey: string;
  from: string;
  to: string;
  inputAmount: string;
  direction: SimDirection;
  plant: "structuring" | null;
};

export type SimPlant = {
  kind: "structuring";
  customerKey: string;
  dealCount: number;
  totalHome: string;
};

export type SimDayPlan = {
  seed: number;
  dayIndex: number;
  customers: SimCustomer[];
  deals: SimDeal[];
  plants: SimPlant[];
};

export type SimShopProfile = {
  homeCurrency: string;
  foreign: readonly string[];
  /* The reporting line in the home currency. Normal customers stay well
     under it, alone and together, so only a plant can reach it. */
  reportingLine: number;
  dealsPerDay: number;
  customersPerDay: number;
  structuringPlantsPerDay: number;
};

export const CANADA_SHOP: SimShopProfile = {
  homeCurrency: "CAD",
  foreign: ["USD", "EUR", "GBP"],
  reportingLine: 10000,
  dealsPerDay: 30,
  customersPerDay: 18,
  structuringPlantsPerDay: 1,
};

/* mulberry32: small, fast and the same on every machine. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = ["Ana", "Omar", "Li", "Noa", "Jean-Luc", "Priya", "Mateo", "Zoë", "Kwame", "Sasha", "Yusuf", "Mei", "Olu", "Inès"];
const LAST = ["Haddad", "O'Brien", "Nguyen", "Kowalski", "da Silva", "Cohen", "Okafor", "Lefèvre", "Singh", "MacLeod", "Abboud", "Park"];

/* Messy on purpose: stray spaces and odd case, the way names reach a
   counter. The prefix itself is never messed with. */
function messyName(rand: () => number): string {
  const first = FIRST[Math.floor(rand() * FIRST.length)]!;
  const last = LAST[Math.floor(rand() * LAST.length)]!;
  const roll = rand();
  if (roll < 0.15) return `${first}  ${last}`;
  if (roll < 0.25) return `${first.toUpperCase()} ${last}`;
  if (roll < 0.32) return `${first} ${last.toLowerCase()} `;
  return `${first} ${last}`;
}

/* Two decimals, odd cents included, from a range in whole units. */
function amountBetween(rand: () => number, low: number, high: number): string {
  const cents = Math.floor(low * 100 + rand() * (high - low) * 100);
  return (cents / 100).toFixed(2);
}

export function planDay(seed: number, dayIndex: number, profile: SimShopProfile = CANADA_SHOP): SimDayPlan {
  const rand = seededRandom(seed * 100003 + dayIndex);
  const customers: SimCustomer[] = [];
  for (let i = 0; i < profile.customersPerDay; i += 1) {
    customers.push({ key: `sim-${seed}-${dayIndex}-c${i}`, name: `${SIM_PREFIX}${messyName(rand)}` });
  }

  /* A normal deal is small enough that a customer's whole day stays
     under a third of the line, so no normal customer can be flagged. */
  const perCustomerCap = profile.reportingLine / 3;
  const spent = new Map<string, number>();
  const deals: SimDeal[] = [];
  let guard = 0;
  while (deals.length < profile.dealsPerDay && guard < profile.dealsPerDay * 20) {
    guard += 1;
    const customer = customers[Math.floor(rand() * customers.length)]!;
    const foreign = profile.foreign[Math.floor(rand() * profile.foreign.length)]!;
    const buying = rand() < 0.7;
    const home = Number(amountBetween(rand, 20, 900));
    const already = spent.get(customer.key) ?? 0;
    if (already + home > perCustomerCap) continue;
    spent.set(customer.key, already + home);
    deals.push(buying
      ? { customerKey: customer.key, from: profile.homeCurrency, to: foreign, inputAmount: home.toFixed(2), direction: "customer_buy_foreign", plant: null }
      /* Selling foreign: the input is in the foreign currency, kept small
         enough that its home value is under the same cap. */
      : { customerKey: customer.key, from: foreign, to: profile.homeCurrency, inputAmount: (home / 2).toFixed(2), direction: "customer_sell_foreign", plant: null });
  }

  /* Structuring: four cash deals from one customer, each paying in home
     currency between 26 and 29.5 percent of the line. Each is under the
     line (and under the 3,000 ID line in Canada), and the four together
     are over it. */
  const plants: SimPlant[] = [];
  for (let p = 0; p < profile.structuringPlantsPerDay; p += 1) {
    const key = `sim-${seed}-${dayIndex}-s${p}`;
    customers.push({ key, name: `${SIM_PREFIX}${messyName(rand)}` });
    const count = 4;
    let total = 0;
    for (let i = 0; i < count; i += 1) {
      const amount = amountBetween(rand, profile.reportingLine * 0.26, profile.reportingLine * 0.295);
      total += Number(amount);
      deals.push({
        customerKey: key,
        from: profile.homeCurrency,
        to: profile.foreign[i % profile.foreign.length]!,
        inputAmount: amount,
        direction: "customer_buy_foreign",
        plant: "structuring",
      });
    }
    plants.push({ kind: "structuring", customerKey: key, dealCount: count, totalHome: total.toFixed(2) });
  }

  /* The plant's deals land among the others, not in a block at the end. */
  for (let i = deals.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [deals[i], deals[j]] = [deals[j]!, deals[i]!];
  }

  return { seed, dayIndex, customers, deals, plants };
}

/* Second slice: a run of days, oldest first, so the structuring watch's
   seven-day window is tested from both sides. Each day is a planDay.
   Two plants cross days on purpose:
   - spread: four deals on four different days, all inside the window.
     The watch must name this customer, with all four deals.
   - edge: three deals more than seven days back and one today. All four
     together pass the line, but only one is inside the window, so the
     watch must not name this customer.
   A day's own plant is caught when its day is inside the window, and
   must not be named once its day has left it. */
export const WATCH_WINDOW_DAYS = 7;

export type SimRunDay = {
  daysAgo: number;
  plan: SimDayPlan;
  /* The day's own deals plus any cross-day plant deals that land on it,
     shuffled together. */
  deals: SimDeal[];
};

export type SimRunPlan = {
  seed: number;
  days: SimRunDay[];
  customers: SimCustomer[];
  expectNamed: SimPlant[];
  expectNotNamed: string[];
};

const SPREAD_DAYS = [6, 4, 2, 0];
const EDGE_DAYS = [9, 8, 7, 0];

export function planRun(seed: number, dayCount = 10, profile: SimShopProfile = CANADA_SHOP): SimRunPlan {
  if (dayCount < 10) throw new Error("a run needs at least ten days to cover both sides of the window");
  const rand = seededRandom(seed * 7919 + dayCount);
  const plantDeal = (key: string, index: number): SimDeal => ({
    customerKey: key,
    from: profile.homeCurrency,
    to: profile.foreign[index % profile.foreign.length]!,
    inputAmount: amountBetween(rand, profile.reportingLine * 0.26, profile.reportingLine * 0.295),
    direction: "customer_buy_foreign",
    plant: "structuring",
  });

  const spread = { key: `sim-${seed}-run-spread`, name: `${SIM_PREFIX}${messyName(rand)}` };
  const edge = { key: `sim-${seed}-run-edge`, name: `${SIM_PREFIX}${messyName(rand)}` };
  const extra = new Map<number, SimDeal[]>();
  const add = (daysAgo: number, deal: SimDeal) => extra.set(daysAgo, [...(extra.get(daysAgo) ?? []), deal]);
  let spreadTotal = 0;
  SPREAD_DAYS.forEach((daysAgo, i) => {
    const deal = plantDeal(spread.key, i);
    spreadTotal += Number(deal.inputAmount);
    add(daysAgo, deal);
  });
  EDGE_DAYS.forEach((daysAgo, i) => add(daysAgo, plantDeal(edge.key, i)));

  const days: SimRunDay[] = [];
  const customers: SimCustomer[] = [spread, edge];
  const expectNamed: SimPlant[] = [
    { kind: "structuring", customerKey: spread.key, dealCount: SPREAD_DAYS.length, totalHome: spreadTotal.toFixed(2) },
  ];
  const expectNotNamed: string[] = [edge.key];
  for (let dayIndex = 0; dayIndex < dayCount; dayIndex += 1) {
    const daysAgo = dayCount - 1 - dayIndex;
    const plan = planDay(seed, dayIndex, profile);
    customers.push(...plan.customers);
    if (daysAgo < WATCH_WINDOW_DAYS) expectNamed.push(...plan.plants);
    else expectNotNamed.push(...plan.plants.map((plant) => plant.customerKey));
    const deals = [...plan.deals, ...(extra.get(daysAgo) ?? [])];
    for (let i = deals.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      [deals[i], deals[j]] = [deals[j]!, deals[i]!];
    }
    days.push({ daysAgo, plan, deals });
  }
  return { seed, days, customers, expectNamed, expectNotNamed };
}
