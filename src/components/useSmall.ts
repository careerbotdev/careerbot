"use client";

import { useSyncExternalStore } from "react";

// A list may have several menus per row. Share the browser query and its one change listener across them all.
function breakpoint(query: string) {
  let list: MediaQueryList | undefined;
  const media = () => (list ??= window.matchMedia(query));
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    matches: () => media().matches,
    subscribe(listener: () => void) {
      if (!listeners.size) media().addEventListener("change", notify);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) media().removeEventListener("change", notify);
      };
    },
  };
}

const medium = breakpoint("(min-width: 768px)");
const large = breakpoint("(min-width: 1280px)");
const server = () => true;

// Small screens swap everything that floats for the bottom sheet and the bottom bar. Hydrate as large.
export function useSmall(): boolean {
  return !useSyncExternalStore(medium.subscribe, medium.matches, server);
}

export function useLarge(): boolean {
  return useSyncExternalStore(large.subscribe, large.matches, server);
}
