// The website's words (careerbot.dev), written to the person looking for work rather than about the product: their
// pains first, then why the usual search fails, then the method and what they get. No results, numbers or
// testimonials: there are no users yet, so it promises an approach, not an outcome. The AGPL source is public on
// GitHub; the hosted version follows (invite-only while it's tested), and the waitlist is for it: one email when it
// opens. The site is four pages (Home, How it works, Open source, Questions)
// and the privacy page. Each page's head (title, description) is here too (meta.ts puts it in the page's head), and
// the sign-in page's and the demo's words are here as well.

import { DEMO, SELF_HOSTED, WEBSITE } from "../mode";

// careerbot.dev itself, for links from a build that isn't it: the demo's Leave the demo, Get notified and Privacy.
export const CAREERBOT_URL = "https://careerbot.dev";
// The demo's way in (its own deployment and build, mode.ts), from the build's DEMO_URL: the demo's address
// (https://demo.careerbot.dev), in Sigillo dev and prod and inlined by next.config.ts. It's set once the demo is live,
// so careerbot.dev never links to a demo that isn't there: unset, Home has no Open the demo, Questions doesn't offer it
// and /demo on careerbot.dev isn't sent anywhere (next.config.ts).
export const DEMO_URL = process.env.DEMO_URL ? new URL("/demo", process.env.DEMO_URL).href : undefined;
// The public source, on GitHub (AGPL-3.0).
export const SOURCE_URL = "https://github.com/careerbotdev/careerbot";
// Where people on careerbot.dev write for help, or to ask for more AI allowance in the beta (Settings, Budgets).
export const SUPPORT_EMAIL = "team@careerbot.dev";
// Problems with CareerBot itself, for a self-hosted copy (whose own owner runs it, so careerbot.dev's email can't help).
export const ISSUES_URL = `${SOURCE_URL}/issues`;
// Getting help: the footer's link to the docs' Getting help page (in every build), and ⌘K's Contact support, which
// writes to careerbot.dev's people (the demo is careerbot.dev's too) or, on a self-hosted copy, opens a GitHub issue.
export const SUPPORT = {
  page: { label: "Get help", href: "/docs/getting-help" },
  contact: SELF_HOSTED
    ? { label: "Contact support", detail: "Open an issue on GitHub", href: `${ISSUES_URL}/new` }
    : { label: "Contact support", detail: `Email ${SUPPORT_EMAIL}`, href: `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Help with CareerBot")}` },
};

// The headline. The owner picked it (2026-09-30); its last words are marked in amber. The others are kept for a later
// wording test.
export const HEADLINE_LEAD = "Hundreds of job applications. No callbacks.";
export const HEADLINE_MARK = "Let’s fix that.";
export const HEADLINE = `${HEADLINE_LEAD} ${HEADLINE_MARK}`;
export const HEADLINE_OPTIONS = [
  "Hundreds of job applications. No callbacks. Let’s fix that.",
  "You’re not getting called back. CareerBot is here to help.",
  "You’re not getting called back. CareerBot fixes that.",
  "Stop applying into the void.",
];

export const HERO = {
  tag: "Open source",
  subline:
    "CareerBot starts from your work history, not your resume. It shows where you could go next and which roles fit, then writes each application and outreach message from what you really did.",
  cta: "Get notified",
  note: "We’ll email you when the hosted version opens. The source is already on GitHub.",
  joined: "You’re on the list. We’ll email you when the hosted version opens.",
  // Under the waitlist: a way to look around a made-up person's search first (DEMO_URL).
  demo: { label: "Open the demo", note: "A made-up person’s search, no sign-up." },
};

// The head's versions, sized for where they show (tab and search: title about 60 characters, description about 155;
// link previews: title about 60, description about 125).
export const PAGE_TITLE = "CareerBot · Open-source AI job search assistant";
export const SHARE_TITLE = "CareerBot: an open-source AI job search assistant";
export const DESCRIPTION = "CareerBot is an AI job search assistant. It starts from your work history, not your resume, finds roles that fit you, and helps you apply or reach out.";
export const SHARE_DESCRIPTION = "An AI job search assistant that starts from your work history, not your resume, and finds roles that fit you.";

// The other public pages' heads (the layout adds " · CareerBot" to each title); `share` is the shorter description
// for link previews.
export const HEADS = {
  howItWorks: {
    title: "How CareerBot helps with your job search",
    description:
      "Four steps, from your work history to the people who hire: your real wins, roles you’d stand out for, tailored resumes, then apply or write to a person.",
    share: "From your work history to the people who hire: your real wins, roles that fit, tailored resumes, and applying or outreach.",
  },
  openSource: {
    title: "Open source: run your own CareerBot",
    description:
      "CareerBot is open source under the AGPL-3.0. What you need to run your own copy, what it costs, and how it differs from the hosted version.",
    share: "CareerBot is open source under the AGPL-3.0: what you need to run your own copy, and what it costs.",
  },
  pricing: {
    title: "CareerBot pricing",
    description: "CareerBot with its AI included, on your own OpenRouter key, or free to run yourself from the source. AI pauses at your allowance: never a surprise bill.",
    share: "What CareerBot costs: AI included, on your own key, or free to run yourself.",
  },
  questions: {
    title: "Questions about CareerBot",
    description: "How CareerBot differs from a resume builder, whether it gets you a job or makes things up, what it costs, and what happens to your data.",
    share: "What CareerBot does and doesn’t do, how it differs from a resume builder, what it costs, and what happens to your data.",
  },
  changelog: {
    title: "Changelog",
    description: "What’s new, better and fixed in each version of CareerBot, and what to do when you update a copy you run yourself.",
    share: "What’s new, better and fixed in each version of CareerBot.",
  },
};

// The public pages, in the header's and the footer's order, then the docs. A self-hosted copy and the demo have no
// website, only the docs; a self-hosted copy signs in at /, and the demo opens at /demo (mode.ts).
const DOCS_PAGE = { label: "Docs", href: "/docs" };
export const PAGES: readonly { label: string; href: string }[] = WEBSITE
  ? [
      { label: "Home", href: "/" },
      { label: "How it works", href: "/how-it-works" },
      { label: "Open source", href: "/open-source" },
      { label: "Pricing", href: "/pricing" },
      { label: "Questions", href: "/questions" },
      DOCS_PAGE,
    ]
  : [DOCS_PAGE];
export const SIGN_IN_LINK = DEMO ? { label: "Open the demo", href: "/demo" } : { label: "Sign in", href: SELF_HOSTED ? "/" : "/sign-in" };
export const MENU = { open: "Menu", close: "Close" };

// The footer: a line on what CareerBot is for, CareerBot elsewhere (careerbot.dev only: its GitHub, X and LinkedIn,
// as marks), the links in three groups (Product: the pages, then the changelog and the source; Account; Help: getting
// help and, on careerbot.dev, its status), then the licence, Terms and Privacy.
export const FOOTER = {
  description: "Aim at the right roles, tailor every application and start real conversations.",
  elsewhere: [
    { label: "CareerBot on GitHub", href: SOURCE_URL, icon: "github" },
    { label: "CareerBot on X", href: "https://x.com/careerbotdev", icon: "x" },
    { label: "CareerBot on LinkedIn", href: "https://www.linkedin.com/company/careerbotdev", icon: "linkedin" },
  ] as const,
  product: "Product",
  account: "Account",
  help: "Help",
  // careerbot.dev's incident notes (none on a self-hosted copy or the demo).
  status: { label: "Status", href: "/status" },
  changelog: { label: "Changelog", href: "/changelog" },
  source: { label: "Source on GitHub", href: SOURCE_URL },
  licence: "© 2026 CareerBot. Open source under the AGPL-3.0.",
  // careerbot.dev's own pages; the demo, which has none, links to them there.
  terms: { label: "Terms", href: DEMO ? `${CAREERBOT_URL}/terms` : "/terms" },
  privacy: { label: "Privacy", href: DEMO ? `${CAREERBOT_URL}/privacy` : "/privacy" },
};

// The changelog (Changelog.tsx): its heading, the feed, a release's groups, and what a self-hoster reads first.
export const CHANGELOG = {
  heading: "Changelog",
  sub: "What’s new, better and fixed in each version of CareerBot, newest first.",
  rss: { label: "RSS feed", href: "/changelog/rss.xml" },
  new: "New",
  better: "Better",
  fixed: "Fixed",
  selfHost: "If you host your own copy",
  readFirst: "Read before updating",
  howToUpdate: { label: "How to update", href: "/docs/self-hosting/updates#updating" },
};

// Home's call to action after the pains, so a reader who's convinced there can sign up.
export const CTA_BAND = { heading: "Ready to stop applying into the void?", cta: "Get notified" };

// Where it starts: the usual way (the resume you have, polished) beside CareerBot's (your career, from what you
// actually did), then the way from your own words to what you send. Home, after the band.
export const START = {
  heading: ["Most job tools start from your resume.", "CareerBot starts from your career."],
  usual: "They take the resume you already have and polish it. But resumes drift. Over the years a line gets stretched here and rounded up there, until it no longer quite matches what you did.",
  ours: "It works the way a career coach would: it starts from what you actually did, and builds everything else on that.",
  steps: [
    { title: "Your own words", body: "You tell it about each job you’ve had: what you did, and what came of it." },
    { title: "A record you approve", body: "It turns that into a record of what you did. Nothing goes in until you approve it." },
    { title: "Directions", body: "Where you could go next, including moves you hadn’t considered." },
    { title: "What fits, and why", body: "Which companies and roles fit you and which don’t, with scores, reasons and the firm limits you set." },
    {
      title: "Applications from your record",
      body: "A resume, cover letter and outreach message for each role you go after, written from that record. You review everything and send it yourself.",
    },
  ],
};

// Where job searches go wrong: the pains, in the reader's words. `short` is the first sentence, for a phone's list.
export const PAINS = {
  heading: "Where job searches go wrong",
  items: [
    {
      title: "Applying into the void",
      body: "You send application after application and hear nothing back. Not a no. Nothing. And every one takes a little more out of you.",
      short: "You send application after application and hear nothing back.",
    },
    {
      title: "A resume that sells you short",
      body: "It lists duties instead of wins, uses titles nobody searches for, and reads like everyone else’s. You know you’re better than it makes you look.",
      short: "It lists duties instead of wins, uses titles nobody searches for, and reads like everyone else’s.",
    },
    {
      title: "Stuck, and not sure where to go",
      body: "You know you could do more, but you can’t see which roles you’d be great at, or how to get from here to there.",
      short: "You know you could do more, but you can’t see which roles you’d be great at, or how to get from here to there.",
    },
  ],
};

// Why the usual search doesn't work, and what does. General truths about job searching, not claims about CareerBot's
// results.
export const WHY = {
  heading: "Why isn’t your job search working?",
  words: [
    ["Broad.", "Generic.", "Anonymous."],
    ["Aim.", "Tailor.", "Talk."],
  ],
  body: [
    "Most job searches are broad, generic and anonymous: the same resume sent to hundreds of postings, read by nobody who knows your name.",
    "The people who get hired tend to do the opposite. They aim at a few places worth wanting. They show each one exactly what it’s looking for. And they talk to a person.",
  ],
  close: "CareerBot is built to help you do all three.",
};

// The method: four steps, each tied to a pain. How it works has each step in full; Home has the short version. Step 04
// is both paths, with equal weight.
export const METHOD = {
  heading: "Four steps, from your work history to the people who hire",
  steps: [
    {
      n: "01",
      title: "Record what you’ve really done",
      body: "Tell CareerBot what you’ve done, in your own words. It turns that into a record of your real wins, including the ones you forgot to mention, so you never start from a blank page again.",
      short: "Tell CareerBot what you’ve done in your own words, and it keeps a record of your real wins.",
      pain: "A resume that sells you short",
    },
    {
      n: "02",
      title: "Find the roles you’d stand out for",
      body: "Pick the companies you’d be excited to work for. CareerBot watches their openings and tells you which roles you’d stand out for, so your effort goes where it counts.",
      short: "Pick companies worth wanting, and it tells you which of their openings you’d stand out for.",
      pain: "Applying into the void",
    },
    {
      n: "03",
      title: "Tailor each resume and cover letter",
      body: "Every company prizes something different. CareerBot reads each posting and writes your resume and cover letter in that company’s language, leading with what they care about most.",
      short: "It writes each resume and cover letter in that company’s language, leading with what it cares about.",
      pain: "Applying into the void",
    },
    {
      n: "04",
      title: "Get in front of the people who hire",
      body: "Apply through the posting with materials that stand out, or write to the hiring manager, someone on the team or a recruiter. Or both. CareerBot finds the people and drafts a short, specific message from your record. You send it from your own inbox.",
      short: "Apply with materials that stand out, or write to the people who hire. You send everything yourself.",
      pain: "Applying into the void",
    },
  ],
};

// Home's steps: the method in short, a few of its features (each a link to the full list on How it works) and the way
// to the rest.
export const HOME_STEPS = {
  heading: "How CareerBot fixes it",
  sub: "Aim. Tailor. Talk.",
  features: ["Facts you approve", "Directions", "Job board watching", "Requirement check", "Outreach messages", "Follow-ups"],
  more: "See how it works",
};

// For the reader who's lost.
export const HORIZONS = {
  heading: "See where else your experience fits",
  body: "CareerBot looks at everything you’ve done and shows you paths you hadn’t considered, including roles beyond your current title, with what carries over and how to tell that story.",
};

// Two paths into a role, with equal weight, and the product's opinion that most people are too passive. How it works,
// after the four steps.
export const PATHS = {
  heading: "Two paths: Apply and Outreach. Use both.",
  intro:
    "Most job seekers are far too passive. They send an application and wait. CareerBot helps you apply well, and it helps you get a foot in the door on your own terms by writing to the people who hire.",
  paths: [
    {
      title: "Apply",
      body: "Apply through the posting with a resume and cover letter written for that role, and answers to its questions. It works for many people, and CareerBot makes each application as strong as your record allows.",
    },
    {
      title: "Outreach",
      body: "Write to the hiring manager, someone on the team or a recruiter. CareerBot finds them and drafts a short message: who you are, why this role, why you fit, and one small ask. You can write to a company you want even when it has no open role.",
    },
  ],
  note: "CareerBot never sends anything. You apply and send every message yourself: a few thoughtful messages, one person at a time, never a blast.",
};

// What they get: their whole search in one place.
export const PORTAL = {
  heading: "Your whole search in one place",
  intro: "Your record, directions, companies, new roles, applications and outreach, together.",
  items: [
    "A career record that remembers everything you’ve done",
    "Directions matched to your strengths",
    "A watchlist of companies worth wanting",
    "New roles ranked for you as they open",
    "Tailored resumes, cover letters and application answers",
    "The right people to contact, with a message drafted",
    "Every application and outreach tracked, with a nudge to follow up",
  ],
};

// The honesty line: bold, never invented.
export const TRUST = {
  heading: "It writes boldly, from what you really did",
  body: "CareerBot pushes you up, the way a good coach would. But each line shows the facts from your own words it’s built on, and a line with nothing behind it is flagged for you to fix or cut, so you can talk to all of it in an interview.",
};

// Home's two cards under the steps, each leading to the page that says more.
export const CARDS = [
  {
    title: "Open source, yours to run",
    body: "Run your own copy with your own AI keys, and keep your data in your own accounts.",
    link: { label: "About open source", href: "/open-source" },
  },
  {
    title: TRUST.heading,
    body: "CareerBot describes your work boldly, but each line shows what it’s built on, and anything without a basis is flagged.",
    link: { label: "How it works", href: "/how-it-works" },
  },
];

// The features table: everything, grouped, in plain words.
export const TABLE_HEADING = "Everything CareerBot does";
export const TABLE: { area: string; rows: { feature: string; detail: string }[] }[] = [
  {
    area: "Your record",
    rows: [
      { feature: "Stories in your own words", detail: "One per job or project, added or revised any time" },
      { feature: "Facts you approve", detail: "Nothing enters your record without your say-so" },
      { feature: "Insights across jobs", detail: "Work done in different places joined into bigger claims" },
      { feature: "Projects from GitHub", detail: "Read-only, from the repositories you pick" },
    ],
  },
  {
    area: "Where to go",
    rows: [
      { feature: "Directions", detail: "Current, adjacent and stretch paths, with what carries over" },
      { feature: "Goals and limits", detail: "Written once in your words; pay, place and travel pulled out for you to check" },
    ],
  },
  {
    area: "Finding roles",
    rows: [
      { feature: "Company discovery", detail: "Companies that fit your directions, for you to rate" },
      { feature: "Job board watching", detail: "New openings at the companies you care about" },
      { feature: "Fit for every role", detail: "A score for each of your directions" },
      { feature: "Quick review on your phone", detail: "Swipe through companies and roles in a couple of minutes" },
    ],
  },
  {
    area: "Applying",
    rows: [
      { feature: "Tailored resumes", detail: "Written in the posting’s language; each line shows what it’s built on" },
      { feature: "Cover letters and answers", detail: "For the application questions too" },
      { feature: "Requirement check", detail: "Where you’re strong, partial or thin for each posting" },
      { feature: "PDF, Word and Google Docs", detail: "Docs kept in step with each new version" },
    ],
  },
  {
    area: "Outreach",
    rows: [
      { feature: "People to contact", detail: "The hiring manager, the team and recruiting" },
      { feature: "Outreach messages", detail: "Who you are, why this role, why you fit, one small ask" },
      { feature: "No opening needed", detail: "Write to a company you want even without an open role" },
    ],
  },
  {
    area: "Following through",
    rows: [
      { feature: "Pursuits", detail: "Each application and outreach: status, timeline and next step" },
      { feature: "Follow-ups", detail: "Reminders and drafts when an application or outreach goes quiet" },
      { feature: "What’s working", detail: "Which directions, resumes and paths get replies" },
    ],
  },
  {
    area: "Your control",
    rows: [
      { feature: "Open source", detail: "Run your own copy for free; the source is on GitHub" },
      { feature: "Your own keys and models", detail: "OpenRouter for AI, Apollo for company data" },
      { feature: "Budgets", detail: "Monthly caps; nothing paid runs until you set one, and most paid steps show their cost first" },
      { feature: "Hosted version", detail: "Coming: nothing to run" },
    ],
  },
];

// How it works: the page's heading and the line under it.
export const HOW_IT_WORKS = {
  heading: "How CareerBot helps with your job search",
  sub: "It learns your work history, finds roles that fit you, and gets you ready to apply or write to the people who hire. Or both.",
};

// Open source: what the AGPL release is and where the source is, what running it takes, and how a copy of your own
// differs from the hosted version.
export const OPEN_SOURCE = {
  heading: "Open source, yours to run",
  sub: "CareerBot is open source under the AGPL-3.0. Run your own copy with your own AI keys, and keep your data in your own accounts.",
  licence: {
    heading: "The licence",
    body: [
      "The AGPL-3.0 lets you use, change and share CareerBot. If you run a changed copy for other people, you share your changes with them under the same licence.",
      "The source is public on GitHub.",
    ],
    source: { label: "View the source on GitHub", href: SOURCE_URL },
  },
  needs: {
    heading: "What you need to run it",
    note: "The self-hosting guide walks through each step.",
    guide: { label: "Read the self-hosting guide", href: "/docs/self-hosting" },
    items: [
      { title: "An OpenRouter key", body: "Required. It’s how CareerBot reaches the AI models. You pick the models and pay OpenRouter for what you use." },
      { title: "An Apollo key", body: "Optional. It’s how CareerBot finds companies and the people to contact for you; without it, you add them yourself. You pay Apollo for what you use." },
      {
        title: "Convex, for your data",
        body: "Use Convex’s free cloud plan, the easiest way to run a copy just for you, or run Convex yourself, since it’s open source too.",
      },
      { title: "A place to run it", body: "Prebuilt Docker images with Docker Compose, on your computer, Coolify, Dokploy or any Docker host, or deploy to Cloudflare." },
      { title: "A way to sign in", body: "A username and password, with nothing to set up. Google or GitHub sign-in is optional." },
    ],
    optional: "Optional: a Brave Search key, to find job boards a company’s website doesn’t link to.",
  },
  compare: {
    heading: "How it differs from the hosted version",
    columns: ["Your own copy", "Hosted version"],
    rows: [
      { label: "When", own: "Available now.", hosted: "Comes later, and is invite-only while it’s tested." },
      { label: "Cost", own: "Free to run. You pay for OpenRouter and Apollo usage, and for Convex beyond its free plan.", hosted: "Paid. We’ll share pricing before it opens." },
      { label: "Running it", own: "Install the Docker image or deploy to Cloudflare, and set up Convex.", hosted: "Nothing to run." },
      { label: "Your data", own: "Lives in your own accounts.", hosted: "Stored with Convex and hosted on Cloudflare, in the United States." },
    ],
  },
  closing: { heading: "Hear when the hosted version opens.", cta: "Get notified" },
};

// Questions, all of them on their page; Home shows the first of them (HOME_QUESTIONS) and the way to the rest.
export const FAQ = [
  {
    q: "Will this get me a job?",
    a: "No tool can promise that. CareerBot is built to put your effort where it counts: better targets, stronger applications and real conversations.",
  },
  {
    q: "How is this different from a resume builder?",
    a: "Most resume tools start from the resume you already have and polish it. CareerBot starts from your career: you tell it about each job you’ve had, in your own words, and it turns that into a record you approve. From there it suggests directions, shows which companies and roles fit you and why, and writes a resume, cover letter and outreach message for each role from that record. It works the way a career coach would, and you review everything.",
  },
  {
    q: "Does it make things up?",
    a: "It’s built not to. It describes your work boldly, in the words employers use, from the record you approved, and each line shows the facts it’s built on. AI still slips sometimes, so a line with nothing behind it is flagged for you to fix or cut before anything goes out.",
  },
  {
    q: "Should I still apply through the portal?",
    a: "Often, yes. Applying with a resume and cover letter written for the role works for many people, and some companies only hire that way. Just don’t stop there and wait: a short message to the hiring manager, someone on the team or a recruiter puts you in front of a person. CareerBot helps with both, and you can do both for the same role.",
  },
  {
    q: "Can it apply or write to people for me?",
    a: "No. CareerBot never sends anything. It gets your application and your messages ready, and you send them yourself, from the posting or your own inbox: a few thoughtful messages, never a blast.",
  },
  {
    q: "What does it cost?",
    a: "The hosted version is $19 a month with its AI included, or $9 a month on your own OpenRouter key; AI pauses at your allowance, so there’s never a surprise bill, and you can top up. The open-source version is free to run: you pay for the AI and company data you use, and for Convex beyond its free plan.",
  },
  {
    q: "What happens to my data?",
    a: "It’s used only for your own search. It isn’t sold, used for advertising or shared with employers. The AI models that write for you see the parts they need, and a copy you run yourself keeps everything in your own accounts.",
  },
  {
    q: "When can I use it?",
    a: "Now, if you run your own copy: the source is on GitHub. Join the waitlist and we’ll email you when the hosted version opens.",
  },
];
export const QUESTIONS = { heading: "Questions", all: "All questions" };

// Pricing (Pricing.tsx): the page's heading, Home's line under it, a price's period, running it yourself, and the notes
// under the plans.
export const PRICING = {
  heading: "Pricing",
  sub: "No surprise bills.",
  all: "See pricing",
  free: "Free",
  per: { month: "a month", year: "a year" },
  yourself: {
    name: "Run it yourself",
    summary: "The same CareerBot on your own computer or server, from the source on GitHub.",
    features: ["Your own AI and company data keys", "Everything stays in your own accounts", "Open source under the AGPL-3.0"],
  },
  topUps: (amounts: string) => `Need more AI? Top up with ${amounts} from Settings; it lasts until it’s used. Prices are in US dollars; cancel any time.`,
  invite: "Sign-ups are by invitation for now. Join the waitlist below and we’ll email you when there’s room.",
  open: "Choose a plan to sign up. You pay through Stripe, and can cancel any time.",
  choose: (name: string) => `Choose ${name}`,
};
// Questions' way to try it (DEMO_URL), before When can I use it?, while the demo is live.
export const DEMO_QUESTION = {
  q: "Can I try it first?",
  a: "Yes. The demo shows a made-up person’s search, with her record, resumes, letters and outreach. It needs no sign-up, and nothing you change is saved.",
  link: "Open the demo",
};
export const HOME_QUESTIONS = ["Will this get me a job?", "What does it cost?", "What happens to my data?"].map((q) => FAQ.find((x) => x.q === q)!);

export const CLOSING = { heading: "Stop applying into the void.", cta: "Get notified" };

// The sign-in page: the hosted version is invite-only while it's tested.
export const SIGN_IN = {
  heading: "Sign in",
  // Under the sign-in buttons on careerbot.dev: signing in accepts the terms (Terms.tsx).
  agree: { before: "By continuing you agree to the", and: "and", after: "." },
  tag: "Invite only",
  body: "The hosted version of CareerBot is invite-only while we test it. Sign in with the account you were invited with.",
  waitlist: { ask: "Not invited?", link: "Get notified when it opens" },
  // Someone signed in with an account that isn't invited.
  notInvited: {
    heading: "This account isn’t invited yet",
    body: "Join the waitlist and we’ll email you when the hosted version opens.",
    other: "Try another account",
  },
  // Sign-ups by waitlist: anyone may ask in, and is let in by hand.
  waitlisted: {
    heading: "CareerBot lets people in from its waitlist",
    body: "Join it with this email and we’ll write when you’re in.",
  },
  // Sign-ups open: anyone may sign up, from the pricing page with a plan chosen (it's paid next, through Stripe).
  open: {
    tag: "Open to everyone",
    heading: "Sign up or sign in",
    body: "Use Google or GitHub. Your record, stories and resumes stay yours.",
    plan: (name: string, price: string | null) => (price ? `Your plan: ${name}, ${price}. You pay through Stripe next.` : `Your plan: ${name}, free.`),
    change: "Change plan",
  },
};

// An invite's page (/invite/<token>; InviteScreen): what the beta is, then the ways to sign in. included: what comes
// with it, the AI each month first. Its other states: expired, withdrawn, used, or no invite at that link; and a
// refused sign-in: the account they came back with isn't the invited one, or it's suspended.
export const INVITE = {
  heading: "You’re invited",
  body: (email: string) => `CareerBot’s hosted version is invite-only while we test it. Sign in with the Google or GitHub account for ${email}.`,
  claimBody: "CareerBot’s hosted version is invite-only while we test it. Enter the email you use with Google or GitHub, then sign in below.",
  // Without AI included (no CareerBot AI here, or a plan where they bring their own key), it runs on their own OpenRouter
  // key and OpenRouter bills them for it. price: the plan's ("$19 a month"), paid through Stripe once they're in; null:
  // free.
  included: (allowance: string | null, price: string | null = null) => [
    allowance ? `AI included, up to ${allowance} a month` : "The AI runs on your own OpenRouter key, and OpenRouter bills you for it",
    price ? `${price}, paid through Stripe once you’re in` : allowance ? "No card and no charge" : "No charge from CareerBot",
    "Your record, stories and resumes stay yours",
  ],
  expired: { heading: "This invite has expired", body: "Invites last 14 days. Ask the person who invited you for a new link. Already signed up? Sign in with the account you used." },
  revoked: { heading: "This invite was withdrawn", body: "Ask the person who invited you if you think that’s a mistake. Already signed up? Sign in with the account you used." },
  accepted: { heading: "This invite has been used", body: "Sign in with the account you signed up with." },
  unknown: { heading: "This invite link doesn’t work", body: "It may have been replaced by a newer link. Ask the person who invited you for the latest one." },
  wrongAccount: (invited: string, used: string | null) => ({
    heading: "That isn’t the invited account",
    body: `This invite is for ${invited}${used ? `, and you signed in as ${used}` : ""}. Sign in with the Google or GitHub account for ${invited}.`,
  }),
  suspended: { heading: "This account is suspended", body: `Write to ${SUPPORT_EMAIL} if you think that’s a mistake.` },
  other: "Try another account",
};

// The demo (DEMO_URL; src/app/demo): its entry page, where Open the demo signs the visitor in as the made-up person at
// once (a refusal says why: the demo is busy, or there's none here); the banner over the app; and what an action says
// there instead of happening.
export const DEMO_ENTRY = {
  tag: "No sign-up",
  heading: "Demo",
  body: "Renata Alvarez is a made-up ICU nurse moving into clinical operations. CareerBot read her stories and wrote her record, resumes, letters and outreach. Look at anything; nothing you change is saved.",
  open: "Open the demo",
  opening: "Opening",
  detail: "Opens Renata Alvarez’s search, signed in as her, with no account. Nothing you change is saved.",
  failed: "The demo didn’t open. Try again.",
  own: { ask: "Want your own?", link: "Get notified when it opens" },
};
export const DEMO_BANNER = {
  title: "Demo: a fictional person’s search",
  // The person shown: the demo workspace's name (Renata Alvarez), or a story's fixtures' person.
  body: (person: string) => `${person} is made up, and nothing you change is saved.`,
  leave: "Leave the demo",
  leaveShort: "Leave",
  detail: "Signs you out of the demo and goes to careerbot.dev.",
};
export const DEMO_REFUSAL = { message: "This is a demo, so nothing can be changed", action: "Get notified" };
