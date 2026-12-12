import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { redirectBack } from "./auth";

// Where sign-in may send someone back to: the site, a path on it, or an origin listed in AUTH_REDIRECT_ORIGINS; never a
// look-alike address or anywhere else.

beforeEach(() => {
  vi.stubEnv("SITE_URL", "https://dev.careerbot.dev");
  vi.stubEnv("AUTH_REDIRECT_ORIGINS", "http://localhost:3000");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

test("a path, the site and a listed origin are allowed", () => {
  expect(redirectBack("/record?story=1")).toBe("https://dev.careerbot.dev/record?story=1");
  expect(redirectBack("?code=1")).toBe("https://dev.careerbot.dev?code=1");
  expect(redirectBack("https://dev.careerbot.dev/today")).toBe("https://dev.careerbot.dev/today");
  expect(new URL(redirectBack("http://localhost:3000")).origin).toBe("http://localhost:3000");
  expect(redirectBack("http://localhost:3000/review")).toBe("http://localhost:3000/review");
});

test("look-alike and unlisted addresses are refused", () => {
  for (const to of [
    "https://dev.careerbot.dev.evil.com/", "http://localhost:30001/", "https://evil.com", "http://localhost:3000@evil.com",
    "http://dev.careerbot.dev/", "https://evil.example.com:@dev.careerbot.dev/", "//evil.example.com", "/\\evil.example.com",
    "https:////dev.careerbot.dev/", "javascript:alert(1)", "/\n/evil.example.com", "https://dev.careerbot.dev\\@evil.example.com/",
  ])
    expect(() => redirectBack(to), to).toThrow();
});

test("canonical HTTP origins work on a self-hosted copy; paths and credentials in the allowlist grant nothing", () => {
  vi.stubEnv("CAREERBOT_MODE", "self-hosted");
  vi.stubEnv("SITE_URL", "http://LOCALHOST:3000/");
  vi.stubEnv("AUTH_REDIRECT_ORIGINS", "https://other.example.com/path, https://Example.com:443/, https://user@bad.example.com, not a url");
  expect(redirectBack("/sign-in?plan=1")).toBe("http://localhost:3000/sign-in?plan=1");
  expect(redirectBack("https://EXAMPLE.com/review")).toBe("https://example.com/review");
  for (const to of ["https://example.com:444/", "https://other.example.com/path", "https://bad.example.com/"])
    expect(() => redirectBack(to)).toThrow();
});

test("no valid site means no redirect, even to a relative path", () => {
  for (const site of [undefined, "", "not a url", "javascript://example.com", "https://example.com/path"]) {
    vi.stubEnv("SITE_URL", site);
    for (const to of ["//example.com", "/record", "?code=1"]) expect(() => redirectBack(to)).toThrow();
  }
});

test("with no extra origins, only the site is allowed", () => {
  delete process.env.AUTH_REDIRECT_ORIGINS;
  expect(() => redirectBack("http://localhost:3000")).toThrow();
});
