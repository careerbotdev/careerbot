import { afterEach, expect, test, vi } from "vitest";
import { convexSite, passOn } from "./chatProxy";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("the Convex address comes from CONVEX_SITE_URL, else the cloud deployment's own, else there's none", () => {
  vi.stubEnv("CONVEX_SITE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://quiet-owl-123.convex.cloud");
  expect(convexSite()).toBe("https://quiet-owl-123.convex.site");
  vi.stubEnv("CONVEX_SITE_URL", "https://convex-site.example.org/");
  expect(convexSite()).toBe("https://convex-site.example.org");
  vi.stubEnv("CONVEX_SITE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://convex.example.org");
  expect(convexSite()).toBeNull();
});

test("the proxy rejects oversized streamed or declared requests before forwarding them", async () => {
  vi.stubEnv("CONVEX_SITE_URL", "https://example.org");
  const forward = vi.fn();
  vi.stubGlobal("fetch", forward);
  for (const [path, bytes] of [["/mcp", 65536], ["/mcp-auth/register", 4096], ["/mcp-auth/token", 16384]] as const) {
    const url = "https://example.org" + path;
    const stream = new Request(url, { method: "POST", body: "é".repeat(bytes / 2) + "!" });
    expect((await passOn(stream, path)).status).toBe(413);
    const large = new Request(url, { method: "POST", headers: { "content-length": String(bytes + 1) } });
    expect((await passOn(large, path)).status).toBe(413);
  }
  expect(forward).not.toHaveBeenCalled();
});

test("a request goes on with only the headers the exchange uses, and its answer comes back", async () => {
  vi.stubEnv("CONVEX_SITE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://quiet-owl-123.convex.cloud");
  const seen: { url: string; headers: Headers; body: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url, headers: new Headers(init.headers), body: new TextDecoder().decode(init.body as ArrayBuffer) });
      return new Response('{"ok":1}', { status: 401, headers: { "Content-Type": "application/json", "WWW-Authenticate": 'Bearer resource_metadata="x"', "Set-Cookie": "a=b" } });
    }),
  );
  const res = await passOn(new Request("https://careerbot.dev/mcp", { method: "POST", headers: { Authorization: "Bearer t", Cookie: "session=s", "Content-Type": "application/json" }, body: "{}" }), "/mcp");
  expect(seen[0].url).toBe("https://quiet-owl-123.convex.site/mcp");
  expect(seen[0].headers.get("authorization")).toBe("Bearer t");
  expect(seen[0].headers.get("cookie")).toBeNull();
  expect(seen[0].body).toBe("{}");
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate")).toBe('Bearer resource_metadata="x"');
  expect(res.headers.get("set-cookie")).toBeNull();
  expect(await res.text()).toBe('{"ok":1}');
});
