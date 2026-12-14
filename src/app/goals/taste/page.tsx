"use client";

import { Authenticated } from "convex/react";
import { Taste } from "./Taste";

export default function TastePage() {
  return (
    <Authenticated>
      <main className="flex min-h-0 w-full flex-1 flex-col">
        <Taste />
      </main>
    </Authenticated>
  );
}
