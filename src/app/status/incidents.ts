// careerbot.dev's incident notes, newest first, shown at /status (site/Status.tsx). An operator adds one for each
// problem people noticed, and deploys (docs/OPERATIONS.md, "Posting a note"): the day it started, a short title, what
// happened, what it affected and for how long, and what changed so it doesn't happen again. A note for a problem still
// going on says so in `changed`, and is updated once it's fixed.
export type Incident = { date: string; title: string; happened: string; affected: string; changed: string };

export const INCIDENTS: Incident[] = [];
