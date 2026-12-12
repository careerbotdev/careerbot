"use client";

import { Authenticated } from "convex/react";
import { Suspense } from "react";
import { Education } from "./Education";

// Education: degrees, schools and programs in the record (?education= the one open, ?add=1 to add one).
export default function EducationPage() {
  return (
    <Authenticated>
      <main className="flex min-h-0 w-full flex-1 flex-col">
        <Suspense>
          <Education />
        </Suspense>
      </main>
    </Authenticated>
  );
}
