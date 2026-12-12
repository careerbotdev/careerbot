"use client";

import { useConvexAuth } from "convex/react";
import { Changelog } from "../site/Changelog";
import type { Release } from "./releases";

// Passes whether the viewer is signed into this app so in-app "Open" links only show when they can act on them.
export function ChangelogClient({ releases }: { releases: Release[] }) {
  const { isAuthenticated } = useConvexAuth();
  return <Changelog releases={releases} signedIn={isAuthenticated} />;
}
