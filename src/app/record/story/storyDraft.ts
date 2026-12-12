import { storyBackup } from "../../localDrafts";

type Text = { title: string; body: string };
type Saved = Text & { version: number };
const textOf = ({ title, body }: Text) => ({ title, body });
const matches = (draft: Text, saved: Text) => draft.body === saved.body && (draft.title.trim() || saved.title) === saved.title;

// One editor per open story. Typing and final speech results are backed up before rendering, so
// even a failed render can't lose the last edit. Saves can finish after leaving the editor.
export function storyDraft(
  story: Saved,
  location: { workspace: string; id: string } | null,
  save: (draft: Text, expectedVersion: number) => Promise<number>,
  failed: (error: unknown) => void,
) {
  const backup = location && storyBackup(location.workspace, location.id);
  const kept = backup?.read();
  const recovered = !!kept && !matches(kept, story);
  let acknowledged = !!kept && !recovered;
  let current = story;
  let version = recovered ? kept.version : story.version;
  let state = { draft: textOf(recovered ? kept : story), recovered, dirty: recovered, conflict: version !== story.version, saving: false, backupFailed: false };
  let pending: Text | null = null;
  let queued: Text | null = null;
  let deleting = false;
  const listeners = new Set<() => void>();
  function publish(next: typeof state) {
    state = next;
    for (const notify of listeners) notify();
  }

  function change(draft: Text, editing = true) {
    // Even a return to the original text needs saving if a different text is on its way.
    const dirty = !!pending || !matches(draft, current);
    if (!dirty) version = current.version;
    const stored = backup?.write(dirty ? { ...draft, version } : null, editing);
    publish({ draft, dirty, recovered: false, conflict: !pending && version !== current.version, saving: !!pending, backupFailed: dirty && stored === false });
  }

  function sync(saved: Saved) {
    if (saved.version <= current.version) {
      // The last request may have reached the server just before the page was closed.
      if (acknowledged && !state.dirty) backup?.write(null);
      acknowledged = false;
      return;
    }
    current = saved;
    if (pending) return; // The subscription can arrive before the mutation's acknowledgement.
    if (!state.dirty || matches(state.draft, saved)) change(textOf(saved), false);
    else publish({ ...state, conflict: true });
  }

  // Serialize requests so the second edit uses the version returned by the first, never a
  // prediction. A live edit from elsewhere still wins until the person explicitly chooses.
  function send(draft: Text, expectedVersion: number) {
    if (deleting || !state.dirty || (backup && !backup.active())) return;
    if (pending) {
      if (pending !== draft) queued = draft;
      return;
    }
    if (expectedVersion !== current.version) return;
    pending = draft;
    publish({ ...state, saving: true });
    void save(draft, expectedVersion).then(
      (savedVersion) => {
        pending = null;
        const followUp = !!queued;
        queued = null;
        version = savedVersion;
        if (current.version < version) current = { ...draft, title: draft.title.trim() || current.title, version };
        change(state.draft === draft ? textOf(current) : state.draft, false);
        if (followUp && state.dirty) send(state.draft, version);
      },
      (error: unknown) => {
        pending = queued = null;
        change(state.draft, false);
        failed(error);
      },
    );
  }

  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    snapshot: () => state,
    sync,
    edit: (draft: Text) => change(draft),
    save: () => send(state.draft, version),
    saveOver: (shownVersion: number) => send(state.draft, shownVersion),
    discard: () => change(textOf(current), false),
    flush() {
      if (!state.recovered && backup) send(state.draft, version);
    },
    deleting(value: boolean) {
      deleting = value;
    },
    deleted: () => backup?.write(null),
  };
}
