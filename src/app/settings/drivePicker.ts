"use client";

import { useEffect, useRef, useState } from "react";

// Google Picker grants drive.file access to the file or folder the person selects. The browser requests its own
// short-lived token. It never sees the server's stored tokens, and Taste doesn't need a sync connection at all.

type PickerDoc = { id: string; name: string };
type PickerData = { action: string; docs?: PickerDoc[] };
type PickerBuilder = {
  addView(view: unknown): PickerBuilder;
  setOAuthToken(token: string): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  setTitle(title: string): PickerBuilder;
  enableFeature(feature: string): PickerBuilder;
  setSize(width: number, height: number): PickerBuilder;
  setCallback(fn: (data: PickerData) => void): PickerBuilder;
  build(): { setVisible(on: boolean): void; dispose(): void };
};
type Google = {
  accounts: {
    oauth2: {
      initTokenClient(config: {
        client_id: string;
        scope: string;
        include_granted_scopes: false;
        login_hint?: string;
        callback: (r: { access_token?: string; expires_in?: number; error?: string }) => void;
        error_callback: (error: { type: string }) => void;
      }): { requestAccessToken(o: { prompt: "" | "select_account" }): void };
    };
  };
  picker: {
    Action: { PICKED: string; CANCEL: string };
    ViewId: { FOLDERS: string; DOCS: string };
    DocsViewMode: { LIST: string };
    Feature: { NAV_HIDDEN: string };
    DocsView: new (id: string) => {
      setSelectFolderEnabled(on: boolean): void;
      setIncludeFolders(on: boolean): void;
      setMimeTypes(types: string): void;
      setMode(mode: string): void;
    };
    PickerBuilder: new () => PickerBuilder;
  };
};
declare global {
  interface Window {
    gapi?: { load(name: string, done: () => void): void };
    google?: Google;
  }
}

const NOT_OPENED = "Google didn’t open your Drive. Try again.";
const loaded = new Map<string, Promise<void>>();

function script(src: string) {
  const known = loaded.get(src);
  if (known) return known;
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const s = document.createElement("script");
  s.src = src;
  s.async = true;
  s.onload = () => resolve();
  s.onerror = () => {
    loaded.delete(src);
    reject(new Error("Google’s picker didn’t load. Try again."));
  };
  document.head.appendChild(s);
  loaded.set(src, promise);
  return promise;
}

export type PickerConfig = { clientId: string; apiKey: string; appId: string };

const DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";
type Grant = { token: string; until: number; clientId: string; account?: string };

let loading: Promise<Google> | undefined;

async function loadSdk() {
  await Promise.all([script("https://apis.google.com/js/api.js"), script("https://accounts.google.com/gsi/client")]);
  const ready = Promise.withResolvers<void>();
  window.gapi!.load("picker", ready.resolve);
  await ready.promise;
  return window.google!;
}

function loadGoogle() {
  return loading ??= loadSdk().catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
}

// Prepare on intent, not on every page visit. Once ready, authorization runs directly in the click gesture.
function prepare() {
  if (!loading) void loadGoogle().catch(() => { /* The click retries and reports any load error. */ });
}
const preparePicker = { onPointerEnter: prepare, onFocus: prepare };

function authorize(google: Google, clientId: string, account: string | undefined, switchAccount: boolean) {
  const granted = Promise.withResolvers<Grant | null>();
  google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: DRIVE_FILE,
    include_granted_scopes: false,
    ...(account && !switchAccount ? { login_hint: account } : {}),
    callback: ({ access_token, expires_in, error }) => {
      if (error === "access_denied") return granted.resolve(null);
      if (!access_token) return granted.reject(new Error(NOT_OPENED));
      // Reuse a grant only for nearby picks, and never during the last minute of its lifetime.
      const seconds = Math.min(300, (expires_in ?? 0) - 60);
      granted.resolve({ token: access_token, until: Date.now() + seconds * 1000, clientId, account });
    },
    error_callback: ({ type }) => {
      if (type === "popup_closed") granted.resolve(null);
      else granted.reject(new Error(NOT_OPENED));
    },
  }).requestAccessToken({ prompt: switchAccount ? "select_account" : "" });
  return granted.promise;
}

// The drive.file grant doesn't cover thumbnails for files the user hasn't chosen yet.
async function choose(google: Google, config: PickerConfig, token: string, kind: "doc" | "folder", title: string, signal: AbortSignal) {
  const chosen = Promise.withResolvers<PickerDoc | null>();
  const folder = kind === "folder";
  const view = new google.picker.DocsView(folder ? google.picker.ViewId.FOLDERS : google.picker.ViewId.DOCS);
  view.setMode(google.picker.DocsViewMode.LIST);
  view.setIncludeFolders(folder);
  if (folder) view.setSelectFolderEnabled(true);
  view.setMimeTypes(folder ? "application/vnd.google-apps.folder" : "application/vnd.google-apps.document");

  const builder = new google.picker.PickerBuilder()
    .addView(view)
    .enableFeature(google.picker.Feature.NAV_HIDDEN)
    .setOAuthToken(token)
    .setDeveloperKey(config.apiKey)
    .setAppId(config.appId)
    .setTitle(title)
    .setCallback((data) => {
      if (data.action === google.picker.Action.PICKED && data.docs?.[0]) chosen.resolve({ id: data.docs[0].id, name: data.docs[0].name });
      else if (data.action === google.picker.Action.CANCEL) chosen.resolve(null);
    });
  // Below Google's minimum dialog size (566 × 350), leave sizing to its mobile UI.
  if (window.innerWidth >= 598 && window.innerHeight >= 382) {
    builder.setSize(Math.min(760, window.innerWidth - 32), Math.min(480, window.innerHeight - 32));
  }
  const picker = builder.build();
  const cancel = () => chosen.resolve(null);
  signal.addEventListener("abort", cancel);
  try {
    picker.setVisible(true);
    return await chosen.promise;
  } finally {
    signal.removeEventListener("abort", cancel);
    picker.dispose();
  }
}

// One grant per mounted chooser, never in browser storage or shared across screens. A sign-out, navigation
// or change of connected Drive account also cancels a picker that is still waiting for Google's callback.
export function useDrivePicker(account?: string) {
  const grant = useRef<Grant | null>(null);
  const request = useRef<AbortController | null>(null);
  const expiry = useRef<number | undefined>(undefined);
  const [canSwitch, setCanSwitch] = useState(false);
  useEffect(() => {
    const clear = () => {
      window.clearTimeout(expiry.current);
      grant.current = null;
      request.current?.abort();
    };
    window.addEventListener("pagehide", clear);
    return () => {
      window.removeEventListener("pagehide", clear);
      clear();
    };
  }, [account]);

  async function access(config: PickerConfig, switchAccount = false) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const google = window.google?.picker && window.google.accounts ? window.google : await loadGoogle();
    if (signal.aborted) return null;
    let active = grant.current;
    if (switchAccount || !active || active.clientId !== config.clientId || active.account !== account || active.until <= Date.now()) {
      active = await authorize(google, config.clientId, account, switchAccount);
      if (!active || signal.aborted) return null;
      window.clearTimeout(expiry.current);
      grant.current = active;
      expiry.current = window.setTimeout(() => { grant.current = null; }, active.until - Date.now());
      if (!account) setCanSwitch(true);
    }
    return { google, active, signal };
  }

  async function pick(config: PickerConfig, kind: "doc" | "folder", title: string, switchAccount = false) {
    const auth = await access(config, switchAccount);
    if (!auth) return null;
    const { google, active, signal } = auth;
    const doc = await choose(google, config, active.token, kind, title, signal);
    return doc && !signal.aborted ? { doc, active, signal } : null;
  }

  async function readSample(doc: PickerDoc, token: string, signal?: AbortSignal) {
    return readWritingSample(doc, token, signal, () => { grant.current = null; });
  }

  async function pickWritingSample(config: PickerConfig, switchAccount = false) {
    const selection = await pick(config, "doc", "Choose a writing sample", switchAccount);
    return selection && readSample(selection.doc, selection.active.token, selection.signal);
  }

  // List metadata only, and only after a click. The drive.file token cannot enumerate the rest of Drive.
  async function sharedDocs(config: PickerConfig, pageToken?: string) {
    const auth = await access(config);
    if (!auth) return null;
    const params = new URLSearchParams({
      q: "trashed = false and mimeType = 'application/vnd.google-apps.document'",
      orderBy: "modifiedTime desc", fields: "nextPageToken,files(id,name,modifiedTime)",
      pageSize: "100", spaces: "drive", supportsAllDrives: "true", includeItemsFromAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetch(`${FILES}?${params}`, {
      headers: { Authorization: `Bearer ${auth.active.token}` }, cache: "no-store", signal: auth.signal,
    });
    if (res.status === 401) grant.current = null;
    if (!res.ok) throw new Error("Couldn’t list shared Docs. Choose a Doc from Google instead.");
    return await res.json() as { files: SharedDoc[]; nextPageToken?: string };
  }

  return {
    preparePicker,
    canSwitch,
    pickWritingSample,
    sharedDocs,
    readShared: async (config: PickerConfig, doc: PickerDoc) => {
      const auth = await access(config);
      return auth && readSample(doc, auth.active.token, auth.signal);
    },
    pickFolder: async (config: PickerConfig) => (await pick(config, "folder", "Choose a parent folder"))?.doc,
    pickDoc: async (config: PickerConfig) => (await pick(config, "doc", "Choose a style reference"))?.doc,
  };
}

const FILES = "https://www.googleapis.com/drive/v3/files";
export type SharedDoc = PickerDoc & { modifiedTime: string };

export async function readWritingSample(doc: { id: string; name?: string }, token: string, signal?: AbortSignal, expired?: () => void) {
  const url = `${FILES}/${encodeURIComponent(doc.id)}`;
  const init = { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" as const, signal };
  let name = doc.name;
  if (!name) {
    const meta = await fetch(`${url}?fields=name,mimeType,trashed&supportsAllDrives=true`, init);
    if (!meta.ok) throw new Error("Couldn’t open the selected Doc. Try another Doc or paste its text.");
    const file = await meta.json() as { name: string; mimeType: string; trashed: boolean };
    if (file.trashed || file.mimeType !== "application/vnd.google-apps.document") throw new Error("Choose a Google Doc that isn’t in the trash.");
    name = file.name;
  }
  const res = await fetch(`${url}/export?mimeType=text%2Fplain`, init);
  if (res.status === 401) {
    expired?.();
    throw new Error("Google access expired. Choose the Doc again to reconnect.");
  }
  if (res.status === 403) throw new Error("Google blocked this export. Choose a Doc you can download or paste its text.");
  if (!res.ok) throw new Error("Couldn’t read that Google Doc. Choose it again or paste its text.");
  const text = (await res.text()).trim();
  if (!text) throw new Error("That Google Doc has no readable text. Choose another Doc or paste text.");
  return { text, label: name.slice(0, 120) };
}
