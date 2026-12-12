// Pure pieces of scripts/upgrade-check.ts, apart so tests can import them without starting the check.
import { setTimeout as sleep } from "node:timers/promises";

// Convex moved its images from ghcr.io/get-convex to ghcr.io/convex (same tags), and the old address now refuses
// pulls, so an older release's compose file is pointed at where the images are now.
export function currentRegistries(compose: string): string {
  return compose.replaceAll("ghcr.io/get-convex/", "ghcr.io/convex/");
}

// A freshly started backend can take longer than Convex's 1 s limit on its first calls. Only that error is retried
// (up to `tries` times); any other error is the check's answer and goes straight through.
export async function retryColdStart<T>(call: () => Promise<T>, tries = 3, waitMs = 1000): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (e) {
      const coldStart = e instanceof Error && e.message.includes("Function execution timed out");
      if (!coldStart || attempt >= tries) throw e;
      await sleep(waitMs);
    }
  }
}

// The release to update from: the newest earlier tag whose images were published. A tag whose release run failed
// never published any, so it was never a release anyone could be running; taking it would mean building it from its
// files, and would fail the next release's check for a release that didn't happen. When none of the tags has images
// (a history from before the release images, or a registry that can't be reached), the newest tag, as before.
export function releaseToUpdateFrom(tags: string[], published: (tag: string) => boolean) {
  return tags.find(published) ?? tags[0];
}
