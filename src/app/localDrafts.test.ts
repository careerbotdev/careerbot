import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { storyDraft } from "./record/story/storyDraft";
import { draftKey, selectDraftWorkspace, storyBackup } from "./localDrafts";

// A stand-in for the browser's localStorage: the parts localDrafts uses, over a plain map.
beforeEach(() => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  };
  vi.stubGlobal("localStorage", new Proxy(storage, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: (_, k) => (store.has(String(k)) ? { enumerable: true, configurable: true, value: store.get(String(k)) } : undefined) }));
});
afterEach(() => { vi.unstubAllGlobals(); });

test("a draft kept for one workspace isn't found under another's key, and signing out clears drafts but nothing else", () => {
  localStorage.setItem(draftKey("wsA", "firstStory"), JSON.stringify({ title: "Ironbridge Logistics", body: "private" }));
  localStorage.setItem("careerbot.sidebar", "rail");
  expect(localStorage.getItem(draftKey("wsB", "firstStory"))).toBeNull();
  selectDraftWorkspace(null);
  expect(localStorage.getItem(draftKey("wsA", "firstStory"))).toBeNull();
  expect(localStorage.getItem("careerbot.sidebar")).toBe("rail");
});

test("switching workspaces or signing out wipes drafts and stops old tabs writing them back", () => {
  selectDraftWorkspace("ws");
  const a = storyBackup("ws", "one");
  const draft = { title: "Confidential", body: "Private", version: 2 };
  a.write(draft, true);
  expect(storyBackup("ws", "one").read()).toEqual(draft);
  expect(storyBackup("ws", "two").read()).toBeNull();
  selectDraftWorkspace("ws2");
  expect(storyBackup("ws", "one").read()).toBeNull();
  expect(a.write(draft, true)).toBe(false);
  const b = storyBackup("ws2", "one");
  b.write(draft, true);
  selectDraftWorkspace("ws2");
  expect(storyBackup("ws2", "one").read()).toEqual(draft);
  selectDraftWorkspace(null);
  expect(b.write(draft, true)).toBe(false);
  expect(storyBackup("ws2", "one").read()).toBeNull();
});

test("a late acknowledgement can't clear another tab’s newer local draft", () => {
  selectDraftWorkspace("ws");
  const a = storyBackup("ws", "one");
  a.write({ title: "First", body: "One", version: 1 }, true);
  const b = storyBackup("ws", "one");
  b.write({ title: "Second", body: "Two", version: 1 }, true);
  a.write(null);
  expect(storyBackup("ws", "one").read()?.body).toBe("Two");
});

const original = { title: "Acme", body: "First", version: 3 };
const edited = { title: "Acme East", body: "New work" };
const location = { workspace: "ws", id: "one" };

test("a render failure after editing and a failed save both preserve the title and body for a remount", async () => {
  selectDraftWorkspace("ws");
  const pending = Promise.withResolvers<number>();
  const save = vi.fn(() => pending.promise);
  const failed = vi.fn();
  const open = () => storyDraft(original, location, save, failed);
  const page = open();
  page.subscribe(() => { throw new Error("render failed"); });
  expect(() => page.edit(edited)).toThrow("render failed");
  const recovered = open();
  expect(recovered.snapshot()).toMatchObject({ draft: edited, recovered: true, dirty: true });
  recovered.flush();
  expect(save).not.toHaveBeenCalled();
  recovered.save();
  const problem = new Error("offline");
  pending.reject(problem);
  await Promise.resolve();
  expect(failed).toHaveBeenCalledWith(problem);
  expect(open().snapshot().draft).toEqual(edited);
});

test("a stale draft survives reload and never autosaves over a newer version, even after more typing", async () => {
  selectDraftWorkspace("ws");
  const save = vi.fn(async () => 6);
  const open = () => storyDraft({ ...original, version: 4, body: "Elsewhere" }, location, save, vi.fn());
  storyDraft(original, location, save, vi.fn()).edit(edited);
  const recovered = open();
  expect(recovered.snapshot()).toMatchObject({ draft: edited, conflict: true });
  const merged = { ...edited, body: "New work, elsewhere" };
  recovered.edit(merged);
  recovered.save();
  recovered.flush();
  recovered.sync({ ...original, version: 5 });
  recovered.saveOver(4);
  expect(save).not.toHaveBeenCalled();
  expect(open().snapshot()).toMatchObject({ draft: merged, conflict: true });
  recovered.saveOver(5);
  await Promise.resolve();
  expect(save).toHaveBeenCalledExactlyOnceWith(merged, 5);
  expect(storyBackup("ws", "one").read()).toBeNull();
});

test("a shortcut, blur and leave serialize edits across a live acknowledgement, including a return to the original", async () => {
  selectDraftWorkspace("ws");
  const first = Promise.withResolvers<number>();
  const second = Promise.withResolvers<number>();
  const save = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const page = storyDraft(original, location, save, vi.fn());
  page.edit(edited);
  page.save();
  page.save();
  const undo = { title: original.title, body: original.body };
  page.edit(undo);
  page.flush();
  expect(save).toHaveBeenCalledExactlyOnceWith(edited, 3);
  page.sync({ ...edited, version: 4 });
  first.resolve(4);
  await first.promise;
  expect(save).toHaveBeenNthCalledWith(2, undo, 4);
  expect(storyBackup("ws", "one").read()).toEqual({ ...undo, version: 4 });
  second.resolve(5);
  await second.promise;
  expect(storyBackup("ws", "one").read()).toBeNull();
  expect(page.snapshot()).toMatchObject({ draft: undo, dirty: false, saving: false });
});

test("switching workspaces during a save cancels queued and unmount saves without recreating the backup", async () => {
  selectDraftWorkspace("ws");
  const pending = Promise.withResolvers<number>();
  const save = vi.fn(() => pending.promise);
  const page = storyDraft(original, location, save, vi.fn());
  page.edit(edited);
  page.save();
  page.edit({ ...edited, body: "Newer edit" });
  page.save();
  selectDraftWorkspace("other");
  page.flush();
  pending.resolve(4);
  await pending.promise;
  expect(save).toHaveBeenCalledTimes(1);
  expect(storyBackup("ws", "one").read()).toBeNull();
});

test("an interrupted save that already reached the server is not offered again", () => {
  selectDraftWorkspace("ws");
  storyBackup("ws", "one").write({ ...edited, version: 3 }, true);
  const saved = { ...edited, version: 4 };
  const page = storyDraft(saved, location, vi.fn(), vi.fn());
  page.sync(saved);
  expect(page.snapshot()).toMatchObject({ draft: edited, dirty: false, conflict: false });
  expect(storyBackup("ws", "one").read()).toBeNull();
});

test("a live version overtaking an in-flight save and its queued edits requires a decision", async () => {
  selectDraftWorkspace("ws");
  const first = Promise.withResolvers<number>();
  const save = vi.fn(() => first.promise);
  const page = storyDraft(original, location, save, vi.fn());
  page.edit(edited);
  page.save();
  const latest = { ...edited, body: "Another detail" };
  page.edit(latest);
  page.save();
  page.sync({ ...original, version: 5, body: "Another device" });
  first.resolve(4);
  await first.promise;
  expect(save).toHaveBeenCalledTimes(1);
  expect(page.snapshot()).toMatchObject({ conflict: true, draft: latest });
  page.discard();
  expect(page.snapshot().draft.body).toBe("Another device");
  expect(storyBackup("ws", "one").read()).toBeNull();
});

test("demo never recovers, backs up or autosaves; unavailable storage does not prevent an explicit save", async () => {
  selectDraftWorkspace("ws");
  const save = vi.fn(async () => 4);
  const demo = storyDraft(original, null, save, vi.fn());
  demo.edit(edited);
  demo.flush();
  expect(save).not.toHaveBeenCalled();
  expect(storyBackup("ws", "one").read()).toBeNull();
  vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new DOMException("Full", "QuotaExceededError"); });
  const page = storyDraft(original, location, save, vi.fn());
  page.edit(edited);
  expect(page.snapshot().backupFailed).toBe(true);
  page.save();
  await Promise.resolve();
  expect(save).toHaveBeenCalledExactlyOnceWith(edited, 3);
  expect(page.snapshot().dirty).toBe(false);
});
