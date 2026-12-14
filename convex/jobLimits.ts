import { cap, CLEARANCES, conditionOf, type Decision, limitLabel, type LimitLike, limitsFor, money, type Place, PROBLEM_LABELS, type Scope } from "./limitBuckets";
import { checkLocation, jobCountries } from "./places";
import { type Details, mergeDetails, type PayPeriod, PER_YEAR, type Setup, setupOf, type Source, valuesOf } from "./roleDetails";

// The inputs to the rules, independent of scoring. A missing fact isn't negative evidence.
export type JobFacts = Scope & {
  employer?: string; internalMove?: boolean; industry?: string; size?: string;
  pay?: { min?: number; max?: number; currency?: string; period?: PayPeriod; basis?: string; variable?: boolean };
  modes?: Setup[]; country?: string; places?: (Place & { countries?: string[] })[];
  travelPercent?: number; hoursPerWeek?: number; fullTime?: boolean; level?: string;
  activities?: string[]; citizenshipRequired?: string[]; clearanceRequired?: string; sponsors?: boolean;
  sources?: Partial<Record<keyof Details, Source>>;
};

export type CompanyFacts = { name?: string; industry?: string; size?: string };

// Board fields win, including a changed location line. A false remote flag is not evidence of onsite work.
export function jobFacts(p: { remote: boolean; location?: string; boardDetails?: Details; details?: Details }, company?: string | CompanyFacts, internalMove = false) {
  const co = typeof company === "string" ? { name: company } : company;
  const board = p.boardDetails;
  const setup = board?.setup ?? setupOf(p.location) ?? (p.remote ? "remote" : undefined);
  const locations = board?.locations?.length ? board.locations : p.location && !/^(remote|hybrid|on[- ]?site)$/i.test(p.location) ? [p.location] : undefined;
  const details = mergeDetails({ ...board, setup, locations }, p.details);
  const d = valuesOf(details);
  const places = d.locations?.flatMap((line) => line.split(/\s*(?:[;|]|\s\/\s)\s*/).filter(Boolean).map((place) => ({ place, countries: jobCountries(place) })));
  const facts: JobFacts = {
    employer: co?.name, internalMove, industry: co?.industry, size: co?.size,
    pay: d.pay, level: d.seniority, travelPercent: d.travel, hoursPerWeek: d.hoursPerWeek,
    clearanceRequired: d.clearance, sponsors: d.visa, activities: d.activities, citizenshipRequired: d.citizenship,
    fullTime: d.employmentType === "full-time" ? true : d.employmentType === "part-time" ? false : undefined,
    modes: d.setup ? [d.setup] : undefined, places, sources: Object.fromEntries(Object.entries(details).map(([k, x]) => [k, x.source])),
  };
  return { facts, details, values: d };
}

type Verdict = "pass" | "fail" | "unknown";
type Evidence = Source | "company" | "missing" | "stated";
type Check = { verdict: Verdict; reason: string; source: Evidence; preferenceOnly?: boolean; softReason?: string };
export type LimitResult<L extends LimitLike> = Check & { limit: L; applicable: boolean | null; setsAside: boolean; lowers: boolean };

function check(limit: LimitLike, job: JobFacts): Check {
  const r = limit.rule ?? {};
  const label = limitLabel(limit.kind);
  const missing = (reason: string, preferenceOnly = false): Check => ({ verdict: "unknown", reason, source: "missing", ...(preferenceOnly ? { preferenceOnly: true } : {}) });
  if (!Object.keys(r).length) return missing(`Check ${label.toLowerCase()} against your wording`);
  const checks: Check[] = [];
  const add = (key: keyof Details | "company" | null, ok: boolean | undefined, reason: string, unknown: string, preferenceOnly = false) => {
    if (ok === undefined) checks.push(missing(unknown, preferenceOnly));
    else checks.push({ verdict: ok ? "pass" : "fail", reason: ok ? `${label} fits` : reason, source: key === "company" ? key : (key && job.sources?.[key]) || "stated", ...(preferenceOnly ? { preferenceOnly: true } : {}) });
  };
  switch (limit.kind) {
    case "location": {
      const places = job.places?.map((p) => ({ ...p, countries: p.countries ?? (job.country ? [job.country] : jobCountries(p.place)) })) ?? (job.country ? [{ place: job.country, countries: [job.country] }] : []);
      const location = checkLocation(r, job.modes ?? [], places);
      return { ...location, source: job.sources?.setup ?? job.sources?.locations ?? (location.verdict === "unknown" ? "missing" : "stated") };
    }
    case "pay": {
      const p = job.pay;
      if (r.min !== undefined || r.max !== undefined) {
        if (!p) return missing("Pay isn’t stated");
        const currency = (r.currency as string) ?? "USD";
        if (p.currency !== currency) return { verdict: "unknown", reason: `Check pay in ${currency}${p.currency ? `, listed in ${p.currency}` : ""}`, source: job.sources?.pay ?? "stated" };
        const per = PER_YEAR[p.period ?? "year"];
        const min = p.min === undefined ? undefined : p.min * per;
        const max = p.max === undefined ? undefined : p.max * per;
        const want = (n: number) => n * (r.period === "hour" ? PER_YEAR.hour : 1);
        const amount = (n: number) => money(n, currency) + (r.period === "hour" ? " an hour" : "");
        // Base is at most total. A low base cannot rule out higher total compensation, nor can
        // a high total prove a base floor. A starting amount is never a ceiling.
        const total = r.basis === "total";
        const same = total ? p.basis === "total" : p.basis !== "total";
        if (typeof r.min === "number") {
          const floor = want(r.min);
          const enough = max === undefined ? (min !== undefined && min >= floor ? true : undefined) : max >= floor;
          const ok = same || (enough === false && !total) || (enough === true && total) ? enough : undefined;
          add("pay", ok, ok === false ? `Pays at most ${money(max!, currency)} a year, below your ${amount(r.min)} floor` : "", `Check whether ${total ? "total" : "base"} pay can reach ${amount(r.min)}`);
        }
        if (typeof r.max === "number") {
          const ceiling = want(r.max);
          const low = min === undefined ? (max !== undefined && max <= ceiling ? true : undefined) : min <= ceiling;
          const ok = same || (low === false && total) || (low === true && !total) ? low : undefined;
          add("pay", ok, ok === false ? `Starts at ${money(min!, currency)} a year, above your ${amount(r.max)} maximum` : "", `Check whether pay starts above ${amount(r.max)}`);
        }
      }
      if (r.variableOk === false) add("pay", p?.variable === undefined ? undefined : !p.variable, "Includes bonus or commission", "Check for bonus or commission");
      break;
    }
    case "travel": {
      const t = job.travelPercent;
      if (t === undefined) return missing("Travel isn’t stated");
      if (typeof r.minPercent === "number") add("travel", t >= r.minPercent, `Up to ${t}% travel, less than your ${r.minPercent}%`, "");
      if (typeof r.maxPercent === "number") add("travel", t <= r.maxPercent, `Up to ${t}% travel, more than your ${r.maxPercent}%`, "");
      break;
    }
    case "schedule":
      if (typeof r.hoursPerWeekMax === "number") add("hoursPerWeek", job.hoursPerWeek === undefined ? undefined : job.hoursPerWeek <= r.hoursPerWeekMax, `More than ${r.hoursPerWeekMax} hours a week`, "Hours per week aren’t stated");
      if (typeof r.fullTime === "boolean") add("employmentType", job.fullTime === undefined ? undefined : job.fullTime === r.fullTime, r.fullTime ? "Part-time; you set full-time" : "Full-time; you set part-time", "Check whether this is full-time or part-time");
      break;
    case "seniority":
      if (!job.level) return missing("Seniority isn’t stated");
      add("seniority", (!Array.isArray(r.include) || r.include.includes(job.level)) && !(Array.isArray(r.exclude) && r.exclude.includes(job.level)), `${cap(job.level)} level, outside the levels you set`, "");
      break;
    case "companies":
      if (Array.isArray(r.exclude)) add("company", job.internalMove || (job.employer ? !r.exclude.some((e: string) => e.toLowerCase() === job.employer!.toLowerCase()) : undefined), "An employer you ruled out", "Check the employer");
      // Positive "wanted" lists steer priority rather than hard-excluding roles even when the limit card is Firm.
      if (Array.isArray(r.industriesWant)) add("company", job.industry ? r.industriesWant.includes(job.industry) : undefined, "Outside your preferred industries", "Check the industry", true);
      if (Array.isArray(r.industriesAvoid)) add("company", job.industry ? !r.industriesAvoid.includes(job.industry) : undefined, "An industry you avoid", "Check the industry");
      if (Array.isArray(r.sizes)) add("company", job.size ? r.sizes.includes(job.size) : undefined, "Outside the company sizes you set", "Check the company size");
      break;
    case "work":
      if (Array.isArray(r.avoid)) add("activities", job.activities && !job.activities.some((a) => (r.avoid as string[]).includes(a)), "Includes work you avoid", "Check for work you avoid");
      if (Array.isArray(r.want)) add("activities", job.activities?.some((a) => (r.want as string[]).includes(a)), "Missing work you want", "Check for the work you want", true);
      break;
    case "eligibility":
      if (r.citizenship || job.citizenshipRequired?.length) add("citizenship", job.citizenshipRequired && Array.isArray(r.citizenship) ? !job.citizenshipRequired.length || job.citizenshipRequired.some((c) => (r.citizenship as string[]).includes(c)) : undefined, "Requires another citizenship", "Check citizenship requirements");
      if (r.clearance || job.clearanceRequired) {
        const rank = (x: string) => CLEARANCES.indexOf(x as (typeof CLEARANCES)[number]);
        add("clearance", job.clearanceRequired === "none" || (job.clearanceRequired && typeof r.clearance === "string" ? rank(r.clearance) >= rank(job.clearanceRequired) : undefined), PROBLEM_LABELS.clearance, "Check the clearance required");
      }
      if (r.sponsorshipNeeded === true) add("visa", job.sponsors, PROBLEM_LABELS.visa, "Visa sponsorship isn’t stated");
      break;
  }
  const hardFails = checks.filter((c) => c.verdict === "fail" && !c.preferenceOnly);
  const softFails = checks.filter((c) => c.verdict === "fail" && c.preferenceOnly);
  const hardUnknowns = checks.filter((c) => c.verdict === "unknown" && !c.preferenceOnly);
  const softUnknowns = checks.filter((c) => c.verdict === "unknown" && c.preferenceOnly);
  const softReason = softFails.length ? softFails.map((c) => c.reason).join("; ") : undefined;
  if (hardFails.length) return { ...hardFails[0], reason: hardFails.map((c) => c.reason).join("; "), preferenceOnly: undefined, ...(softReason ? { softReason } : {}) };
  // Never let a wanted-list miss on the same card mask an unknown hard requirement.
  if (hardUnknowns.length) return { ...missing([...new Set(hardUnknowns.map((c) => c.reason))].join("; "), false), ...(softReason ? { softReason } : {}) };
  if (softFails.length) return { ...softFails[0], reason: softReason!, preferenceOnly: true };
  if (softUnknowns.length) return missing([...new Set(softUnknowns.map((c) => c.reason))].join("; "), true);
  return checks[0] ?? { verdict: "pass", reason: `${label} fits`, source: "stated" };
}

export const checkLimit = (limit: LimitLike, job: JobFacts) => check(limit, job).verdict;

// Whether a posting is inside the countries named on their active Location limits (even when Location is a preference,
// e.g. flexible on remote vs. hybrid in the US, never meant to send overseas postings to AI). Unknown or unstated
// locations stay in; a posting explicitly located only in other countries is skipped before AI runs.
export function inWorkCountries(limits: LimitLike[], job: JobFacts): boolean {
  const active = limitsFor(limits, job, true).filter((l) => l.kind === "location");
  const general = active.filter((l) => !l.when);
  const countries = [...new Set(general.flatMap((l) => (Array.isArray(l.rule?.countries) ? (l.rule.countries as string[]) : [])))];
  if (!countries.length) return true;
  const places = job.places?.map((p) => ({ ...p, countries: p.countries ?? (job.country ? [job.country] : jobCountries(p.place)) })) ?? (job.country ? [{ place: job.country, countries: [job.country] }] : []);
  if (!places.length) return true;
  if (places.some((p) => !p.countries.length || p.countries.some((c) => countries.includes(c)))) return true;
  // A conditional exception (e.g. when changing industry) that widens or drops countries keeps the posting eligible.
  for (const e of active) {
    if (!e.when) continue;
    const extra = Array.isArray(e.rule?.countries) ? (e.rule.countries as string[]) : null;
    if (!extra?.length || places.some((p) => p.countries.some((c) => extra.includes(c)))) return true;
  }
  return false;
}

// Unknown conditions are not assumed true or false. An exception can only loosen a general
// limit; if it could rescue a failure, check first. It cannot displace a more specific bar.
export function judgeJob<L extends LimitLike>(limits: L[], job: JobFacts) {
  const active = limitsFor(limits, job, true);
  const general = active.filter((l) => !l.when);
  const exceptions = active.filter((l) => l.when);
  const decision: Decision = { conflicts: [], preferences: [], unknowns: [] };
  const preferenceUnknowns: string[] = [];
  const results: LimitResult<L>[] = [];
  for (const limit of active) {
    if (limit.when && general.some((l) => l.kind === limit.kind)) continue;
    let result = check(limit, job);
    const applicable = conditionOf(limit, job);
    const uncertain = (l: LimitLike, prefOnly = false): Check => ({ verdict: "unknown", reason: `Check whether ${limitLabel(l.kind, undefined, l.when)} applies`, source: "missing", ...(prefOnly ? { preferenceOnly: true } : {}) });
    if (applicable === undefined) {
      if (result.verdict !== "pass") result = uncertain(limit, limit.firm !== true || !!result.preferenceOnly);
    } else if (!limit.when && result.verdict === "fail") {
      for (const e of exceptions) {
        if (e.kind !== limit.kind || (limit.appliesTo?.length && !e.appliesTo?.length)) continue;
        const exception = check(e, job);
        if (exception.verdict === "fail") continue;
        if (conditionOf(e, job) === undefined) result = uncertain(e, limit.firm !== true || !!result.preferenceOnly);
        else {
          result = exception;
          if (result.verdict === "pass") break;
        }
      }
    }
    const hard = limit.firm === true && !result.preferenceOnly;
    const setsAside = result.verdict === "fail" && hard;
    const lowers = (result.verdict === "fail" && !hard) || !!result.softReason;
    results.push({ limit, ...result, applicable: applicable ?? null, setsAside, lowers });
    if (result.verdict === "unknown") {
      // Only missing facts that affect Firm limits trigger "Check first"; preference unknowns stay quiet in details.
      const bucket = hard ? decision.unknowns : preferenceUnknowns;
      if (!bucket.includes(result.reason)) bucket.push(result.reason);
    } else if (result.verdict === "fail") {
      // Old approvals without an explicit choice remain preferences, never new exclusions.
      // Positive "wanted" lists (industriesWant, work.want) also stay preferences even on a Firm card.
      const bucket = hard ? decision.conflicts : decision.preferences;
      if (!bucket.includes(result.reason)) bucket.push(result.reason);
    }
    if (result.softReason && !decision.preferences.includes(result.softReason)) decision.preferences.push(result.softReason);
  }
  if (preferenceUnknowns.length) decision.preferenceUnknowns = preferenceUnknowns;
  return { keep: !decision.conflicts.length, decision, results };
}
