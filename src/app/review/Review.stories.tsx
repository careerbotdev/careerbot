import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useMemo, useState, useSyncExternalStore } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { Id } from "../../../convex/_generated/dataModel";
import { REVIEW_KINDS, type ReviewKind } from "../../../convex/reviewKinds";
import { BottomBar } from "@/components/BottomBar";
import { useScreenSize } from "@/components/Panes";
import { ShellProvider, useShellState } from "../shell/ShellContext";
import type { Card, Decide, Declined, Items } from "./decisions";
import { type ReviewEnv, ReviewEnvContext, type Summary } from "./env";
import { Review } from "./Review";

// The Review screen with fixture data: deciding a card takes it out (with its reason under Turned down), and Undo or
// Restore brings it back, as the real mutations do. Resize the window for medium and the phone.

const id = (s: string) => s as Id<"items">;
// The story the fixture's role came from: approving the last of what it proposed gathers skills.
const IRONBRIDGE = "n-ironbridge" as Id<"narratives">;
const side = { kind: "quote" as const, text: "By the end of 2021 we were running forty lanes out of the Ohio Valley cross-dock, up from none that spring.", from: "Ironbridge story", at: Date.UTC(2026, 8, 8) };
const goals = { kind: "quote" as const, text: "I want to help build the planning software I’ve spent years working around, for companies that sell it to food makers and shippers.", from: "Goals", at: Date.UTC(2026, 8, 20) };

type Group = { label: string; unlocks: boolean; preview: string; cards: Card[]; declined: Declined[] };
type Groups = Partial<Record<ReviewKind, Group>>;

const full: Groups = {
  limits: {
    label: "Limits",
    unlocks: true,
    preview: "Base pay at least $135k",
    declined: [],
    cards: [{ type: "limit", key: "l1", id: id("l1"), title: "Base pay at least $135k", line: "Base pay", context: "Base pay", value: "Base pay at least $135k", firm: true, note: null, clashWith: null, sources: [goals] }],
  },
  criteria: {
    label: "Direction criteria",
    unlocks: true,
    preview: "Supply Chain Product, Solutions Consulting",
    declined: [],
    cards: [
      {
        type: "criteria",
        key: "c1",
        id: id("c1"),
        title: "Where Supply Chain Product looks",
        line: "US, remote or Pittsburgh · 200 to 5,000 people",
        context: "Supply Chain Product",
        name: "Supply Chain Product",
        criteria: { seeds: ["meridian.example.com"], industries: ["ai", "industrial", "consulting"], sizes: ["201-500", "501-1000", "1001-5000"], stages: [], titles: ["Product Manager, Supply Planning", "Senior Product Manager", "Group Product Manager", "Head of Product, Planning"], keywords: [], fromGoals: ["ai", "robotics", "industrial", "ecommerce"], goalsScoped: false, fromRecord: ["consulting"] },
        sources: [goals],
      },
      {
        type: "criteria",
        key: "c2",
        id: id("c2"),
        title: "Where Solutions Consulting looks",
        line: "Supply chain software · 51 to 500 people",
        context: "Solutions Consulting",
        name: "Solutions Consulting",
        criteria: { seeds: [], industries: ["Supply chain software"], sizes: ["51-200", "201-500"], stages: ["Series B"], titles: ["Solutions Consultant", "Solutions Engineer"], keywords: [], fromGoals: [], goalsScoped: false, fromRecord: [] },
        sources: [goals],
      },
    ],
  },
  companies: {
    label: "Companies to rate",
    unlocks: false,
    preview: "Meridian Coldchain, Loadstar Systems, Kestrel Freight",
    declined: [{ key: "z0", title: "Tidewell Medical Supply", line: "Medical supply distributor", decision: "Not for me", reason: "I want to stay close to food", restore: { via: "rate", id: "z0" as Id<"companies"> } }],
    cards: [
      { type: "company", key: "co1", id: "co1" as Id<"companies">, title: "Meridian Coldchain", line: "Cold-chain logistics software", context: "Found for Supply Chain Product", name: "Meridian Coldchain", about: null, website: "https://meridian.example.com", openRoles: 42, jobsAt: Date.UTC(2026, 8, 8), jobsFailedAt: Date.UTC(2026, 8, 9), jobsPartial: true, matchingRoles: [{ title: "Product Manager, Planning", url: "https://meridian.example.com/jobs/1", direction: "Supply Chain Product" }], fit: { tone: "good", title: "Fits your goals", text: "Builds planning software for food makers and their carriers." }, misfit: false, rating: null, ratingReason: null, sources: [] },
      { type: "company", key: "co2", id: "co2" as Id<"companies">, title: "Loadstar Systems", line: "Transportation management software", context: "Found for Supply Chain Product", name: "Loadstar Systems", about: null, website: "https://loadstar.example.com", openRoles: 0, jobsAt: Date.UTC(2026, 8, 8), jobsFailedAt: null, jobsPartial: false, matchingRoles: [], fit: null, misfit: false, rating: null, ratingReason: null, sources: [] },
      { type: "company", key: "co3", id: "co3" as Id<"companies">, title: "Kestrel Freight", line: "Digital freight brokerage · 600 people", context: "Found for Supply Chain Product", name: "Kestrel Freight", about: null, website: null, openRoles: null, jobsAt: null, jobsFailedAt: null, jobsPartial: false, matchingRoles: null, fit: { tone: "caution", title: "Partly fits your goals", text: "Its product team builds for brokers, not planners; you said you’d rather not go back to booking freight." }, misfit: true, rating: null, ratingReason: null, sources: [] },
    ],
  },
  facts: {
    label: "From your stories",
    unlocks: false,
    preview: "From your Ironbridge story",
    declined: [{ key: "p0", title: "Pantry volunteer rota", line: "A shared spreadsheet for the Saturday shifts", decision: "Rejected", reason: "Not career work", restore: { via: "review", id: id("p0") } }],
    cards: [
      {
        type: "role",
        key: "ro1",
        id: id("ro1"),
        status: "proposed",
        title: "Network Operations Manager, Ironbridge Logistics",
        line: "2020-02 to 2023-04 · Columbus, OH",
        context: "Ironbridge story",
        employer: "Ironbridge Logistics",
        roleTitle: "Network Operations Manager",
        alternateTitles: [],
        break: false,
        start: "2020-02",
        end: "2023-04",
        location: "Columbus, OH",
        sources: [side],
        scope: { narrativeId: IRONBRIDGE, projectKey: null },
      },
      {
        type: "project",
        key: "pr1",
        id: id("pr1"),
        status: "proposed",
        title: "Lane planner",
        line: "A small tool that groups a week’s loads into lanes and flags empty backhauls",
        context: "Ironbridge story",
        summary: "A small tool that groups a week’s loads into lanes and flags empty backhauls",
        stack: ["Python", "pandas"],
        url: "https://github.com/wren-castellano/lane-planner",
        sources: [{ kind: "quote", text: "I wrote a little lane planner on weekends so the dispatchers could see which trucks were coming home empty.", from: "Ironbridge story", at: Date.UTC(2026, 8, 8) }],
        scope: { narrativeId: null, projectKey: "lane-planner" },
      },
    ],
  },
  questions: {
    label: "Questions",
    unlocks: false,
    preview: "About Kettle & Crane Brewing",
    declined: [{ key: "q0", title: "How many distributors ordered off the shared forecast?", line: "Production Planning Lead, Kettle & Crane Brewing", decision: "Not now", reason: "Don’t remember", restore: { via: "followup", id: id("q0") } }],
    cards: [
      { type: "followup", key: "q1", id: id("q1"), title: "What changed after you set up MRP at Kettle & Crane?", line: "A result would make this line", context: "Production Planning Lead, Kettle & Crane Brewing", question: "What changed after you set up MRP at Kettle & Crane?", why: "A result would make this line stand out.", sources: [] },
      { type: "conflict", key: "q2", id: id("q2"), title: "Did you start at Ironbridge in 2019 or 2020?", line: "Network Operations Manager, Ironbridge Logistics", context: "Network Operations Manager, Ironbridge Logistics", question: "Did you start at Ironbridge in 2019 or 2020?", recordSays: "Started February 2020", narrativeSays: "Started November 2019", narrativeValue: "2019-11", field: "start", overlap: null, sources: [side] },
      {
        type: "conflict",
        key: "q3",
        id: id("q3"),
        title: "Your Ironbridge Logistics job ends Apr 2023 but your Three Rivers Pantry Network job starts Sep 2021. Which is right?",
        line: "Ironbridge Logistics and Three Rivers Pantry Network",
        context: "Ironbridge Logistics and Three Rivers Pantry Network",
        question: "Your Ironbridge Logistics job ends Apr 2023 but your Three Rivers Pantry Network job starts Sep 2021. Which is right?",
        recordSays: "Feb 2020 – Apr 2023",
        narrativeSays: "Sep 2021 – Mar 2023",
        narrativeValue: null,
        field: null,
        overlap: { ends: { roleKey: "ironbridge-logistics-network-operations-manager", employer: "Ironbridge Logistics" }, starts: { roleKey: "three-rivers-pantry-network-volunteer-logistics-lead", employer: "Three Rivers Pantry Network" } },
        sources: [],
      },
    ],
  },
  insights: {
    label: "Insights",
    unlocks: false,
    preview: "Across Kettle & Crane Brewing",
    declined: [],
    cards: [
      {
        type: "insight",
        key: "i1",
        id: id("i1"),
        status: "proposed",
        title: "Builds the planning systems a growing operation runs on, then scales them",
        line: "Across Kettle & Crane Brewing",
        context: "Kettle & Crane Brewing",
        text: "Builds the planning systems a growing operation runs on, then scales them",
        sources: [{ kind: "quote", text: "I set up our first MRP in NetSuite, and when we opened the second brewhouse I extended it there, so we stopped placing emergency malt orders.", from: "Kettle & Crane story", at: Date.UTC(2026, 8, 12) }],
        afterCombine: null,
      },
    ],
  },
};

// Facts switched on (cb-81p switches them off): fact cards, rewrites and the same-work pairs, and an insight on facts
// since combined. Only the stories showing those cards use it.
const withFacts: Groups = {
  ...full,
  facts: {
    label: "Facts",
    unlocks: false,
    preview: "From your Ironbridge story",
    declined: [{ key: "f0", title: "Ran every terminal in the Midwest", line: "Network Operations Manager, Ironbridge Logistics", decision: "Rejected", reason: "Overstates my part", restore: { via: "review", id: id("f0") } }],
    cards: [
      { type: "fact", key: "f1", id: id("f1"), status: "proposed", title: "Opened the Ohio Valley cross-dock and planned its first 40 lanes in under a year.", line: "Network Operations Manager, Ironbridge Logistics", context: "Network Operations Manager, Ironbridge Logistics", text: "Opened the Ohio Valley cross-dock and planned its first 40 lanes in under a year.", orphan: null, sources: [side], scope: { narrativeId: IRONBRIDGE, projectKey: null } },
      { type: "fact", key: "f3", id: id("f3"), status: "approved", title: "Trained 30 dock leads on the new yard-check process.", line: "Network Operations Manager, Ironbridge Logistics", context: "No longer in your story", text: "Trained 30 dock leads on the new yard-check process.", orphan: { noLongerSaid: "The new version doesn’t mention training.", sourceDeleted: null }, sources: [side], scope: { narrativeId: IRONBRIDGE, projectKey: null } },
    ],
  },
  rewrites: {
    label: "Rewrites",
    unlocks: false,
    preview: "On Brightwater Provisions",
    declined: [],
    cards: [{ type: "rewrite", key: "r1", id: id("r1"), status: "approved", title: "Took finished-goods inventory from 41 to 29 days of supply, freeing about $9M in working capital", line: "Senior Supply Planning Manager, Brightwater Provisions", context: "Senior Supply Planning Manager, Brightwater Provisions", now: "Lowered finished-goods inventory.", proposed: "Took finished-goods inventory from 41 to 29 days of supply, freeing about $9M in working capital", asked: "Add the days of supply", sources: [], scope: { narrativeId: null, projectKey: null } }],
  },
  insights: {
    label: "Insights",
    unlocks: false,
    preview: "Across Kettle & Crane Brewing",
    declined: [],
    cards: [
      {
        type: "insight",
        key: "i1",
        id: id("i1"),
        status: "approved",
        title: "Builds the planning systems a growing operation runs on, then scales them",
        line: "Facts it rests on were combined",
        context: "Kettle & Crane Brewing",
        text: "Builds the planning systems a growing operation runs on, then scales them",
        sources: [{ kind: "fact", text: "Set up the brewery’s first MRP in NetSuite, then extended it to the second brewhouse, ending emergency malt orders.", from: "Fact · Kettle & Crane Brewing", approved: true }],
        afterCombine: id("k1"),
      },
    ],
  },
  sameWork: {
    label: "Same work",
    unlocks: false,
    preview: "Ironbridge Logistics",
    declined: [],
    cards: [
      {
        type: "combine",
        key: "combine:k1",
        id: id("k1"),
        title: "Set up the brewery’s first MRP in NetSuite, then extended it to the second brewhouse, ending emergency malt orders.",
        line: "Combines 2 facts",
        context: "Production Planning Lead, Kettle & Crane Brewing",
        text: "Set up the brewery’s first MRP in NetSuite, then extended it to the second brewhouse, ending emergency malt orders.",
        facts: [
          { id: id("k1"), text: "Set up the brewery’s first MRP in NetSuite, tying brew schedules to malt, hop and can orders." },
          { id: id("k2"), text: "Extended that MRP to the second brewhouse, which ended emergency malt orders." },
        ],
        sources: [],
      },
      { type: "duplicate", key: "d1:d2", id: id("d1"), other: id("d2"), title: "Cut empty miles 11%", line: "Same as “Matched backhauls between terminals”", context: "Network Operations Manager, Ironbridge Logistics", text: "Cut empty miles 11%", otherText: "Matched backhauls between terminals", sources: [side] },
    ],
  },
};

function createStore(initial: Groups) {
  let groups = initial;
  let params = { kind: null as ReviewKind | null, item: null as string | null };
  const taken: { kind: ReviewKind; card: Card; at: number }[] = [];
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const change = (kind: ReviewKind, g: Group) => {
    groups = { ...groups, [kind]: g };
    emit();
  };
  // Any decision on a card that's waiting takes it out; any call naming a card taken out (Undo, Restore) puts it back.
  const decide = async (args: { id?: string; other?: string; reason?: string; note?: string; status?: string }) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 120);
    await promise;
    for (const kind of REVIEW_KINDS) {
      const g = groups[kind];
      const at = g?.cards.findIndex((c) => c.id === args.id) ?? -1;
      if (g && at >= 0 && args.status !== "proposed") {
        const card = g.cards[at];
        taken.push({ kind, card, at });
        const reason = args.reason ?? args.note;
        const rejected = args.status ? args.status === "rejected" : !!reason;
        const declined: Declined[] = rejected ? [{ key: card.key, title: card.title, line: card.line, decision: "Rejected", reason: reason ?? null, restore: { via: "review", id: id(String(card.id)) } }] : [];
        return change(kind, { ...g, cards: g.cards.filter((_, i) => i !== at), declined: [...declined, ...g.declined] });
      }
    }
    const i = taken.findLastIndex((t) => t.card.id === args.id || ("other" in t.card && t.card.other === args.id));
    if (i >= 0) {
      const [t] = taken.splice(i, 1);
      const g = groups[t.kind]!;
      const cards = [...g.cards];
      cards.splice(t.at, 0, t.card);
      return change(t.kind, { ...g, cards, declined: g.declined.filter((d) => d.key !== t.card.key) });
    }
    for (const kind of REVIEW_KINDS) {
      const g = groups[kind];
      if (g?.declined.some((d) => d.restore.id === args.id)) return change(kind, { ...g, declined: g.declined.filter((d) => d.restore.id !== args.id) });
    }
  };
  return {
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    groups: () => groups,
    params: () => params,
    setParams: (next: { kind?: ReviewKind | null; item?: string | null }) => {
      params = { kind: next.kind === undefined ? params.kind : next.kind, item: next.item === undefined ? params.item : next.item };
      emit();
    },
    decide: new Proxy({}, { get: (_, name) => name === "rateMany" ? async ({ changes }: Parameters<Decide["rateMany"]>[0]) => {
      const before = changes.map(({ id }) => {
        const c = groups.companies?.cards.find((c) => c.id === id) ?? taken.find((t) => t.card.id === id)?.card;
        return { id, value: c?.type === "company" ? c.rating : null, reason: c?.type === "company" ? c.ratingReason ?? undefined : undefined };
      });
      for (const change of changes) await decide(change);
      if (groups.companies && initial.companies) {
        const order = new Map(initial.companies.cards.map((c, index) => [c.key, index]));
        change("companies", { ...groups.companies, cards: [...groups.companies.cards].sort((a, b) => order.get(a.key)! - order.get(b.key)!) });
      }
      return before;
    } : decide }) as Decide,
  };
}

function Fixture({ groups }: { groups: Groups }) {
  const [store] = useState(() => createStore(groups));
  const env = useMemo((): ReviewEnv => {
    const useGroups = () => useSyncExternalStore(store.subscribe, store.groups, store.groups);
    return {
      useSummary: () => {
        const g = useGroups();
        return useMemo((): Summary => {
          const list = REVIEW_KINDS.flatMap((kind) => {
            const x = g[kind];
            return x && x.cards.length ? [{ kind, label: x.label, count: x.cards.length, preview: x.preview, unlocks: x.unlocks }] : [];
          });
          return { total: list.reduce((n, x) => n + x.count, 0), groups: list };
        }, [g]);
      },
      useItems: (kind) => {
        const g = useGroups()[kind];
        return useMemo(() => (g ? ({ kind, label: g.label, cards: g.cards, declined: g.declined } as Items) : undefined), [g, kind]);
      },
      useParams: () => ({ ...useSyncExternalStore(store.subscribe, store.params, store.params), set: store.setParams }),
      useDecide: () => store.decide,
      useDecisionCosts: () => {
        const g = useGroups();
        return useMemo(() => {
          const stories: Record<string, number> = {};
          for (const c of Object.values(g).flatMap((x) => x?.cards ?? []))
            if (c.type === "fact" && c.status === "proposed" && c.scope.narrativeId) stories[c.scope.narrativeId] = (stories[c.scope.narrativeId] ?? 0) + 1;
          return { fillUsd: 0.03, gatherUsd: 0.004, insightsUsd: 0.006, open: { stories, projects: {}, approvedFacts: 4 } };
        }, [g]);
      },
    };
  }, [store]);
  return (
    <ShellProvider>
      <ReviewEnvContext.Provider value={env}>
        <Frame />
      </ReviewEnvContext.Provider>
    </ShellProvider>
  );
}

// The app's frame, reduced to what Review uses: the screen, and the phone's bottom bar. The bar is its own part, as in
// the shell, so showing a new mode doesn't render the screen again.
function Frame() {
  return (
    <div className="-m-6 flex h-screen flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col">
        <Review />
      </div>
      <Bar />
    </div>
  );
}

function Bar() {
  const small = useScreenSize() === "small";
  const { bar } = useShellState();
  return small && bar ? <BottomBar mode={bar} /> : null;
}

const meta = { title: "Screens/Review", parameters: { layout: "fullscreen", nextjs: { appDirectory: true } } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Waiting: Story = { render: () => <Fixture groups={full} /> };
export const Empty: Story = { render: () => <Fixture groups={{}} /> };

const page = () => within(document.body);
const card = (where: string) => page().findByRole("article", { name: new RegExp(`, ${where}$`) });

// With facts on: facts that tell one story: Combine, Edit the combined wording, or Keep separate.
export const CombineCard: Story = {
  name: "Tells one story",
  render: () => <Fixture groups={withFacts} />,
  play: async () => {
    await userEvent.click(await page().findByText("Same work", { selector: "[data-row] *" }));
  },
};

// With facts on: an insight on facts since combined: Keep as is, or Reject.
export const InsightAfterCombine: Story = {
  name: "Insight after a combine",
  render: () => <Fixture groups={withFacts} />,
  play: async () => {
    await userEvent.click(await page().findByText("Insights", { selector: "[data-row] *" }));
  },
};

// The keys, in one theme so there's one screen taking them. ← rejects at once (no why asked), S sends the card to the
// back of the group, ↓ rejects with a note.
export const ArrowsCards: Story = {
  name: "Arrows, cards",
  globals: { theme: "light" },
  render: () => <Fixture groups={full} />,
  play: async () => {
    await userEvent.click(await page().findByText("Companies to rate"));
    await waitFor(async () => expect(await card("1 of 3")).toHaveFocus());
    await userEvent.keyboard("{ArrowLeft}");
    await expect(within(await card("1 of 2")).getByText("Loadstar Systems")).toBeVisible();
    await expect(page().queryByRole("textbox", { name: "Not for me: why?" })).toBeNull();
    await userEvent.keyboard("s");
    await expect(within(await card("1 of 2")).getByText("Kestrel Freight")).toBeVisible();
    await userEvent.keyboard("j");
    await expect(within(await card("2 of 2")).getByText("Loadstar Systems")).toBeVisible();
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(async () => expect(await page().findByRole("textbox", { name: "Not for me: why?" })).toHaveFocus());
  },
};

// List: ↓ and ↑ move between rows; on a row opened from the list, ← rejects it at once and the list comes back.
export const ArrowsList: Story = {
  name: "Arrows, list",
  globals: { theme: "light" },
  render: () => <Fixture groups={full} />,
  play: async () => {
    await userEvent.click(await page().findByRole("radio", { name: "List" }));
    await userEvent.click(await page().findByText("Companies to rate"));
    const rows = [...(await page().findByRole("list", { name: "Companies to rate" })).querySelectorAll<HTMLElement>("[data-row]")];
    rows[0].focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(rows[1]).toHaveFocus();
    await expect(rows[1]).toHaveTextContent("Loadstar Systems");
    await userEvent.keyboard("{Enter}");
    await waitFor(async () => expect(await card("2 of 3")).toHaveFocus());
    await userEvent.keyboard("{ArrowLeft}");
    await expect(await page().findByRole("list", { name: "Companies to rate" })).toBeVisible();
    await expect(page().queryByRole("textbox", { name: "Not for me: why?" })).toBeNull();
  },
};

// While Edit's field is open the arrows move the text cursor, not the card.
export const ArrowsInEdit: Story = {
  name: "Arrows, in Edit",
  globals: { theme: "light" },
  render: () => <Fixture groups={full} />,
  play: async () => {
    await userEvent.click(await page().findByText("Insights", { selector: "[data-row] *" }));
    await waitFor(async () => expect(await card("1 of 1")).toHaveFocus());
    await userEvent.keyboard("e");
    const field = await page().findByRole("textbox", { name: "The insight" });
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.keyboard("{ArrowRight}{ArrowDown}{ArrowLeft}{ArrowUp}");
    await expect(await card("1 of 1")).toBeVisible();
    await expect(field).toHaveFocus();
  },
};

export const CompanyMaybeArrow: Story = {
  name: "Companies, Up is Maybe",
  globals: { theme: "light" },
  render: () => <Fixture groups={full} />,
  play: async () => {
    await userEvent.click(await page().findByText("Companies to rate"));
    await waitFor(async () => expect(await card("1 of 3")).toHaveFocus());
    await userEvent.click(await page().findByRole("button", { name: "More for this company to rate" }));
    await userEvent.keyboard("{ArrowUp}m");
    await expect(await card("1 of 3")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    (await card("1 of 3")).focus();
    await userEvent.keyboard("{ArrowUp}");
    await expect(within(await card("1 of 2")).getByText("Loadstar Systems")).toBeVisible();
    await userEvent.keyboard("u");
    await expect(within(await card("1 of 3")).getByText("Meridian Coldchain")).toBeVisible();
  },
};

const selectReviewCompanies = async (includeMisfits = false) => {
  await userEvent.click(await page().findByText("Companies to rate"));
  await userEvent.click(await page().findByRole("button", { name: "Select companies" }));
  await userEvent.click(await page().findByRole("button", { name: "More for Companies to rate" }));
  await userEvent.click(await page().findByText("Select all 3"));
  if (!includeMisfits) await userEvent.click(await page().findByRole("checkbox", { name: "Select Kestrel Freight" }));
};

export const CompanySelection: Story = {
  name: "Companies, selection",
  globals: { theme: "light" },
  render: () => <Fixture groups={full} />,
  play: () => selectReviewCompanies(),
};

export const CompanySelectionPhone: Story = {
  name: "Companies, selection on phone",
  globals: { theme: "light", viewport: { value: "mobile2" } },
  render: () => <Fixture groups={full} />,
  play: () => selectReviewCompanies(),
};

export const CompanyBulkDecisionsUndo: Story = {
  name: "Companies, all bulk decisions and Undo",
  globals: { theme: "light" },
  render: () => <Fixture groups={full} />,
  play: async () => {
    for (const label of ["Target", "Maybe", "Not for me"]) {
      await selectReviewCompanies();
      await userEvent.click(await page().findByRole("button", { name: new RegExp(`^${label}`) }));
      await waitFor(() => expect(page().queryByText("Loadstar Systems", { selector: "[data-row] *" })).toBeNull());
      await userEvent.keyboard("u");
      await expect(await page().findByText("Loadstar Systems", { selector: "[data-row] *" })).toBeVisible();
      await userEvent.click(await page().findByRole("button", { name: "Back to cards" }));
    }
  },
};

export const CompanyMisfitsSelected: Story = {
  name: "Selected goals misfits keep positive decisions explicit",
  globals: { theme: "light" },
  render: () => <Fixture groups={full} />,
  play: async () => {
    await selectReviewCompanies(true);
    const target = await page().findByRole("button", { name: /^Target/ });
    await expect(target).toHaveAttribute("aria-disabled", "true");
    await expect(page().getByRole("button", { name: /^Maybe/ })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(target);
    await userEvent.keyboard("am");
    await expect(page().getByRole("checkbox", { name: "Select Kestrel Freight" })).toBeChecked();
    await expect(page().getByRole("group", { name: "Selected rows" })).toHaveTextContent("3 selected");
    await userEvent.click(page().getByRole("button", { name: /^Not for me/ }));
    await waitFor(() => expect(page().queryByText("Companies to rate")).toBeNull());
    await userEvent.keyboard("u");
    await expect(await card("1 of 3")).toBeVisible();
    await userEvent.keyboard("jj");
    await expect(within(await card("3 of 3")).getByRole("button", { name: /^Keep anyway/ })).toBeVisible();
  },
};

export const CompanyMisfitsSelectedPhone: Story = {
  name: "Selected goals misfits on phone",
  globals: { theme: "light", viewport: { value: "mobile2" } },
  render: () => <Fixture groups={full} />,
  play: async () => {
    await selectReviewCompanies(true);
    await expect(page().getByRole("button", { name: "Target" })).toHaveAttribute("aria-disabled", "true");
    await expect(page().getByRole("button", { name: "Maybe" })).toHaveAttribute("aria-disabled", "true");
    await expect(page().getByRole("button", { name: "Not for me" })).not.toHaveAttribute("aria-disabled", "true");
  },
};
