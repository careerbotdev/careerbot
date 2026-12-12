import { useAuthActions } from "@convex-dev/auth/react";
import { useCallback, useLayoutEffect } from "react";

// Drafts kept in this browser while someone writes, before anything is saved to their workspace. Each is keyed by the
// workspace it belongs to, so another account signed in on the same browser never sees it, and signing out clears
// them all (BUILD.md: multi-tenant, private by default).
const PREFIX = "careerbot.draft:";
const OWNER = "careerbot.draft-workspace";
let activeWorkspace: string | null = null;

export const draftKey = (workspaceId: string, name: string) => `${PREFIX}${workspaceId}:${name}`;

// Also runs on a fresh page: the last workspace might have left without using Sign out. The marker
// stops a late edit in another tab from putting private text back after a switch or sign-out.
export function selectDraftWorkspace(workspace: string | null) {
  activeWorkspace = workspace;
  try {
    const keep = workspace && draftKey(workspace, "");
    if (!workspace) localStorage.removeItem(OWNER);
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PREFIX) && !(keep && key.startsWith(keep))) localStorage.removeItem(key);
    }
    if (workspace) localStorage.setItem(OWNER, workspace);
  } catch (error) {
    // Browser storage can be disabled or full. Never block signing out.
    if (!(error instanceof DOMException)) throw error;
  }
}

export function useDraftSession(current: { id: string; demo: boolean } | null | undefined) {
  const workspace = current?.demo ? null : current && current.id;
  useLayoutEffect(() => {
    if (workspace !== undefined) selectDraftWorkspace(workspace);
  }, [workspace]);
}

export function storyBackup(workspace: string, id: string) {
  const key = draftKey(workspace, `story:${id}`);
  let last: string | null = null;
  try {
    last = localStorage.getItem(key);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
  return {
    // In-memory too: a workspace change must stop unmount saves even if storage is disabled.
    active: () => activeWorkspace === workspace,
    read() {
      if (!last) return null;
      try {
        const d = JSON.parse(last);
        if (typeof d?.title === "string" && typeof d.body === "string" && Number.isSafeInteger(d.version) && d.version > 0) {
          return { title: d.title as string, body: d.body as string, version: d.version as number };
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      return null;
    },
    // Acknowledgements and cleanup must never replace a newer edit, even after unmount.
    write(draft: { title: string; body: string; version: number } | null, editing = false) {
      try {
        if (localStorage.getItem(OWNER) !== workspace || ((!editing || !draft) && localStorage.getItem(key) !== last)) return false;
        if (draft) {
          const value = JSON.stringify(draft);
          localStorage.setItem(key, value);
          last = value;
        } else {
          localStorage.removeItem(key);
          last = null;
        }
        return true;
      } catch (error) {
        if (!(error instanceof DOMException)) throw error;
        return false;
      }
    },
  };
}

// Every way out of the account goes through here, so nothing they were writing stays behind on the device. `then`:
// what happens once signed out (Leave the demo goes on to careerbot.dev).
export function useSignOut(then?: () => void) {
  const { signOut } = useAuthActions();
  return useCallback(() => {
    selectDraftWorkspace(null);
    void signOut().finally(then);
  }, [signOut, then]);
}
