import { describe, expect, test } from "vitest";
import {
  buildShingles,
  describeIgnored,
  describeTraits,
  findReferenceOverlaps,
  hashNormalizedText,
  hasReference4Gram,
  INVENTED_SOURCES,
  measureReference,
  normalizeReferenceText,
  parseShingles,
  renderStyleBlock,
  scrubForExtraction,
  validateExtractedBrief,
  validateReferenceSize,
} from "./styleReferenceRules";

const SAMPLE_RESUME = `
Alex Rivera
alex@example.com | (512) 555-0199 | https://alexrivera.dev

SUMMARY
Staff product engineer who turns flaky data pipelines into dependable customer tools.

EXPERIENCE
Northwind Logistics — Principal Engineer (2022–Present)
• Cut warehouse dispatch latency 42% by replacing overnight batch syncs with streaming Kafka workers across 18 hubs.
• Rebuilt partner API onboarding from 11 days to 2 days for 65 enterprise shippers, cutting support escalations 38%.
• Led migration of 4 legacy billing services onto a single Postgres ledger processing $14M monthly volume.
• Mentored 6 engineers through architecture reviews, incident drills, and quarterly reliability targets.

Contoso Freight — Senior Software Engineer (2019–2022)
• Built automated carrier rate auditing that flagged $820K in overcharges during its first two quarters.
• Shipped real-time shipment alerts used daily by 1,200 dispatchers across North America.
• Partnered with customer success to streamline EDI integrations, raising first-week activation from 54% to 81%.
`;

const GOOD_REPLY = {
  kind: "resume",
  confidence: "high",
  judged: {
    opening: "outcome",
    tenseCurrentRole: "past",
    metricPlace: "lead",
    scopeDetail: "inline",
    register: "technical",
    summaryForm: "paragraph",
    leadIn: false,
  },
  examples: [
    {
      source: "forecast",
      line: "Cut sales forecast error from 30% to 8% by rebuilding the quarterly Excel model for a 12-person sales team, adopted by Finance for the board deck.",
    },
    {
      source: "migration",
      line: "Moved 2 million accounts to the new payments ledger in six months as one of four engineers picked for the migration.",
    },
    {
      source: "summary",
      line: "Operations manager who turns slow manual processes into systems teams run on. Cut order processing from 9 days to 2 across three warehouses and rebuilt returns for a 40-person team.",
    },
  ],
};

describe("normalizeReferenceText & scrubForExtraction", () => {
  test("normalizes bullets, hyphenated line wraps, and whitespace; scrubs PII", () => {
    const raw = "• Rebuilt imple-\nmentation for alex@example.com at https://example.com/cv or (512) 555-0199\r\n– Cut latency 20%";
    const norm = normalizeReferenceText(raw);
    expect(norm).toContain("- Rebuilt implementation");
    expect(norm).toContain("\n- Cut latency 20%");
    const scrubbed = scrubForExtraction(norm);
    expect(scrubbed).not.toContain("alex@example.com");
    expect(scrubbed).not.toContain("https://example.com/cv");
    expect(scrubbed).not.toContain("555-0199");
  });

  test("enforces word and byte limits", () => {
    expect(validateReferenceSize("Too short").ok).toBe(false);
    expect(validateReferenceSize(SAMPLE_RESUME).ok).toBe(true);
    expect(validateReferenceSize("word ".repeat(7000)).ok).toBe(false);
  });
});

describe("measureReference", () => {
  test("measures bullet cadence, punctuation, numerals, and house-rule conflicts", () => {
    const { text } = validateReferenceSize(SAMPLE_RESUME) as { ok: true; text: string; words: number };
    const { measured, ignored } = measureReference(text);
    expect(measured.endPeriod).toBe(true);
    expect(measured.percent).toBe("%");
    expect(measured.wordsTypical).toBeGreaterThanOrEqual(12);
    expect(measured.wordsMax).toBeGreaterThanOrEqual(measured.wordsTypical);
    expect(measured.firstPerson).toBe(false);
    expect(ignored.map((i) => i.rule)).toEqual(["facts", "layout", "length", "emDash"]);
  });

  test("flags buzzwords and first-person pronouns under ignored rules", () => {
    const noisy = `${SAMPLE_RESUME}\n• I spearheaded a robust, seamless redesign — my biggest project.`;
    const { ignored } = measureReference(normalizeReferenceText(noisy));
    const rules = ignored.map((i) => i.rule);
    expect(rules).toContain("firstPerson");
    expect(rules).toContain("emDash");
    expect(rules).toContain("buzzwords");
    expect(describeIgnored(ignored).find((x) => x.rule === "buzzwords")?.detail).toContain("spearheaded");
  });
});

describe("validateExtractedBrief & anti-contamination", () => {
  const norm = normalizeReferenceText(SAMPLE_RESUME);
  const { measured, ignored } = measureReference(norm);
  const salt = "ws-test-salt";
  const packed = buildShingles(norm, salt);
  const shingles = parseShingles(packed);

  test("accepts valid closed-schema brief with clean invented examples", () => {
    const res = validateExtractedBrief(GOOD_REPLY, measured, ignored, shingles, salt);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(describeTraits(res.brief)).toHaveLength(9);
    const block = renderStyleBlock(res.brief);
    expect(block?.guidance).toContain("Open bullets with the outcome");
    expect(block?.examples).toContain("30% to 8%");
    expect(block?.overridesOpening).toBe(true);
  });

  test("rejects non-resume documents plainly", () => {
    const res = validateExtractedBrief({ ...GOOD_REPLY, kind: "other" }, measured, ignored, shingles, salt);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.kindOther).toBe(true);
  });

  test("rejects leaked numbers, leaked company/proper nouns, buzzwords, em dashes, and 4-gram reference overlap", () => {
    const leakedNumber = {
      ...GOOD_REPLY,
      examples: [
        { source: "forecast", line: "Cut sales forecast error 42% by rebuilding the quarterly Excel model for a 12-person sales team." },
        ...GOOD_REPLY.examples.slice(1),
      ],
    };
    expect(validateExtractedBrief(leakedNumber, measured, ignored, shingles, salt).ok).toBe(false);

    const leakedCompany = {
      ...GOOD_REPLY,
      examples: [
        { source: "forecast", line: "Cut sales forecast error from 30% to 8% at Northwind by rebuilding the quarterly model." },
        ...GOOD_REPLY.examples.slice(1),
      ],
    };
    expect(validateExtractedBrief(leakedCompany, measured, ignored, shingles, salt).ok).toBe(false);

    const leakedBuzzword = {
      ...GOOD_REPLY,
      examples: [
        { source: "forecast", line: "Spearheaded quarterly Excel forecast rebuild for 12-person sales team, cutting error from 30% to 8%." },
        ...GOOD_REPLY.examples.slice(1),
      ],
    };
    expect(validateExtractedBrief(leakedBuzzword, measured, ignored, shingles, salt).ok).toBe(false);

    const leakedEmDash = {
      ...GOOD_REPLY,
      examples: [
        { source: "forecast", line: "Rebuilt quarterly Excel model for 12-person sales team — cut forecast error from 30% to 8%." },
        ...GOOD_REPLY.examples.slice(1),
      ],
    };
    expect(validateExtractedBrief(leakedEmDash, measured, ignored, shingles, salt).ok).toBe(false);

    const leaked4Gram = {
      ...GOOD_REPLY,
      examples: [
        { source: "forecast", line: "Cut sales forecast error from 30% to 8% by replacing overnight batch syncs for Finance." },
        ...GOOD_REPLY.examples.slice(1),
      ],
    };
    const r = validateExtractedBrief(leaked4Gram, measured, ignored, shingles, salt);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.some((p) => p.includes("4-gram"))).toBe(true);
  });

  test("toggling traits off changes prompt mark and turning all off yields null", () => {
    const res = validateExtractedBrief(GOOD_REPLY, measured, ignored, shingles, salt);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const allOn = renderStyleBlock(res.brief, []);
    const noOpening = renderStyleBlock(res.brief, ["opening", "metricPlace"]);
    expect(allOn?.mark).not.toBe(noOpening?.mark);
    expect(noOpening?.overridesOpening).toBe(false);
    const allOff = renderStyleBlock(res.brief, describeTraits(res.brief).map((t) => t.key));
    expect(allOff).toBeNull();
  });

  test("post-write 6-gram audit detects copied reference phrases while ignoring phrases present in user stories", () => {
    const generatedWithCopy = "Cut warehouse dispatch latency 42% by replacing overnight batch syncs with streaming Kafka workers.";
    const overlaps = findReferenceOverlaps(generatedWithCopy, packed, salt, "I worked on Kafka streaming tools.");
    expect(overlaps.length).toBeGreaterThan(0);

    // If the user's own story contains those exact words, they are NOT flagged as leaked from the reference.
    const sameInStory = findReferenceOverlaps(generatedWithCopy, packed, salt, generatedWithCopy);
    expect(sameInStory).toEqual([]);
  });

  test("content hash is stable across whitespace/bullet-glyph differences", () => {
    const a = hashNormalizedText("• Built API\r\n• Shipped tool");
    const b = hashNormalizedText("- Built API\n- Shipped tool\n\n");
    expect(a).toBe(b);
    expect(hasReference4Gram(INVENTED_SOURCES.forecast.story, shingles, salt)).toBe(false);
  });
});
