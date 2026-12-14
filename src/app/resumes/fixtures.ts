import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  type LayoutRole,
  type ResumeDoc,
  type ResumeLayout,
  type ResumeLength,
  inOrder,
  orderFor,
  bulletKey,
  wordsFor,
  scopedWords,
  present,
} from "../../../convex/resumeDoc";
import type { Voice } from "../../../convex/writingGuides";
import { answer, type Answers } from "../storyConvex";
import { tasteFixtures } from "../goals/taste/fixtures";
import type { Overview, ResumeData } from "./words";

// Fixture data for the Resumes stories: the base resume (a pinned line, a hidden one, the Three Rivers Pantry Network
// folded into Brightwater Provisions), Supply Chain Product changed since it was written, Solutions Consulting with a
// new version waiting (keeping a pin, a hidden line and the order of Brightwater's lines from the version before), four
// direction resumes not written yet (one waiting for its positioning) and three tailored resumes. `checked`: two base
// resume lines and the summary in their own words, one line checked Supported, one found going beyond its facts, the
// summary not checked yet. `extra`: that many more lines on the base resume (at Ironbridge Logistics and Kettle &
// Crane), with `length` its length. Mutations change the fixtures as the real ones change the data.

type History = FunctionReturnType<typeof api.resume.history>;
type VersionOne = FunctionReturnType<typeof api.resume.version>;
type Note = FunctionReturnType<typeof api.notes.list>[number];

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 8, 29, 16);
const at = (days: number, hours = 0) => NOW - days * DAY - hours * 3_600_000;
const rid = (s: string) => s as Id<"resumes">;
const dir = {
  product: "dir-product" as Id<"items">,
  solutions: "dir-solutions" as Id<"items">,
  planning: "dir-planning" as Id<"items">,
  logistics: "dir-logistics" as Id<"items">,
  consulting: "dir-consulting" as Id<"items">,
  plant: "dir-plant" as Id<"items">,
};

// Their stories by id, as the server names them for Built on, and the passages the lines quote.
export const STORY_NAMES: Record<string, { title: string; kind: string }> = {
  "n-bw": { title: "Brightwater Provisions", kind: "career" },
  "n-ironbridge": { title: "Ironbridge Logistics", kind: "career" },
  "n-pantry": { title: "Three Rivers Pantry Network", kind: "career" },
  "n-kc": { title: "Kettle & Crane Brewing", kind: "career" },
  "n-side": { title: "Things I build on the side", kind: "note" },
};
const quoted = (narrativeId: string, version: number, ...quotes: string[]) => [{ narrativeId: narrativeId as Id<"narratives">, version, quotes }];

const FACTS: Record<string, string> = {
  f1: "Lead supply planning for 640 SKUs made at two plants and two co-packers, about $210 million a year in cost of goods.",
  f2: "Took finished-goods inventory from 41 to 29 days of supply without lowering service, freeing about $9 million in working capital.",
  f3: "Contained a supplier’s allergen recall in 36 hours by tracing every affected lot through both plants and the co-packers and rebuilding the production schedule around it.",
  f4: "Named Brightwater’s Operator of the Year for 2025 after moving production out of a closing plant without missing a retail order.",
  f5: "Rebuilt the monthly sales and operations planning meeting so finance, sales and both plants commit to a single demand number.",
  f6: "Ran quarterly scorecard reviews with the network’s 30 largest carriers and used on-time and claims data to reset rates each spring.",
  f7: "Led the move to a new transportation management system for about 180 dispatchers and planners at four terminals.",
  f8: "Designed weekend delivery routes for 14 partner pantries, driven by about 60 volunteers.",
  f9: "Planned capacity for a second brewhouse that took annual output from 38,000 to 70,000 barrels.",
  f10: "Built Palletwise end to end: a SvelteKit app that packs mixed pallets into a 53-foot trailer and draws the load plan in 3D with Three.js.",
  f11: "Built Brewlog, a fermentation monitor that reads gravity and temperature from Raspberry Pi sensors every five minutes.",
  f12: "Wrote the co-packer onboarding guide: forecast sharing, minimum runs, quality holds and how schedule changes get approved.",
  f13: "Replaced a 40-tab spreadsheet forecast with a Python model the demand team reruns every Monday, raising forecast accuracy from 61% to 74%.",
};

// More approved facts at Ironbridge Logistics and Kettle & Crane, each on the base resume with `extra`.
const EXTRA = [
  {
    id: "f14",
    roleKey: "ib",
    text: "Cut empty miles across the network from 18% to 12% by pairing backhauls between the four terminals.",
  },
  {
    id: "f15",
    roleKey: "ib",
    text: "Opened a cross-dock in Columbus that took two days off deliveries into Ohio and western Pennsylvania.",
  },
  {
    id: "f16",
    roleKey: "ib",
    text: "Built the weekly on-time report the terminals still run, from the transportation system’s own data.",
  },
  {
    id: "f17",
    roleKey: "ib",
    text: "Hired and trained 12 load planners during the system move.",
  },
  {
    id: "f18",
    roleKey: "ib",
    text: "Renegotiated fuel surcharges with the 10 largest carriers, saving about $400,000 a year.",
  },
  {
    id: "f19",
    roleKey: "kcPlan",
    text: "Moved materials planning from spreadsheets to the ERP’s MRP for 300 ingredients and packaging items.",
  },
  {
    id: "f20",
    roleKey: "kcPlan",
    text: "Cut hop and malt stockouts from about one a month to none in the second year.",
  },
  {
    id: "f21",
    roleKey: "kcPlan",
    text: "Planned the seasonal release calendar with sales and the taproom.",
  },
];

// The passage of their stories each line's subject comes from (keyed as the record's ids, which `places` and the
// line jobs still use), and a line's citation of them: stories are the record, so a line quotes, citing no facts.
const QUOTES: Record<string, [string, number, string]> = {
  f1: ["n-bw", 3, "I run supply planning for 640 SKUs across our two plants and two co-packers"],
  f2: ["n-bw", 3, "we went from 41 days of supply to 29 and service never dipped"],
  f3: ["n-bw", 3, "When the allergen recall hit, we traced every lot through both plants and the co-packers in 36 hours"],
  f4: ["n-bw", 3, "they named me Operator of the Year for getting us out of the old plant without missing a retail order"],
  f5: ["n-bw", 3, "I rebuilt the monthly S&OP meeting so finance, sales and both plants sign up to one demand number"],
  f6: ["n-ironbridge", 2, "every quarter I sat down with our 30 biggest carriers and went through on-time and claims"],
  f7: ["n-ironbridge", 2, "I led the move to the new TMS for about 180 dispatchers and planners at four terminals"],
  f8: ["n-pantry", 1, "I worked out the weekend routes for 14 partner pantries and about 60 volunteer drivers"],
  f9: ["n-kc", 2, "I planned the capacity for the second brewhouse, which took us from 38,000 to 70,000 barrels a year"],
  f10: ["n-side", 1, "Palletwise packs mixed pallets into a 53-foot trailer and draws the load in 3D"],
  f11: ["n-side", 1, "Brewlog reads gravity and temperature off Raspberry Pi sensors every five minutes"],
  f12: ["n-bw", 3, "I wrote the onboarding guide for our co-packers: forecasts, minimum runs, quality holds, schedule changes"],
  f13: ["n-bw", 3, "I threw out the 40-tab forecast spreadsheet for a Python model we rerun every Monday, and accuracy went from 61% to 74%"],
  f14: ["n-ironbridge", 2, "pairing backhauls between the four terminals took empty miles from 18% to 12%"],
  f15: ["n-ironbridge", 2, "the Columbus cross-dock took two days off deliveries into Ohio and western Pennsylvania"],
  f16: ["n-ironbridge", 2, "I built the weekly on-time report the terminals still run"],
  f17: ["n-ironbridge", 2, "we hired and trained 12 load planners during the system move"],
  f18: ["n-ironbridge", 2, "I renegotiated fuel surcharges with our 10 largest carriers, about $400,000 a year"],
  f19: ["n-kc", 2, "I moved materials planning off spreadsheets and onto the ERP’s MRP, about 300 ingredients and packaging items"],
  f20: ["n-kc", 2, "by the second year we went from about one hop or malt stockout a month to none"],
  f21: ["n-kc", 2, "I planned the seasonal release calendar with sales and the taproom"],
  "f-old": ["n-bw", 2, "we never missed a retail delivery window"],
};
const cites = (...ids: string[]) => ({ factIds: [] as string[], sources: ids.flatMap((id) => (QUOTES[id] ? quoted(...QUOTES[id]) : [])) });

// Where each fact goes on a resume.
const PLACES: Record<string, { roleKey?: string; projectKey?: string }> = {
  ...Object.fromEntries(
    ["f1", "f2", "f3", "f4", "f5", "f12", "f13"].map((f) => [
      f,
      { roleKey: "bw" },
    ]),
  ),
  f6: { roleKey: "ib" },
  f7: { roleKey: "ib" },
  f8: { roleKey: "pantry" },
  f9: { roleKey: "kcPlan" },
  f10: { projectKey: "palletwise" },
  f11: { projectKey: "brewlog" },
};

const baseDoc = (): ResumeDoc => ({
  summary:
    "Supply planning leader with fifteen years in food manufacturing, freight and brewing. Plans 640 SKUs across two plants and two co-packers, about $210 million a year in cost of goods, and freed about $9 million in working capital by taking inventory from 41 to 29 days of supply.",
  experience: [
    {
      employer: "Brightwater Provisions",
      title: "Senior Supply Planning Manager",
      location: "Pittsburgh, Pennsylvania",
      start: "2023-04",
      roleKey: "bw",
      bullets: [
        {
          text: "Lead supply planning for 640 SKUs made at two plants and two co-packers, about $210 million a year in cost of goods, from the weekly production schedule to the annual capacity plan.",
          factIds: [],
          sources: quoted("n-bw", 3, "I run supply planning for 640 SKUs across our two plants and two co-packers", "about $210 million a year in cost of goods"),
        },
        {
          text: "Took finished-goods inventory from 41 to 29 days of supply without lowering service, freeing about $9 million in working capital for the business.",
          factIds: [],
          sources: quoted("n-bw", 3, "we went from 41 days of supply to 29 and service never dipped", "That freed up about $9 million"),
        },
        {
          text: "Contained a supplier’s allergen recall in 36 hours by tracing every affected lot through both plants and the co-packers.",
          ...cites("f3"),
        },
        {
          text: "Named Operator of the Year for 2025 after moving production out of a closing plant without missing a retail order.",
          ...cites("f4"),
        },
        {
          text: "Rebuilt the monthly sales and operations planning meeting so finance, sales and both plants commit to one demand number.",
          ...cites("f5"),
        },
      ],
    },
    {
      employer: "Three Rivers Pantry Network",
      title: "Volunteer Logistics Lead",
      start: "2021-09",
      end: "2023-03",
      roleKey: "pantry",
      bullets: [
        {
          text: "Designed the weekend delivery routes for 14 partner pantries and scheduled the roughly 60 volunteer drivers who run them.",
          ...cites("f8"),
        },
      ],
    },
    {
      employer: "Ironbridge Logistics",
      title: "Network Operations Manager",
      start: "2020-02",
      end: "2023-04",
      roleKey: "ib",
      bullets: [
        {
          text: "Ran quarterly scorecard reviews with the network’s 30 largest carriers and reset rates each spring from on-time and claims data.",
          ...cites("f6"),
        },
        {
          text: "Led about 180 dispatchers and planners at four terminals onto a new transportation management system.",
          ...cites("f7"),
        },
      ],
    },
    {
      employer: "Kettle & Crane Brewing",
      title: "Production Planning Lead",
      location: "Milwaukee, Wisconsin",
      start: "2017-03",
      end: "2020-01",
      roleKey: "kcPlan",
      bullets: [
        {
          text: "Planned capacity for a second brewhouse that took annual output from 38,000 to 70,000 barrels.",
          ...cites("f9"),
        },
      ],
    },
    {
      employer: "Kettle & Crane Brewing",
      title: "Packaging Line Supervisor",
      location: "Milwaukee, Wisconsin",
      start: "2015-06",
      end: "2017-03",
      roleKey: "kcLine",
      bullets: [],
    },
    {
      employer: "",
      title: "Career break",
      start: "2015-01",
      end: "2015-06",
      roleKey: "break",
      break: true,
      reason: "Walked the Ice Age Trail",
      bullets: [],
    },
  ],
  projects: [
    {
      projectKey: "palletwise",
      name: "Palletwise",
      url: "https://github.com/wrencastellano/palletwise",
      start: "2025-02",
      end: "2026-01",
      roleKey: "bw",
      bullets: [
        {
          text: "Built a SvelteKit load planner that packs mixed pallets into a 53-foot trailer and draws the plan in 3D with Three.js.",
          ...cites("f10"),
        },
      ],
    },
  ],
  skills: [
    {
      group: "Supply planning",
      items: [
        "Demand forecasting",
        "Sales and operations planning",
        "Inventory optimization",
        "Capacity planning",
      ],
      keys: ["s1", "s2", "s3", "s4"],
    },
    {
      group: "Tools",
      items: ["NetSuite", "SAP IBP", "Power BI", "Python"],
      keys: ["s5", "s6", "s7", "s8"],
    },
  ],
});

const directionDoc = (): ResumeDoc => {
  const d = baseDoc();
  return {
    ...d,
    summary:
      "Planner who writes the tools the plan runs on and wants to build them for other planners. Replaced a spreadsheet forecast with a Python model that lifted accuracy from 61% to 74%, and built the load planner both Brightwater plants ship with.",
    experience: d.experience.map((e) =>
      e.roleKey === "bw"
        ? {
            ...e,
            bullets: [
              {
                text: "Replaced a 40-tab spreadsheet forecast with a Python model the demand team reruns every Monday, lifting forecast accuracy from 61% to 74%.",
                ...cites("f13"),
              },
            ],
          }
        : e.roleKey === "kcPlan"
          ? {
              ...e,
              bullets: [
                {
                  text: "Grew the brewery’s output by more than 80% without adding a shift.",
                  factIds: [],
                  unsourced: true,
                },
              ],
            }
          : e,
    ),
    projects: [],
  };
};

// Brightwater's lines on Solutions Consulting's new version: the forecast line pinned and the meeting line hidden on
// the version before, and their order (the inventory result first), all kept.
const WAITING_BW = {
  pace: {
    text: "Took finished-goods inventory from 41 to 29 days of supply, freeing about $9 million in working capital.",
    ...cites("f2"),
  },
  forecast: {
    text: "Replaced a 40-tab spreadsheet forecast with a Python model the demand team reruns every Monday, lifting accuracy from 61% to 74%.",
    ...cites("f13"),
  },
  meeting: {
    text: "Rebuilt the monthly sales and operations planning meeting around one demand number.",
    ...cites("f5"),
  },
};

const SETTINGS: ResumeData["settings"] = {
  roles: [
    { roleKey: "pantry", fold: { into: "previous", bullets: "move" } },
    {
      roleKey: "bw",
      title: "translated",
      translated: "Supply Chain Planning and S&OP Leadership",
    },
    {
      roleKey: "ib",
      title: "translated",
      translated: "Transportation Operations Manager",
    },
  ],
  projects: [],
  education: [],
  skills: [],
};

const TITLES: ResumeData["titles"] = {
  suggested: {
    bw: { text: "Supply Chain Planning and S&OP Leadership", from: "record" },
    ib: { text: "Transportation Operations Manager", from: "record" },
    kcPlan: { text: "Materials Planning Manager", from: "record" },
  },
  direction: {},
};

// `placement`: the base resume leaves the volunteer role's lines out where the record keeps them, and is marked changed
// for it.
// `voiceChanged`: the record's voice set to Plain since the base and direction resumes were written in Confident.
export function resumesFixtures({
  additions = false,
  empty = false,
  noContact = false,
  checked = false,
  extra = 0,
  length = "full",
  writing = [],
  placement = false,
  voiceChanged = false,
  historicalWording = false,
  styleRef,
}: { additions?: boolean; empty?: boolean; noContact?: boolean; checked?: boolean; extra?: number; length?: ResumeLength; writing?: string[]; placement?: boolean; voiceChanged?: boolean; historicalWording?: boolean; styleRef?: "active" | "updated" } = {}): Answers {
  let contact: { name: string; email: string | undefined; phone: string | undefined; location: string | undefined; links: string[] } | null = noContact ? null : { name: "Wren Castellano", email: "wren@example.com", phone: "(412) 555-0137", location: "Pittsburgh, Pennsylvania", links: [] };
  const bw = baseDoc().experience[0].bullets;
  const layouts: Record<string, ResumeLayout> = {
    "v-base-3": {
      roles: placement ? [{ roleKey: "pantry", fold: { into: "previous", bullets: "drop" } }] : [],
      bullets: [
        { text: bw[1].text, state: "pinned" },
        { text: bw[4].text, state: "hidden" },
      ],
      ...(checked
        ? {
            words: [
              {
                text: bw[0].text,
                to: "Run supply planning for 640 SKUs across two plants and two co-packers, about $210 million a year in cost of goods.",
                check: { supported: true, beyond: [], at: at(0, 2) },
              },
              {
                text: bw[2].text,
                to: "Designed Brightwater’s recall program and used it to contain a supplier’s allergen recall in 36 hours across every plant in the region.",
                check: {
                  supported: false,
                  beyond: [
                    "Designed Brightwater’s recall program",
                    "across every plant in the region",
                  ],
                  at: at(0, 1),
                },
              },
            ],
            summary:
              "Supply planning leader who runs a $210 million product line and handed $9 million of working capital back to the business.",
          }
        : {}),
    },
    "v-product-1": {
      roles: [
        {
          roleKey: "bw",
          title: "translated",
          translated: "Supply Planning Product Lead",
          source: "direction",
        },
      ],
    },
    "v-solutions-2": {
      roles: [],
      bullets: [
        {
          text: WAITING_BW.forecast.text,
          state: "pinned",
          ...cites("f13"),
          kept: true,
        },
        {
          text: WAITING_BW.meeting.text,
          state: "hidden",
          ...cites("f5"),
          kept: true,
        },
      ],
      order: [
        {
          roleKey: "bw",
          lines: [WAITING_BW.pace, WAITING_BW.forecast, WAITING_BW.meeting],
          kept: true,
        },
      ],
    },
  };
  let checking: { lines: string[]; summary: boolean } = {
    lines: [],
    summary: false,
  };
  const more = EXTRA.slice(0, extra);
  const facts = {
    ...FACTS,
    ...Object.fromEntries(more.map((f) => [f.id, f.text])),
  };
  const places = {
    ...PLACES,
    ...Object.fromEntries(more.map((f) => [f.id, { roleKey: f.roleKey }])),
  };
  const base = baseDoc();
  let lineJobs = writing;
  const docs: Record<string, ResumeDoc> = {
    "v-base-3": {
      ...base,
      experience: base.experience.map((e) => ({
        ...e,
        bullets: [
          ...e.bullets,
          ...more
            .filter((f) => f.roleKey === e.roleKey)
            .map((f) => ({ text: f.text, ...cites(f.id) })),
        ],
      })),
    },
    "v-base-2": {
      ...baseDoc(),
      experience: baseDoc().experience.map((e) =>
        e.roleKey === "bw"
          ? {
              ...e,
              bullets: [
                ...e.bullets.slice(0, 1),
                {
                  text: "Never missed a retail delivery window since joining Brightwater.",
                  ...cites("f-old"),
                },
                e.bullets[3],
              ],
            }
          : e,
      ),
    },
    "v-product-1": directionDoc(),
    "v-solutions-1": directionDoc(),
    "v-solutions-2": {
      ...directionDoc(),
      experience: directionDoc().experience.map((e) =>
        e.roleKey === "bw"
          ? {
              ...e,
              bullets: [
                WAITING_BW.pace,
                WAITING_BW.forecast,
                WAITING_BW.meeting,
              ],
            }
          : e,
      ),
      projects: [
        {
          projectKey: "brewlog",
          name: "Brewlog",
          url: "https://github.com/wrencastellano/brewlog",
          start: "2026-03",
          end: "2026-07",
          bullets: [
            {
              text: "Built a fermentation monitor that reads gravity and temperature from Raspberry Pi sensors every five minutes and flags a stalled batch.",
              ...cites("f11"),
            },
          ],
        },
      ],
    },
    "t-meridian": directionDoc(),
    "t-loadstar-2": directionDoc(),
    "t-loadstar-1": directionDoc(),
  };
  const counts = { roles: 7, facts: 0, insights: 10 };
  let state = {
    product: {
      state: "changed" as const,
      summary:
        "Your Brightwater Provisions story changed, 1 new project (Brewlog), your Ironbridge Logistics story reworded",
      additions: additions
        ? [
            {
              text: "Wrote the co-packer onboarding guide covering forecast sharing, minimum runs, quality holds and schedule-change approvals.",
              ...cites("f12"),
              roleKey: "bw",
              state: null as "added" | "skipped" | null,
              reason: null as string | null,
            },
            {
              text: "Traced every lot of a supplier’s recalled ingredient through both plants and the co-packers in a day and a half.",
              ...cites("f3"),
              roleKey: "bw",
              state: "skipped" as "added" | "skipped" | null,
              reason: "Already covered" as string | null,
            },
            {
              text: "Built a load planner that packs mixed pallets into a trailer and draws the plan in 3D for the shipping docks.",
              ...cites("f10"),
              roleKey: "bw",
              state: null as "added" | "skipped" | null,
              reason: null as string | null,
            },
          ]
        : null,
    },
    solutions: { waiting: true },
    notes: [
      {
        id: "n1",
        text: "Lead with the $9M working-capital result when sending this for product roles.",
        at: at(3),
        editedAt: null,
      },
    ] as Note[],
  };
  let voice: { own: Record<string, Voice>; record: Voice } = { own: {}, record: voiceChanged ? "plain" : "confident" };
  let example: ResumeData["voiceExample"]["example"] = {
    factId: "f2" as Id<"items">,
    fact: FACTS.f2,
    plain: "Took finished-goods inventory from 41 to 29 days of supply without lowering service, which freed about $9 million in working capital.",
    confident: "Freed about $9 million in working capital by taking finished-goods inventory from 41 to 29 days of supply, with service held steady.",
    at: at(0, 3),
  };
  const voiceRow: Partial<Overview["base"]> = voiceChanged ? { summary: "Voice changed to Plain", voiceOnly: true } : {};
  const row = (key: string, name: string, directionId: Id<"items"> | null, s: Overview["base"]["state"], atMs: number | null, extra: Partial<Overview["base"]> = {}): Overview["base"] => ({ key, directionId, name, at: atMs, state: s, summary: null, voiceOnly: false, versionId: null, writing: false, blocked: null, ...extra });
  const overview = (): Overview => {
    if (empty) return { base: row("base", "Base resume", null, "notWritten", null), directions: [], tailored: [], writing: false, toUpdate: 0 };
    const base = placement
      ? row("base", "Base resume", null, "changed", at(1), { summary: `Volunteer Logistics Lead now folds into ${baseDoc().experience[0].title} with its lines left out` })
      : row("base", "Base resume", null, voiceChanged ? "changed" : "upToDate", at(1), voiceRow);
    const directions = [
      row(dir.product, "Supply Chain Product", dir.product, state.product.additions ? "changed" : state.product.state, at(5), { summary: state.product.summary }),
      row(dir.solutions, "Solutions Consulting", dir.solutions, state.solutions.waiting ? "review" : voiceChanged ? "changed" : "upToDate", at(1), state.solutions.waiting ? { versionId: rid("v-solutions-2"), summary: "1 new project (Brewlog), a line left out at Brightwater Provisions" } : voiceRow),
      row(dir.planning, "Supply Planning", dir.planning, "notWritten", null),
      row(
        dir.logistics,
        "Logistics Operations",
        dir.logistics,
        "notWritten",
        null,
      ),
      row(
        dir.consulting,
        "Independent Consulting",
        dir.consulting,
        "notWritten",
        null,
      ),
      row(dir.plant, "Plant Operations", dir.plant, "notWritten", null, {
        blocked: "Approve this direction's positioning first.",
      }),
    ];
    return {
      base,
      directions,
      tailored: [
        {
          id: rid("t-meridian"),
          title: "Product Manager, Cold Chain Planning",
          company: "Meridian Coldchain",
          directionId: dir.product,
          direction: "Supply Chain Product",
          at: at(2),
        },
        {
          id: rid("t-loadstar-2"),
          title: "Senior Product Manager",
          company: "Loadstar Systems",
          directionId: dir.product,
          direction: "Supply Chain Product",
          at: at(5, 2),
        },
        {
          id: rid("t-loadstar-1"),
          title: "Senior Product Manager",
          company: "Loadstar Systems",
          directionId: dir.product,
          direction: "Supply Chain Product",
          at: at(5, 3),
        },
      ],
      writing: false,
      toUpdate: [base, ...directions].filter(
        (r) =>
          r.state === "changed" ||
          r.state === "review" ||
          r.state === "unknown",
      ).length,
    };
  };
  const editorialNotes: Record<string, string> = {
    "v-base-3": "I led with the Palletwise launch because it shows how you turn a planning problem into a tool people use.",
    "v-solutions-2": "I opened with the rollouts rather than the size of the plants to show how you bring teams onto new software.",
  };
  const version = (
    id: string,
    atMs: number,
    current: boolean,
    extra: Partial<ResumeData["versions"][number]> = {},
  ): ResumeData["versions"][number] => ({
    id: rid(id),
    doc: docs[id] ?? null,
    editorialNote: editorialNotes[id],
    layout: layouts[id] ?? { roles: [] },
    text: docs[id] ? "" : "Plain text resume",
    counts: docs[id] ? counts : null,
    model: "anthropic/claude",
    at: atMs,
    note: null,
    voice: docs[id] ? "confident" : null,
    restoredFrom: null,
    additions: null,
    ...extra,
    ...(current ? {} : { additions: null }),
  });
  const REQS = [
    {
      requirement:
        "Turn planners’ daily problems into product requirements and a roadmap",
      strength: "strong" as const,
      ...cites("f1", "f13", "f10", "f6"),
    },
    {
      requirement:
        "Explain inventory and service trade-offs to engineers and customers with real operating data",
      strength: "strong" as const,
      ...cites("f2"),
    },
    {
      requirement:
        "8+ years of product management for supply chain or logistics software",
      strength: "partial" as const,
      ...cites("f9"),
      note: "About 15 years running supply chain operations; the software you built was for your own teams.",
    },
    {
      requirement: "Experience selling to pharmaceutical shippers",
      strength: "thin" as const,
      factIds: [],
      note: "Nothing in your record speaks to this yet.",
    },
  ];
  const tailoring = new Set<string>();
  const tailored = (): ResumeData["tailored"] => ([
    { id: rid("t-meridian"), doc: docs["t-meridian"], editorialNote: "I paired the forecasting results with the tools you built so the product work is easy to spot.", layout: null, postingTitles: { bw: "Supply Planning Lead" }, posting: "Product Manager, Cold Chain Planning at Meridian Coldchain\n\n…", role: { id: "post-meridian" as Id<"postings">, title: "Product Manager, Cold Chain Planning", company: "Meridian Coldchain", url: "https://jobs.example.com/meridian-coldchain/4417" }, requirements: REQS, at: at(2), note: "Use the posting’s words for forecasting" },
    { id: rid("t-loadstar-2"), doc: docs["t-loadstar-2"], layout: null, postingTitles: {}, posting: "Senior Product Manager at Loadstar Systems\n\nLoadstar Systems is looking for a Senior Product Manager to own load planning in its transportation management software.", role: null, requirements: REQS.slice(0, 3), at: at(5, 2), note: null },
    { id: rid("t-loadstar-1"), doc: docs["t-loadstar-1"], layout: null, postingTitles: {}, posting: "Senior Product Manager at Loadstar Systems\n\n…", role: null, requirements: REQS.slice(0, 2), at: at(5, 3), note: null },
  ] as Omit<ResumeData["tailored"][number], "tailoring" | "lastTry">[]).map((t) => ({ ...t, tailoring: tailoring.has(t.role?.id ?? t.posting), lastTry: null }));
  const list = (directionId?: Id<"items">): ResumeData => {
    const key = directionId ?? "base";
    const common = {
      stories: STORY_NAMES,
      facts,
      places,
      projects: [],
      education: [],
      // The record's skills: the eight written, and more to add (Choose skills), with what each was gathered from.
      skills: [
        ["s1", "Demand forecasting", "Supply planning", ["f1"]],
        ["s2", "Sales and operations planning", "Supply planning", ["f1"]],
        ["s3", "Inventory optimization", "Supply planning", ["f2"]],
        ["s4", "Capacity planning", "Supply planning", []],
        ["s5", "NetSuite", "Tools", []],
        ["s6", "SAP IBP", "Tools", []],
        ["s7", "Power BI", "Tools", []],
        ["s8", "Python", "Tools", []],
        ["s9", "Recall management", "Supply planning", ["f3"]],
        ["s10", "SQL", "Tools", []],
      ].map(([id, name, group, f]) => ({ id: id as string, name: name as string, group: group as string, from: { facts: [], roles: (f as string[]).length ? ["bw"] : [], projects: [] } })) as ResumeData["skills"],
      writingLines: lineJobs.map((factId) => ({ resumeId: rid("v-base-3"), factId })),
      last: null,
      tailor: null,
      tailoring: 0,
      lines: null,
      settings: SETTINGS,
      length: { own: null, record: length },
      voice: { own: voice.own[key] ?? null, record: voice.record },
      voiceExample: { example, last: null },
      tailored: [],
    };
    if (empty || (directionId && ![dir.product, dir.solutions].includes(directionId))) return { ...common, titles: TITLES, versions: [], tailored: [] };
    if (!directionId)
      return { ...common, titles: TITLES, versions: [version("v-base-3", at(1), true, { note: "Lead with the Palletwise launch" }), version("v-base-2", at(4, 5), false, { note: "Less about the brewery" }), version("v-base-1", at(5, 8), false)] };
    if (directionId === dir.product)
      return {
        ...common,
        titles: {
          ...TITLES,
          direction: { bw: "Supply Planning Product Lead" },
        },
        versions: [
          version("v-product-1", at(5), true, {
            additions: state.product.additions
              ? { at: NOW, lines: state.product.additions }
              : null,
          }),
        ],
        tailored: tailored(),
      };
    return {
      ...common,
      titles: TITLES,
      versions: [version("v-solutions-1", at(5), true)],
      tailored: [],
    };
  };
  const HISTORY: History = {
    versions: [
      { id: rid("v-base-3"), at: at(1), current: true, plain: false, facts: null, stories: 5, kept: { pins: 1, hidden: 1, order: true }, restoredFrom: null, note: "Lead with the Palletwise launch", changes: [
        { kind: "added", text: "Palletwise", where: null, ...cites("f10"), note: null },
        { kind: "changed", text: "Brightwater Provisions title to Supply Chain Planning and S&OP Leadership", where: "Brightwater Provisions", factIds: [], note: null },
        { kind: "dropped", text: "Never missed a retail delivery window since joining Brightwater.", where: "Brightwater Provisions", ...cites("f-old"), note: "story rejected" },
      ] },
      { id: rid("v-base-2"), at: at(4, 5), current: false, plain: false, facts: null, stories: 4, kept: null, restoredFrom: null, note: "Less about the brewery", changes: [] },
      { id: rid("v-base-1"), at: at(5, 8), current: false, plain: true, facts: null, stories: null, kept: null, restoredFrom: null, note: null, changes: [] },
    ],
  };
  const one = (id: Id<"resumes">): VersionOne => ({
    id,
    at: id === "v-base-2" ? at(4, 5) : id === "v-solutions-2" ? at(1) : at(5),
    directionId: id.startsWith("v-solutions")
      ? dir.solutions
      : id.startsWith("v-product")
        ? dir.product
        : null,
    current: id === "v-base-3" || id === "v-solutions-1",
    waiting: id === "v-solutions-2",
    editorialNote: editorialNotes[id],
    // As shown, like the real query: its layout over the resume settings.
    doc: docs[id] ? present(docs[id], SETTINGS, layouts[id]) : null,
    written: docs[id] ?? null,
    layout: layouts[id] ?? { roles: [] },
    stories: STORY_NAMES,
    flags:
      id === "v-base-2"
        ? {
            "Never missed a retail delivery window since joining Brightwater.":
              "rejected",
          }
        : {},
    text: "",
  });
  const setLayout = (id: string, f: (l: ResumeLayout) => ResumeLayout) => {
    layouts[id] = f(layouts[id] ?? { roles: [] });
  };
  const wording: Record<string, NonNullable<FunctionReturnType<typeof api.resume.partReview>>> = {};
  const requested: Record<string, { text?: string; roleKey?: string; projectKey?: string }> = {};
  if (historicalWording) {
    requested["v-base-2"] = {};
    wording["v-base-2"] = { history: [], last: { status: "done", error: null }, draft: {
      runId: "job-historical-wording" as Id<"jobs">, before: "fixture", summary: true,
      original: docs["v-base-2"].summary, text: "Supply chain leader who builds practical planning tools for operations teams.",
      marks: [], model: "example/resume", at: NOW, stale: true,
    } };
  }
  return {
    ...tasteFixtures(),
    ...answer(api.resume.partReview, ({ id }) => wording[id] ?? { draft: null, history: [], last: null }),
    ...answer(api.resume.rewritePart, ({ id, note, ...target }) => {
      const doc = docs[id];
      const original = target.text === undefined ? present(doc, layouts[id]).summary : wordsFor(layouts[id]?.words, target.text, target)?.to ?? target.text;
      requested[id] = target;
      const summary = target.text === undefined;
      wording[id] = { history: wording[id]?.history ?? [], last: { status: "done", error: null }, draft: {
        runId: "job-wording" as Id<"jobs">, before: "fixture", original, summary, ...target,
        text: summary ? "Supply planner for 640 SKUs across two plants and two co-packers. Part of the team that reduced days of supply from 41 to 29." : "Run supply planning across 640 SKUs, two plants and two co-packers.",
        sources: (summary ? cites("f1", "f2") : cites("f1")).sources, stale: false, changedClaim: summary,
        marks: [], model: "example/resume", ...(note ? { note } : {}), at: Date.now(),
      } };
      return "job-wording" as Id<"jobs">;
    }),
    ...answer(api.resume.decidePart, ({ id, keep }) => {
      const data = wording[id];
      const draft = data?.draft;
      if (!draft) return;
      const target = requested[id];
      const before = draft.summary ? { summary: layouts[id]?.summary, summarySources: layouts[id]?.summarySources } : { word: wordsFor(layouts[id]?.words, target.text!, target) };
      if (keep) setLayout(id, (layout) => draft.summary ? { ...layout, summary: draft.text, summarySources: draft.sources } : { ...layout, words: [...scopedWords(docs[id], layout.words).filter((w) => bulletKey(w, w.text) !== bulletKey(target, target.text!)), { text: target.text!, to: draft.text, sources: draft.sources, ...(draft.roleKey ? { roleKey: draft.roleKey } : {}), ...(draft.projectKey ? { projectKey: draft.projectKey } : {}) }] });
      const { runId: _runId, before: _revision, ...history } = draft;
      const after = draft.summary ? { summary: layouts[id]?.summary, summarySources: layouts[id]?.summarySources } : { word: wordsFor(layouts[id]?.words, target.text!, target) };
      wording[id] = { ...data, draft: null, history: [...data.history, { ...history, state: keep ? "kept" : "discarded", ...(target.text ? { sourceText: target.text } : {}), before, after, revision: "fixture" }] };
    }),
    ...answer(api.resume.restorePart, ({ id, at }) => {
      const data = wording[id];
      const h = data?.history.find((h) => h.at === at);
      if (!h) return;
      setLayout(id, (layout) => h.summary ? { ...layout, summary: h.before.summary, summarySources: h.before.summarySources } : { ...layout, words: [...scopedWords(docs[id], layout.words).filter((w) => bulletKey(w, w.text) !== bulletKey(h, h.sourceText!)), ...(h.before.word ? [h.before.word] : [])] });
      wording[id] = { ...data, history: data.history.map((row) => row.at === at ? { ...row, state: "restored" } : row) };
    }),
    ...answer(api.resume.overview, overview),
    ...answer(api.resume.list, ({ directionId }) => list(directionId)),
    ...answer(api.resume.history, () => HISTORY),
    ...answer(api.resume.version, ({ id }) => one(id)),
    ...answer(api.resume.compare, ({ to }) => ({
      stories: STORY_NAMES,
      changes:
        to === "v-solutions-2"
          ? [
              {
                kind: "added" as const,
                text: "Brewlog",
                where: null,
                ...cites("f11"),
                note: null,
              },
              {
                kind: "dropped" as const,
                text: "Contained a supplier’s allergen recall in 36 hours by tracing every affected lot through both plants and the co-packers.",
                where: "Brightwater Provisions",
                ...cites("f3"),
                note: null,
              },
            ]
          : HISTORY.versions[0].changes,
    })),
    ...answer(api.profile.get, () => contact),
    ...answer(api.profile.save, (a) => {
      contact = {
        name: a.name,
        email: a.email || undefined,
        phone: a.phone || undefined,
        location: a.location || undefined,
        links: a.links.map((l) => l.trim()).filter(Boolean),
      };
    }),
    ...answer(api.estimates.costs, () => ({ followUp: 0.01, outreach: 0.01, letter: 0.02, ask: 0.01, tailor: 0.04, rankPerRole: 0.0001, scoreRole: 0.01, read: 0.05, readRevision: 0.03, storyUpdate: 0.02, rewrite: 0.01, disagreements: 0.02, duplicates: 0.02, sameWork: 0.02, skills: 0.03, insights: 0.05, repository: 0.02, resume: 0.04, directionResume: 0.04, resumeRevise: 0.04, resumeLines: 0.01, resumeLine: 0.01, resumeSummaryRewrite: 0.01, resumeBulletRewrite: 0.01, voiceExample: 0.01, styleReference: 0.01, tasteSample: null, styleExample: 0.01, goals: 0.03, limitRule: 0.01, directionDetail: 0.02, suggestDirections: 0.03, lineCheck: 0.002, lineUpdate: 0.01, findRelevant: 0.03, findHiringNow: 0.02})),
    ...answer(api.reviseResume.conversation, () => ({ messages: [], waitingId: null, last: null })),
    ...answer(api.lineCheck.checking, () => checking),
    ...answer(api.lineCheck.check, ({ line }) => {
      checking =
        line === undefined
          ? { ...checking, summary: true }
          : { ...checking, lines: [...checking.lines, line] };
      return "job-check" as Id<"jobs">;
    }),
    ...answer(api.notes.list, ({ subject }) =>
      subject.kind === "resume" && subject.id === "v-base-1" ? state.notes : [],
    ),
    ...answer(api.notes.add, ({ text }) => {
      state.notes = [
        ...state.notes,
        {
          id: `n${state.notes.length + 1}` as Id<"notes">,
          text,
          at: NOW,
          editedAt: null,
        },
      ];
    }),
    ...answer(
      api.resume.setBullet,
      ({ id, text, state: s, roleKey, projectKey }) =>
        setLayout(id, (l) => ({
          ...l,
          bullets: [
            ...(l.bullets ?? []).filter(
              (b) =>
                b.text !== text ||
                (b.roleKey ?? b.projectKey ?? roleKey ?? projectKey) !==
                  (roleKey ?? projectKey),
            ),
            ...(s
              ? [
                  {
                    text,
                    state: s,
                    ...(roleKey ? { roleKey } : {}),
                    ...(projectKey ? { projectKey } : {}),
                  },
                ]
              : []),
          ],
        })),
    ),
    // A line moved within its role, as moveLine orders it (hidden lines included); returns where it was.
    ...answer(api.resume.moveLine, ({ id, text, to, roleKey }) => {
      const entry = docs[id].experience.find(
        (e) =>
          (!roleKey || e.roleKey === roleKey) &&
          e.bullets.some((b) => b.text === text),
      );
      if (!entry?.roleKey) return 0;
      const own = layouts[id]?.order ?? [];
      const now = inOrder(
        entry.bullets,
        orderFor(own, { roleKey: entry.roleKey })?.lines,
      );
      const from = now.findIndex((b) => b.text === text);
      const next = [...now];
      next.splice(to, 0, ...next.splice(from, 1));
      setLayout(id, (l) => ({
        ...l,
        order: [
          ...own.filter((o) => o.roleKey !== entry.roleKey),
          {
            roleKey: entry.roleKey,
            lines: next.map((b) => ({ text: b.text, factIds: b.factIds, sources: b.sources })),
          },
        ],
      }));
      return from;
    }),
    // A line put on as written, at the end of its role, marked added.
    ...answer(api.resume.addLine, ({ id, factId }) => {
      const text = facts[factId];
      docs[id] = {
        ...docs[id],
        experience: docs[id].experience.map((e) =>
          e.roleKey === places[factId]?.roleKey
            ? {
                ...e,
                bullets: [
                  ...e.bullets,
                  { text, ...cites(factId), added: true },
                ],
              }
            : e,
        ),
      };
      return text;
    }),
    ...answer(api.resume.removeLine, ({ id, text, roleKey }) => {
      docs[id] = {
        ...docs[id],
        experience: docs[id].experience.map((e) => ({
          ...e,
          bullets: roleKey && e.roleKey !== roleKey ? e.bullets : e.bullets.filter((b) => !(b.added && b.text === text)),
        })),
      };
    }),
    ...answer(api.resume.writeLine, ({ factId }) => {
      lineJobs = [...lineJobs, factId];
      return "job-line" as Id<"jobs">;
    }),
    ...answer(api.resume.setWords, ({ id, text, to, ...at }) =>
      setLayout(id, (l) => ({
        ...l,
        words: [
          ...scopedWords(docs[id], l.words).filter((w) => bulletKey(w, w.text) !== bulletKey(at, text)),
          ...(to && to !== text ? [{ text, to, ...at }] : []),
        ],
      })),
    ),
    ...answer(api.resume.setSummary, ({ id, text }) =>
      setLayout(id, (l) => {
        const rest = { ...l };
        delete rest.summary;
        delete rest.summaryCheck;
        delete rest.summarySources;
        return text ? { ...rest, summary: text } : rest;
      }),
    ),
    ...answer(api.resume.setRole, ({ id, role }) =>
      setLayout(id, (l) => ({
        ...l,
        roles: [
          ...l.roles.filter((r) => r.roleKey !== role.roleKey),
          role as LayoutRole,
        ],
      })),
    ),
    ...answer(api.resume.setProject, ({ id, projectKey, hidden }) =>
      setLayout(id, (l) => ({
        ...l,
        projects: [
          ...(l.projects ?? []).filter((p) => p.projectKey !== projectKey),
          ...(hidden === null ? [] : [{ projectKey, hidden }]),
        ],
      })),
    ),
    ...answer(api.resume.setSkill, ({ id, key, hidden }) =>
      setLayout(id, (l) => ({
        ...l,
        skills: [
          ...(l.skills ?? []).filter((k) => k.key !== key),
          ...(hidden === null ? [] : [{ key, hidden }]),
        ],
      })),
    ),
    ...answer(api.resume.keep, () => {
      state.solutions = { waiting: false };
    }),
    ...answer(api.resume.discard, () => {
      state.solutions = { waiting: false };
    }),
    ...answer(api.resume.reopen, () => {
      state.solutions = { waiting: true };
    }),
    ...answer(api.resume.whatsNew, () => {
      state = {
        ...state,
        product: {
          ...state.product,
          additions: [
            {
              text: "Wrote the co-packer onboarding guide covering forecast sharing, minimum runs, quality holds and schedule-change approvals.",
              ...cites("f12"),
              roleKey: "bw",
              state: null,
              reason: null,
            },
          ],
        },
      };
      return "job-lines" as Id<"jobs">;
    }),
    ...answer(api.resume.setLine, ({ index, state: s, reason }) => {
      state.product.additions = state.product.additions!.map((l, i) =>
        i === index ? { ...l, state: s, reason: reason ?? null } : l,
      );
    }),
    ...answer(api.resume.addAll, () => {
      state.product.additions = state.product.additions!.map((l) =>
        l.state === null ? { ...l, state: "added" } : l,
      );
    }),
    ...answer(api.resume.closeAdditions, () => {
      state.product = { ...state.product, state: "changed", additions: null };
    }),
    ...answer(api.resume.rewrite, () => "job-1" as Id<"jobs">),
    ...answer(api.resume.start, ({ directionId, postingId, posting }) => {
      const target = postingId ?? posting;
      if (directionId === dir.product && target) {
        if (tailoring.has(target)) return null;
        tailoring.add(target);
      }
      return "job-2" as Id<"jobs">;
    }),
    ...answer(api.resume.setRecordVoice, ({ voice: v }) => {
      voice = { ...voice, record: v };
    }),
    ...answer(api.resume.setVoice, ({ directionId, voice: v }) => {
      const key = directionId ?? "base";
      const own = { ...voice.own };
      delete own[key];
      voice = { ...voice, own: v && v !== voice.record ? { ...own, [key]: v } : own };
    }),
    ...answer(api.resume.voiceExample, () => {
      example = example && { ...example, at: NOW };
      return "job-example" as Id<"jobs">;
    }),
    ...answer(api.resume.updateAll, () => 1),
    ...answer(api.resume.restore, () => rid("v-base-4")),
    // Google Drive connected: each resume's Doc is in the CareerBot folder, synced an hour ago.
    ...answer(api.drive.fileFor, ({ id }) => ({
      broken: false,
      url: `https://docs.google.com/document/d/${id}/edit`,
      syncedAt: Date.now() - 60 * 60 * 1000,
      error: null,
      frozen: false,
      holdsThis: true,
      tailored: String(id).startsWith("t-"),
      syncing: false,
    })),
    ...answer(api.drive.syncNow, () => "job-3" as Id<"jobs">),
    ...answer(api.drive.status, () => ({
      ready: true,
      picker: { clientId: "1-story.apps.googleusercontent.com", apiKey: "story", appId: "1" },
      connected: { account: "wren@example.com", place: "My Drive", chosen: false, folderUrl: "https://drive.google.com/drive/folders/story", broken: null, files: 14, failed: 0, error: null, syncing: false, syncedAt: NOW - 3600_000, at: at(3) },
    })),
    ...answer(api.styleReferences.get, () => ({
      driveConnected: { account: "wren@example.com" },
      recordOn: true,
      own: null,
      active: !!styleRef,
      reference: styleRef
        ? {
            source: "drive" as const,
            label: "Wren — Handcrafted North Star",
            at: at(1),
            hasBrief: true,
            confidence: "high" as const,
            pageEstimate: 1,
            traits: [
              { key: "opening" as const, label: "Bullet openings", value: "Lead with the outcome", on: true },
              { key: "metricPlace" as const, label: "Numbers & results", value: "Metrics up front", on: true },
              { key: "bulletLength" as const, label: "Bullet cadence", value: "Around 18 words (up to 28)", on: true },
              { key: "punctuation" as const, label: "Punctuation & numbers", value: "Periods · % · digits", on: true },
              { key: "tenseCurrentRole" as const, label: "Current role tense", value: "Past tense throughout", on: true },
              { key: "scopeDetail" as const, label: "Scope detail", value: "Weave scope into bullets", on: true },
              { key: "register" as const, label: "Tone & register", value: "Direct, everyday wording", on: true },
              { key: "summaryForm" as const, label: "Summary shape", value: "Tight narrative summary", on: true },
              { key: "leadIn" as const, label: "Topic lead-ins", value: "No topic labels before bullets", on: false },
            ],
            ignored: [
              { rule: "facts" as const, label: "Claims, employers, titles & numbers", detail: "Never copied. Every resume line still comes strictly from your stories and approved record." },
              { rule: "layout" as const, label: "Fonts, colors & section order", detail: "Controlled by CareerBot’s clean resume template and Layout settings." },
              { rule: "length" as const, label: "Page count", detail: "Controlled by Length in Layout." },
              { rule: "emDash" as const, label: "Em dashes", detail: "Found 2 in your reference. CareerBot uses commas, colons or periods instead." },
            ],
            drive: {
              fileId: "doc-north-star",
              name: "Wren — Handcrafted North Star",
              url: "https://docs.google.com/document/d/doc-north-star/edit",
              account: "wren@example.com",
              modifiedTime: "2026-10-12T15:00:00.000Z",
              checkedAt: NOW - 1800_000,
              updateAvailable: styleRef === "updated",
              broken: null,
            },
            example: {
              fact: FACTS.f2,
              without: "Freed about $9 million in working capital by taking finished-goods inventory from 41 to 29 days of supply, with service held steady.",
              with: "$9M in working capital freed by cutting finished-goods inventory from 41 to 29 days without dropping service.",
              voice: "confident" as const,
              at: at(0, 2),
            },
          }
        : null,
      extractJob: null,
      exampleJob: null,
    })),
    ...answer(api.styleReferences.setRecordDefault, () => {}),
    ...answer(api.styleReferences.setOverride, () => {}),
    ...answer(api.styleReferences.setTraitOff, () => {}),
    ...answer(api.styleReferences.preview, () => "job-style-ex" as Id<"jobs">),
    ...answer(api.styleReferences.stopFollowingDrive, () => {}),
    ...answer(api.styleReferences.remove, () => {}),
    ...answer(api.styleReferences.add, () => "job-style-add" as Id<"jobs">),
  };
}
