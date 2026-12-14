"use client";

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
  setCallback(fn: (data: PickerData) => void): PickerBuilder;
  build(): { setVisible(on: boolean): void };
};
type Google = {
  accounts: {
    oauth2: {
      initTokenClient(config: { client_id: string; scope: string; hint?: string; callback: (r: { access_token?: string }) => void; error_callback?: () => void }): { requestAccessToken(o?: { prompt?: string }): void };
    };
  };
  picker: {
    Action: { PICKED: string; CANCEL: string };
    ViewId: { FOLDERS: string; DOCS: string };
    DocsView: new (id: string) => { setSelectFolderEnabled(on: boolean): unknown; setIncludeFolders(on: boolean): unknown; setMimeTypes(types: string): unknown };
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

async function startPicker(config: PickerConfig, account?: string) {
  await Promise.all([script("https://apis.google.com/js/api.js"), script("https://accounts.google.com/gsi/client")]);
  const ready = Promise.withResolvers<void>();
  window.gapi!.load("picker", ready.resolve);
  await ready.promise;
  const google = window.google!;

  const granted = Promise.withResolvers<string>();
  google.accounts.oauth2
    .initTokenClient({
      client_id: config.clientId,
      scope: "https://www.googleapis.com/auth/drive.file",
      ...(account ? { hint: account } : {}),
      callback: (r) => (r.access_token ? granted.resolve(r.access_token) : granted.reject(new Error(NOT_OPENED))),
      error_callback: () => granted.reject(new Error(NOT_OPENED)),
    })
    .requestAccessToken({ prompt: "" });
  const token = await granted.promise;
  return { google, token, config };
}

// The folder they chose, or null when they closed the Picker.
export async function pickFolder(config: PickerConfig, account: string): Promise<PickerDoc | null> {
  const { google, token } = await startPicker(config, account);
  const chosen = Promise.withResolvers<PickerDoc | null>();
  const view = new google.picker.DocsView(google.picker.ViewId.FOLDERS);
  view.setSelectFolderEnabled(true);
  view.setIncludeFolders(true);
  view.setMimeTypes("application/vnd.google-apps.folder");
  new google.picker.PickerBuilder()
    .addView(view)
    .setOAuthToken(token)
    .setDeveloperKey(config.apiKey)
    .setAppId(config.appId)
    .setTitle("Choose where your CareerBot folder goes")
    .setCallback((data) => {
      if (data.action === google.picker.Action.PICKED && data.docs?.[0]) chosen.resolve({ id: data.docs[0].id, name: data.docs[0].name });
      else if (data.action === google.picker.Action.CANCEL) chosen.resolve(null);
    })
    .build()
    .setVisible(true);
  return chosen.promise;
}

function chooseDoc({ google, token, config }: { google: Google; token: string; config: PickerConfig }, title: string) {
  const chosen = Promise.withResolvers<PickerDoc | null>();
  const view = new google.picker.DocsView(google.picker.ViewId.DOCS);
  view.setIncludeFolders(false);
  view.setMimeTypes("application/vnd.google-apps.document");
  new google.picker.PickerBuilder()
    .addView(view)
    .setOAuthToken(token)
    .setDeveloperKey(config.apiKey)
    .setAppId(config.appId)
    .setTitle(title)
    .setCallback((data) => {
      if (data.action === google.picker.Action.PICKED && data.docs?.[0]) chosen.resolve({ id: data.docs[0].id, name: data.docs[0].name });
      else if (data.action === google.picker.Action.CANCEL) chosen.resolve(null);
    })
    .build()
    .setVisible(true);
  return chosen.promise;
}

export async function pickDoc(config: PickerConfig, account: string): Promise<PickerDoc | null> {
  return chooseDoc(await startPicker(config, account), "Choose a Google Doc to match its writing style");
}

// Taste is a one-time import, not a linked reference. Keep both the browser token and the Doc id here.
export async function pickWritingSample(config: PickerConfig) {
  const session = await startPicker(config);
  const doc = await chooseDoc(session, "Choose a writing sample for Taste");
  if (!doc) return null;
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(doc.id)}/export?mimeType=text%2Fplain`, {
    headers: { Authorization: `Bearer ${session.token}` },
    cache: "no-store",
  });
  if (res.status === 403) throw new Error("Google blocked this export. Choose a Doc you can download or paste its text.");
  if (!res.ok) throw new Error("Couldn’t read that Google Doc. Choose it again or paste its text.");
  // Drive limits exported Docs to 10 MB. A longer sample can be trimmed in the preview.
  const text = (await res.text()).trim();
  if (!text) throw new Error("That Google Doc has no readable text. Choose another Doc or paste text.");
  return { text, label: doc.name.slice(0, 120) };
}
