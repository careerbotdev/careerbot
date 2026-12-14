import { type Infer, v } from "convex/values";

// Pure rules for the Resume Style Reference ("north star" taste guide): text normalization, deterministic style
// measurement, closed-schema validation, zero-leak validation of restyled invented examples, keyed 4-gram shingles,
// post-write overlap detection, and code-owned prompt rendering. No database or network access.

export const STYLE_MIN_WORDS = 120;
export const STYLE_MAX_WORDS = 6000;
export const STYLE_MAX_BYTES = 64 * 1024;
export const STYLE_EXTRACTOR_VERSION = 1;

export const BANNED_BUZZWORDS = ["spearheaded", "leveraged", "orchestrated", "championed", "robust", "seamless", "passionate", "synergy", "synergies"] as const;

export const INVENTED_SOURCES = {
  forecast: {
    story: "I rebuilt the quarterly forecast model in Excel for our 12-person sales team, and forecast error went from 30% to 8%. Finance now puts it in the board deck.",
    numbers: new Set(["12", "30", "8"]),
    properNouns: new Set(["excel", "finance"]),
    maxWords: 55,
  },
  migration: {
    story: "I was one of four engineers picked for the payments migration; we moved 2 million accounts to the new ledger over six months.",
    numbers: new Set(["4", "2", "6"]),
    properNouns: new Set<string>(),
    maxWords: 55,
  },
  summary: {
    story: "Operations manager who turns slow manual processes into systems teams run on. Cut order processing from 9 days to 2 across three warehouses and rebuilt returns for a 40-person team.",
    numbers: new Set(["9", "2", "3", "40"]),
    properNouns: new Set<string>(),
    maxWords: 75,
  },
} as const;

export type InventedSourceKey = keyof typeof INVENTED_SOURCES;
export const INVENTED_ORDER: InventedSourceKey[] = ["forecast", "migration", "summary"];

export const styleMeasured = v.object({
  wordsTypical: v.number(),
  wordsMax: v.number(),
  endPeriod: v.boolean(),
  serialComma: v.boolean(),
  percent: v.union(v.literal("%"), v.literal("percent")),
  numerals: v.union(v.literal("digits"), v.literal("spelledUnderTen")),
  firstPerson: v.boolean(),
  pageEstimate: v.optional(v.number()),
});
export type StyleMeasured = Infer<typeof styleMeasured>;

export const styleJudged = v.object({
  opening: v.union(v.literal("verb"), v.literal("outcome"), v.literal("number"), v.literal("mixed")),
  tenseCurrentRole: v.union(v.literal("present"), v.literal("past")),
  metricPlace: v.union(v.literal("lead"), v.literal("end"), v.literal("mixed")),
  scopeDetail: v.union(v.literal("inline"), v.literal("sparse")),
  register: v.union(v.literal("plain"), v.literal("technical"), v.literal("executive")),
  summaryForm: v.union(v.literal("paragraph"), v.literal("fragments"), v.literal("none")),
  leadIn: v.boolean(),
});
export type StyleJudged = Infer<typeof styleJudged>;

export const styleExampleItem = v.object({
  source: v.union(v.literal("forecast"), v.literal("migration"), v.literal("summary")),
  line: v.string(),
});
export type StyleExampleItem = Infer<typeof styleExampleItem>;

export const styleIgnoredRule = v.union(
  v.literal("facts"),
  v.literal("layout"),
  v.literal("length"),
  v.literal("firstPerson"),
  v.literal("emDash"),
  v.literal("buzzwords"),
);
export type StyleIgnoredRule = Infer<typeof styleIgnoredRule>;

export const styleIgnoredItem = v.object({
  rule: styleIgnoredRule,
  count: v.optional(v.number()),
});

export const styleBrief = v.object({
  confidence: v.union(v.literal("high"), v.literal("medium"), v.literal("low")),
  measured: styleMeasured,
  judged: styleJudged,
  examples: v.array(styleExampleItem),
  ignored: v.array(styleIgnoredItem),
});
export type StyleBrief = Infer<typeof styleBrief>;

export const STYLE_TRAIT_KEYS = [
  "opening",
  "metricPlace",
  "bulletLength",
  "punctuation",
  "tenseCurrentRole",
  "scopeDetail",
  "register",
  "summaryForm",
  "leadIn",
] as const;
export type StyleTraitKey = (typeof STYLE_TRAIT_KEYS)[number];

// ---- Normalization & scrubbing ----

export function normalizeReferenceText(raw: string): string {
  const nfkc = raw.normalize("NFKC").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
  // Rejoin words broken across PDF/OCR line wraps ("imple-\nmentation" -> "implementation").
  const rejoined = nfkc.replace(/([A-Za-z]{2,})-\n([a-z]{2,})/g, "$1$2");
  const lines = rejoined.split("\n").map((line) => {
    const trimmed = line.replace(/[ \t]+/g, " ").trim();
    if (!trimmed) return "";
    // Standardize bullet glyphs at the start of a line to "- ".
    return trimmed.replace(/^(?:[•▪◦‣⁃●○■□◆◇★☆*]|[–—-])\s+/, "- ");
  });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function validateReferenceSize(raw: string): { ok: true; text: string; words: number } | { ok: false; error: string } {
  const text = normalizeReferenceText(raw);
  if (!text) return { ok: false, error: "Paste or choose a resume with readable text first." };
  if (utf8Bytes(text) > STYLE_MAX_BYTES) {
    return { ok: false, error: "That reference is too long (over 64 KB). Trim it to one resume and try again." };
  }
  const words = wordCount(text);
  if (words < STYLE_MIN_WORDS) {
    return { ok: false, error: `That’s too short to learn your writing style (${words} words; at least ${STYLE_MIN_WORDS} words needed).` };
  }
  if (words > STYLE_MAX_WORDS) {
    return { ok: false, error: `That’s too long for a single resume (${words.toLocaleString("en-US")} words; at most ${STYLE_MAX_WORDS.toLocaleString("en-US")}).` };
  }
  return { ok: true, text, words };
}

// Removes contact details (emails, phone numbers, URLs) before the reference text is sent to the extractor model.
export function scrubForExtraction(text: string): string {
  return text
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]")
    .replace(/\bhttps?:\/\/[^\s)>\]]+/gi, "[link]")
    .replace(/\bwww\.[^\s)>\]]+/gi, "[link]")
    .replace(/(?:^|[\s(|·•])(?:\+?\d[\d\s().-]{7,}\d)(?=$|[\s)|·•,])/g, " [phone]");
}

// ---- Deterministic measurement ----

function extractBulletLines(text: string): string[] {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const explicit = lines.filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim()).filter((l) => wordCount(l) >= 5);
  if (explicit.length >= 3) return explicit;
  // Fallback when a pasted resume lost its bullet markers: lines that read like resume bullets (7..55 words, not headings).
  return lines.filter((l) => !l.startsWith("#") && wordCount(l) >= 7 && wordCount(l) <= 55);
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 20;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)));

export function measureReference(text: string): { measured: StyleMeasured; ignored: { rule: StyleIgnoredRule; count?: number }[] } {
  const bullets = extractBulletLines(text);
  const counts = bullets.map(wordCount).sort((a, b) => a - b);
  const wordsTypical = counts.length ? clamp(percentile(counts, 0.5), 12, 40) : 20;
  const wordsMax = counts.length ? clamp(Math.max(wordsTypical + 4, percentile(counts, 0.9)), 16, 45) : 30;
  const withPeriod = bullets.filter((b) => /\.\s*$/.test(b)).length;
  const endPeriod = bullets.length ? withPeriod / bullets.length >= 0.5 : true;

  const serialHits = (text.match(/,\s+and\s+[a-z]/gi) ?? []).length;
  const nonSerialHits = (text.match(/[a-z]+,\s+[a-z]+\s+and\s+[a-z]/gi) ?? []).length;
  const serialComma = serialHits >= nonSerialHits;

  const pctSign = (text.match(/\d\s*%/g) ?? []).length;
  const pctWord = (text.match(/\b\d+\s+percent\b/gi) ?? []).length;
  const percent: "%" | "percent" = pctWord > pctSign ? "percent" : "%";

  const smallDigits = (text.match(/\b[1-9]\b(?![.,]\d|\s*%|\s*[-–/]\s*\d)/g) ?? []).length;
  const smallSpelled = (text.match(/\b(one|two|three|four|five|six|seven|eight|nine)\b/gi) ?? []).length;
  const numerals: "digits" | "spelledUnderTen" = smallSpelled > smallDigits ? "spelledUnderTen" : "digits";

  const firstPersonCount = (text.match(/(?:^|[\s(])(I|I'm|I've|my|me)\b/g) ?? []).length;
  const firstPerson = firstPersonCount >= 2;

  const words = wordCount(text);
  const pageEstimate = Math.max(1, Math.min(4, Math.round(words / 475) || 1));

  const emDashCount = (text.match(/—/g) ?? []).length;
  const buzzRegex = new RegExp(`\\b(${BANNED_BUZZWORDS.join("|")})\\b`, "gi");
  const buzzCount = (text.match(buzzRegex) ?? []).length;

  const ignored: { rule: StyleIgnoredRule; count?: number }[] = [
    { rule: "facts" },
    { rule: "layout" },
    { rule: "length" },
    ...(firstPerson ? [{ rule: "firstPerson" as const, count: firstPersonCount }] : []),
    ...(emDashCount > 0 ? [{ rule: "emDash" as const, count: emDashCount }] : []),
    ...(buzzCount > 0 ? [{ rule: "buzzwords" as const, count: buzzCount }] : []),
  ];

  return {
    measured: { wordsTypical, wordsMax, endPeriod, serialComma, percent, numerals, firstPerson, pageEstimate },
    ignored,
  };
}

// ---- Keyed hashing, 4-gram shingles, and post-write overlap check ----

function hash64(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function hashNormalizedText(text: string): string {
  const norm = normalizeReferenceText(text);
  // Dual-pass salted digest so collisions are negligible even across edits.
  return `${hash64(`v1:a:${norm}`)}-${hash64(`v1:b:${norm.length}:${norm}`)}`;
}

export function tokenizeForOverlap(text: string): string[] {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

const MAX_SHINGLES = 2500;

export function buildShingles(text: string, salt: string): string {
  const tokens = tokenizeForOverlap(text);
  if (tokens.length < 4) return "";
  const seen = new Set<string>();
  for (let i = 0; i <= tokens.length - 4 && seen.size < MAX_SHINGLES; i++) {
    const gram = `${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]} ${tokens[i + 3]}`;
    seen.add(hash64(`cb-style:${salt}:${gram}`));
  }
  return [...seen].join(",");
}

export function parseShingles(packed: string): Set<string> {
  return packed ? new Set(packed.split(",").filter(Boolean)) : new Set();
}

export function hasReference4Gram(candidate: string, shingles: Set<string>, salt: string, allowedText = ""): boolean {
  if (!shingles.size) return false;
  const allowed = new Set<string>();
  const allowedTokens = tokenizeForOverlap(allowedText);
  for (let i = 0; i <= allowedTokens.length - 4; i++) {
    allowed.add(`${allowedTokens[i]} ${allowedTokens[i + 1]} ${allowedTokens[i + 2]} ${allowedTokens[i + 3]}`);
  }
  const tokens = tokenizeForOverlap(candidate);
  for (let i = 0; i <= tokens.length - 4; i++) {
    const gram = `${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]} ${tokens[i + 3]}`;
    if (allowed.has(gram)) continue;
    if (shingles.has(hash64(`cb-style:${salt}:${gram}`))) return true;
  }
  return false;
}

// Non-destructive post-write audit: finds 6+ word phrases matching the reference that do NOT appear in the user's own
// stories/record. Never triggers an AI retry; surfaces quietly in version details if anything slipped through.
export function findReferenceOverlaps(generatedText: string, packedShingles: string, salt: string, allowedCorpus: string): string[] {
  const shingles = parseShingles(packedShingles);
  if (!shingles.size) return [];
  const allowedTokens = tokenizeForOverlap(allowedCorpus);
  const allowed6 = new Set<string>();
  for (let i = 0; i <= allowedTokens.length - 6; i++) {
    allowed6.add(allowedTokens.slice(i, i + 6).join(" "));
  }
  const tokens = tokenizeForOverlap(generatedText);
  const found = new Set<string>();
  for (let i = 0; i <= tokens.length - 6; i++) {
    const six = tokens.slice(i, i + 6).join(" ");
    if (allowed6.has(six)) continue;
    const g1 = hash64(`cb-style:${salt}:${tokens.slice(i, i + 4).join(" ")}`);
    const g2 = hash64(`cb-style:${salt}:${tokens.slice(i + 1, i + 5).join(" ")}`);
    const g3 = hash64(`cb-style:${salt}:${tokens.slice(i + 2, i + 6).join(" ")}`);
    if (shingles.has(g1) && shingles.has(g2) && shingles.has(g3)) found.add(six);
  }
  return [...found].slice(0, 10);
}

// ---- Strict validation of extractor output ----

const JUDGED_ENUMS = {
  opening: new Set(["verb", "outcome", "number", "mixed"]),
  tenseCurrentRole: new Set(["present", "past"]),
  metricPlace: new Set(["lead", "end", "mixed"]),
  scopeDetail: new Set(["inline", "sparse"]),
  register: new Set(["plain", "technical", "executive"]),
  summaryForm: new Set(["paragraph", "fragments", "none"]),
} as const;

const CONFIDENCES = new Set(["high", "medium", "low"]);

function extractNumbers(text: string): string[] {
  return [...text.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => m[0].replace(/,/g, ""));
}

// Capitalized tokens that are NOT at the start of a sentence (or after ": " / "- ") — catches leaked company names,
// product names, or proper nouns from the reference resume.
function extractMidSentenceProperNouns(text: string): string[] {
  const out: string[] = [];
  const sentences = text.split(/(?:[.!?]\s+|\n+|:\s+)/);
  for (const s of sentences) {
    const words = s.trim().split(/\s+/).filter(Boolean);
    for (let i = 1; i < words.length; i++) {
      const cleaned = words[i].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
      if (!cleaned) continue;
      if (/^[A-Z][a-zA-Z0-9+.#-]*$/.test(cleaned)) out.push(cleaned.toLowerCase());
    }
  }
  return out;
}

export type RawExtractorReply = {
  kind?: unknown;
  confidence?: unknown;
  judged?: Record<string, unknown>;
  examples?: unknown;
};

export function validateExtractedBrief(
  reply: RawExtractorReply,
  measured: StyleMeasured,
  ignored: { rule: StyleIgnoredRule; count?: number }[],
  shingles: Set<string>,
  salt: string,
): { ok: true; brief: StyleBrief } | { ok: false; kindOther?: boolean; problems: string[] } {
  if (reply.kind === "other") {
    return { ok: false, kindOther: true, problems: ["This doesn’t look like a resume. Paste or upload a resume whose writing style you want to match."] };
  }
  const problems: string[] = [];
  if (reply.kind !== "resume") problems.push("missing kind: resume");
  const confidence = typeof reply.confidence === "string" && CONFIDENCES.has(reply.confidence) ? (reply.confidence as StyleBrief["confidence"]) : null;
  if (!confidence) problems.push("invalid confidence");

  const j = reply.judged;
  if (!j || typeof j !== "object") {
    problems.push("missing judged object");
    return { ok: false, problems };
  }
  for (const [k, allowed] of Object.entries(JUDGED_ENUMS)) {
    const val = j[k];
    if (typeof val !== "string" || !allowed.has(val)) problems.push(`invalid judged.${k}`);
  }
  if (typeof j.leadIn !== "boolean") problems.push("invalid judged.leadIn");

  const rawExamples = Array.isArray(reply.examples) ? reply.examples : [];
  const bySource = new Map<InventedSourceKey, string>();
  const buzzRegex = new RegExp(`\\b(${BANNED_BUZZWORDS.join("|")})\\b`, "i");

  for (const item of rawExamples) {
    if (!item || typeof item !== "object") continue;
    const src = (item as { source?: unknown }).source;
    const line = (item as { line?: unknown }).line;
    if (typeof src !== "string" || !(src in INVENTED_SOURCES)) continue;
    if (typeof line !== "string" || !line.trim()) continue;
    const key = src as InventedSourceKey;
    const cleaned = line.trim().replace(/\s+/g, " ");
    const spec = INVENTED_SOURCES[key];

    if (wordCount(cleaned) > spec.maxWords) problems.push(`example ${key} too long`);
    if (cleaned.includes("—")) problems.push(`example ${key} uses em dash`);
    if (buzzRegex.test(cleaned)) problems.push(`example ${key} uses banned buzzword`);
    for (const num of extractNumbers(cleaned)) {
      if (!spec.numbers.has(num)) problems.push(`example ${key} introduced number ${num}`);
    }
    for (const noun of extractMidSentenceProperNouns(cleaned)) {
      if (!spec.properNouns.has(noun)) problems.push(`example ${key} introduced proper noun ${noun}`);
    }
    if (hasReference4Gram(cleaned, shingles, salt, spec.story)) {
      problems.push(`example ${key} shares 4-gram with reference`);
    }
    bySource.set(key, cleaned);
  }

  for (const key of INVENTED_ORDER) {
    if (!bySource.has(key)) problems.push(`missing example ${key}`);
  }

  if (problems.length || !confidence) return { ok: false, problems };

  return {
    ok: true,
    brief: {
      confidence,
      measured,
      judged: {
        opening: j.opening as StyleJudged["opening"],
        tenseCurrentRole: j.tenseCurrentRole as StyleJudged["tenseCurrentRole"],
        metricPlace: j.metricPlace as StyleJudged["metricPlace"],
        scopeDetail: j.scopeDetail as StyleJudged["scopeDetail"],
        register: j.register as StyleJudged["register"],
        summaryForm: j.summaryForm as StyleJudged["summaryForm"],
        leadIn: j.leadIn as boolean,
      },
      examples: INVENTED_ORDER.map((source) => ({ source, line: bySource.get(source)! })),
      ignored,
    },
  };
}

// ---- Code-owned human-readable traits & prompt rendering ----

export type TraitView = { key: StyleTraitKey; label: string; value: string; instruction: string };

export function describeTraits(brief: StyleBrief): TraitView[] {
  const { measured: m, judged: j } = brief;
  const openingMap: Record<StyleJudged["opening"], { value: string; instruction: string }> = {
    verb: { value: "Lead with an action verb", instruction: "Open bullets with strong, specific action verbs before the result." },
    outcome: { value: "Lead with the outcome", instruction: "Open bullets with the outcome or change first, then how it was achieved." },
    number: { value: "Lead with the number", instruction: "Front-load the headline metric or scale at the start of bullets whenever a number exists." },
    mixed: { value: "Mix openings across bullets", instruction: "Alternate bullet openings across action verbs, outcomes and numbers so consecutive lines vary in rhythm." },
  };
  const metricMap: Record<StyleJudged["metricPlace"], { value: string; instruction: string }> = {
    lead: { value: "Metrics up front", instruction: "Place numbers and measurable impact near the start of the bullet." },
    end: { value: "Metrics as the payoff", instruction: "Build from action and context into the measurable result at the end of the bullet." },
    mixed: { value: "Metrics where they read best", instruction: "Place metrics either up front or at the end depending on what makes the line punchiest." },
  };
  const tenseMap: Record<StyleJudged["tenseCurrentRole"], { value: string; instruction: string }> = {
    present: { value: "Present tense for current role", instruction: "Use present tense for ongoing work in the current role and past tense for finished work and earlier roles." },
    past: { value: "Past tense throughout", instruction: "Use crisp past tense for completed accomplishments across all roles, including the current one." },
  };
  const scopeMap: Record<StyleJudged["scopeDetail"], { value: string; instruction: string }> = {
    inline: { value: "Weave scope into bullets", instruction: "Weave concrete scale (team size, book, accounts, users, budget) directly into the bullet where the story supports it." },
    sparse: { value: "Keep scope lean", instruction: "Keep bullets streamlined and include scale details only when they carry the point." },
  };
  const registerMap: Record<StyleJudged["register"], { value: string; instruction: string }> = {
    plain: { value: "Direct, everyday wording", instruction: "Favor direct, plain-spoken phrasing over formal or executive jargon." },
    technical: { value: "Specific technical detail", instruction: "Name concrete systems, tools, architectures and methods clearly when the story supports them." },
    executive: { value: "Strategic, business-level framing", instruction: "Frame accomplishments around business impact, organizational leverage and stakeholder outcomes." },
  };
  const summaryMap: Record<StyleJudged["summaryForm"], { value: string; instruction: string }> = {
    paragraph: { value: "Tight narrative summary", instruction: "Write the summary as a tight 2–3 sentence narrative pitch." },
    fragments: { value: "Punchy, clipped summary lines", instruction: "Write the summary in crisp, compressed clauses rather than long flowing sentences." },
    none: { value: "Minimal summary", instruction: "Keep the summary ultra-brief: one or two razor-sharp lines with zero fluff." },
  };
  const punctParts = [
    m.endPeriod ? "end bullets with periods" : "omit trailing periods on bullets",
    m.serialComma ? "use the serial comma" : "skip the serial comma",
    m.percent === "%" ? "write % symbols" : 'spell out "percent"',
    m.numerals === "digits" ? "use digits for numbers" : "spell out numbers under ten unless paired with metrics",
  ];

  return [
    { key: "opening", label: "Bullet openings", ...openingMap[j.opening] },
    { key: "metricPlace", label: "Numbers & results", ...metricMap[j.metricPlace] },
    {
      key: "bulletLength",
      label: "Bullet cadence",
      value: `Around ${m.wordsTypical} words (up to ${m.wordsMax})`,
      instruction: `Aim for bullets around ${m.wordsTypical} words and generally under ${m.wordsMax} words (a role’s lead line may take a second sentence when the problem makes the result matter).`,
    },
    {
      key: "punctuation",
      label: "Punctuation & numbers",
      value: `${m.endPeriod ? "Periods" : "No trailing periods"} · ${m.percent === "%" ? "%" : "percent"} · ${m.numerals === "digits" ? "digits" : "spelled <10"}`,
      instruction: `Formatting style: ${punctParts.join("; ")}.`,
    },
    { key: "tenseCurrentRole", label: "Current role tense", ...tenseMap[j.tenseCurrentRole] },
    { key: "scopeDetail", label: "Scope detail", ...scopeMap[j.scopeDetail] },
    { key: "register", label: "Tone & register", ...registerMap[j.register] },
    { key: "summaryForm", label: "Summary shape", ...summaryMap[j.summaryForm] },
    {
      key: "leadIn",
      label: "Topic lead-ins",
      value: j.leadIn ? "Short topic label before bullets" : "No topic labels before bullets",
      instruction: j.leadIn
        ? 'Use a short 2–3 word topic lead-in followed by a colon on key bullets when helpful (e.g. "Forecast accuracy: Cut sales forecast error…").'
        : "Do not prefix bullets with bold topic labels or colons.",
    },
  ];
}

export function describeIgnored(items: StyleBrief["ignored"]): { rule: StyleIgnoredRule; label: string; detail: string }[] {
  const map: Record<StyleIgnoredRule, (count?: number) => { label: string; detail: string }> = {
    facts: () => ({ label: "Claims, employers, titles & numbers", detail: "Never copied. Every resume line still comes strictly from your stories and approved record." }),
    layout: () => ({ label: "Fonts, colors & section order", detail: "Controlled by CareerBot’s clean resume template and Layout settings." }),
    length: () => ({ label: "Page count", detail: "Controlled by Length in Layout." }),
    firstPerson: (n) => ({ label: "First-person pronouns", detail: `Found ${n ?? "several"} in your reference. CareerBot keeps resumes free of "I" and "my".` }),
    emDash: (n) => ({ label: "Em dashes", detail: `Found ${n ?? "some"} in your reference. CareerBot uses commas, colons or periods instead.` }),
    buzzwords: (n) => ({ label: "Buzzwords", detail: `Found ${n ?? "some"} (like spearheaded or leveraged) in your reference. CareerBot keeps plain, specific verbs.` }),
  };
  return items.map((i) => ({ rule: i.rule, ...map[i.rule](i.count) }));
}

export type StyleBlock = {
  mark: string;
  guidance: string;
  examples: string;
  overridesOpening: boolean;
};

export function renderStyleBlock(brief: StyleBrief, off: string[] = []): StyleBlock | null {
  const disabled = new Set(off);
  const active = describeTraits(brief).filter((t) => !disabled.has(t.key));
  if (!active.length) return null;

  const guidance = [
    "Style reference (cadence and shape learned from a resume they admire; follow these choices within every honesty, citation and plain-language rule above — never borrow any claim, employer, title or number not in their stories):",
    ...active.map((t) => `- ${t.instruction}`),
  ].join("\n");

  const exMap = new Map(brief.examples.map((e) => [e.source, e.line]));
  const examples = [
    "Examples in this style (invented people, not about this user):",
    `- From "${INVENTED_SOURCES.forecast.story}": "${exMap.get("forecast") ?? ""}"`,
    `- From "${INVENTED_SOURCES.migration.story}": "${exMap.get("migration") ?? ""}"`,
    `- Summary shape: "${exMap.get("summary") ?? ""}"`,
  ].join("\n");

  const mark = hashNormalizedText(JSON.stringify({ v: STYLE_EXTRACTOR_VERSION, guidance, examples }));
  return {
    mark,
    guidance,
    examples,
    overridesOpening: !disabled.has("opening") || !disabled.has("metricPlace"),
  };
}
