"use client";

import { useConvexAuth, useQuery } from "convex/react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { api } from "../../../convex/_generated/api";
import { useDraftSession, useSignOut } from "../localDrafts";
import { DEMO } from "../mode";
import { SignIn } from "../SignIn";
import { isPublic } from "../site/nav";
import { ShellProvider } from "./ShellContext";
import { TermsGate } from "./TermsGate";

const Frame = dynamic(() => import("./Frame").then((m) => m.Frame));

// The frame every signed-in screen sits in: the sidebar on large screens (collapsible to the rail, remembered on this
// device), the rail on medium ones, the bottom bar with More on a phone; ⌘K (which also searches everything in the
// workspace and the docs, and under Help has Contact support), G then a letter, and ? everywhere; the
// activity indicator; and in the read-only demo, its banner over all of it. Signed out, there's no frame: the home page
// shows the website, and any other address shows the sign-in (then comes back to that address), never an empty page.
// The website's other pages (How it works, Open source, Questions) and the privacy page are public: they show as they
// are to everyone, signed in or not, with no frame. So are the docs (/docs and everything under it), on careerbot.dev,
// the demo and a self-hosted copy alike.
export function Shell({ children }: { children: ReactNode }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const path = usePathname();
  // On the demo's build, the demo is seeded again whole at each release, so a visitor there at that moment is signed in
  // as a person that's gone (no workspace): they go back to the way in instead of screens that can't load. The frame
  // waits until the workspace is known.
  const current = useQuery(api.workspaces.current, isAuthenticated ? {} : "skip");
  useDraftSession(isLoading ? undefined : isAuthenticated ? current : null);
  const gone = DEMO && isAuthenticated && current === null;
  const signOut = useSignOut();
  useEffect(() => {
    if (gone) void signOut();
  }, [gone, signOut]);
  if (isPublic(path)) return children;
  const signedOut = !isAuthenticated && !isLoading && path !== "/";
  const ready = !DEMO || !!current;
  return (
    <ShellProvider>
      {isAuthenticated ? (
        ready && (
          <>
            <Frame>{children}</Frame>
            <TermsGate />
          </>
        )
      ) : signedOut ? (
        <SignIn />
      ) : (
        children
      )}
    </ShellProvider>
  );
}
