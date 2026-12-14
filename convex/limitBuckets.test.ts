import { expect, test } from "vitest";
import { type LimitLike, PROBLEM_LABELS, recommendation } from "./limitBuckets";
import { checkLimit, type JobFacts, jobFacts, judgeJob } from "./jobLimits";

const L = (kind: string, rule: Record<string, unknown>, extra: Partial<LimitLike> = {}): LimitLike => ({ kind, rule, firm: true, ...extra });

test("pay: a job's range must reach the floor, per year, converting hourly; no pay stated is unknown", () => {
  const pay = L("pay", { min: 180000, currency: "USD", period: "year" });
  expect(checkLimit(pay, { pay: { min: 150000, max: 190000, currency: "USD", period: "year" } })).toBe("pass");
  expect(checkLimit(pay, { pay: { min: 120000, max: 160000, currency: "USD" } })).toBe("fail");
  expect(checkLimit(pay, { pay: { max: 90, period: "hour", currency: "USD" } })).toBe("pass");
  expect(checkLimit(pay, { pay: { max: 200000, currency: "EUR" } })).toBe("unknown");
  expect(checkLimit(pay, {})).toBe("unknown");
});

test("seniority: include and exclude are sets on the fixed scale", () => {
  const s = L("seniority", { include: ["director", "senior director", "vp"], exclude: ["c-level"] });
  expect(checkLimit(s, { level: "director" })).toBe("pass");
  expect(checkLimit(s, { level: "manager" })).toBe("fail");
  expect(checkLimit(L("seniority", { exclude: ["individual"] }), { level: "c-level" })).toBe("pass");
  expect(checkLimit(s, {})).toBe("unknown");
});

test("location and travel: modes, countries, distance for non-remote work, and a travel range", () => {
  const loc = L("location", { modes: ["remote", "hybrid"], countries: ["US"], places: [{ place: "Austin, TX", lat: 30.27, lng: -97.74, miles: 30 }] });
  expect(checkLimit(loc, { modes: ["remote"], country: "US" })).toBe("pass");
  expect(checkLimit(loc, { modes: ["hybrid"], country: "US", places: [{ place: "Round Rock, TX", lat: 30.51, lng: -97.68 }] })).toBe("pass");
  expect(checkLimit(loc, { modes: ["hybrid"], country: "US", places: [{ place: "Dallas, TX", lat: 32.78, lng: -96.8 }] })).toBe("fail");
  expect(checkLimit(loc, { modes: ["onsite"], country: "US" })).toBe("fail");
  const travel = L("travel", { minPercent: 10, maxPercent: 50 });
  expect(checkLimit(travel, { travelPercent: 25 })).toBe("pass");
  expect(checkLimit(travel, { travelPercent: 0 })).toBe("fail");
});

test("companies, work and eligibility use the shared lists", () => {
  expect(checkLimit(L("companies", { exclude: ["Parcelpoint.io"] }), { employer: "parcelpoint.io" })).toBe("fail");
  expect(checkLimit(L("companies", { industriesAvoid: ["staffing"] }), { industry: "ai" })).toBe("pass");
  expect(checkLimit(L("work", { avoid: ["cold calling"] }), { activities: ["closing deals", "cold calling"] })).toBe("fail");
  expect(checkLimit(L("eligibility", { citizenship: ["US"], sponsorshipNeeded: false }), { citizenshipRequired: ["US"], clearanceRequired: "secret" })).toBe("unknown");
  expect(checkLimit(L("eligibility", { citizenship: ["US"], clearance: "top secret" }), { citizenshipRequired: ["US"], clearanceRequired: "secret" })).toBe("pass");
});

test("eligibility distinguishes missing evidence, two independent conflicts and a lower priority preference", () => {
  const held = L("eligibility", { clearance: "secret", sponsorshipNeeded: true });
  const both = judgeJob([held], { clearanceRequired: "top secret", sponsors: false });
  expect(both.decision.conflicts.join(" ")).toContain(PROBLEM_LABELS.clearance);
  expect(both.decision.conflicts.join(" ")).toContain(PROBLEM_LABELS.visa);
  expect(judgeJob([held], { clearanceRequired: "none", sponsors: true }).results[0].verdict).toBe("pass");
  expect(judgeJob([held], {}).results[0].verdict).toBe("unknown");
  expect(judgeJob([{ ...held, firm: false }], { clearanceRequired: "ts/sci" }).decision.preferences).toEqual([PROBLEM_LABELS.clearance]);
  expect(judgeJob([L("eligibility", { clearance: "none", sponsorshipNeeded: false })], { clearanceRequired: "public trust", sponsors: false }).decision.conflicts).toEqual([PROBLEM_LABELS.clearance]);
});

test("a pivot exception loosens the general limit only when it holds; direction limits replace every-direction ones; preferences never drop a job", () => {
  const limits = [
    L("seniority", { include: ["manager", "director"] }),
    L("seniority", { include: ["individual", "lead"] }, { when: { industryChange: true } }),
    L("seniority", { include: ["director"] }, { appliesTo: ["Customer Success"] }),
    L("travel", { maxPercent: 10 }, { firm: false }),
  ];
  expect(judgeJob(limits, { level: "lead", travelPercent: 40 }).results[0].verdict).toBe("unknown");
  expect(judgeJob(limits, { level: "lead", travelPercent: 40, industryChange: false }).keep).toBe(false);
  expect(judgeJob(limits, { level: "lead", industryChange: true, travelPercent: 40 }).keep).toBe(true);
  expect(judgeJob(limits, { level: "manager", industryChange: true }).keep).toBe(true);
  expect(judgeJob(limits, { level: "manager", direction: "Customer Success" }).keep).toBe(false);
  expect(judgeJob(limits, { level: "director", direction: "Customer Success" }).results.map((r) => r.verdict)).toEqual(["pass", "unknown"]);
});

test("countries normalise to ISO codes; unknown names are dropped", async () => {
  const { cleanRule } = await import("./limitBuckets");
  expect(cleanRule("location", { countries: ["United States", "canada", "USA", "Narnia", "gb"] })).toEqual({ countries: ["US", "CA", "GB"] });
  expect(cleanRule("travel", { travel: { maxPercent: 50 } })).toEqual({ maxPercent: 50 });
});

test("a condition with several parts holds when any of them does", () => {
  const limits = [L("seniority", { include: ["manager"] }), L("seniority", { include: ["individual"] }, { when: { industryChange: true, functionChange: true } })];
  expect(judgeJob(limits, { level: "individual", functionChange: true }).keep).toBe(true);
  expect(judgeJob(limits, { level: "individual" }).results[0].verdict).toBe("unknown");
});

test("a director-level pivot still passes: the exception adds levels, it doesn't narrow the general limit", () => {
  const limits = [L("seniority", { include: ["manager", "director", "vp"] }), L("seniority", { include: ["individual", "lead"] }, { when: { functionChange: true } })];
  expect(judgeJob(limits, { level: "director", functionChange: true }).keep).toBe(true);
  expect(judgeJob(limits, { level: "individual", functionChange: true }).keep).toBe(true);
});

test("a hybrid-near-Austin limit isn't passed by a distant job just because the posting also offers remote, unless remote works for them", () => {
  const austin = { place: "Austin, TX", lat: 30.27, lng: -97.74, miles: 30 };
  const dallas = [{ place: "Dallas, TX", lat: 32.78, lng: -96.8 }];
  expect(checkLimit(L("location", { modes: ["hybrid"], places: [austin] }), { modes: ["remote", "hybrid"], places: dallas })).toBe("fail");
  expect(checkLimit(L("location", { modes: ["remote", "hybrid"], places: [austin] }), { modes: ["remote", "hybrid"], places: dallas })).toBe("pass");
  expect(checkLimit(L("location", { modes: ["remote", "hybrid"], places: [austin] }), { modes: ["hybrid"], places: dallas })).toBe("fail");
});

test("a conditional limit with nothing to loosen is checked on its own, and only while its condition holds", () => {
  const limits = [L("travel", { maxPercent: 10 }, { when: { industryChange: true } })];
  expect(judgeJob(limits, { travelPercent: 40, industryChange: true }).keep).toBe(false);
  expect(judgeJob(limits, { travelPercent: 40 }).keep).toBe(true);
});

test("a direction's conditional limit doesn't replace the general limit, and loosens it only on a pivot", () => {
  const limits = [L("seniority", { include: ["director", "vp"] }), L("seniority", { include: ["manager"] }, { appliesTo: ["Customer Success"], when: { functionChange: true } })];
  expect(judgeJob(limits, { level: "manager", direction: "Customer Success", functionChange: false }).keep).toBe(false);
  expect(judgeJob(limits, { level: "director", direction: "Customer Success" }).keep).toBe(true);
  expect(judgeJob(limits, { level: "manager", direction: "Customer Success", functionChange: true }).keep).toBe(true);
});

test("a direction's firm bar survives an every-direction pivot exception", () => {
  const limits = [
    L("seniority", { include: ["lead", "manager", "director"] }),
    L("seniority", { include: ["individual"] }, { when: { functionChange: true, industryChange: true } }),
    L("seniority", { include: ["director", "vp"] }, { appliesTo: ["Implementation"] }),
  ];
  expect(judgeJob(limits, { level: "manager", direction: "Implementation", industryChange: true }).keep).toBe(false);
  expect(judgeJob(limits, { level: "individual", direction: "Supply Chain Product", functionChange: true }).keep).toBe(true);
});

test("firm rules filter, preferences only lower priority and absent evidence stays explicit", () => {
  const rules = [
    L("seniority", { include: ["manager", "director"] }), L("travel", { maxPercent: 20 }),
    L("schedule", { fullTime: true }), L("companies", { exclude: ["Initech"] }),
  ];
  const job = { level: "individual", travelPercent: 50, fullTime: false, employer: "initech" };
  expect(judgeJob(rules, job).decision.conflicts).toEqual([
    "Individual contributor level, outside the levels you set", "Up to 50% travel, more than your 20%",
    "Part-time; you set full-time", "An employer you ruled out",
  ]);
  expect(judgeJob(rules, { level: "director", travelPercent: 20, fullTime: true, employer: "Globex" }).results.every((r) => r.verdict === "pass")).toBe(true);
  expect(judgeJob(rules, {}).decision.unknowns).toHaveLength(4);
  for (const firm of [false, undefined]) {
    const result = judgeJob(rules.map((l) => ({ ...l, firm })), job);
    expect(result.keep).toBe(true);
    expect(result.decision.preferences).toHaveLength(4);
  }
  expect(judgeJob(rules.map((l) => ({ ...l, off: true })), job).results).toEqual([]);
  const when = L("travel", { maxPercent: 10 }, { when: { functionChange: true } });
  expect(judgeJob([when], job).results[0]).toMatchObject({ applicable: null, verdict: "unknown" });
});

test("pay floors compare only sound bounds in the same currency, never a starting figure as the ceiling", () => {
  const verdict = (p: JobFacts["pay"], basis = "base") => checkLimit(L("pay", { min: 150000, basis }), { pay: { currency: "USD", ...p } });
  expect(verdict({ max: 120000 })).toBe("fail");
  expect(verdict({ min: 125000, max: 150000 })).toBe("pass");
  expect(verdict({ min: 125000 })).toBe("unknown");
  expect(verdict({ min: 155000 })).toBe("pass");
  expect(verdict({ max: 120000, currency: "EUR" })).toBe("unknown");
  expect(verdict({ max: 120000, basis: "base" }, "total")).toBe("unknown");
  expect(verdict({ max: 120000 }, "total")).toBe("unknown");
  expect(verdict({ max: 120000, basis: "total" }, "total")).toBe("fail");
  expect(verdict({ max: 120000, basis: "total" })).toBe("fail");
  expect(verdict({ max: 180000, basis: "total" })).toBe("unknown");
  expect(verdict({ max: 12000, period: "month" })).toBe("fail");
  expect(checkLimit(L("pay", { min: 60, period: "hour" }), { pay: { max: 104000, currency: "USD" } })).toBe("fail");
});

const austin = L("location", { modes: ["remote", "hybrid"], countries: ["US"], places: [{ place: "Austin, TX" }] });
test.each([
  ["onsite", ["San Francisco, CA"], "fail"], ["onsite", ["New York, NY"], "fail"], ["hybrid", ["NYC"], "fail"],
  ["hybrid", ["Austin, TX"], "pass"], ["remote", ["Remote, US"], "pass"], ["remote", ["London, UK"], "fail"],
  ["hybrid", ["New York, NY", "Austin"], "pass"], ["hybrid", ["Dallas, TX"], "unknown"],
  ["hybrid", ["New York, NY", "Several offices"], "unknown"], [undefined, ["New York, NY"], "unknown"],
] as const)("remote or Austin hybrid: %s %j → %s", (setup, locations, expected) => {
  const { facts } = jobFacts({ remote: false, boardDetails: { setup, locations: [...locations] } });
  const result = judgeJob([austin], facts);
  expect(result.results[0]).toMatchObject({ verdict: expected, source: "board", applicable: true });
  expect(recommendation("strong", result.decision)).toBe(expected === "fail" ? "Set aside" : expected === "pass" ? "Worth a look" : "Check first");
});

test("standalone conditional limits keep passing jobs as pass, unspecified total pay proves floors, and onsite-only fails out-of-area places even without stated setup", () => {
  const when = L("travel", { maxPercent: 20 }, { when: { functionChange: true } });
  expect(judgeJob([when], { travelPercent: 10 }).results[0]).toMatchObject({ applicable: null, verdict: "pass" });
  expect(checkLimit(L("pay", { min: 150000, basis: "total" }), { pay: { max: 180000, currency: "USD" } })).toBe("pass");
  expect(checkLimit(L("pay", { max: 150000, basis: "total" }), { pay: { min: 180000, currency: "USD" } })).toBe("fail");
  const onsiteAustin = L("location", { modes: ["onsite"], countries: ["US"], places: [{ place: "Austin, TX" }] });
  const { facts } = jobFacts({ remote: false, boardDetails: { locations: ["New York, NY"] } });
  expect(judgeJob([onsiteAustin], facts).results[0]).toMatchObject({ verdict: "fail" });
});

test("jobFacts wires company industry/size and role activities/citizenship/hours, and wanted lists stay preference-only even on Firm limits", () => {
  const limits = [
    L("companies", { exclude: ["OldCo"], industriesAvoid: ["staffing"], industriesWant: ["ai", "robotics"], sizes: ["51-200", "201-1000"] }),
    L("work", { avoid: ["cold calling", "customer support"], want: ["partnerships", "closing deals"] }),
    L("eligibility", { citizenship: ["US"], sponsorshipNeeded: false }),
    L("schedule", { hoursPerWeekMax: 45, fullTime: true }),
  ];

  // Everything passes cleanly when company industry/size and role activities/citizenship are populated.
  const clear = jobFacts(
    {
      remote: true,
      details: { activities: ["partnerships", "solution design"], citizenship: [], hoursPerWeek: 40, employmentType: "full-time" },
    },
    { name: "Acme AI", industry: "ai", size: "201-1000" },
  );
  const clearRes = judgeJob(limits, clear.facts);
  expect(clearRes.keep).toBe(true);
  expect(clearRes.decision).toEqual({ conflicts: [], preferences: [], unknowns: [] });
  expect(recommendation("strong", clearRes.decision)).toBe("Worth a look");

  // Non-matching industriesWant or work.want lowers priority (preference) instead of hard-blocking even when firm: true.
  const outsideWanted = jobFacts(
    {
      remote: true,
      details: { activities: ["solution design"], citizenship: [], hoursPerWeek: 40, employmentType: "full-time" },
    },
    { name: "FinCo", industry: "fintech", size: "201-1000" },
  );
  const prefRes = judgeJob(limits, outsideWanted.facts);
  expect(prefRes.keep).toBe(true);
  expect(prefRes.decision.conflicts).toEqual([]);
  expect(prefRes.decision.preferences).toEqual(["Outside your preferred industries", "Missing work you want"]);
  expect(recommendation("strong", prefRes.decision)).toBe("Ranked lower");

  // Hard exclusions (avoided industry, excluded employer, avoided work) still hard-block on a Firm limit.
  const avoided = jobFacts(
    { remote: true, details: { activities: ["cold calling"], citizenship: [], hoursPerWeek: 40, employmentType: "full-time" } },
    { name: "StaffCo", industry: "staffing", size: "201-1000" },
  );
  const hardRes = judgeJob(limits, avoided.facts);
  expect(hardRes.keep).toBe(false);
  expect(hardRes.decision.conflicts).toEqual(["An industry you avoid", "Includes work you avoid"]);
});

test("only Firm unknowns trigger Check first, Preference unknowns stay quiet, and want-list misses never mask Firm unknowns", () => {
  const prefTravel = L("travel", { maxPercent: 50 }, { firm: false });
  const firmPay = L("pay", { min: 180000, currency: "USD", period: "year" });
  const firmCompanies = L("companies", { industriesWant: ["ai"], sizes: ["51-200"] });

  // Unstated travel on a Preference limit stays out of decision.unknowns so it never triggers Check first.
  const travelOnly = judgeJob([prefTravel], {});
  expect(travelOnly.decision.unknowns).toEqual([]);
  expect(travelOnly.decision.preferenceUnknowns).toEqual(["Travel isn’t stated"]);
  expect(recommendation("strong", travelOnly.decision)).toBe("Worth a look");

  // Unstated industry on a Firm card with ONLY industriesWant is preference-level, not a Firm unknown.
  const wantOnly = judgeJob([L("companies", { industriesWant: ["ai"] })], {});
  expect(wantOnly.decision.unknowns).toEqual([]);
  expect(wantOnly.decision.preferenceUnknowns).toEqual(["Check the industry"]);
  expect(recommendation("strong", wantOnly.decision)).toBe("Worth a look");

  // A known industriesWant miss on a Firm card never masks a missing hard requirement (size) on the same card.
  const mixedCard = judgeJob([firmCompanies], { industry: "fintech" });
  expect(mixedCard.decision.unknowns).toEqual(["Check the company size"]);
  expect(mixedCard.decision.preferences).toEqual(["Outside your preferred industries"]);
  expect(recommendation("strong", mixedCard.decision)).toBe("Check first");

  // A soft preference gap does not mask a real Firm unknown in recommendation().
  const firmAndPref = judgeJob([firmPay, prefTravel], { travelPercent: 80 });
  expect(firmAndPref.decision.unknowns).toEqual(["Pay isn’t stated"]);
  expect(firmAndPref.decision.preferences).toEqual(["Up to 80% travel, more than your 50%"]);
  expect(recommendation("strong", firmAndPref.decision)).toBe("Check first");
});
