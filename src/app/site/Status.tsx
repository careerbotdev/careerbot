import type { Incident } from "../status/incidents";
import { ProseEmail, ProsePage, ProseSection } from "./Prose";
import { SiteFrame } from "./SiteFrame";
import { ISSUES_URL, SUPPORT_EMAIL } from "./words";

// careerbot.dev's status page, public to everyone, signed in or not: the problems people noticed on careerbot.dev,
// newest first, each with what happened, what it affected and what changed, then how to report a problem. It's built
// on the privacy page's reading layout (Prose). Its date is the newest note's, or UPDATED when there are none; UPDATED
// changes when the page's own words do.

const UPDATED = "October 30, 2026";

const link = "rounded-sm underline decoration-border underline-offset-3 transition-colors duration-100 hover:decoration-text";

export function Status({ incidents }: { incidents: Incident[] }) {
  return (
    <SiteFrame>
      <ProsePage
        title="Status"
        updated={incidents[0]?.date ?? UPDATED}
        intro="Problems on careerbot.dev that affected people, newest first: what happened, what it affected, and what changed so it doesn’t happen again. A copy you run yourself isn’t covered here."
      >
        {incidents.length ? (
          incidents.map((i) => (
            <ProseSection key={`${i.date} ${i.title}`} title={`${i.date}: ${i.title}`} paragraphs={[`What happened: ${i.happened}`, `Affected: ${i.affected}`, `What changed: ${i.changed}`]} />
          ))
        ) : (
          <ProseSection title="Incidents" paragraphs={["None so far."]} />
        )}
        <ProseSection
          title="Reporting a problem"
          paragraphs={[
            <>
              If something isn’t working for you, email <ProseEmail address={SUPPORT_EMAIL} /> with what you were doing, what you saw, and roughly when.
            </>,
            <>
              For a copy you run yourself,{" "}
              <a href={ISSUES_URL} className={link}>
                open an issue on GitHub
              </a>
              .
            </>,
          ]}
        />
      </ProsePage>
    </SiteFrame>
  );
}
