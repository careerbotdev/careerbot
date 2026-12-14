# Changelog

What changed in each version of CareerBot, newest first. The same notes are at https://careerbot.dev/changelog.

## 0.56.0 · 2026-12-14 — Choose writing samples in Taste

Bring a Google Doc into Taste without adding it to a resume. Review and edit the text before deciding whether to analyze it.

### New

- **Goals:** Search Docs already shared with CareerBot in Taste, or choose a new writing sample on Google without turning on Drive sync. ([Guide](https://careerbot.dev/docs/integrations/google-drive))

All releases: https://careerbot.dev/changelog#v0.56.0

## 0.55.2 · 2026-12-14 — Find a Google Doc by name

See more of each document name when you pick a writing sample, without giving CareerBot wider access to your Drive.

### Better

- **Goals:** Choose a Google Doc from a compact list of names instead of a grid of blank previews in Taste and Resumes. ([Guide](https://careerbot.dev/docs/integrations/google-drive))
- **Goals:** Pick another Doc in Taste without a fresh authorization request while your permission is still valid, or choose a different Google account. ([Guide](https://careerbot.dev/docs/integrations/google-drive))

### Fixed

- **Resumes:** On a phone, canceling Google’s picker returns you to the style reference form instead of closing it. ([Guide](https://careerbot.dev/docs/integrations/google-drive))

All releases: https://careerbot.dev/changelog#v0.55.2

## 0.55.1 · 2026-12-14 — Use a Google Doc in Taste

Preview a resume or letter from Google Drive and decide which suggestions should guide all your writing.

### Better

- **Goals:** In Taste, choose a Google Doc as a writing sample without connecting Drive sync or changing your resume settings. ([Guide](https://careerbot.dev/docs/using/goals#taste))

All releases: https://careerbot.dev/changelog#v0.55.1

## 0.55.0 · 2026-12-14 — Teach CareerBot your taste

Choose what CareerBot emphasizes and how it sounds when it writes for you. Keep the suggestions you like or teach it a lesson from a draft, without changing anything you already wrote.

### New

- **Goals:** In Taste, describe what you want your writing to emphasize or show CareerBot an example and choose which suggestions to keep. ([Guide](https://careerbot.dev/docs/using/goals#taste))
- **Resumes:** Choose Teach beside a draft to save a writing preference for next time without changing the draft in front of you. ([Guide](https://careerbot.dev/docs/using/resumes))

All releases: https://careerbot.dev/changelog#v0.55.0

## 0.54.0 · 2026-12-14 — Resume style reference

Teach CareerBot the rhythm and bullet shape of a resume you already like while keeping every fact grounded in your stories. You can inspect and toggle each learned trait, compare with vs. without on one of your own stories, and optionally follow a Google Doc read-only for updates.

### New

- **Resumes:** Added an optional Style reference under Resumes → Layout so CareerBot can match the cadence of a resume you like from pasted text, a local PDF/Word/text file, or a read-only Google Doc without copying claims.

All releases: https://careerbot.dev/changelog#v0.54.0

## 0.53.0 · 2026-12-14 — Clearer navigation, header actions and unified settings

Related Goals pages share one tab strip, primary creation buttons sit in pane headers, scoring and reminder preferences have a single home in Settings, and GitHub connects right alongside Google Drive.

### Better

- **Goals:** Goals, Limits and Directions now share a local tab bar at the top so you can switch between them in one tap on desktop and phone.
- **Pursuits:** Add a role, By direction and Find companies now sit directly in their pane headers instead of behind the More menu, and duplicate Resumes and Review menu controls were cleaned up.
- **Settings:** Auto-updating scores, stretch scoring and pursuit reminders now have one home in Settings under Roles and reminders, and GitHub can be connected or disconnected directly in Connections.

All releases: https://careerbot.dev/changelog#v0.53.0

## 0.52.0 · 2026-12-14 — Toolbar sort, lighter mobile header and filter fixes

Ordering and narrowing your lists now live side by side across Pursuits and Companies, phone headers take far less vertical room, and role filters behave consistently on pay ranges, work setups and remote locations.

### Better

- **Pursuits:** Pursuits on a phone collapses filters and sort into one compact row and trims the limit notice to one line. Tap Filters to open all controls in one popover, or tap the limit notice to inspect which limits set roles aside.
- **Pursuits:** Sort now sits right beside Filters on Pursuits and Companies instead of inside the More menu. Pick a sort order from the right end of the filter bar at any time.

### Fixed

- **Pursuits:** Pay at least now checks the top of each salary range, Work setup handles empty selections, and Location respects remote countries. The Direction filter on All roles also stays in the link.

All releases: https://careerbot.dev/changelog#v0.52.0

## 0.51.0 · 2026-12-14 — Clearer limit visibility and Pursuits receipts

Makes it obvious how your limits affect which roles you see, cuts low-stakes Check first noise, and lets you relax a blocking limit in one tap.

### Better

- **Pursuits:** Show a limit visibility receipt at the top of Pursuits with one-tap Make a preference on set-aside roles, limit Check first warnings to Firm rules, default new limits to Preference and show true before-and-after impact previews.

All releases: https://careerbot.dev/changelog#v0.51.0

## 0.50.0 · 2026-12-14 — Automatic industry, work and citizenship checks

CareerBot now extracts company industry and size plus role work activities, citizenship requirements and weekly hours so roles clear Check first automatically, and treats wanted industries and wanted work as preferences rather than hard exclusions.

### Better

- **Pursuits:** Extract company industry and size plus role work activities and citizenship rules so roles clear Check first automatically instead of leaving those limits unknown.

All releases: https://careerbot.dev/changelog#v0.50.0

## 0.49.1 · 2026-12-14 — Faster stale-role updates and accurate banner

Roles blocked by firm limits no longer appear on the stale-roles banner, and clicking Update reads stale rows directly from the index so the job appears in Activity right away.

### Fixed

- **Pursuits:** Exclude roles blocked by firm limits from the stale-roles banner and jump straight to stale rows when clicking Update so the job starts immediately instead of scanning every posting.

All releases: https://careerbot.dev/changelog#v0.49.1

## 0.49.0 · 2026-12-13 — Auto-updating scores and honest cost notes

CareerBot now quietly refreshes small direction edits and reworded limits in the background by default, shows exact stale counts and costs on the Pursuits banner with targeted updates and dismiss, and fixes misleading Free labels on role checks and limit forms.

### New

- **Goals:** Add an auto-update setting (on by default) that quietly refreshes up to 500 stale role scores after a 5-minute pause when you edit a direction, and updates a limit’s structured rule when you reword it.

### Better

- **Pursuits:** The stale-roles banner now names the changed direction and affected role count with estimated cost. Update refreshes only those stale roles, or dismiss the notice until the next edit.

### Fixed

- **Pursuits:** Replace misleading Free labels on Check roles again, Check again, and plain-text Limit creation with accurate notes explaining when AI budget or Apollo credits are used.

All releases: https://careerbot.dev/changelog#v0.49.0

## 0.48.2 · 2026-12-13 — Safeguards for role ranking and AI credit spend

Keep overseas jobs out of AI scoring whenever your Location limit names work countries, pause automatic daily checks if more than 1,000 roles queue at once, and ask for confirmation before Rank again while keeping existing scores visible.

### Fixed

- **Pursuits:** Pause automatic daily role checks before spending AI credits if more than 1,000 roles queue at once, so you can review or resume them from Activity.
- **Pursuits:** Skip overseas postings before AI scoring whenever your Location limit names work countries, even when Location is saved as a preference rather than a hard limit.
- **Pursuits:** Ask for confirmation before running Rank again, and keep your existing role scores visible until fresh scores finish so a failed or out-of-credits run never blanks your list.

All releases: https://careerbot.dev/changelog#v0.48.2

## 0.48.1 · 2026-12-13 — Static ISR prerendering for home and pricing

Home and Pricing now use cacheable 5-minute ISR fetches instead of dynamic no-store queries, keeping prerendered HTML intact for deploy checks and crawlers.

### Fixed

- **Website:** Keep the home and pricing pages statically prerendered with 5-minute ISR revalidation so deploy head checks and search engine HTML stay intact alongside server-fetched pricing.

All releases: https://careerbot.dev/changelog#v0.48.1

## 0.48.0 · 2026-12-13 — Launch billing safeguards, live site and People tools

CareerBot closes its paid-plan billing gaps and switches the public website to live sign-up links and dynamic pricing when sign-ups open. Operators also gain a unified Waitlist tab, tiered roles and a full account detail panel in Settings, People.

### New

- **Settings:** Clicking a person in Settings, People now opens an interactive privacy-safe account panel with profile edits, active sessions and email verification. Operators can also inspect charges, top-ups, 6-month spending history and per-person emails or grant comp AI credits. ([Guide](https://careerbot.dev/docs/using/settings#account))
- **Settings:** People in Settings adds a Waitlist tab with search, delivery status and removal. Operators can also manage Owner, Admin and Support roles in-app with last-owner and suspend safeguards. ([Guide](https://careerbot.dev/docs/using/settings#account))

### Better

- **Website:** Opening hosted sign-ups now switches the homepage, header, pricing and FAQ pages from waitlist prompts to live sign-up links with server-rendered dynamic pricing. Hosted accounts also record Terms of Service acceptance when signing in or when terms update. ([Guide](https://careerbot.dev/docs/using/settings#account))

### Fixed

- **Settings:** Paid plans now require active payment before AI runs (including own-key plans) and canceled subscriptions pause AI instead of falling back to Beta. Stripe checkout and webhooks also handle test-to-live switches, refunds, disputes and self-serve plan switching. ([Guide](https://careerbot.dev/docs/using/settings#account))

All releases: https://careerbot.dev/changelog#v0.48.0

## 0.47.0 · 2026-12-12 — Invite preview cards, shareable links and People tools

Sharing an invite link in iMessage or Slack now shows a dedicated CareerBot invitation card, and operators can generate single-use links without an email up front. Settings, People also adds member search, filters, account details and guarded deletion.

### New

- **Settings:** Settings, People adds search by name, email or note plus status and plan filters. Operators can attach suspension reasons, open privacy-safe account details with billing links and recent failed jobs, or delete an account with email confirmation. ([Guide](https://careerbot.dev/docs/using/settings#account))

### Better

- **Settings:** Shared invite links now display a dedicated CareerBot invitation preview card in iMessage, Slack and WhatsApp. Operators can create single-use shareable invite links without knowing the recipient's email up front, and edit or re-email pending invites. ([Guide](https://careerbot.dev/docs/using/settings#account))

All releases: https://careerbot.dev/changelog#v0.47.0

## 0.46.0 · 2026-12-12 — Clearer changelog and streamlined workspace controls

CareerBot's changelog now shows plain titles, monthly grouping and direct links to the docs and screens you use. Across the app, controls and navigation are cleaner and more consistent.

### Better

- **Website:** Release notes now open with a plain title, group changes by month and area, and include Guide and Open links where you can act. Quiet maintenance releases fold into one line and skip the What's new toast. ([Guide](https://careerbot.dev/docs/self-hosting/updates#releases))
- **Record:** Skills, Tools and Certifications now share one Record entry with a quick switcher at the top of the list. Companies moves the Apollo or AI-only finding toggle directly into Search settings and renames role checks to Check roles again. ([Guide](https://careerbot.dev/docs/using/record#skills-tools-and-certifications))
- **Resumes:** Write again now regenerates cleanly from your record while Revise handles conversational edits, and Layout labels voice previews clearly. Pursuits labels Ask in the header and removes duplicate resume and People buttons, while Today uses Write again and Undo consistently. ([Guide](https://careerbot.dev/docs/using/resumes#read-and-adjust-a-resume))

All releases: https://careerbot.dev/changelog#v0.46.0

## 0.45.0 · 2026-12-12 — Highlights, Education and revising resumes by chat

Resumes can now lead with a Highlights section, carry your Education across every export format, and be revised whole through a back-and-forth conversation.

### New

- **Resumes:** Open any base or direction resume and click Revise (V) to ask for changes across the whole document. CareerBot drafts a side-by-side comparison to Keep or Discard, and saves new details you mention as stories. ([Guide](https://careerbot.dev/docs/using/resumes#new-versions))
- **Resumes:** Resumes now include a Highlights section at the top and an Education section at the bottom, toggled in Layout (L) and exported cleanly to PDF, Word, Google Docs, HTML, RTF, Markdown and plain text. ([Guide](https://careerbot.dev/docs/using/resumes#layout-history-and-export))
- **Record:** Manage schools, degrees, fields of study and graduation dates in Record, Education, or approve education proposed automatically from your stories in Review. ([Guide](https://careerbot.dev/docs/using/record#education))

All releases: https://careerbot.dev/changelog#v0.45.0

## 0.44.1 · 2026-12-12 — Reliability fixes for imports, limits, quotes and retries

Fixes edge cases in workspace imports, Apollo key switching, resume quote checks, job limit verdicts and paused-work retries so every safety check matches what you see on screen.

### Fixed

- **Settings:** Switching your Apollo key in Settings, Connections now checks the new account's credit balance instead of reusing the previous key's cached total. ([Guide](https://careerbot.dev/docs/using/settings#connections))
- **Settings:** Importing a workspace backup now enforces the same spending and budget checks as normal work, and failed resume exports show a clear error message. ([Guide](https://careerbot.dev/docs/using/your-data#import))
- **Resumes:** Rewritten resume lines verify quotes against your current approved stories, and resuming paused work no longer drops context when retrying. ([Guide](https://careerbot.dev/docs/using/resumes#read-and-adjust-a-resume))
- **Pursuits:** Role limit verdicts stay consistent across Goals and Pursuits, and broken company links recover cleanly instead of failing the screen. ([Guide](https://careerbot.dev/docs/using/pursuits#decide-on-a-role))

All releases: https://careerbot.dev/changelog#v0.44.1

## 0.44.0 · 2026-12-12 — Saved postings for interview prep and draft recovery

Attach a job posting directly to a pursuit so your interview prep stays intact even after a listing closes, and recover unsaved story drafts on your device.

### New

- **Pursuits:** Open a pursuit's Role tab and choose Attach a role or Change linked role to paste a job description or link. CareerBot saves a copy for interview prep and shares it with connected chats when permitted. ([Guide](https://careerbot.dev/docs/using/pursuits#add-a-role-or-link-one-to-a-pursuit))
- **Record:** Unfinished edits in Story are saved locally on your device and offered for recovery if you close the tab, without overwriting a newer save from another device. ([Guide](https://careerbot.dev/docs/using/record#story))

### Better

- **Pursuits:** Long pursuit timelines and resume editing histories now load in smaller pages so active workspaces stay fast. ([Guide](https://careerbot.dev/docs/using/pursuits#work-a-pursuit))
- **Website:** Public pages load without workspace menus, and PDF/Word resume download tools load only when you export. ([Guide](https://careerbot.dev/docs/using/resumes#layout-history-and-export))

### Fixed

- **Resumes:** Rewritten summaries and bullets must quote current evidence from your stories, and undoing a direction merge restores the voice and length you chose. ([Guide](https://careerbot.dev/docs/using/resumes#read-and-adjust-a-resume))

All releases: https://careerbot.dev/changelog#v0.44.0

## 0.43.0 · 2026-12-12 — Live available balances and faster review & reports

Budget views now separate spent funds from money held by running work, while Review and Reports load incrementally so large workspaces stay snappy.

### Better

- **Review:** Review now loads only the decision group you open, and spending and people reports load in pages instead of all at once. ([Guide](https://careerbot.dev/docs/using/review#the-groups))

### Fixed

- **Settings:** AI balances in Settings, Budgets and spending now separate settled spend from funds held by running jobs, and a delayed payment cannot add credit twice. ([Guide](https://careerbot.dev/docs/using/settings#budgets-and-spending))
- **Settings:** GitHub and Google Drive connection links work only once, and simultaneous board searches keep each workspace's job titles isolated. ([Guide](https://careerbot.dev/docs/using/settings#connections))

All releases: https://careerbot.dev/changelog#v0.43.0

## 0.42.0 · 2026-12-12 — Separate experience fit from limits and chat interview prep

Roles now show how well your work fits separately from whether they clash with your limits, and connected chats can use saved pursuit context for interview prep.

### New

- **Chats:** When you enable both Jobs and Pursuits under Settings, Connections, Chats, Claude and ChatGPT can read a pursuit's saved job posting and notes to help you prepare for interviews. ([Guide](https://careerbot.dev/docs/using/pursuits#prepare-for-an-interview))

### Better

- **Pursuits:** Role cards separate experience fit from limit conflicts, so you can see when a strong role conflicts with your pay, travel or workplace limits or needs a closer look. ([Guide](https://careerbot.dev/docs/using/pursuits#decide-on-a-role))

### Fixed

- **Pursuits:** When a job posting changes location, the updated workplace details replace the old ones without discarding your fit assessment. ([Guide](https://careerbot.dev/docs/using/goals#limits))

All releases: https://careerbot.dev/changelog#v0.42.0

## 0.41.0 · 2026-12-12 — Broken-link recovery and safer job board reads

Invalid or deleted links now offer a clear way back instead of crashing the page, and partial board responses no longer wipe out open roles.

### Better

- **Pursuits:** Opening a deleted or malformed pursuit or role link shows a recovery screen with a direct link back to Pursuits instead of breaking the screen. ([Guide](https://careerbot.dev/docs/using/pursuits#the-list))

### Fixed

- **Companies:** Slow or truncated job-board responses are no longer treated as a complete list of openings, so live roles stay visible until a clean read finishes. ([Guide](https://careerbot.dev/docs/using/companies#details-and-coverage))

All releases: https://careerbot.dev/changelog#v0.41.0

## 0.40.1 · 2026-12-12 — Resume tools & certifications picker, full chat goals and Ctrl+S

Approved tools and certifications now appear in the resume skill picker, connected chats receive your complete goals text, and Ctrl+S saves stories on every OS.

### Fixed

- **Resumes:** The resume skill picker now lists your approved Tools and Certifications alongside Skills so you can add any of them to a resume. ([Guide](https://careerbot.dev/docs/using/record#skills-tools-and-certifications))
- **Chats:** Connected chats receive your complete Goals text instead of cutting off long-term ambitions partway through. ([Guide](https://careerbot.dev/docs/using/settings#chats))
- **Record:** Pressing Ctrl+S on Windows or Linux saves a story instead of opening the browser's Save Page dialog, and failed downloads or chat connection changes show why they failed. ([Guide](https://careerbot.dev/docs/using/record#story))

All releases: https://careerbot.dev/changelog#v0.40.1

## 0.40.0 · 2026-12-11 — Smarter paused jobs, live budget caps and Apollo resilience

Work paused by your AI budget no longer queues duplicate charges, lowering your budget stops in-flight workers right away, and free job boards keep running if Apollo stops.

### Better

- **Pursuits:** When an Ask question or job is paused by your AI budget, re-requesting the same work reuses the paused job, and asking something new lets you Resume or Cancel the paused one without losing what you typed. ([Guide](https://careerbot.dev/docs/using/activity#what-the-list-shows))

### Fixed

- **Companies:** If Apollo hits a rate limit or key error during a role check, free company job-board reads keep running and Activity explains why Apollo stopped. ([Guide](https://careerbot.dev/docs/using/activity#what-the-list-shows))
- **Settings:** Lowering your AI budget in Settings, Budgets and spending now stops workers already holding a lease, and retried calls count against your budget individually. ([Guide](https://careerbot.dev/docs/using/settings#budgets-and-spending))

All releases: https://careerbot.dev/changelog#v0.40.0

## 0.39.0 · 2026-12-11 — Source-backed chat context and opt-in sharing scopes

Claude and ChatGPT can cite the stories behind your experience, and you choose exactly which parts of your job search to share.

### Better

- **Chats:** Open Settings, Connections, Chats to toggle whether connected chats can read approved positioning, job rankings, pursuit notes, resumes and cover letters, with supporting stories included. ([Guide](https://careerbot.dev/docs/using/settings#chats))

All releases: https://careerbot.dev/changelog#v0.39.0

## 0.38.3 · 2026-12-11 — Maintenance

Maintenance. Nothing changes for you.

All releases: https://careerbot.dev/changelog#v0.38.3

## 0.38.2 · 2026-11-19 — Career-change summaries and projects in tailored resumes

Direction resumes aimed at a career move now pitch that transition in the summary, and tailored resumes keep projects that directly prove the posting's requirements.

### Better

- **Resumes:** Direction resumes targeting a new field state the career move up front in the summary, and tailored resumes keep relevant projects instead of dropping them. ([Guide](https://careerbot.dev/docs/using/resumes#new-versions))

All releases: https://careerbot.dev/changelog#v0.38.2

## 0.38.1 · 2026-11-18 — Clearer titles on older job notes

Older notes CareerBot made under one shared title now get titles that say what each holds when they're offered to a job's story. A note you keep as a note stays under that job's story.

### Fixed

- Older notes CareerBot made under one shared title are renamed for what each holds when they're offered to a job's story.

All releases: https://careerbot.dev/changelog#v0.38.1

## 0.38.0 · 2026-11-18 — New job work appends to stories for review

New work about a job now goes at the end of that job's story for you to take or leave, and its notes sit under it with real titles. A project's story no longer calls a repository deployed just because it's set up to deploy.

### New

- New work about a job goes at the end of that job's story for you to take or leave, and notes about a job sit under its story with a title.

### Fixed

- A project's story no longer says it was deployed just because the repository is set up to deploy.

All releases: https://careerbot.dev/changelog#v0.38.0

## 0.37.1 · 2026-11-18 — Self-hosted Docker image build fix

Fixes the self-hosted image build by removing a stale local test patch. Nothing changes in the app.

### Fixed

- The self-hosted images build again after a test tool's local patch was removed.

All releases: https://careerbot.dev/changelog#v0.37.1

## 0.37.0 · 2026-11-18 — Stories as your record with exact quotes

Your stories are now your record: CareerBot reads them whole instead of cutting them into facts, and every resume line, letter and answer quotes the words it rests on. Changing a story flags the lines that quote it, and each repository project gets a story of its own.

### Better

- Your stories are your record: resumes, letters and answers quote their exact words, and changing a story flags the lines that quote it.

### Fixed

- Background-job tests no longer fail at random on a slow build machine, so releases aren't held up for nothing.

All releases: https://careerbot.dev/changelog#v0.37.0

## 0.36.3 · 2026-11-18 — Maintenance

The self-host upgrade check now updates from the last release that actually published. One failed release no longer blocks the next.

### Fixed

- The self-host upgrade check now updates from the last release that actually published, so one failed release no longer blocks the next.

All releases: https://careerbot.dev/changelog#v0.36.3

## 0.36.2 · 2026-11-18 — Maintenance

A long background job no longer fails its test on a slow build machine, which had been holding up releases. This release also carries the tightened Update story rule.

### Fixed

- A long background job no longer fails its test on a slow build machine, which had been holding up releases.

All releases: https://careerbot.dev/changelog#v0.36.2

## 0.36.1 · 2026-11-17 — More targeted story updates from facts

Update story now changes a story only where a corrected fact differs in substance. Your own hedges, plainer verbs and extra detail stay as you told them.

### Fixed

- While a story's changes are being saved or left, the other button and the tick boxes wait, so the two can't be pressed at once.
- Update story now changes a story only where a corrected fact differs in substance, and keeps your own hedges, plainer verbs and extra detail.

All releases: https://careerbot.dev/changelog#v0.36.1

## 0.36.0 · 2026-11-17 — Update stories from corrected facts

A story now says when facts you corrected differ from it. Update story suggests the passages to change, in your own voice, for you to take or leave.

### New

- A story now says when your corrected facts differ from it, and Update story writes those corrections into it for you to take or leave.

All releases: https://careerbot.dev/changelog#v0.36.0

## 0.35.0 · 2026-11-17 — Resume writer reads your full stories

The resume writer now reads your stories, takes them as true and writes from them as well as your facts. One short rule replaces the long list of things a writer must not say.

### Better

- The resume writer now reads your stories, takes them as true and writes from them as well as your facts, under one short rule in place of a long list of don'ts.

All releases: https://careerbot.dev/changelog#v0.35.0

## 0.34.1 · 2026-11-16 — Shorter MCP connector address

The address to connect Claude or ChatGPT is now CareerBot's own, careerbot.dev/mcp. Copy it from Settings, Connections.

### Better

- The address to connect Claude or ChatGPT is CareerBot's own (careerbot.dev/mcp), not the database's.

All releases: https://careerbot.dev/changelog#v0.34.1

## 0.34.0 · 2026-11-16 — Connect Claude and ChatGPT to your record

Your own Claude or ChatGPT chats can now read your record, stories and goals, so you can write a resume or letter with them there. Add CareerBot as a connector with the address in Settings, Connections, and disconnect it there any time.

### New

- Your own Claude or ChatGPT chats can read your record, stories and goals once you add CareerBot as a connector (Settings, Connections).

All releases: https://careerbot.dev/changelog#v0.34.0

## 0.33.3 · 2026-11-16 — Avoid duplicate jobs from notes

A note about a job already in your record no longer adds a second copy of the job. A fact now keeps the problem its work solved.

### Fixed

- A fact now keeps the problem its work solved, where an older rule sent every "why" to background notes.
- A note about a job already in your record no longer adds a second copy of the job, and only asks you to review what's new.

All releases: https://careerbot.dev/changelog#v0.33.3

## 0.33.2 · 2026-11-16 — Keep insider notes grouped as one story

What you know now keeps a piece of work together as one story. Each fact read from your notes says what the work was and why, in an editor's words.

### Fixed

- What you know keeps a piece of work together as one story, and each fact read from your notes now says what the work was and why.

All releases: https://careerbot.dev/changelog#v0.33.2

## 0.33.1 · 2026-11-16 — Cleaner resume bullet grouping

A resume line now joins facts only when they tell one piece of work. Separate work stays on separate lines.

### Better

- A resume line joins facts only when they tell one piece of work, and keeps separate work on separate lines.

All releases: https://careerbot.dev/changelog#v0.33.1

## 0.33.0 · 2026-11-16 — Unified plain-numbers writing rule

Resumes, letters and messages now follow one rule: state your numbers plainly and use the strongest verb your facts support. Two older rules that disagreed about hedges are gone.

### Better

- Resumes, letters and messages state your numbers plainly and use the strongest verb your facts support, under one rule where two disagreed.

All releases: https://careerbot.dev/changelog#v0.33.0

## 0.32.3 · 2026-11-16 — Stronger older-role coverage on resumes

Resumes now give older jobs two to four lines and never one alone. Write it for this resume reads the posting and direction the resume is aimed at.

### Better

- Write it for this resume now reads the posting and direction the resume is aimed at, so the line leads with what that reader cares about.
- Resumes give older jobs two to four lines, never one alone, and a tailored resume no longer shrinks them to a line.

All releases: https://careerbot.dev/changelog#v0.32.3

## 0.32.2 · 2026-11-15 — Clean up proposed changes when deleting stories

Deleting a story or note now also removes a change it proposed to a job you already approved. Before, that change stayed in Review with nothing behind it.

### Fixed

- Deleting a story or note now also removes a change it proposed to a job you already approved, instead of leaving it in Review.

All releases: https://careerbot.dev/changelog#v0.32.2

## 0.32.1 · 2026-11-15 — Internal-move resumes and insider strengths

What you know now files your strengths under the pursuit and sends what you approve for your record as one note. A resume tailored for an internal move is written for colleagues who can check it.

### Better

- A resume tailored for an internal move is written for colleagues who can check it, and offers no other title for the job you hold there.

### Fixed

- What you know files your strengths under the pursuit, not your record, and sends what you approve for your record as one note.

All releases: https://careerbot.dev/changelog#v0.32.1

## 0.32.0 · 2026-11-15 — Internal moves at your current employer

A pursuit at the company you work at is now an internal move. Say what you know as an insider, approve how each part is used, and Ask about this role advises you as a colleague.

### New

- A pursuit at the company you work at now is an internal move, where you can say what you know and approve what’s used.

All releases: https://careerbot.dev/changelog#v0.32.0

## 0.31.0 · 2026-11-15 — Target your current employer as an internal move

Making the company you work at now a Target or Maybe counts as an internal move. A limit ruling out your past employers no longer counts against it or its roles.

### New

- Making the company you work at now a Target or Maybe is an internal move, so a limit ruling out past employers no longer counts against it.

All releases: https://careerbot.dev/changelog#v0.31.0

## 0.30.1 · 2026-11-15 — Prioritize new Target companies for enrichment

A company you just made a Target, or checked roles for, is now filled in ahead of the others waiting. Nothing else changes.

### Fixed

- A company you just made a Target or checked roles for is now filled in ahead of the others waiting.

All releases: https://careerbot.dev/changelog#v0.30.1

## 0.30.0 · 2026-11-15 — DirectEmployers career site reader

CareerBot now reads DirectEmployers career sites, which many large employers and their parent groups use. A company you add by hand and make a Target now has its details filled in and its roles read right away.

### New

- CareerBot now reads DirectEmployers career sites, and a company you add by hand and make a Target has its details filled in and its roles read right away.

All releases: https://careerbot.dev/changelog#v0.30.0

## 0.29.9 · 2026-11-15 — Maintenance

The changelog no longer names a specific company as an example. No change to how CareerBot works.

### Fixed

- The changelog no longer names a specific company as an example.

All releases: https://careerbot.dev/changelog#v0.29.9

## 0.29.8 · 2026-11-15 — Brand-site matches in Companies you like

Companies known by a brand site now come up in the suggestions as you type a company you like. Pick one and it shows in your companies right away.

### Fixed

- Companies known by a brand site now come up in the suggestions as you type a company you like.

All releases: https://careerbot.dev/changelog#v0.29.8

## 0.29.7 · 2026-11-13 — Liked companies appear immediately

A company you pick under Companies you like now shows in your companies right away, ready to rate. Companies you liked before show up too.

### Fixed

- A company you add under Companies you like now shows in your companies right away, ready to rate, instead of only after the next search.

All releases: https://careerbot.dev/changelog#v0.29.7

## 0.29.6 · 2026-11-10 — Queue follow-up insight runs cleanly

Facts you approve while insights are being looked for are no longer missed. The look runs again once the current one ends.

### Fixed

- Facts you approve while insights are being looked for are no longer missed, because the look runs again once the current one ends.

All releases: https://careerbot.dev/changelog#v0.29.6

## 0.29.5 · 2026-11-10 — Tailoring errors and duplicate-check guards

A tailored resume now shows when its own last tailoring failed. A Find duplicates run waiting for budget isn't started twice.

### Fixed

- A tailored resume shows when its own last tailoring failed, and a Find duplicates run waiting for budget isn't started twice.

All releases: https://careerbot.dev/changelog#v0.29.5

## 0.29.4 · 2026-11-09 — Write different resumes in parallel

Different resumes and combines can now be written at the same time. Only a second run on the same resume or the same facts waits.

### Fixed

- Different resumes and combines can now be written at the same time; only a second run on the same resume or the same facts waits.

All releases: https://careerbot.dev/changelog#v0.29.4

## 0.29.3 · 2026-11-07 — Floating hover toolbar on resume lines

A resume line's actions now float in a small toolbar on hover, so nothing on the page moves. Toolbars stay out of the way while you drag a line.

### Better

- A resume line's actions now float in a small toolbar on hover, so nothing on the page moves, and they stay out of the way while you drag.

All releases: https://careerbot.dev/changelog#v0.29.3

## 0.29.2 · 2026-11-07 — Clear stale warnings after combining facts

A resume no longer says a fact was removed when it was merged or combined into another. Resumes already showing that note clear on their own.

### Fixed

- A resume no longer says a fact was removed when it was merged or combined into another, including resumes already showing it.

All releases: https://careerbot.dev/changelog#v0.29.2

## 0.29.1 · 2026-11-07 — Preserve citations when undoing a combine

Undoing a combine now has positioning and posting requirements rest on every fact again. Nothing is left citing only the reverted fact.

### Fixed

- Undoing a combine now has positioning and posting requirements rest on every fact again, so nothing cites only the reverted one.

All releases: https://careerbot.dev/changelog#v0.29.1

## 0.29.0 · 2026-11-07 — Combine overlapping facts into one story

Facts that tell one story can now be combined into one, suggested by Find duplicates or picked with Combine with…, and each resume then shows that story in one line. New records stop splitting one story into facts that lean on each other.

### New

- Combine facts that tell one story into one fact, suggested by Find duplicates or picked by you, so each resume shows that story in one line.

All releases: https://careerbot.dev/changelog#v0.29.0

## 0.28.0 · 2026-11-07 — Remove vs Hide on resume lines

Remove takes a resume line out with no gap left, and its facts go back under Add a line. Hide still keeps a line struck through to bring back.

### New

- Remove takes a resume line out with no gap left and puts its facts back under Add a line, while Hide still keeps a line struck through.

All releases: https://careerbot.dev/changelog#v0.28.0

## 0.27.1 · 2026-11-07 — Show hidden projects in resume picker

Choose under Projects now lists every approved project, including ones hidden on every resume. Turn one on and it shows when the resume is written again.

### Fixed

- A project hidden on every resume now still shows under Choose on each one, so you can turn it back on there.

All releases: https://careerbot.dev/changelog#v0.27.1

## 0.27.0 · 2026-11-06 — Smooth drag-and-drop resume editing

Resume lines now drag smoothly, with the other lines making room as you move one. Projects can show as one line or come back instantly, and any approved skill can be added, with what it's built on.

### Better

- Resume lines drag smoothly and make room as you move them, projects can show in one line, and any skill in your record can be added, with what it's built on.

All releases: https://careerbot.dev/changelog#v0.27.0

## 0.26.0 · 2026-11-06 — Fresh fact-backed resumes and start over

Resumes are written fresh from your facts, keep the accomplishments you've accepted, and never show a line no fact backs. You can now trash a resume to start over, and a role folded with its lines left out only extends the dates of the role before it.

### Better

- Resumes are written fresh from your facts, keep the accomplishments you accepted, never show a line no fact backs, and can be trashed to start over.

All releases: https://careerbot.dev/changelog#v0.26.0

## 0.25.6 · 2026-11-06 — Bundled fonts for reliable builds

Builds no longer fail when Google Fonts can't be reached, since the fonts now ship with the app. This also delivers the export fix from the previous release, whose deploy stopped at that step.

### Fixed

- The app's fonts now ship with it instead of loading from Google when it's built, so builds no longer fail when Google can't be reached.

All releases: https://careerbot.dev/changelog#v0.25.6

## 0.25.5 · 2026-11-06 — Large workspace exports and safer resets

Exports now finish for workspaces with many roles, keeping the roles you rated, pursued or noted. A reset waits until an export being made is ready to download.

### Fixed

- Exports finish for workspaces with many roles, keeping the roles you rated, pursued or noted, and a reset waits until an export being made is ready.

All releases: https://careerbot.dev/changelog#v0.25.5

## 0.25.4 · 2026-11-06 — Stop iPhone zoom on text fields

On an iPhone, tapping into search or any text field no longer zooms the page in. Fields use a slightly larger text size on touch screens instead.

### Fixed

- On an iPhone, tapping into search or any text field no longer zooms the page in.

All releases: https://careerbot.dev/changelog#v0.25.4

## 0.25.3 · 2026-11-06 — Phone bottom-bar search

On a phone, Search in the bottom bar finds anything in your workspace. It opens the same search as ⌘K on a computer.

### Better

- On a phone, Search in the bottom bar finds anything in your workspace, as ⌘K does on a computer.

All releases: https://careerbot.dev/changelog#v0.25.3

## 0.25.2 · 2026-11-06 — Keep reading job boards while ranking waits

Job boards of your Targets and Maybes are read every day again, even while ranking waits for the AI budget. A company you make a Target or Maybe has its board read right away.

### Better

- Reading Apollo's job postings works as before, now checked by its own test that a long list of postings isn't cut short.

### Fixed

- Job boards of Targets and Maybes are read every day again while ranking waits for the AI budget, and a company you make a Target has its board read right away.

All releases: https://careerbot.dev/changelog#v0.25.2

## 0.25.1 · 2026-11-05 — Broader job-board matching and Lever support

CareerBot finds more companies' job boards. Boards that send visitors on to the company's own site count as theirs, and Lever boards with a dot in their name are read.

### Fixed

- Job boards that send visitors on to the company's own site, like Stripe's and SpaceX's, are now found, as are Lever boards whose name holds a dot.

All releases: https://careerbot.dev/changelog#v0.25.1

## 0.25.0 · 2026-11-05 — Read open roles from company career sites

CareerBot now reads open roles from companies' own career sites and follows their Careers links to find job boards. Boards found by search are kept only when they link to the company.

### New

- CareerBot reads roles from companies' own career sites and follows their Careers links, and keeps a searched board only when it links to the company.

### Fixed

- Roles from Apollo's job postings past the first 100 are no longer closed as gone when a company has more.

All releases: https://careerbot.dev/changelog#v0.25.0

## 0.24.1 · 2026-11-04 — Verify employer ownership on job boards

Job-board searches check who is actually hiring. A recruiting platform's branding alone no longer makes another employer's board a match.

### Fixed

- Job-board search matches now check the hiring employer rather than trusting a recruiting platform's branding.

All releases: https://careerbot.dev/changelog#v0.24.1

## 0.24.0 · 2026-11-04 — Whole-resume rewrites and bulk company ratings

Rewrite a whole resume or just its summary and bullets without losing earlier versions or changing your approved facts. Review companies with clearer choices, saved job context and bulk ratings you can undo.

### Better

- Rate selected companies Target, Maybe or Not for me, with Undo, a direct website link and dated job information in Review.
- Rewrite summaries or bullets as drafts to keep or discard, and compose fresh whole-resume wording without losing earlier versions.
- Select approved facts for reviewable new wording without reviving dismissed claims or replacing your current facts.

### If you host your own copy

**Read before updating.**

- After deploying, run npx convex run extract:reconcileReworkPending '{}' once. It repairs old waiting rewrite markers in pages without changing facts, sources or history.

How to update: https://careerbot.dev/docs/self-hosting/updates#updating

All releases: https://careerbot.dev/changelog#v0.24.0

## 0.23.0 · 2026-11-02 — Lower database traffic on job and Drive syncs

Job checks and Google Drive sync use less database traffic. Your lists stay current without repeatedly loading detailed data.

### Better

- Job checks, navigation and Google Drive sync use less database traffic while keeping your lists and documents up to date.

All releases: https://careerbot.dev/changelog#v0.23.0

## 0.22.0 · 2026-11-01 — Branded light and dark product emails

CareerBot's emails share one branded design, in light and dark. New emails cover the waitlist opening, Terms and price notices, welcome, the AI allowance, plan changes and account deletion.

### New

- CareerBot's emails have a new look, and it now emails the waitlist when it opens, notices of Terms and price changes, and news about your plan and account.

All releases: https://careerbot.dev/changelog#v0.22.0

## 0.21.2 · 2026-10-31 — Maintenance

Fixes the web Docker image build so the 0.21.1 privacy backup notes ship cleanly.

### Fixed

- The changelog entry for 0.21.1 now describes the backups wording correctly.

All releases: https://careerbot.dev/changelog#v0.21.2

## 0.21.1 · 2026-10-31 — Backups noted in privacy policy

The privacy policy now says careerbot.dev backs up its data. Backups are kept for a limited time.

### Better

- The careerbot.dev privacy policy now says data is backed up automatically and backups are kept for a limited time.

All releases: https://careerbot.dev/changelog#v0.21.1

## 0.21.0 · 2026-10-31 — Plan upgrades, reliable cancellation and legal pages

Paying people can move up to a larger plan, deleting an account cancels billing reliably, and background work scales to many workspaces. The website gains terms of service, a rewritten privacy policy, a status page and clear ways to get help.

### New

- A status page on careerbot.dev notes problems, and Get help in the footer and Contact support in the command menu show where to ask.
- Terms of service for careerbot.dev, linked in the footer and on the sign-in screen.

### Better

- When your AI runs out you can move up to a larger plan, and operators see margin per person and plan and how far sign-ups get.
- CareerBot's AI without a card needs a verified email, and work that starts too fast waits a minute instead of failing.
- Background checks go through workspaces a page at a time, so they keep working however many people use a copy.
- Manage payment opens Stripe's portal set up as the Terms say, so cancelling keeps your plan to the end of the period you paid for.
- The privacy policy is rewritten in the usual order, by category, and links to the Terms; the vendor detail stays in the docs.

### Fixed

- Deleting your account on careerbot.dev now cancels your paid plan with Stripe at once, so you are not charged again.

All releases: https://careerbot.dev/changelog#v0.21.0

## 0.20.0 · 2026-10-31 — Pricing plans and self-serve checkout flow

Plans can now carry a margin on top-ups, and the plan builder shows what each price leaves after AI and Stripe's fee. When sign-ups open, people can pick a plan on the pricing page, sign up, pay and land in Getting started.

### New

- With sign-ups open, people choose a plan on the pricing page, sign up, pay through Stripe and land in Getting started, which shows their plan until it's paid.
- Plans can add a margin to their top-ups, and the plan builder shows what a plan's price leaves after its AI and Stripe's fee.

All releases: https://careerbot.dev/changelog#v0.20.0

## 0.19.0 · 2026-10-30 — Public pricing page and AI top-ups

CareerBot's pricing is public, with a pricing page and a section on the home page. When your AI allowance runs out you can top up, and Account lets you choose a plan.

### New

- The website has a pricing page and a pricing section on the home page, showing the plans on offer and running it yourself for free.
- When your AI allowance runs out you can top up from Settings, paid once through Stripe, and what you don't use carries over to next month.

### Better

- Account in Settings lists the plans you can choose and opens Stripe's checkout for the one you pick.

All releases: https://careerbot.dev/changelog#v0.19.0

## 0.18.0 · 2026-10-30 — First-tester readiness: plans, invites and Compare

CareerBot is ready for its first testers, with plans, Stripe payments, sign-ups by invite, waitlist or open, and emailed invites. Operators run it all from one Settings, sorting roles can use any model, and Compare now covers sorting and role fit.

### New

- The hosted version has plans, sign-ups by invite, waitlist or open, emailed invites, Stripe payments, and operator Settings for all of it.

### Better

- Sorting roles is now an ordinary AI task that can use any chat model or any decision model on OpenRouter, such as Jev, Liquid's d1 or Cloudflare's Clef.
- Getting started has three steps for companies, naming ones you like, finding and rating them, and watching your first roles get ranked.
- Compare models can now try models on sorting roles and judging role fit, scored against your roles' verdicts, with the cost per 1,000 roles.

All releases: https://careerbot.dev/changelog#v0.18.0

## 0.17.0 · 2026-10-30 — Workspace-wide ⌘K search

Search in ⌘K now finds anything in your workspace from any screen: companies, roles, pursuits, people, your record, goals, resumes and the docs. Checking roles also works again at companies whose job boards list thousands of roles.

### New

- Search in ⌘K finds anything in your workspace from any screen (companies, roles, pursuits, people, your record, goals, resumes and the docs).

### Fixed

- Checking roles no longer fails with "Couldn’t check roles" at companies whose job boards list thousands of roles.

All releases: https://careerbot.dev/changelog#v0.17.0

## 0.16.0 · 2026-10-29 — All roles on company pages and any-direction pursuits

Every role CareerBot reads at a company is listed on its page, and a pursuit can be started for any direction. Company fit follows board changes, and large scoring passes no longer stop on budget conflicts.

### New

- A company's page lists every open role read from its board, and you can start a pursuit of any role for any of your directions.

### Better

- A company's open roles and its fit stay current as its roles open and close, and its page shows when its roles were read and its fit checked.

### Fixed

- Judging many roles at once no longer stops with "Roles stopped after … failures" when AI calls check the budget together; the budget is still never exceeded.

All releases: https://careerbot.dev/changelog#v0.16.0

## 0.15.0 · 2026-10-21 — Type-ahead and pasted lists for Companies you like

Companies you like now searches as you type, for free, from your own companies and Wikidata, takes a pasted list of names or websites, and copies the list back out. Every company you like is added and used to find more like it, unless you turn that off.

### Better

- Companies you like are found free as you type or pasted as a list; each is added to your companies and used to find more like it unless you turn that off.

### If you host your own copy

**Read before updating.**

- After deploying, run `npx convex run discovery:foldLikes` once. Companies you like that were only added to your companies keep "find more like it" off, so their searches don't change; ones that were only used to find more like them are now added to your companies too.

How to update: https://careerbot.dev/docs/self-hosting/updates#updating

All releases: https://careerbot.dev/changelog#v0.15.0

## 0.14.0 · 2026-10-20 — Resume voice settings, guidance and line pinning

Resumes get their own engaging voice with a Plain or Confident setting, Write again takes your guidance, and you can add any fact, reorder lines and keep pins across versions. Companies you like replaces seed and named companies, with Find by name.

### New

- Companies you like: find a company by name or website, then add it to your companies, find more like it, or both.
- A resume's Layout has a Voice, Plain or Confident, that also sets cover letters and outreach, with an example from your record.
- Add a line puts an approved fact a resume doesn't use under its role, as written or written for it; Details says how many facts it uses.
- Move a resume line up or down within its role from its menu, with Option and the arrow keys, or by dragging; the order carries into new versions.
- Built on a resume line shows the fact beside the line, and Rewrite this fact… asks for a new wording with your comment.
- Set how a role shows on resumes in Record > Roles: its own entry, folded into another role (with or without its lines), or left out.
- Write again, Tailor again and a cover letter's Write again take an optional note on what should change, kept in History with Use again.

### Better

- A resume's details show its line count and about how many pages it fills, and say when a version runs past the length you chose.
- Resumes and cover letters have their own confident voice, leading with what came of your work, and claim nothing the facts they cite don't.

### Fixed

- The Activity panel no longer runs off the top of the window when it holds a long list; its header stays in view and the list scrolls.
- Write again keeps your pinned and hidden resume lines even when it words them differently, and says what it kept.

### If you host your own copy

**Read before updating.**

- After deploying, run `npx convex run discovery:foldLikes` once to move existing seed and named companies into Companies you like.

How to update: https://careerbot.dev/docs/self-hosting/updates#updating

All releases: https://careerbot.dev/changelog#v0.14.0

## 0.13.1 · 2026-10-19 — Broader direction job titles

Directions now propose 10 to 20 job titles, covering the many ways companies name the same work, and their criteria show the industries your goals add to every search. A clearer message when GitHub isn't set up on a self-hosted copy.

### Better

- A direction's industries show the ones your goals add to its search, and mark its own ones your goals don't name as from your record.
- Filling in a direction lists 10 to 20 titles, the names companies actually use for that work at your level.

### Fixed

- When GitHub isn't set up on a copy, Projects and Settings say so, and a self-hosted copy's owner gets a link to how to set it up.
- On a phone, Settings' GitHub row shows its button once instead of twice.

All releases: https://careerbot.dev/changelog#v0.13.1

## 0.13.0 · 2026-10-16 — Company sorting, archiving and direction merges

Companies can be sorted and archived, directions can be merged with Undo, and Getting started can use any model. Skills are one per item in Title Case.

### New

- Companies can be sorted, shows how far ranking has got, checks a range with Shift-click, and can archive companies out of every list until restored.

### Better

- Getting started can use any OpenRouter model, aliases included, not just the four recommended ones, each shown with its price per million tokens.
- Merging a direction carries over its titles, criteria, companies, roles, pursuits, resumes and notes at their better fit, and Undo puts it all back.
- Skills come one per item in Title Case (Radio Advertising, Media Buying), a combined one awaiting review is split, and a name you edited stays as written.

### If you host your own copy

**Read before updating.**

- Optional, once: run `npx convex run skills:titleCase` to put the skill names CareerBot already proposed in Title Case (names you edited are left alone); `npx convex run skills:titleCaseUndo` puts them back.

How to update: https://careerbot.dev/docs/self-hosting/updates#updating

All releases: https://careerbot.dev/changelog#v0.13.0

## 0.12.2 · 2026-10-16 — Docker Hub base image fallback for CI

Builds release images from Docker Hub when signed in so CI avoids shared mirror limits.

### Fixed

- Release images build from Docker Hub's node image when CI is signed in there, as AWS's mirror now limits shared runners too.

All releases: https://careerbot.dev/changelog#v0.12.2

## 0.12.1 · 2026-10-16 — Updated Convex self-hosted image registry

Updates self-hosted Compose files to pull Convex backend images from ghcr.io/convex.

### Fixed

- Self-hosted copies pull Convex's images from ghcr.io/convex, where Convex moved them; the old address refuses downloads.

### If you host your own copy

**Read before updating.**

- Take the new compose.yaml before your next pull. A copy already running keeps working until its Convex images need pulling again.

How to update: https://careerbot.dev/docs/self-hosting/updates#updating

All releases: https://careerbot.dev/changelog#v0.12.1

## 0.12.0 · 2026-10-16 — AI web company discovery, Activity cancel and account reset

Find companies without Apollo using AI web search and job boards, or alongside it. Settings is now about your account, with search settings on Companies, plus Reset account, cancel and clear in Activity, and deleting a story with what came only from it.

### New

- Cancel work in Activity (it stops after the step it's on, keeping what it finished), and clear finished items off the list, with Undo.
- Companies can be found without an Apollo key, by a web search for ones that fit each direction and ones hiring now, each with where it was seen.
- Reset your account in Settings, Your data to clear your workspace and start over, keeping your sign-in, settings, spending and, if you like, your keys.

### Better

- Settings is for your account: keys, Drive and GitHub are in Connections, search settings on Companies, reminders in Pursuits; direction seeds add to yours.
- Deleting a story asks whether what came only from it goes too, with counts, and keeps anything another story also backs.
- Search settings opens in a wider dialog on a computer, with each setting's choices beside it.

### Fixed

- Deleting a story now also deletes what you rejected that came only from it, with its reasons, so it no longer steers what CareerBot finds in your other stories.

All releases: https://careerbot.dev/changelog#v0.12.0

## 0.11.0 · 2026-10-15 — Whole-story extraction and keyboard Review

Reading a story now covers the whole story, writes figures plainly, and gathers your skills, tools and certifications. Review's arrow keys decide, rejecting no longer asks why, directions fill themselves in when approved, and limits only clash when they truly conflict.

### New

- An approved direction with nothing filled in now fills itself in, with the cost shown before you approve, and Getting started shows each direction's state.

### Better

- Deciding the last of a story's items says it then reads insights and gathers your skills, with the cost; edits to approved facts no longer start either.
- Reject, Not for me and Remove now act at once everywhere, with Undo; "… with a note" in the ⋯ menu asks why first when you want to say.
- In Review the arrow keys decide (→ approve, ← reject, ↑ edit, ↓ reject with a note), S skips a card to the end, and Reject no longer asks why first.

### Fixed

- Limits clash only when both can't hold; Work and Companies never clash, and a clash names the other limit with Edit and Keep both.
- Models that always point at a family's newest model, like Claude Haiku Latest, now run, priced as the model they point at.
- Reading a story writes confident facts with your numbers as given, covers every part and tool, and gathers your skills, tools and certifications after review.
- In Brave on a computer, which has no speech recognition, Talk no longer fails after asking for the microphone; it points to dictation or another browser.

All releases: https://careerbot.dev/changelog#v0.11.0

## 0.10.1 · 2026-10-14 — Maintenance

The release notes for 0.10.0 now describe careerbot.dev's own AI as coming once it's turned on. Until then you add your own OpenRouter key.

### Fixed

- The 0.10.0 notes now say careerbot.dev's own AI comes once it's turned on; until then you add your own OpenRouter key.

All releases: https://careerbot.dev/changelog#v0.10.1

## 0.10.0 · 2026-10-14 — Account deletion, pursuit sorting and invite sign-ups

You can delete your account from Settings, sort Pursuits by when roles were posted, and careerbot.dev now lets people in by invite. CareerBot reads more job boards, and connecting GitHub or Google Drive only finishes for the account that started it.

### New

- Delete your account in Settings, Your data, by typing its name; your workspace, files, keys and Drive and GitHub connections go with it, then you're signed out.
- CareerBot now reads Eightfold boards and iCIMS career sites, and keeps more of what Workable, BambooHR, Rippling and JazzHR boards state about a role.
- On careerbot.dev you join with an invite link that says what's included, and Getting started fits in one sitting.
- careerbot.dev can now offer CareerBot's own AI within a monthly allowance, once it's turned on; Settings and Today say when it's used up and what you can do.
- Pursuits can list roles newest posted first, across every role that passes your filters, from Sort by on the list's menu.

### Better

- The Apollo key in Settings and the Apollo docs now say it's optional, used only for your own search, and that your use must follow Apollo's terms.
- CareerBot no longer reads SmartRecruiters or Teamtailor boards, because their published rules ask automated readers and AI to stay away.

### Fixed

- Connecting GitHub or Google Drive now finishes only in the account that started it, so nobody can send you a link that puts yours in their account.
- Importing an edited export file can no longer link your rows to rows from another account on the same copy.
- Filtering Pursuits by Posted within no longer makes the list start over again and again, and says so when no roles were posted in that time.
- Checking an OpenRouter or Brave key and loading the model list now need you to be signed in.
- The mouse wheel and trackpad scroll the page again with the pointer over an image, a row or a card, in the app and the docs.

All releases: https://careerbot.dev/changelog#v0.10.0

## 0.9.6 · 2026-10-14 — Arrow keys in Review

Arrow keys now move through Review, next to J and K. Building the release images no longer depends on Docker Hub's anonymous download limit.

### Better

- In Review the arrow keys step through cards as J and K do; → or ↓ for the next, ← or ↑ for the previous, and ↓ or ↑ on a row opened from List.

### Fixed

- Building the images no longer fails when Docker Hub limits downloads, because the Node base image now comes from its official public mirror.

All releases: https://careerbot.dev/changelog#v0.9.6

## 0.9.5 · 2026-10-09 — Budget-aware role checks without wasted AI calls

Checking roles now waits when other AI work holds the budget, runs one check at a time, and never throws away AI work you already paid for. Ranking roles again while a check runs no longer fails.

### Fixed

- A long link in an item's Details, like an open role's title on a company, is now cut short inside the column instead of running past the edge of the window.
- Ranking roles again for a direction while a roles check is running no longer fails; the roles are ranked again alongside the check.
- Checking roles near the end of your AI budget now keeps every role sort it paid for, instead of throwing some away when the budget turned one down.
- Ranking roles again while a roles check is paused for the budget now picks that check up again instead of running a second one beside it.
- Checking roles near the end of your AI budget no longer pauses while there's budget left; it waits for running AI work to finish, then carries on.

All releases: https://careerbot.dev/changelog#v0.9.5

## 0.9.4 · 2026-10-08 — Faster role checks and pause-on-budget recovery

Checking roles is faster and no longer fails when many roles are saved at once. When your AI budget runs short, it now pauses with a plain reason and resumes when you raise it.

### Fixed

- Checking roles at many companies at once no longer fails with "Couldn't check roles" when the Reports counts are updated by several checks together.
- Checking roles reads job descriptions many times faster, because the workers that share the work no longer keep reaching for the same roles.
- Checking roles with too little AI budget left for its next step now pauses and says why in Activity, instead of staying on running.

All releases: https://careerbot.dev/changelog#v0.9.4

## 0.9.3 · 2026-10-08 — Updated home page and idle tab fix

The website now explains how CareerBot starts from your career, not your resume, and links to CareerBot on GitHub, X and LinkedIn. An open tab no longer keeps loading pages in the background.

### Better

- The website's footer links to CareerBot on GitHub, X and LinkedIn, and every footer links to the source on GitHub.
- The website now explains how CareerBot differs from tools that start from your resume, and Questions answers how it differs from a resume builder.

### Fixed

- In Pursuits, a role against your limits keeps its title and company in view; a long limit is cut short, its full words in a tooltip.
- An open CareerBot tab no longer keeps loading pages in the background.
- The website now says plainly that paid work waits for a budget and that your own copy runs from prebuilt Docker images.

All releases: https://careerbot.dev/changelog#v0.9.3

## 0.9.2 · 2026-10-07 — Privacy docs and stricter public export checks

The privacy docs now point to Settings, Your data for a copy of everything, and the home page no longer says the source is coming soon. The public export now checks personal details more strictly.

### Fixed

- The home page comparison no longer says the source is going public soon; it is on GitHub.
- The privacy docs now point to Settings, Your data for a copy of everything; deleting an account is still by email.

All releases: https://careerbot.dev/changelog#v0.9.2

## 0.9.1 · 2026-10-07 — Open-source release on GitHub

The source is now public on GitHub, and the open-source page links to it. An export now refuses up front when it would be too big for any copy to import.

### Better

- The public repository and release images now use the CareerBot organization.
- The Open source page links to the source on GitHub and the self-hosting guide, and the waitlist is now for the hosted version only.

### Fixed

- A workspace with more documents and pursuits than an import can open is now told so when it exports, instead of making an export no copy can import.

### If you host your own copy

**Read before updating.**

- Update compose.yaml to use `ghcr.io/careerbotdev/careerbot-web` and `ghcr.io/careerbotdev/careerbot-setup` before pulling the new release.

How to update: https://careerbot.dev/docs/self-hosting/updates#updating

All releases: https://careerbot.dev/changelog#v0.9.1

## 0.9.0 · 2026-10-06 — Full workspace export and import

You can now export everything in your workspace as one file and import it into another copy, including careerbot.dev. Lists and their selection look cleaner, and a copy you run yourself can use any ports you choose.

### New

- Export your whole workspace from Settings, Your data, and import it into an empty workspace on another copy or careerbot.dev.

### Fixed

- The docs' link to a page's source opens it on the repository's master branch.
- A hovered row's actions no longer let its second line peek out, and while nothing is selected the bulk bar's actions say why they're off.

### If you host your own copy

**Read before updating.**

- CONVEX_PORT and CONVEX_SITE_PORT can now be changed while NEXT_PUBLIC_CONVEX_URL and CONVEX_SITE_ORIGIN are localhost addresses (set those to match). Before, another port there broke sign-in, and would leave an export or import waiting.

How to update: https://careerbot.dev/docs/self-hosting/updates#updating

All releases: https://careerbot.dev/changelog#v0.9.0

## 0.8.1 · 2026-10-06 — Cleaner self-hosted update steps

Update steps for copies you run yourself are now listed one per line, and Settings says Not checked yet until the first update check. The hosted version now only announces a release once its images are ready.

### Fixed

- A copy you run yourself hears of a new version only once its images can be pulled.
- The steps for a copy you run yourself show as one list in the release notes, without a second bullet before the first.
- The privacy page and docs now say the daily update check shows careerbot.dev your server's IP address, as any web request does.
- Settings, Updates says Not checked yet until a check has reached careerbot.dev, instead of Up to date.

All releases: https://careerbot.dev/changelog#v0.8.1

## 0.8.0 · 2026-10-06 — Public read-only demo and Docker self-hosting

You can now try CareerBot without an account in a read-only demo, and lists show checkboxes only when you choose to select. Copies you run yourself now update from ready-made images and tell you when a new version is out.

### New

- You can look around CareerBot without an account in a read-only demo at demo.careerbot.dev, with a made-up person's search already in it.
- On a copy you run yourself, Settings shows when a new version is out, with its notes and the steps to update.
- After an update, a note tells you the new version and opens what changed in it.

### Better

- A copy you run yourself now downloads ready-made images for each release instead of building on your server.
- Lists no longer show checkboxes as you move over them; choose Select in the list's menu, Shift-click or long-press to pick several.
- The demo says plainly that it reads no job boards and holds no keys, and its dates stay as of the day it was made.
- The docs show screenshots of the app, in light or dark to match your theme.

### Fixed

- The open-source page now says an Apollo key is optional, as it always was.
- The Built on card on a resume line stays under its chip when you move your pointer into it.
- A career break now opens beside your roles like a role does, and its long text no longer spills out of the list.
- Role details now say No clearance needed instead of None clearance.
- Pane widths you set by dragging now stay the same on every screen and after a reload.
- In the docs, a step written on one line no longer puts each bold word and key on a row of its own.

### If you host your own copy

**Read before updating.**

- Back up first ([Backups](https://careerbot.dev/docs/self-hosting/updates#backups)).
- Docker Compose: in the folder you cloned, `git pull`, then `docker compose pull && docker compose up -d` (no more `--build`). To stay on one release from now on, set it in `.env`, such as `CAREERBOT_VERSION=0.8.0`.
- Coolify and Dokploy: deploy again. Nothing is built on the server any more. Later updates: change `CAREERBOT_VERSION` to the new version and deploy again ([Updating](https://careerbot.dev/docs/self-hosting/updates#updating)).
- The images Docker Compose built for earlier versions aren't used any more. They're named after your folder: `docker image rm careerbot-web careerbot-convex-setup` removes them for a folder called `careerbot`.

How to update: https://careerbot.dev/docs/self-hosting/updates#updating

All releases: https://careerbot.dev/changelog#v0.8.0

## 0.7.0 · 2026-10-05 — Two pursuit paths: apply or outreach

A pursuit now takes one of two paths, or both: apply through the posting, or write to the hiring manager, the team or a recruiter. CareerBot finds the people, drafts the message, reminds you to follow up and shows which path brings replies.

### New

- Choose a path for each pursuit: Apply through the posting, Outreach to the people who hire, or both.
- Find contacts in three groups (hiring manager, team and recruiting), move someone to another group, and add a person you already know at the company.
- Write an outreach message in four parts: who you are, why this role, why you fit, and one small ask that suits the person.
- Start outreach at a company that has no open role.
- Mark a reply on a contact, and the pursuit moves to In conversation.
- When an outreach message gets no reply for a week, CareerBot asks you to follow up, then to write to the next contact.
- Outcomes shows replies, interviews and offers by path, and replies by group.
- A pursuit's Role tab shows the role as it was when you started.
- Getting started walks you through your first pursuit on either path.
- Docs at /docs, in every copy, for its own version.

### Better

- Firm limits on pay, seniority, travel, schedule and past employers set roles apart, with the reason.
- Time away from work is offered as a career break, and numbers you only guessed at stay estimates in resumes and letters.
- Resumes, cover letters and other writing fail less often.
- Pursuits fit a phone's screen down to 320 pixels wide.

### Fixed

- With 10 or more pursuits, the Pursuits list no longer runs past the edge at half width.

### If you host your own copy

**Read before updating.**

- Docker Compose now publishes its ports on this machine only (`127.0.0.1`). If you reached CareerBot or Convex from another machine without a proxy, set `BIND_ADDRESS=0.0.0.0` in `.env`.

How to update: https://careerbot.dev/docs/self-hosting/updates#updating

All releases: https://careerbot.dev/changelog#v0.7.0
