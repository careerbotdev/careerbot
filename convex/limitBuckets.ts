// Limits: the fixed, typed shape every person's limits take, so search and other features can rely on them.
// One definition drives validation, the prompt, the cards, the edit form and the job check.
//
// Rule of the schema: a field exists only if it can be compared with a field of a job posting (jobLimits.ts).
// Anything else is nuance and goes in the limit's note, which ranks and explains but never filters.

export const LIMIT_BUCKETS = {
  pay: "Pay",
  location: "Location",
  travel: "Travel",
  schedule: "Schedule",
  seniority: "Seniority",
  companies: "Companies",
  work: "Work",
  eligibility: "Eligibility",
} as const;
export type LimitBucket = keyof typeof LIMIT_BUCKETS;

// ---- Vocabularies (fixed lists; the same values are used on job postings) ----

export const LEVELS = ["individual", "lead", "manager", "senior manager", "director", "senior director", "vp", "svp", "c-level", "founder"] as const;
export const MODES = ["remote", "hybrid", "onsite"] as const;
export const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD"] as const;
export const PERIODS = ["year", "hour"] as const;
export const BASES = ["base", "total"] as const;
export const SIZES = ["1-10", "11-50", "51-200", "201-1000", "1001-5000", "5001+"] as const;
export const INDUSTRIES = [
  "ai", "aerospace and defense", "robotics", "hardware and semiconductors", "energy", "industrial", "developer tools", "data infrastructure",
  "security", "fintech", "healthcare", "real estate", "proptech", "ecommerce", "media", "education", "government", "consulting", "staffing", "other",
] as const;
export const ACTIVITIES = [
  "cold calling", "outbound prospecting", "account management", "closing deals", "quota carrying", "people management", "customer support",
  "implementation", "onboarding", "solution design", "product demos", "partnerships", "process design", "internal tooling", "analytics", "writing", "on-call",
] as const;
export const CLEARANCES = ["none", "public trust", "secret", "top secret", "ts/sci"] as const;
export const CONDITIONS = ["industryChange", "functionChange"] as const;
export const CONDITION_LABELS: Record<(typeof CONDITIONS)[number], string> = {
  industryChange: "When changing industry",
  functionChange: "When changing kind of work",
};

// ---- Field definitions ----

type Base = { key: string; label: string; hint?: string };
export type RuleField =
  | (Base & { type: "number"; min?: number; max?: number })
  | (Base & { type: "bool" })
  | (Base & { type: "enum"; options: readonly string[] })
  | (Base & { type: "set"; options: readonly string[] })
  | (Base & { type: "names" })
  | (Base & { type: "countries" })
  | (Base & { type: "places" });

export const RULE_FIELDS: Record<LimitBucket, RuleField[]> = {
  pay: [
    { key: "min", label: "Minimum", type: "number", min: 0 },
    { key: "max", label: "Maximum", type: "number", min: 0 },
    { key: "currency", label: "Currency", type: "enum", options: CURRENCIES },
    { key: "period", label: "Per", type: "enum", options: PERIODS },
    { key: "basis", label: "Counts", type: "enum", options: BASES, hint: "base = salary only; total = base + bonus + commission" },
    { key: "variableOk", label: "Bonus or commission fine", type: "bool" },
  ],
  location: [
    { key: "modes", label: "Ways of working", type: "set", options: MODES },
    { key: "countries", label: "Countries", type: "countries" },
    { key: "places", label: "Near", type: "places", hint: "for hybrid or onsite" },
  ],
  travel: [
    { key: "minPercent", label: "Least travel (%)", type: "number", min: 0, max: 100 },
    { key: "maxPercent", label: "Most travel (%)", type: "number", min: 0, max: 100 },
  ],
  schedule: [
    { key: "hoursPerWeekMax", label: "Most hours a week", type: "number", min: 0, max: 168 },
    { key: "fullTime", label: "Full-time", type: "bool" },
  ],
  seniority: [
    { key: "include", label: "Levels", type: "set", options: LEVELS },
    { key: "exclude", label: "Never these levels", type: "set", options: LEVELS },
  ],
  companies: [
    { key: "exclude", label: "Never these employers", type: "names" },
    { key: "industriesWant", label: "Industries wanted", type: "set", options: INDUSTRIES },
    { key: "industriesAvoid", label: "Industries avoided", type: "set", options: INDUSTRIES },
    { key: "sizes", label: "Company sizes (people)", type: "set", options: SIZES },
  ],
  work: [
    { key: "want", label: "Wanted", type: "set", options: ACTIVITIES },
    { key: "avoid", label: "Avoided", type: "set", options: ACTIVITIES },
  ],
  eligibility: [
    { key: "citizenship", label: "Citizenship", type: "countries" },
    { key: "clearance", label: "Security clearance you hold", type: "enum", options: CLEARANCES },
    { key: "sponsorshipNeeded", label: "You need visa sponsorship", type: "bool" },
  ],
};

// ---- Validation ----

export type Place = { place: string; lat?: number; lng?: number; miles?: number };
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const clean = (x: unknown) => (typeof x === "string" ? x.trim() : "");

// Countries are stored as ISO 3166 two-letter codes; English names and common short forms are accepted.
const COUNTRY_NAMES = new Intl.DisplayNames(["en"], { type: "region" });
// Codes the names know that aren't current countries' (UK, FX, SU, EU, UN...): without skipping them, "United Kingdom"
// would be UK rather than GB, "France" FX, "Russia" SU.
const NOT_COUNTRY_CODES = new Set(["AN", "BU", "CS", "DD", "EU", "EZ", "FX", "QO", "SU", "TP", "UK", "UN", "XA", "XB", "YU", "ZR", "ZZ"]);
const COUNTRY_CODES: Record<string, string> = (() => {
  const out: Record<string, string> = {
    usa: "US",
    "united states of america": "US",
    america: "US",
    uk: "GB",
    "great britain": "GB",
    england: "GB",
    "czech republic": "CZ",
    turkey: "TR",
    uae: "AE",
    holland: "NL",
    korea: "KR",
    "south korea": "KR",
    "republic of korea": "KR",
    "republic of ireland": "IE",
  };
  for (let a = 65; a <= 90; a++)
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      const name = COUNTRY_NAMES.of(code);
      if (name && name !== code && !NOT_COUNTRY_CODES.has(code)) out[name.toLowerCase()] = code;
    }
  return out;
})();
export const countryCode = (x: string): string | undefined => {
  const t = x.trim();
  if (/^[A-Za-z]{2}$/.test(t) && !NOT_COUNTRY_CODES.has(t.toUpperCase()) && COUNTRY_NAMES.of(t.toUpperCase()) !== t.toUpperCase()) return t.toUpperCase();
  return COUNTRY_CODES[t.toLowerCase().replace(/^the /, "")];
};
export const countryName = (code: string) => COUNTRY_NAMES.of(code) ?? code;
// Every country's English name and code, for spotting countries in free text such as a job's location.
export const countryNameList = (): [string, string][] => Object.entries(COUNTRY_CODES);

function cleanField(f: RuleField, x: unknown): unknown {
  switch (f.type) {
    case "countries": {
      if (!Array.isArray(x)) return undefined;
      const out = [...new Set(x.map((c) => (typeof c === "string" ? countryCode(c) : undefined)).filter((c): c is string => !!c))];
      return out.length ? out : undefined;
    }
    case "number":
      return isNum(x) && x >= (f.min ?? -Infinity) && x <= (f.max ?? Infinity) ? x : undefined;
    case "bool":
      return typeof x === "boolean" ? x : undefined;
    case "enum":
      return typeof x === "string" && f.options.includes(x) ? x : undefined;
    case "set": {
      if (!Array.isArray(x)) return undefined;
      const out = [...new Set(x.filter((i): i is string => typeof i === "string" && f.options.includes(i)))];
      return out.length ? out : undefined;
    }
    case "names": {
      if (!Array.isArray(x)) return undefined;
      const out = [...new Set(x.map(clean).filter(Boolean))];
      return out.length ? out : undefined;
    }
    case "places": {
      if (!Array.isArray(x)) return undefined;
      const out: Place[] = [];
      for (const p of x) {
        if (!p || typeof p !== "object") continue;
        const r = p as Record<string, unknown>;
        const place = clean(r.place);
        if (!place) continue;
        const lat = isNum(r.lat) && Math.abs(r.lat) <= 90 ? r.lat : undefined;
        const lng = isNum(r.lng) && Math.abs(r.lng) <= 180 ? r.lng : undefined;
        const miles = isNum(r.miles) && r.miles > 0 ? r.miles : undefined;
        out.push({ place, ...(lat !== undefined && lng !== undefined ? { lat, lng } : {}), ...(miles ? { miles } : {}) });
      }
      return out.length ? out : undefined;
    }
  }
}

// A rule reduced to the fields its bucket defines, with valid values. null if nothing usable is left.
export function cleanRule(kind: string, rule: unknown): Record<string, unknown> | null {
  const fields = RULE_FIELDS[kind as LimitBucket];
  if (!fields || !rule || typeof rule !== "object" || Array.isArray(rule)) return null;
  let r = rule as Record<string, unknown>;
  // Tolerate the rule wrapped in its bucket name ({"pay": {...}}), a common misreading of the spec.
  const keys = Object.keys(r);
  if (keys.length === 1 && keys[0] === kind && r[kind] && typeof r[kind] === "object") r = r[kind] as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = cleanField(f, r[f.key]);
    if (v !== undefined) out[f.key] = v;
  }
  // A zero minimum says nothing; ranges that contradict themselves are dropped rather than guessed at.
  for (const k of ["minPercent"]) if (out[k] === 0) delete out[k];
  for (const [lo, hi] of [["min", "max"], ["minPercent", "maxPercent"]])
    if (isNum(out[lo]) && isNum(out[hi]) && (out[lo] as number) > (out[hi] as number)) delete out[hi];
  if (Array.isArray(out.include) && Array.isArray(out.exclude)) out.exclude = (out.exclude as string[]).filter((l) => !(out.include as string[]).includes(l));
  return Object.keys(out).length ? out : null;
}

// Fields of a hand-entered rule that aren't valid as given, by label. Empty when the rule is fine.
export function invalidFields(kind: string, rule: unknown): string[] {
  const fields = RULE_FIELDS[kind as LimitBucket];
  if (!fields) return ["the kind of limit"];
  if (rule === null || rule === undefined) return [];
  if (typeof rule !== "object" || Array.isArray(rule)) return ["the filters"];
  const r = rule as Record<string, unknown>;
  const known = new Set(fields.map((f) => f.key));
  const bad = Object.keys(r).filter((k) => !known.has(k) && r[k] !== undefined);
  for (const f of fields) {
    const x = r[f.key];
    if (x === undefined || x === null || (Array.isArray(x) && x.length === 0)) continue;
    if (!sameRule(cleanField(f, x), x)) bad.push(f.label);
  }
  for (const [lo, hi] of [["min", "max"], ["minPercent", "maxPercent"]])
    if (isNum(r[lo]) && isNum(r[hi]) && r[lo] > r[hi]) bad.push(fields.find((f) => f.key === hi)!.label);
  if (Array.isArray(r.include) && Array.isArray(r.exclude) && (r.exclude as string[]).some((l) => (r.include as string[]).includes(l))) bad.push("levels both allowed and ruled out");
  return [...new Set(bad)];
}

export function cleanWhen(when: unknown): Partial<Record<(typeof CONDITIONS)[number], true>> | null {
  if (!when || typeof when !== "object") return null;
  const out = Object.fromEntries(CONDITIONS.filter((c) => (when as Record<string, unknown>)[c] === true).map((c) => [c, true as const]));
  return Object.keys(out).length ? out : null;
}

// ---- Labels and identity ----

export const limitLabel = (kind: string, appliesTo?: string[], when?: Record<string, unknown> | null) =>
  (LIMIT_BUCKETS[kind as LimitBucket] ?? kind) +
  (appliesTo?.length ? ` (${appliesTo.join(", ")})` : "") +
  (when ? ` · ${CONDITIONS.filter((c) => when[c]).map((c) => CONDITION_LABELS[c].toLowerCase()).join(", ")}` : "");

// ---- Prompt text, generated from the same definitions so the model and validation can't drift ----

function fieldSpec(f: RuleField) {
  switch (f.type) {
    case "number":
      return `"${f.key}": number`;
    case "bool":
      return `"${f.key}": true|false`;
    case "enum":
      return `"${f.key}": one of ${f.options.map((o) => `"${o}"`).join("|")}`;
    case "set":
      return `"${f.key}": list from [${f.options.map((o) => `"${o}"`).join(", ")}]`;
    case "names":
      return `"${f.key}": list of strings`;
    case "countries":
      return `"${f.key}": list of ISO 3166 two-letter codes, e.g. ["US"]`;
    case "places":
      return `"${f.key}": [{"place": "City, ST", "lat": number, "lng": number, "miles": number}]`;
  }
}
export const RULE_SPEC = (Object.keys(RULE_FIELDS) as LimitBucket[])
  .map((k) => `- ${k}: {${RULE_FIELDS[k].map(fieldSpec).join(", ")}}`)
  .join("\n");

// ---- Display ----

export const money = (n: number, currency = "USD") => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);
const SHOUT: Record<string, string> = { vp: "VP", svp: "SVP", "c-level": "C-level", individual: "Individual contributor", ai: "AI", "public trust": "Public Trust", "top secret": "Top Secret", "ts/sci": "TS/SCI", ecommerce: "E-commerce" };
export const cap = (s: string) => SHOUT[s] ?? s[0].toUpperCase() + s.slice(1);

export function ruleRows(kind: string, rule: Record<string, unknown> | null | undefined): { label: string; value: string }[] {
  const fields = RULE_FIELDS[kind as LimitBucket] ?? [];
  const r = rule ?? {};
  return fields.flatMap((f) => {
    const x = r[f.key];
    if (x === undefined || x === null) return [];
    let value: string;
    if (kind === "pay" && (f.key === "min" || f.key === "max")) value = `${money(x as number, (r.currency as string) ?? "USD")} per ${(r.period as string) ?? "year"}`;
    else if (f.type === "bool") value = x ? "Yes" : "No";
    else if (f.type === "countries") value = (x as string[]).map(countryName).join(", ");
    else if (f.type === "places") value = (x as Place[]).map((p) => (p.miles ? `${p.place} (within ${p.miles} mi)` : p.place)).join(", ");
    else if (Array.isArray(x)) value = x.map((i) => cap(String(i))).join(", ");
    else if (f.type === "number" && f.key.toLowerCase().includes("percent")) value = `${x}%`;
    else value = cap(String(x));
    if (kind === "pay" && (f.key === "currency" || f.key === "period")) return [];
    return [{ label: f.label.replace(/ \(.*\)$/, ""), value }];
  });
}

// A recommendation is separate from the professional fit and never changes the score.
// `unknowns` holds missing facts that affect Firm limits (triggering "Check first"); `preferenceUnknowns` holds
// missing facts on Preference limits or wanted-only lists so low-stakes gaps don't trigger amber warnings.
export type Decision = { conflicts: string[]; preferences: string[]; unknowns: string[]; preferenceUnknowns?: string[] };
export function recommendation(level: "strong" | "some" | "weak" | "none" | null, decision: Decision) {
  if (decision.conflicts.length) return "Set aside";
  if (level === "none") return "Not a fit";
  if (!level) return "Unscored";
  if (decision.unknowns.length) return "Check first";
  if (decision.preferences.length) return "Ranked lower";
  return level === "weak" ? "Weak fit" : "Worth a look";
}

export type LimitLike = { kind: string; firm?: boolean; off?: boolean; appliesTo?: string[]; when?: Record<string, unknown> | null; rule?: Record<string, unknown> | null };
export type Scope = { direction?: string; industryChange?: boolean; functionChange?: boolean };
export function conditionOf(l: LimitLike, job: Scope) {
  const conditions = CONDITIONS.filter((c) => l.when?.[c]);
  if (!conditions.length || conditions.some((c) => job[c])) return true;
  return conditions.some((c) => job[c] === undefined) ? undefined : false;
}

// Which limits hold for this job. A limit applies if it's for every direction or for the job's direction, and a
// conditional one only while its condition holds. An unconditional direction limit replaces the every-direction
// limit of that bucket; a conditional one never replaces anything.
export function limitsFor<L extends LimitLike>(limits: L[], job: Scope, includeUncertain = false): L[] {
  const scoped = limits.filter((l) => !l.off && (!l.appliesTo?.length || (job.direction !== undefined && l.appliesTo.includes(job.direction))) && (conditionOf(l, job) ?? includeUncertain));
  const specific = new Set(scoped.filter((l) => l.appliesTo?.length && !l.when).map((l) => l.kind));
  return scoped.filter((l) => l.when || l.appliesTo?.length || !specific.has(l.kind));
}

export const PROBLEM_LABELS = { clearance: "Needs a clearance you don’t hold", visa: "Doesn’t sponsor a visa" };

// Two rules are the same if they hold the same values, whatever the key order.
export function sameRule(a: unknown, b: unknown): boolean {
  const canon = (x: unknown): unknown =>
    Array.isArray(x) ? (x.length ? x.map(canon) : undefined)
    : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon((x as Record<string, unknown>)[k])]).filter(([, v]) => v !== undefined && v !== null))
    : x;
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

// ---- Clashes ----

// Buckets where several limits add up (more work, employers or industries to want or avoid, more company sizes): two of
// them never clash. In every other bucket a limit holds one value per field (a pay floor, the levels that work, where
// and how), so two limits for the same roles clash when a field both of them set holds different values.
export const ADDS_UP: readonly LimitBucket[] = ["companies", "work"];

// A field's value for comparing: lists as sets, objects whatever their key order.
const canonical = (x: unknown): string =>
  JSON.stringify(
    Array.isArray(x)
      ? x.map(canonical).sort()
      : x && typeof x === "object"
        ? Object.keys(x).sort().map((k) => [k, canonical((x as Record<string, unknown>)[k])])
        : x,
  );
const conditionsOf = (when?: Record<string, unknown> | null) => CONDITIONS.filter((c) => when?.[c]);

// How two limits clash, or null when they can both hold. They clash in the same bucket (one whose limits don't add up)
// and condition, for the same roles (both for every direction, or sharing directions: one for some directions replaces
// an every-direction one there), when a field both rules set holds different values. A limit whose rule isn't read yet
// clashes with nothing. fields: the rule fields that differ; shared: the directions both apply to (none: every one).
export function clashOf(a: LimitLike, b: LimitLike): { fields: string[]; shared: string[] } | null {
  if (a.kind !== b.kind || (ADDS_UP as readonly string[]).includes(a.kind) || !a.rule || !b.rule) return null;
  if (canonical(conditionsOf(a.when)) !== canonical(conditionsOf(b.when))) return null;
  const as = a.appliesTo ?? [];
  const bs = b.appliesTo ?? [];
  const shared = as.filter((d) => bs.includes(d));
  if ((as.length || bs.length) && !shared.length) return null;
  const ra = a.rule;
  const rb = b.rule;
  const set = (x: unknown) => x !== undefined && x !== null && !(Array.isArray(x) && !x.length);
  const fields = Object.keys(ra).filter((k) => set(ra[k]) && set(rb[k]) && canonical(ra[k]) !== canonical(rb[k]));
  return fields.length ? { fields, shared } : null;
}

// The pair as it stands, from a's side: what Keep both remembers, so the pair shows as clashing again once either
// limit's rule, scope or condition changes.
export const clashKey = (a: LimitLike, b: LimitLike) => canonical([a.rule, a.appliesTo ?? [], conditionsOf(a.when), b.rule, b.appliesTo ?? [], conditionsOf(b.when)]);
