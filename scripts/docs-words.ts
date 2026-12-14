// The plain words the docs use for the system map (docs/architecture/model.c4), whose titles and labels use the
// builders' words. scripts/docs-gen.ts joins these to the map and writes src/app/docs/reference.json; it fails when the
// map has a screen, an AI step or an input with no words here, or words here name something the map no longer has.
// Each AI step's `reads` is keyed by the label of its input in model.c4, exactly; null leaves an input out (bookkeeping
// that tells the person nothing). Second person, plain words, no internal names: scripts/docs-check.ts checks.

export type ScreenWords = {
  name: string;
  // The model.c4 screen elements this covers (the last part of their id).
  elements: string[];
  // Its addresses in the app.
  paths: string[];
  // The src/app folders whose actions belong to it.
  folders: string[];
};

// The docs' screen keys, in the order the docs list them. Each has its Using page at /docs/using/<key>.
export const SCREENS: Record<string, ScreenWords> = {
  // Today, with the sign-in and careerbot.dev's invite link (/invite/<token>) it shows signed out.
  today: { name: "Today", elements: ["today", "inviteScreen"], paths: ["/", "/sign-in"], folders: ["src/app/today"] },
  review: { name: "Review", elements: ["reviewScreen"], paths: ["/review"], folders: ["src/app/review"] },
  pursuits: {
    name: "Pursuits",
    elements: ["pursuitsScreen", "rolesScreen", "roleScreen", "pursuitScreen"],
    paths: ["/pursuits"],
    folders: ["src/app/pursuits", "src/app/roles"],
  },
  companies: { name: "Companies", elements: ["companiesScreen"], paths: ["/companies"], folders: ["src/app/companies"] },
  resumes: { name: "Resumes", elements: ["resumeScreen"], paths: ["/resumes"], folders: ["src/app/resumes"] },
  record: {
    name: "Record",
    elements: ["narrativesScreen", "recordScreen", "insightsScreen"],
    paths: ["/record/story", "/record/roles", "/record/projects", "/record/education", "/record/skills", "/record/tools", "/record/certifications", "/record/breaks", "/record/insights"],
    folders: ["src/app/record"],
  },
  goals: { name: "Goals", elements: ["goalsScreen"], paths: ["/goals", "/goals/directions", "/goals/limits", "/goals/taste"], folders: ["src/app/goals"] },
  reports: { name: "Reports", elements: ["reportsScreen"], paths: ["/reports"], folders: ["src/app/reports"] },
  // The Activity panel, opened from the frame on every screen; its parts are shared ones (src/components).
  activity: { name: "Activity", elements: [], paths: [], folders: [] },
  // With /connect, where a chat app sends someone to allow it (Settings, Connections, Chats).
  settings: { name: "Settings", elements: ["settingsScreen", "compareScreen", "connectScreen"], paths: ["/settings", "/connect"], folders: ["src/app/settings", "src/app/connect"] },
  // The frame around every signed-in screen: the sidebar, ⌘K, the bar on a phone.
  shell: { name: "The frame", elements: ["shell"], paths: [], folders: ["src/app/shell"] },
};

// The website's screens, the docs themselves, the changelog and the demo's way in: not part of the app the docs describe.
export const WEBSITE_SCREENS = ["website", "howItWorksScreen", "openSourceScreen", "questionsScreen", "privacyScreen", "termsScreen", "statusScreen", "docsScreen", "changelogScreen", "demoEntry"];

export const STAGES = [
  { id: "stories", name: "Your stories", line: "Reading what you wrote into roles you can approve." },
  { id: "record", name: "Your record", line: "Reading across your stories and what you approved." },
  { id: "goals", name: "Your goals", line: "Turning what you want into directions and limits." },
  { id: "companies", name: "Companies", line: "Sorting and filling in the companies a search finds." },
  { id: "roles", name: "Roles", line: "Deciding which roles deserve your time." },
  { id: "writing", name: "Writing", line: "Everything written under your name." },
] as const;

export type StageId = (typeof STAGES)[number]["id"];

export type StepWords = {
  name: string;
  // null: outside the order (Settings' tools that never touch the record).
  stage: StageId | null;
  starts: string;
  may: string;
  mayNot: string;
  reads: Record<string, string | null>;
};

// Inputs read without a filter tag that are public information about a company or a role (the last part of the
// model.c4 element's id): their filter is "public".
export const PUBLIC_SOURCES = ["tPostings", "tPostingTexts", "tCompanies", "companyWebsites", "jinaReader", "braveSearch"];

const RECORD_FOR_WRITING = "Your roles, projects, context, insights, skills and directions";
const RECORD_LABEL = "approved roles, projects, context, insights, skills and directions that count";
const STORIES_FOR_WRITING = "Your stories, whole, to write from and quote";
const STORIES_LABEL = "their stories, whole, to write from and quote";
const TASTE = { "enabled Taste preferences": "The writing preferences you saved and have switched on, for emphasis and wording only" };
const GOALS_LABEL = "the goals story in their own words, as framing, never quoted";
const GOALS_WORDS = "Your goals story, in your own words, for what you want next; never quoted";

// AI steps in the map that don't run now (they only ever worked on facts): left out of the docs.
export const STEPS_OFF = ["rework", "storyUpdate", "duplicatesStep", "sameWorkStep", "resumeLine"];

// Every AI step a person meets, in the docs' order: by stage, then the two outside it.
export const AI_STEPS: Record<string, StepWords> = {
  extract: {
    name: "Read a story",
    stage: "stories",
    starts: "You choose Read on a story.",
    may: "Propose roles (employer, title, dates, skills and tools) and background, each with the words it came from.",
    mayNot: "Take a role from any story but this one, or invent an employer, title or date.",
    reads: {
      "the one career story": "The story being read",
      "confirmed roles": "Your roles",
      "proposed roles, as a do-not-repeat list": "Roles already waiting in Review, so it doesn’t repeat them",
      "their other stories, background only": "Your other stories, for background only",
      "confirmed directions and limits": "Your directions and limits",
    },
  },
  revision: {
    name: "Read the changes",
    stage: "stories",
    starts: "You choose Read on a story that was read before.",
    may: "Propose new roles and background from what changed.",
    mayNot: "Change a role you approved without your okay.",
    reads: {
      "the version last read and the revised version": "The version it read before, and the new one",
      "their other stories, background only": "Your other stories, for background only",
      "confirmed roles": "Your roles",
      "proposed roles, as a do-not-repeat list": "Roles already waiting in Review, so it doesn’t repeat them",
    },
  },
  followups: {
    name: "Follow-up questions",
    stage: "stories",
    starts: "You choose Suggest questions on Review.",
    may: "Ask a few short questions where an answer would add or change a resume line, each pointing at the passage it asks about.",
    mayNot: "Ask again what you set aside.",
    reads: {
      "approved record": "Your record",
      "their stories, whole, as the evidence": "Your stories, whole",
      "already asked, answered or set aside": "Questions already asked, answered or set aside",
      "approved projects": "Your projects",
    },
  },
  check: {
    name: "Check for disagreements",
    stage: "stories",
    starts: "You choose Check for disagreements on Record, or Look for conflicts on Review.",
    may: "Ask which version is right when a story and your roles disagree.",
    mayNot: "Pick one for you.",
    reads: {
      "approved roles; answered questions": "Your roles, and answers you’ve given",
      "every story they have not rejected": "Every story you haven’t rejected",
    },
  },
  insights: {
    name: "Insights",
    stage: "record",
    starts: "After a story is read or you approve a role or project, and when you choose Find new insights.",
    may: "Propose what’s true of you across roles and projects, each quoting the words of your stories it rests on.",
    mayNot: "Bring back an insight you rejected, or quote words that aren’t in your stories.",
    reads: {
      "approved roles, context, directions": "Your roles, background and directions",
      "their stories, whole, as the evidence": "Your stories, whole",
      "approved and pending (do not repeat); rejected with reasons": "Insights you approved, still to review or rejected, so it doesn’t repeat them",
      "approved projects": "Your projects",
    },
  },
  gatherSkills: {
    name: "Gather skills",
    stage: "record",
    starts: "After a story is read or you approve a role or project, and when you choose Gather on Skills.",
    may: "Propose each skill, tool and certification once, with where your roles, projects and stories show it, and offer near-duplicates as merges.",
    mayNot: "Bring back a skill you rejected, in any spelling, or change one you approved beyond adding where it shows.",
    reads: {
      "approved roles that count: their skills and tools": "The skills and tools of your roles",
      "approved projects: their stack and languages": "The stack and languages of your projects",
      "their stories, whole, to find skills and certifications in": "Your stories, whole, to find skills and certifications in",
      "approved (settled) and awaiting-review skills, tools and certifications": "Skills, tools and certifications you approved or that are waiting in Review",
      "rejected ones with reasons": "Skills you rejected, with your reasons",
    },
  },
  readProject: {
    name: "Read a project",
    stage: "record",
    starts: "You choose GitHub repositories to read on Projects, or Read again on a project.",
    may: "Propose the project and write its story in your voice from what the repository shows, for you to edit like any story.",
    mayNot: "Fetch anything that looks secret, like .env files, keys or certificates, or overwrite a project’s story you already have. It can open that one repository and nothing else.",
    reads: {
      // The GitHub connection it reads with: access, not something it reads about you.
      "their installation": null,
      "git trees, file contents, commits, languages": "The repository: its files, history and languages",
      "the story so far, from the parts already read": "For a big repository, the story written so far from the parts already read",
    },
  },
  goalsRead: {
    name: "Read my goals",
    stage: "goals",
    starts: "You choose Read my goals.",
    may: "Propose directions, and limits as clear values you can check and correct.",
    mayNot: "Assume a limit you didn’t state. It leaves out anything it would have to guess.",
    reads: {
      "the goals narrative": "Your goals story",
      "approved roles": "Your roles",
      "their stories, whole": "Your stories, whole",
      "approved directions and limits (kept as settled)": "Your directions and limits, kept as they are",
      "rejected directions and limits": "Directions and limits you rejected",
    },
  },
  limitRule: {
    name: "Filters from wording",
    stage: "goals",
    starts: "You edit a limit’s wording.",
    may: "Set the limit’s filters to match what it now says.",
    mayNot: "Read your goals story for it.",
    reads: {
      "the limit’s own wording": "That limit’s wording, and nothing else",
    },
  },
  directionsStep: {
    name: "Directions and search criteria",
    stage: "goals",
    starts: "You choose Fill in or Suggest more on Goals.",
    may: "Fill in each direction’s positioning, target titles, the market’s words for the work, which stories carry over, and its search criteria. Suggest new directions.",
    mayNot: "Overwrite anything you approved.",
    reads: {
      "approved record, insights, limits, directions": "Your record, insights, limits and directions",
      "their stories, whole, as the evidence": "Your stories, whole",
      "rejected and pending directions (do not repeat)": "Directions you rejected or haven’t reviewed yet, so it doesn’t repeat them",
      "approved projects": "Your projects",
    },
  },
  screening: {
    name: "Screen companies",
    stage: "companies",
    starts: "After each company search.",
    may: "Sort companies into places to work and non-employers: recruiters, job boards, associations, government, schools, media and investors.",
    mayNot: "Delete anything. You can restore a company it set aside.",
    reads: {
      "name and website only": "Each company’s name and website",
    },
  },
  enrich: {
    name: "Fill in companies",
    stage: "companies",
    starts: "After a company search, or when you choose Fill in details, Check again or Check all again; and after the daily roles check finds roles matching your titles opened or closed at a company, unless Update fit as roles change is off.",
    may: "Add what each company builds, its size and its fit, and find its job board.",
    mayNot: "Spend Apollo credits past the credits you set aside each month.",
    reads: {
      "public hostnames only; every redirect re-checked": "The company’s website",
      "blocked sites only; public company URL only": "The company’s website",
      "approved directions (titles, positioning, criteria) and approved limits": "Your directions and limits",
      "companies they turned down, and why, as preferences": "Companies you turned down, and why, as preferences",
    },
  },
  webDiscovery: {
    name: "Find companies on the web",
    stage: "companies",
    starts: "When you choose Find companies without an Apollo key, or with Finding companies set to Apollo + AI.",
    may: "Find up to 15 companies for each direction that fit it, hiring or not, and up to 15 hiring for its titles now, each with the page it was seen on.",
    mayNot: "Keep anything it says about a company beyond its name and website, or bring back a past employer or a company you turned down.",
    reads: {
      "approved directions (name, positioning, titles, industries, sizes) and approved limits (seniority, location, companies, work they avoid)": "Your directions and limits",
      "companies they turned down, never found again (while Learn from your ratings is on)": "Companies you turned down, so they aren’t found again",
      "job-board site searches for a direction’s titles": "Public job boards, searched for your directions’ titles",
      "a board’s page, for the company’s website": "A job board’s page, for the company’s website",
      "a named company’s own site, for its name": "The website of a company you named, for its name",
      "a named company’s site that turns away direct requests; public URL only": "The website of a company you named, for its name",
    },
  },
  sortRoles: {
    name: "Sort roles",
    stage: "roles",
    starts: "Once the descriptions of newly found roles are all in.",
    may: "Decide which of your directions a role could be for, leaning toward including it.",
    mayNot: "Judge how well it fits. That’s the next step.",
    reads: {
      "approved directions: name, approved positioning, approved target and criteria titles": "Your directions: their names, positioning and titles",
      "role titles; for the backtest, the first ranking’s verdicts (never written)": "Each role’s title",
      "descriptions without the text the company repeats across its postings": "Each role’s description, without what its company repeats in every posting",
      "company name": "The company’s name",
    },
  },
  rankRoles: {
    name: "Rank roles",
    stage: "roles",
    starts: "Right after sorting.",
    may: "Rate the role for each direction as strong, some, weak or none, with a score from 0 to 100 and a reason in plain words.",
    mayNot: "Predict whether you’ll be hired. The score says how much of your time the role deserves.",
    reads: {
      "approved projects (dates, linked role, summary, stack), compact, for For you and the stretch": "Your projects",
      "approved directions (only approved positioning, titles, vocabulary and criteria) and approved limits (Eligibility with its fields)": "Your directions and limits",
      "the roles claimed, each with the directions the sort passed it to that have no verdict yet": "Each role, and the directions the sort passed it to",
      "their whole descriptions without what the company repeats": "Each role’s whole description, without what its company repeats in every posting",
      "company name and one-line summary": "The company’s name and one-line summary",
      "approved roles (employer, title, dates, skills), compact, for the brief’s For you and the stretch; under v2 their years of work from those roles’ dates": "Your roles and your years of work",
      "their stories, whole, first in the prompt": "Your stories, whole",
      [GOALS_LABEL]: GOALS_WORDS,
      "the rubric: whether to count the stretch": "Whether to count how big a stretch a role is",
      "roles they turned down, and why, as preferences, never limits": "Roles you turned down, and why, as preferences, never as limits",
    },
  },
  tasteSample: {
    name: "Read a writing sample",
    stage: "writing",
    starts: "You choose Analyze sample in Taste.",
    may: "Suggest choices about emphasis and phrasing that you can review, change or dismiss.",
    mayNot: "Save a preference for you, read your career record or treat the sample as evidence about you.",
    reads: {
      "the chosen writing sample": "The sample you chose, with email addresses, phone numbers and links masked",
    },
  },
  referenceStyle: {
    name: "Learn resume style",
    stage: "writing",
    starts: "You choose Learn style or Refresh style in Layout.",
    may: "Describe the rhythm and structure of your sample and apply them to fictional examples.",
    mayNot: "Use the sample as evidence about you, add it to your record or edit your Google Doc.",
    reads: {
      "temporary reference text with contact details scrubbed": "The resume sample you chose, with email addresses, phone numbers and links masked",
    },
  },
  compareStyle: {
    name: "Compare resume style",
    stage: "writing",
    starts: "You choose Compare style in Layout.",
    may: "Show the same accomplishment with and without your reference style.",
    mayNot: "Change a saved resume or use the reference as a source of facts.",
    reads: {
      "current stories for one quoted passage": "Your stories, to pick one passage to quote",
      "enabled writing traits and invented examples": "The writing traits you enabled and fictional examples",
    },
  },
  resume: {
    name: "Resume",
    stage: "writing",
    starts: "You choose Write, Write again or Update all on Resumes, Write the resume or Rewrite on Goals, or Tailor a resume on a direction or a role.",
    may: "Write a base resume, one for each direction and one tailored to a role, from your stories, each line quoting the words it rests on, with how well you cover each requirement: strong, partial or thin.",
    mayNot: "Claim what your stories don’t say. Words it can’t find in a story are never kept as a line’s basis.",
    reads: {
      ...TASTE,
      "their stories, whole, as their own account to write from": "Your stories, whole, as your own account to write from",
      "enabled writing traits and invented examples": "The writing traits you enabled and fictional examples",
      [GOALS_LABEL]: GOALS_WORDS,
      "approved skills, tools and certifications that count (the only skills a resume lists; roles’ own skill lists are not sent)": "Your skills, tools and certifications",
      "approved roles, insights, context": "Your roles, insights and background",
      "approved career breaks, with the reason in their words": "Your career breaks, with the reason in your words",
      "the length to write to: the resume’s own, else the record’s (a tailored one: its direction’s), as a target (bullets per role and in all, skills 12 to 20)": "The length to write to",
      "how each role is placed (resumePlacement.ts): the record’s fold or leave-out, then the resume’s own override; a role left out, or folded with its lines left out, gets no lines; a fold that keeps its lines is told it belongs to its target":
        "How each role shows on this resume: a role left out, or folded with its lines left out, gets no lines",
      "approved positioning (direction and tailored resumes)": "The direction’s positioning, for a direction or tailored resume",
      "the direction resume a tailored one starts from, with the passages each line rests on; the passages behind the lines pinned on the current version, which the new one writes a line from": "For a tailored resume, the direction resume it starts from; and the passages behind the lines you pinned, so the new version keeps them",
      "approved projects (name, link, dates, linked role), inside the role they are linked to or under Projects": "Your projects",
      "the role tailored to: title and place": "For a tailored resume, the role’s title and place",
      "the company of the role tailored to": "For a tailored resume, the role’s company",
      "the role’s description, as read": "For a tailored resume, the role’s description",
      "tailoring to a role at the company they work at now (internalMove.internalAt: their own answer on its pursuit, else approved roles with no end there): written for colleagues who can check it, with no title offered for the roles they hold there; Write it for this resume on a tailored resume is told the same": "For a resume tailored to a role at the company you work at now, whether its pursuit is an internal move",
    },
  },
  letter: {
    name: "Cover letter",
    stage: "writing",
    starts: "You choose Write a cover letter in a pursuit.",
    may: "Write a first-person letter from your stories, each paragraph quoting the words it rests on. Your edits become a new version.",
    mayNot: "Write one before a resume is tailored to the role, or once the pursuit was sent.",
    reads: {
      ...TASTE,
      "the confirmed posting": "The job description saved with this pursuit, when you confirmed one",
      "additional pages of the same record": null,
      [RECORD_LABEL]: RECORD_FOR_WRITING,
      [STORIES_LABEL]: STORIES_FOR_WRITING,
      [GOALS_LABEL]: GOALS_WORDS,
      "the resume tailored to its role, arranged as it shows (or as sent)": "The resume tailored to the role, or the one you sent",
      "the pursuit: role, company, direction, what was sent": "The pursuit: its role, company, direction and what you sent",
      "the role: place": "The role’s place",
      "its description as the AI reads it": "The role’s description",
      "the company summary": "The company’s summary",
      "their name, to sign it": "Your name, to sign it",
    },
  },
  ask: {
    name: "Ask about this role",
    stage: "writing",
    starts: "You ask a question in a pursuit.",
    may: "Answer application questions in the first person, ready to paste, quoting your stories, and say when your stories don’t support something.",
    mayNot: "Claim what your stories don’t support. Anything new you tell it is kept as a note story of yours.",
    reads: {
      ...TASTE,
      "the confirmed posting": "The job description saved with this pursuit, when you confirmed one",
      "additional pages of the same record": null,
      [RECORD_LABEL]: RECORD_FOR_WRITING,
      [STORIES_LABEL]: STORIES_FOR_WRITING,
      [GOALS_LABEL]: GOALS_WORDS,
      "the conversation so far and their latest message": "The conversation so far and your latest message",
      "the resume tailored to its role, arranged as it shows (or as sent)": "The resume tailored to the role, or the one you sent",
      "the pursuit: role, company, what was sent": "The pursuit: its role, company and what you sent",
      "the role: place": "The role’s place",
      "its description as the AI reads it": "The role’s description",
      "the company summary": "The company’s summary",
      "on an internal move, what they approved about the pursuit and the people who back them": "On an internal move, what you approved about the pursuit and the people who back you",
      "sorting What you know: the title, company and the items already sorted": "When sorting What you know: the pursuit’s title and company, and the items already sorted",
    },
  },
  outreach: {
    name: "Outreach",
    stage: "writing",
    starts: "You choose Draft a message for a person in a pursuit.",
    may: "Draft a short outreach message signed with your name: who you are, why this role, why you fit, and one small ask, for you to send from your own email.",
    mayNot: "Send anything. You send it, then mark it sent.",
    reads: {
      ...TASTE,
      "the confirmed posting": "The job description saved with this pursuit, when you confirmed one",
      "additional pages of the same record": null,
      [RECORD_LABEL]: RECORD_FOR_WRITING,
      [STORIES_LABEL]: STORIES_FOR_WRITING,
      [GOALS_LABEL]: GOALS_WORDS,
      "who it’s to: name, title, group, likely hiring manager; the others already written to there": "Who it’s to: their name, title, group and whether they’re likely the hiring manager; who else you already wrote to there",
      "the pursuit: role, company and when it was applied to": "The pursuit: its role, company and when you applied",
      "the role’s description as the AI reads it": "The role’s description",
      "the company summary": "The company’s summary",
      "their name, to sign it": "Your name, to sign it",
    },
  },
  followUpWriter: {
    name: "Follow-ups",
    stage: "writing",
    starts: "A follow-up is due after a quiet application or an interview, and you choose Write the follow-up in its pursuit or Write follow-up on Today.",
    may: "Draft a short follow-up email signed with your name, for you to send from your own email.",
    mayNot: "Send anything. You send it, then mark it sent.",
    reads: {
      ...TASTE,
      "the confirmed posting": "The job description saved with this pursuit, when you confirmed one",
      "additional pages of the same record": null,
      [RECORD_LABEL]: RECORD_FOR_WRITING,
      [STORIES_LABEL]: STORIES_FOR_WRITING,
      [GOALS_LABEL]: GOALS_WORDS,
      "where the application stands: status, dates, timeline": "Where your application stands: its status, dates and timeline",
      "follow-ups already sent": "Follow-ups you already sent",
      "who it’s to, and outreach already sent to them": "Who it’s to, and what you already sent them",
      "the role’s description as the AI reads it": "The role’s description",
      "their name, to sign it": "Your name, to sign it",
    },
  },
  lineCheck: {
    name: "Check against your stories",
    stage: "writing",
    starts: "You choose Check against your stories on a resume line you put in your own words.",
    may: "Say whether your words say only what the stories the line rests on support, and which words go beyond them.",
    mayNot: "Change your words. It only answers.",
    reads: {
      "the stories the line (or the resume, for the summary) cites, whole, as they read now, with the passages it quotes": "The stories the line rests on, as they read now (for the summary, the stories the whole resume rests on)",
      "their words and where the line sits": "Your words, and where the line sits",
      // Which lines are being checked: bookkeeping for the run.
      "which lines are being checked": null,
    },
  },
  resumePart: {
    name: "Rewrite a summary or bullet",
    stage: "writing",
    starts: "You choose Rewrite summary or Rewrite bullet on a resume, with optional guidance.",
    may: "Suggest new wording for that part only, using the resume model and voice, with Keep, Discard and wording history.",
    mayNot: "Claim what your stories don’t say, rewrite unrelated lines, keep a draft once a story it rests on changed, or alter a sent application snapshot.",
    reads: {
      "additional pages of the same record": null,
      ...TASTE,
      "their stories, whole, as they read now, and the passages the summary or chosen bullet rests on": "Your stories as they read now, and the passages that summary or bullet rests on",
      "visible wording, saved posting and original entry identity, draft context only": "The wording you see, including your edits, and the saved posting as context rather than factual authority",
      "approved positioning for the chosen direction": "The direction’s approved positioning",
      "voice and presentation settings for the chosen resume": "This resume’s voice and presentation settings",
      "enabled writing traits and invented examples": "The writing traits you enabled and fictional examples",
      "one pending part rewrite; cancelled or stale work cannot replace a newer draft": null,
    },
  },
  reviseResume: {
    name: "Revise a resume by conversation",
    stage: "writing",
    starts: "You send a message in the Revise pane on a base or direction resume.",
    may: "Revise the whole resume across summary, Highlights, roles, projects and skills, and save a draft to Compare, Keep or Discard.",
    mayNot: "Claim what your stories don’t say or replace your current resume before you choose Keep. Anything new you share is saved as a note in your stories first.",
    reads: {
      [STORIES_LABEL]: STORIES_FOR_WRITING,
      [GOALS_LABEL]: GOALS_WORDS,
      [RECORD_LABEL]: RECORD_FOR_WRITING,
      ...TASTE,
      "the current resume draft (or waiting revision) to revise": "Your current resume draft (or waiting revision)",
      "the conversation so far and their latest message": "The conversation so far and your latest message",
      "voice, length and presentation settings for this resume": "This resume’s voice, length and layout settings",
      "enabled writing traits and invented examples": "The writing traits you enabled and fictional examples",
      "one active revision per resume slot": null,
    },
  },
  lineUpdate: {
    name: "Update lines",
    stage: "writing",
    starts: "You choose Update lines on a document whose lines rest on a story that changed (Story changed since) or that you rejected (Story rejected).",
    may: "Rewrite just the lines that rest on a changed story, from the whole story as it reads now.",
    mayNot: "Change a document until you choose Apply.",
    reads: {
      "additional pages of the same record": null,
      ...TASTE,
      "each story the lines cite, whole, as it reads now": "Each story the lines rest on, as it reads now",
      "how each cited story read at the version the line cites, for context": "How that story read when the lines were written",
      "a cited story rejected or deleted: that it no longer counts, as what to take out": "A story you rejected or deleted, as what to take out",
      "resume style only for resume lines": "For resumes only, the writing traits you enabled and fictional examples",
      "the resume in use: its lines, their own words, what it was written from": "The resume in use: its lines, your own words and what it was written from",
      "the newest version of a letter not sent": "The newest version of a letter not yet sent",
      "answers, and whether it was sent (sent: left alone)": "A pursuit’s answers, and whether it was sent (a sent one is left alone)",
      // Whether a document's lines are already being updated: bookkeeping for the run.
      "whether a document’s lines are being updated": null,
    },
  },
  compare: {
    name: "Compare models",
    stage: null,
    starts: "You choose Compare in Settings, AI.",
    may: "Run one of five tasks (reading a story, the base resume, insights, sorting roles or role fit) on up to four models, for you to judge.",
    mayNot: "Add anything to your record, resumes or roles.",
    reads: {
      "enabled Taste preferences on the draft base resume only": "For a resume comparison, the writing preferences you have switched on",
      "one career narrative, without the record": "One story, without your record",
      "a sample of ranked open roles and their verdicts": "Up to 30 ranked open roles and their verdicts",
      "their descriptions, to sort and judge": "Those roles’ descriptions",
    },
  },
  firstCall: {
    name: "Test call",
    stage: null,
    starts: "You choose Try it in Settings, AI.",
    may: "Send one test prompt to check your key and model work.",
    mayNot: "Read or change your record.",
    reads: {},
  },
};
