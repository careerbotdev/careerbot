import { afterEach, expect, test, vi } from "vitest";
import { open, seal } from "./secretBox";

const bytes = () => crypto.getRandomValues(new Uint8Array(32));
const hex = (key: Uint8Array) => Array.from(key, (n) => n.toString(16).padStart(2, "0")).join("");
afterEach(() => vi.unstubAllEnvs());

test("a backup opens only with its original key, including legacy v1 envelopes", async () => {
  const key = bytes();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode("fictional"));
  const legacy = `v1.${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...new Uint8Array(encrypted)))}`;
  vi.stubEnv("MASTER_KEY_V1", undefined);
  await expect(open(legacy)).rejects.toThrow("MASTER_KEY_V1");
  vi.stubEnv("MASTER_KEY_V1", hex(bytes()));
  await expect(open(legacy)).rejects.toThrow();
  vi.stubEnv("MASTER_KEY_V1", hex(key));
  expect(await open(legacy)).toBe("fictional");
  await expect(open(legacy.replace(/^v1/, "v2"))).rejects.toThrow("Unreadable");
  await expect(open(`${legacy}.suffix`)).rejects.toThrow("Unreadable");
});

test("large UTF-8 credentials fit in a Convex document and round-trip without a stack overflow", async () => {
  vi.stubEnv("MASTER_KEY_V1", hex(bytes()));
  const value = "架空".repeat(125_000);
  const sealed = await seal(value);
  expect(sealed.length).toBeLessThan(1024 * 1024);
  expect(await open(sealed)).toBe(value);
});
