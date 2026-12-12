"use client";

import { catchError } from "next/error";
import { Button, buttonLook } from "@/components/Button";
import { EmptyState } from "@/components/EmptyState";

// Also used when the root layout failed: no shell, router or client connection needed to get home.
export function Recovery({ retry }: { retry?: () => void }) {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto bg-surface">
      <div role={retry ? "alert" : "status"} className="flex min-h-full flex-col">
        <EmptyState
          icon={retry ? "failed" : "search"}
          title={retry ? "Couldn’t load this page" : "Page not found"}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {retry && (
                <Button variant="primary" size="lg" icon="tryAgain" detail="Try loading this page again." note="Free" onClick={retry}>
                  Try again
                </Button>
              )}
              {/* Start a fresh document even if the app router itself failed. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/" className={buttonLook(retry ? "secondary" : "primary", "", "lg")}>
                Go home
              </a>
            </div>
          }
        />
      </div>
    </main>
  );
}

// Keep the frame mounted. Next handles route changes and passes redirects and not-found signals through.
export const PaneBoundary = catchError((_, { retry }) => <Recovery retry={retry} />);
