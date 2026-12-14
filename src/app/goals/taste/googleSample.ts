"use client";

import { useAction, useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { readWritingSample } from "../../settings/drivePicker";

const VERIFIER = "careerbot.taste.pkce";
const RETURN = "#drive-sample=";
const tryAnother = "Google didn’t return a Doc. Try the in-page picker, choose a shared Doc or paste its text.";
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function useGoogleSample(
  setForm: (sample: { text: string; label: string }) => void,
  setPicking: (picking: boolean) => void,
  setError: (message?: string) => void,
) {
  const start = useMutation(api.drive.startSample);
  const finish = useAction(api.drive.finishSample);
  const [preferGoogle, setPreferGoogle] = useState(false);
  useEffect(() => {
    const { brave } = navigator as Navigator & { brave?: { isBrave(): Promise<boolean> } };
    if (brave) void brave.isBrave().then(setPreferGoogle, () => setPreferGoogle(false));
  }, []);

  useEffect(() => {
    // Consume the fragment synchronously, including on Strict Mode's second mount. The one-time ticket
    // never travels in the request for the page, and only the originating tab can redeem it.
    if (!location.hash.startsWith(RETURN)) return;
    const ticket = location.hash.slice(RETURN.length);
    history.replaceState(history.state, "", location.pathname + location.search);
    async function preview() {
      try {
        const verifier = sessionStorage.getItem(VERIFIER);
        sessionStorage.removeItem(VERIFIER);
        if (ticket === "cancel") return;
        if (!verifier || ticket === "failed") {
          setError(tryAnother);
          return;
        }
        setPicking(true);
        const { fileId, token } = await finish({ ticket, verifier });
        setForm(await readWritingSample({ id: fileId }, token));
      } catch (e) {
        setError(e instanceof ConvexError ? String(e.data) : tryAnother);
      } finally {
        setPicking(false);
      }
    }
    void preview();
  }, [finish, setError, setForm, setPicking]);

  async function openGoogle(switchAccount: boolean) {
    const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const url = await start({ switchAccount, challenge });
    try {
      sessionStorage.setItem(VERIFIER, verifier);
    } catch {
      throw new Error("This tab can’t remember the Google request. Use the in-page picker instead.");
    }
    window.location.assign(url);
  }
  return { preferGoogle, openGoogle };
}
