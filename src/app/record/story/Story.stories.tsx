import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { useMutation } from "convex/react";
import { Button } from "@/components/Button";
import { CommandPalette } from "@/components/CommandPalette";
import { userEvent, within } from "storybook/test";
import { installTalkFake, talkFake } from "@/components/talkFake";
import { api } from "../../../../convex/_generated/api";
import type { Doc, Id } from "../../../../convex/_generated/dataModel";
import { answer } from "../../storyConvex";
import type { Current } from "../../demo/guard";
import { useDraftSession } from "../../localDrafts";
import { useShellState } from "../../shell/ShellContext";
import { itemId, NOW, ROLE, recordFixture, type RecordState, storyId } from "../fixtures";
import { RecordStory } from "../RecordStory";
import { plan, summary } from "../../../../convex/storyRemoval";
import { Story } from "./Story";
import { inPane } from "../../../../.storybook/storyPane";

// The Story screen with the fixture record, one story per board of the Story section: a story open (with its ⋯), its
// versions compared, what its read proposed, a quick note linked to a role, a new workspace, and on a phone the list,
// writing, versions after a restore, Read again and Delete; Update my story; then Talk, one story per Voice board. Clicks, J and K, N,
// R, ⇧V, ⇧T and Esc work as in the app; resize for medium (768 to 1279) and the phone (under 768).

type Narrative = Doc<"narratives">;
const WS = "ws-owner" as Id<"workspaces">;

// What the saves, reads and decisions on this screen do to the fixtures, as the real mutations do (simplified).
function storyAnswers(state: RecordState, interrupt: boolean) {
  const find = (id: string) => state.narratives.find((n) => n._id === id);
  const snapshot = (n: Narrative) =>
    state.versions.push({ _id: `v-${n._id}-${n.version}` as Id<"narrativeVersions">, _creationTime: Date.now(), workspaceId: WS, narrativeId: n._id, version: n.version, title: n.title, body: n.body, at: Date.now() });
  const change = (id: string, patch: Partial<Narrative>) => {
    state.narratives = state.narratives.map((n) => (n._id === id ? { ...n, ...patch } : n));
    return find(id)!;
  };
  return {
    ...answer(api.narratives.create, ({ kind, title, body }) => {
      const id = storyId(`new-${state.narratives.length}-${Date.now()}`);
      const n: Narrative = { _id: id, _creationTime: Date.now(), workspaceId: WS, kind, title: title.trim() || "Untitled", body, version: 1, updatedAt: Date.now() };
      state.narratives = [n, ...state.narratives];
      snapshot(n);
      return id;
    }),
    ...answer(api.narratives.save, ({ id, title, body, expectedVersion }) => {
      if (interrupt) {
        interrupt = false;
        throw new Error("Couldn’t save your last changes.");
      }
      const n = find(id)!;
      const t = title.trim() || n.title;
      if (t === n.title && body === n.body) return n.version;
      if (expectedVersion !== undefined && expectedVersion !== n.version) throw new Error("A newer version was saved.");
      snapshot(change(id, { title: t, body, version: n.version + 1, updatedAt: Date.now() }));
      return n.version + 1;
    }),
    ...answer(api.narratives.restore, ({ id, version }) => {
      const n = find(id)!;
      const old = state.versions.find((v) => v.narrativeId === id && v.version === version)!;
      snapshot(change(id, { title: old.title, body: old.body, version: n.version + 1, updatedAt: Date.now() }));
      return n.version + 1;
    }),
    // What deleting a story takes, from the same plan as narratives.removal and narratives.remove (storyRemoval.ts).
    ...answer(api.narratives.removal, ({ id }) => {
      const items = state.items as Doc<"items">[];
      const projectKeys = new Set(items.filter((i) => i.kind === "project" && i.status === "approved").map((p) => p.projectKey));
      const versions = state.versions.filter((v) => v.narrativeId === id).length;
      const notes = state.notes.filter((x) => x.subject.kind === "narrative" && x.subject.id === id).length;
      return { versions, notes, ...summary(items, id, projectKeys, new Set(), (o) => {
        const x = find(o);
        return x && `${x.title} ${x.kind === "note" ? "note" : "story"}`;
      }) };
    }),
    ...answer(api.narratives.remove, ({ id, unreviewed, approved }) => {
      const n = find(id)!;
      const { gone } = plan(state.items as Doc<"items">[], id, new Set(), { unreviewed, approved });
      const facts = state.items.filter((i) => i.kind === "fact" && i.status !== "rejected" && gone.has(i._id)).length;
      state.narratives = state.narratives.filter((x) => x._id !== id);
      state.versions = state.versions.filter((v) => v.narrativeId !== id);
      state.notes = state.notes.filter((x) => !(x.subject.kind === "narrative" && x.subject.id === id));
      state.items = state.items.filter((i) => !gone.has(i._id)).map((i) => (i.kind === "fact" && i.sources.some((s) => s.narrativeId === id) ? { ...i, data: { ...i.data, sourceDeleted: n.title } } : i));
      return { facts };
    }),
    ...answer(api.narratives.link, ({ id, roleKey }) => void change(id, { roleKey: roleKey ?? undefined })),
    ...answer(api.extract.start, ({ narrativeId }) => {
      state.jobs = [{ kind: "extract", args: { narrativeId, version: find(narrativeId)!.version }, status: "running" }, ...state.jobs];
      return `job-${state.jobs.length}` as Id<"jobs">;
    }),
    ...answer(api.sources.readAgain, ({ source }) => {
      const narrativeId = "narrativeId" in source ? source.narrativeId : null;
      state.jobs = [{ kind: "extract", args: { narrativeId, version: narrativeId ? find(narrativeId)!.version : 0, again: true }, status: "running" }, ...state.jobs];
      return `job-${state.jobs.length}` as Id<"jobs">;
    }),
    // Update my story, as storyUpdate.ts does it; the run is over at once, with the changes whose passage the story has.
    ...answer(api.storyUpdate.start, ({ id }) => {
      const n = find(id)!;
      if (state.jobs.some((j) => j.kind === "storyUpdate" && j.args.narrativeId === id && j.status === "running")) return null;
      const changes = UPDATE_CHANGES.filter((c) => n.body.split(c.find).length === 2);
      const runId = `job-${state.jobs.length + 1}` as Id<"jobs">;
      state.jobs = [{ kind: "storyUpdate", args: { narrativeId: id }, status: "done" }, ...state.jobs];
      change(id, changes.length ? { update: { runId, at: Date.now(), version: n.version, changes } } : { caughtUpAt: Date.now() });
      return runId;
    }),
    ...answer(api.storyUpdate.accept, ({ id, without }) => {
      const n = find(id)!;
      let body = n.body;
      let made = 0;
      n.update!.changes.forEach((c, i) => {
        if (without?.includes(i) || body.split(c.find).length !== 2) return;
        body = body.replace(c.find, () => c.put);
        made++;
      });
      if (!made) return change(id, { update: undefined, caughtUpAt: n.update!.at }).version;
      snapshot(change(id, { body, version: n.version + 1, updatedAt: Date.now(), update: undefined, caughtUpAt: n.update!.at }));
      // The new version counts as read.
      state.jobs = [{ kind: "extract", args: { narrativeId: id, version: n.version + 1 }, status: "done", result: { facts: 0, roles: 0 } }, ...state.jobs];
      return n.version + 1;
    }),
    ...answer(api.storyUpdate.discard, ({ id }) => void change(id, { update: undefined, caughtUpAt: find(id)!.update!.at })),
    ...answer(api.sources.reject, ({ source, reason }) => {
      if ("narrativeId" in source) change(source.narrativeId, { rejectedAt: Date.now(), rejectedBecause: reason?.trim() || undefined });
    }),
    ...answer(api.sources.restore, ({ source }) => {
      if ("narrativeId" in source) change(source.narrativeId, { rejectedAt: undefined, rejectedBecause: undefined });
    }),
  };
}

// What an update proposes for the Brightwater story: the planning scope as they corrected it, a long passage, and one
// whose passage the story no longer has.
const UPDATE_CHANGES = [
  {
    find: "I lead supply planning for 640 SKUs made at two plants and two co-packers, about $210 million a year in cost of goods.",
    put: "I lead supply planning for 680 SKUs made at two plants and three co-packers, about $230 million a year in cost of goods.",
    why: "680 SKUs, three co-packers and about $230 million",
  },
  {
    find: "Brightwater makes soups, broths and frozen meals for grocery chains, about half of it under the stores’ own labels. Because our retail customers charge a penalty for every short shipment, the fill rate is the number everyone in the building watches.",
    put: "Brightwater makes soups, broths and frozen meals for grocery chains, about 60% of it under the stores’ own labels, and the rest under our own two brands, which we sell through the same chains and a handful of regional distributors. Because our retail customers charge a penalty for every short shipment, and the store-label contracts add a second one when a promotion runs out of stock, the fill rate is the number everyone in the building watches.",
    why: "Store labels are about 60%, and promotions carry a second penalty",
  },
  {
    find: "The case fill rate stayed above 98% for six straight quarters.",
    put: "The case fill rate has stayed above 98% for eight straight quarters.",
    why: "Eight quarters, not six",
  },
];

// The fixture record as the boards show it: a "The plant closure" note on the Brightwater role, and a note on the
// Brightwater story. `unread`: Brightwater's version 3 not read yet (version 2 was).
type Update = "corrections" | "changes" | "running";
function boardState(state: RecordState, { unread = false, shared = false, update }: { unread?: boolean; shared?: boolean; update?: Update } = {}) {
  if (!state.narratives.length) return;
  const closure = storyId("closure");
  const at = NOW - 2 * 86_400_000;
  state.narratives.push({ _id: closure, _creationTime: at, workspaceId: WS, kind: "note", title: "The plant closure", body: "When our oldest plant closed, I moved its 120 SKUs to the two remaining plants and a co-packer over three weekends, and no retail order went out short.", version: 1, updatedAt: at, roleKey: ROLE.bw });
  state.versions.push({ _id: "v-closure-1" as Id<"narrativeVersions">, _creationTime: at, workspaceId: WS, narrativeId: closure, version: 1, title: "The plant closure", body: "When our oldest plant closed, I moved its 120 SKUs to the two remaining plants and a co-packer over three weekends, and no retail order went out short.", at });
  state.notes.push({ _id: "note-bw-story" as Id<"notes">, _creationTime: NOW - 4 * 86_400_000, workspaceId: WS, subject: { kind: "narrative", id: storyId("bw") }, text: "The demand team reruns the forecast before every S&OP meeting now. Put that in.", at: NOW - 4 * 86_400_000 });
  state.narratives = state.narratives.map((n) => (n._id === storyId("linkedin") ? { ...n, rejectedBecause: "Not my words" } : n));
  // `shared`: the Three Rivers Pantry Network story also tells Brightwater's role and its first three approved facts.
  if (shared) {
    const bwFacts = state.items.filter((i) => i.kind === "fact" && i.status === "approved" && i.sources.some((s) => s.narrativeId === storyId("bw"))).slice(0, 3).map((i) => i._id);
    const also = { narrativeId: storyId("pantry"), version: 2, quotes: [] };
    state.items = state.items.map((i) => ((i.kind === "role" && i.roleKey === ROLE.bw) || bwFacts.includes(i._id) ? { ...i, sources: [...i.sources, also] } : i));
  }
  // `update`: two Brightwater facts corrected since the story was read ("corrections"), with an update of the story
  // running ("running") or its changes waiting ("changes").
  if (update) {
    const corrected: Record<string, string> = {
      [itemId("f-bw-skus")]: "Lead supply planning for 680 SKUs made at two plants and three co-packers, about $230 million a year in cost of goods.",
      [itemId("f-bw-inventory")]: "Took finished-goods inventory from 41 to 27 days of supply without lowering service, freeing about $10 million in working capital.",
    };
    state.items = state.items.map((i) =>
      i.kind === "fact" && corrected[i._id]
        ? { ...i, data: { ...i.data, text: corrected[i._id], edited: true, history: [{ text: i.data.text, how: "read" as const, at: NOW - 6 * 86_400_000 }, { text: corrected[i._id], how: "edit" as const, at: NOW - 3_600_000 }] } }
        : i,
    );
    const waiting = update === "changes" ? { update: { runId: "job-update" as Id<"jobs">, at: NOW - 600_000, version: 3, changes: UPDATE_CHANGES } } : {};
    state.narratives = state.narratives.map((n) => (n._id === storyId("bw") ? { ...n, caughtUpAt: NOW - 86_400_000, ...waiting } : n));
    if (update !== "corrections") state.jobs = [{ kind: "storyUpdate", args: { narrativeId: storyId("bw") }, status: update === "running" ? "running" : "done" }, ...state.jobs];
  }
  if (unread) {
    state.jobs = state.jobs.map((j) => (j.kind === "extract" && j.args.narrativeId === storyId("bw") ? { ...j, args: { ...j.args, version: 2 } } : j));
    state.items = state.items.map((i) => ({ ...i, sources: i.sources.map((s) => (s.narrativeId === storyId("bw") ? { ...s, version: 2 } : s)) }));
  }
}

function DraftControls({ leave }: { leave: (switching: boolean) => void }) {
  const restore = useMutation(api.narratives.restore);
  const { commands } = useShellState();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="flex flex-wrap gap-2 p-2">
        <Button onClick={() => void restore({ id: storyId("bw"), version: 2 })}>Restore elsewhere</Button>
        <Button onClick={() => leave(true)}>Switch workspace</Button>
        <Button onClick={() => leave(false)}>Sign out</Button>
      </div>
      <CommandPalette open={open} onOpenChange={setOpen} commands={commands} />
    </>
  );
}

function Screen({ query, empty = false, unread = false, shared = false, update, drafts = false, interrupt = false }: { query?: string; empty?: boolean; unread?: boolean; shared?: boolean; update?: Update; drafts?: boolean; interrupt?: boolean }) {
  const [current, setCurrent] = useState<Current>({ id: WS, name: "Owner", demo: false, asOf: null });
  useDraftSession(current);
  const [answers] = useState(() => {
    const fx = recordFixture({ empty, facts: !!update });
    boardState(fx.state, { unread, shared, update });
    return { ...fx.answers, ...answer(api.workspaces.current, () => current), ...storyAnswers(fx.state, interrupt) };
  });
  if (current?.id !== WS) return <p>{current ? "Workspace switched" : "Signed out"}</p>;
  return (
    <RecordStory path="/record/story" query={query} answers={answers}>
      {drafts && <DraftControls leave={(switching) => setCurrent(switching ? { ...current, id: "ws-other" as Id<"workspaces"> } : null)} />}
      <Story />
    </RecordStory>
  );
}

const meta = { title: "Screens/Story", parameters: { layout: "fullscreen", nextjs: { appDirectory: true } } } satisfies Meta;
export default meta;
type S = StoryObj<typeof meta>;

const page = () => within(document.body);
// A sheet slides up for 240ms; its rows take clicks once it's there.
const settle = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 400);
  return promise;
};
const bw = `story=${storyId("bw")}`;
const phone = { viewport: { value: "mobile2" } };

export const Narrative: S = { render: () => <Screen query={bw} unread /> };

export const DraftRecovery: S = { render: () => <Screen query={bw} unread drafts /> };
export const InterruptedSave: S = { render: () => <Screen query={bw} unread interrupt /> };

export const NarrativeMenu: S = {
  name: "Narrative ⋯",
  render: () => <Screen query={bw} unread />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "More for Brightwater Provisions" }));
  },
};

export const NarrativeDelete: S = {
  name: "Narrative, delete",
  render: () => <Screen query={bw} shared />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "More for Brightwater Provisions" }));
    await settle();
    await userEvent.click(await page().findByRole("menuitem", { name: /Delete story/ }));
  },
};

export const Versions: S = {
  render: () => <Screen query={bw} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "Versions" }));
  },
};

export const ReadResults: S = { name: "Read results", render: () => <Screen query={`${bw}&tab=proposals`} /> };

// Update my story: corrections the story doesn't say yet, the update running, and its changes waiting (three: one
// long, one whose passage changed since).
export const Corrections: S = { render: () => <Screen query={bw} update="corrections" /> };
export const Updating: S = { render: () => <Screen query={bw} update="running" /> };
export const Changes: S = { render: () => <Screen query={bw} update="changes" /> };
export const PhoneChanges: S = { name: "Phone, changes", globals: phone, render: () => <Screen query={bw} update="changes" /> };

export const NewNote: S = {
  name: "New note",
  render: () => <Screen query={`show=notes&story=${storyId("ibNote")}`} />,
};

export const Empty: S = {
  name: "Empty",
  render: () => <Screen empty />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "New story or note" }));
  },
};

export const PhoneList: S = { name: "Phone, list", globals: phone, render: () => <Screen /> };

export const PhoneWriting: S = { name: "Phone, writing", globals: phone, render: () => <Screen query={bw} unread /> };

export const PhoneVersions: S = {
  name: "Phone, versions",
  globals: phone,
  render: () => <Screen query={bw} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "Versions" }));
    const restore = await inPane(canvasElement).findAllByRole("button", { name: "Restore" });
    await userEvent.click(restore[0]);
  },
};

export const PhoneReadAgain: S = {
  name: "Phone, read again",
  globals: phone,
  render: () => <Screen query={bw} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "More for Brightwater Provisions" }));
    await settle();
    await userEvent.click(await page().findByRole("button", { name: /Read again/ }));
  },
};

export const PhoneDelete: S = {
  name: "Phone, delete",
  globals: phone,
  render: () => <Screen query={bw} shared />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "More for Brightwater Provisions" }));
    await settle();
    await userEvent.click(await page().findByRole("button", { name: /Delete story/ }));
  },
};

// Talk, with a stand-in for the browser's speech recognition (talkFake): idle, listening (finished words, then words
// still being heard), stopped, and where the browser can't listen, the line for a Mac's, Windows' or a phone's own
// dictation; in Brave on a Mac, the same line naming Brave and the browsers that can.
function TalkScreen({ supported = true, device, brave }: { supported?: boolean; device?: "mac" | "windows" | "phone"; brave?: boolean }) {
  useState(() => installTalkFake(supported, device, brave));
  return <Screen query={bw} />;
}
const talkAndHear = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click((await inPane(canvasElement).findAllByRole("button", { name: "Talk" }))[0]);
  talkFake.hear("one more thing about the forecast");
  talkFake.hear("one more thing about the forecast. The demand team ran it from a forty-tab spreadsheet, and by spring nobody in sales trusted a number in it.", true);
  talkFake.hear("so I rebuilt it as a Python model the demand team reruns every Monday, and we tested it against last year.", true);
  talkFake.hear("forecast accuracy went from 61% to 74%, and now the");
};
const stopTalking = async (canvasElement: HTMLElement) => {
  await userEvent.click((await inPane(canvasElement).findAllByRole("button", { name: "Stop" }))[0]);
  await inPane(canvasElement).findAllByText(/^Stopped\./);
};

export const Talk: S = { render: () => <TalkScreen /> };
export const TalkListening: S = { name: "Talk, listening", render: () => <TalkScreen />, play: talkAndHear };
export const TalkStopped: S = {
  name: "Talk, stopped",
  render: () => <TalkScreen />,
  play: async ({ canvasElement }) => {
    await talkAndHear({ canvasElement });
    await stopTalking(canvasElement);
  },
};
export const TalkUnsupportedMac: S = { name: "Talk, unsupported browser (Mac)", render: () => <TalkScreen supported={false} device="mac" /> };
export const TalkUnsupportedWindows: S = { name: "Talk, unsupported browser (Windows)", render: () => <TalkScreen supported={false} device="windows" /> };
export const TalkBraveMac: S = { name: "Talk, Brave (Mac)", render: () => <TalkScreen device="mac" brave /> };
export const PhoneTalk: S = { name: "Phone, talk", globals: phone, render: () => <TalkScreen /> };
export const PhoneTalkListening: S = { name: "Phone, talk, listening", globals: phone, render: () => <TalkScreen />, play: talkAndHear };
export const PhoneTalkStopped: S = {
  name: "Phone, talk, stopped",
  globals: phone,
  render: () => <TalkScreen />,
  play: async ({ canvasElement }) => {
    await talkAndHear({ canvasElement });
    await stopTalking(canvasElement);
  },
};
export const PhoneTalkUnsupported: S = { name: "Phone, talk, unsupported browser", globals: phone, render: () => <TalkScreen supported={false} device="phone" /> };
