"use client";

import { useEffect, useEffectEvent } from "react";

// Bind once while active. A key always acts on the latest committed selection, item and actions.
export function useWindowKey(handle: (event: KeyboardEvent) => void) {
  const onKey = useEffectEvent(handle);
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
}
