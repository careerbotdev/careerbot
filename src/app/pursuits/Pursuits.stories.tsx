import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { BottomBar } from "@/components/BottomBar";
import { useScreenSize } from "@/components/Panes";
import { ShellProvider, useShellState } from "../shell/ShellContext";
import { api } from "../../../convex/_generated/api";
import { PaneBoundary } from "../Recovery";
import { answer, StoryConvex, StoryRouter } from "../storyConvex";
import { PursuitLink } from "./PursuitLink";
import { type InternalMove, pursuitsFixtures } from "./fixtures";
import { inPane } from "../../../.storybook/storyPane";
import { Pursuits } from "./Pursuits";

// The Pursuits screen with fixture data, one story per board of the Pursuits page: a role not started (with its ⋯,
// Not for me and the filters open), the list's ⋯, a pursuit with its follow-up and the resume beside it, choosing a
// path, a pursuit contacted on the Outreach path, an outreach message gone quiet (follow up), the next contact after a
// follow-up, outreach to a company with no open role, a pursuit's Role tab (with and without an open role), answers
// with Ask, contacts with a message, adding a contact, a closed pursuit, By direction, All roles with none posted in
// the last 7 days, All roles with Against your limits open, and an internal move (a pursuit where Wren works now)
// with What you know: nothing said yet, sorted and waiting, decided, and a long name on a large screen and a phone. Clicks, J and K, Enter and Esc work as in the app;
// resize the window for medium (768 to 1279) and the phone (under 768).

function Fixture({ query, ...options }: { query: string; empty?: boolean; internal?: InternalMove; pausedAsk?: boolean; failUndo?: boolean; posting?: "attach" | "saved" }) {
  const [answers] = useState(() => pursuitsFixtures(options));
  return (
    <ShellProvider>
      <StoryConvex answers={answers}>
        <StoryRouter path="/pursuits" query={query}>
          <div className="-m-6 flex h-screen flex-col overflow-hidden">
            <div className="flex min-h-0 flex-1 flex-col">
              <Pursuits />
            </div>
            <Bar />
          </div>
        </StoryRouter>
      </StoryConvex>
    </ShellProvider>
  );
}

function Bar() {
  const small = useScreenSize() === "small";
  const { bar } = useShellState();
  return small && bar ? <BottomBar mode={bar} /> : null;
}

const meta = { title: "Screens/Pursuits", parameters: { layout: "fullscreen", nextjs: { appDirectory: true } } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const page = () => within(document.body);
const role = "status=all&role=post-sc-demand&direction=dir-solutions";

export const Role: Story = { render: () => <Fixture query={role} /> };
export const RateCheckedRole: Story = {
  render: () => <Fixture query={role} />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    const list = within(await pane.findByRole("list", { name: "Roles" }));
    const checked = list.getByRole("button", { name: /Senior Solutions Consultant, Enterprise/ });
    checked.focus();
    await userEvent.keyboard("x");
    await expect(await pane.findByRole("group", { name: "Selected rows" })).toHaveTextContent("1 selected");
    await userEvent.keyboard("i");
    await waitFor(() => expect(checked).toHaveTextContent("Interested"));
    await expect(list.getByRole("button", { name: /Solutions Consultant, Demand Planning/ })).not.toHaveTextContent("Interested");
  },
};
export const StartInPlace: Story = {
  render: () => <Fixture query={role} />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await page().findByRole("button", { name: /^Start\b/ }));
    await expect(await pane.findByRole("tab", { name: "Overview" })).toBeVisible();
    await expect(pane.getByRole("tab", { name: "Role" })).toBeVisible();
  },
};
export const UndoFailure: Story = { name: "All roles, one rating fails to undo", render: () => <Fixture query="status=all" failUndo /> };

// The old address redirects to the same list. Use the story router for that change as well as the panel's Back.
function LinkedScreen() {
  const id = useSearchParams().get("legacy");
  return id === null ? <Pursuits /> : <PursuitLink id={id} />;
}

function RecoveryFixture({ query, fail }: { query: string; fail?: boolean }) {
  const [answers] = useState(() => {
    const unavailable = () => { throw new Error("Role lookup failed in the fixture"); };
    // As in the app, an invalid id sent directly to a strict query would fail, not return an empty item.
    return {
      ...pursuitsFixtures(),
      ...answer(api.roles.get, unavailable),
      ...answer(api.pursuits.get, unavailable),
      ...(fail ? answer(api.roles.find, unavailable) : {}),
    };
  });
  return (
    <ShellProvider>
      <StoryConvex answers={answers}>
        <div className="-m-6 flex h-screen flex-col overflow-hidden">
          <PaneBoundary>
            <StoryRouter path="/pursuits" query={query}>
              <LinkedScreen />
            </StoryRouter>
          </PaneBoundary>
          <Bar />
        </div>
      </StoryConvex>
    </ShellProvider>
  );
}

export const MissingRole: Story = { render: () => <RecoveryFixture query="status=all&role=pur-outreach-copperline" /> };
export const EmptyRole: Story = { render: () => <RecoveryFixture query="status=all&role=" /> };
export const MissingPursuit: Story = { render: () => <RecoveryFixture query="status=pursuing&pursuit=post-sc-demand" /> };
export const MissingLink: Story = { render: () => <RecoveryFixture query="legacy=missing" /> };
export const MissingCompany: Story = { render: () => <RecoveryFixture query="status=all&company=not-a-company-id" /> };
// Open any role to fail the query. Retry remounts the list with its original address.
export const FailedQuery: Story = { render: () => <RecoveryFixture query="status=all" fail /> };

// The higher work fit conflicts for one direction only. Starting from the conflict asks
// which direction to pursue and keeps the lower-scoring option available.
export const DirectionConflict: Story = {
  render: () => <Fixture query="status=all&role=post-sc-demand&direction=dir-planning" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    const advice = within(await pane.findByRole("region", { name: "Recommendation" }));
    await expect(advice.getByText("Set aside")).toBeVisible();
    await expect(advice.getByText("Fit may be out of date")).toBeVisible();
    const start = await pane.findByRole("button", { name: /^Start\b/ });
    const option = start.getAttribute("aria-haspopup") === "dialog" ? "button" : "menuitem";
    await userEvent.click(start);
    const viable = await page().findByRole(option, { name: /^Solutions Consulting/ });
    await expect(viable).toHaveTextContent("Worth a look");
    await expect(page().getByRole(option, { name: /^Supply Planning/ })).toHaveTextContent("Set aside");
  },
};

// The primary direction was scored, the requested direction wasn't. A known firm
// conflict still matters and the other direction's score must not fill in for this one.
export const UnscoredConflict: Story = {
  render: () => <Fixture query="status=all&role=post-planning-dir-3&direction=dir-solutions" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    const advice = within(await pane.findByRole("region", { name: "Recommendation" }));
    await expect(advice.getByText("Work fit · Solutions Consulting")).toBeVisible();
    await expect(advice.getByText("Set aside")).toBeVisible();
    await expect(advice.getByText(/^Set aside by: On-site in Columbus/)).toBeVisible();
    await expect(pane.getByRole("img", { name: "No score" })).toBeVisible();
  },
};

export const MissingDetails: Story = {
  render: () => <Fixture query="status=all" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("button", { name: "Filter" }));
    await userEvent.click(await page().findByRole("option", { name: "Limit details" }));
    await userEvent.click(await page().findByRole("option", { name: "With unknowns" }));
    await pane.findByText(/^2 of \d+$/);
    await userEvent.click(await pane.findByRole("button", { name: "Filter" }));
    await userEvent.click(await page().findByRole("option", { name: "Preferences" }));
    await userEvent.click(await page().findByRole("option", { name: "Preference gap" }));
    await pane.findByText(/^1 of \d+$/);
    await expect(pane.getByText("Product Manager, Fulfillment Software")).toBeVisible();
    await expect(pane.getByText("Check first")).toBeVisible();
    await expect(pane.queryByText("Senior Solutions Consultant, Enterprise")).not.toBeInTheDocument();
  },
};

export const InspectExcluded: Story = {
  render: () => <Fixture query="status=all" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("button", { name: "Filter" }));
    await userEvent.click(await page().findByRole("option", { name: "Preferences" }));
    await userEvent.click(await page().findByRole("option", { name: "Preference gap" }));
    await pane.findByText(/^1 of \d+$/);
    await userEvent.click(await pane.findByRole("button", { name: "Filter" }));
    await userEvent.click(await page().findByRole("option", { name: "Limit details" }));
    await userEvent.click(await page().findByRole("option", { name: "No unknowns" }));
    await pane.findByText("No roles match");
    await userEvent.click(await pane.findByRole("button", { name: /^Set aside by your limits/ }));
    const blocked = within(await pane.findByRole("list", { name: "Set aside by your limits" }));
    await userEvent.click(await blocked.findByText("Director, Supply Planning"));
    const advice = within(await pane.findByRole("region", { name: "Recommendation" }));
    await expect(advice.getByText("Work fit · Supply Planning")).toBeVisible();
    await expect(advice.getByText(/^Set aside by: On-site in Columbus/)).toBeVisible();
    await expect(advice.getByText("Check first: Base pay not listed")).toBeVisible();
  },
};

export const RoleMenu: Story = {
  name: "Role ⋯",
  render: () => <Fixture query={role} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "More for Solutions Consultant, Demand Planning" }));
  },
};

export const NotForMe: Story = {
  name: "Not for me with a note",
  render: () => <Fixture query={role} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "More for Solutions Consultant, Demand Planning" }));
    await userEvent.click(await page().findByRole("menuitem", { name: /^Not for me with a note/ }));
  },
};

export const Filters: Story = {
  render: () => <Fixture query={role} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "Filter" }));
  },
};

export const ListMenu: Story = {
  name: "List ⋯",
  render: () => <Fixture query={role} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "More for Pursuits" }));
  },
};

export const SortBy: Story = {
  name: "Toolbar, Sort by",
  render: () => <Fixture query={role} />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "Sort: Best fit" }));
    await page().findByRole("option", { name: "Newest posted" });
  },
};

export const SortedByPosted: Story = {
  name: "Sorted by posted",
  render: () => <Fixture query="status=all&sort=posted" />,
  play: async ({ canvasElement }) => {
    await inPane(canvasElement).findByRole("button", { name: "Sort: Newest posted" });
  },
};

export const Pursuit: Story = {
  name: "Pursuit, follow-up due",
  render: () => <Fixture query="status=pursuing&role=post-sc-coldchain" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "Tailored resume" }));
  },
};

export const ChoosePath: Story = { name: "Choose a path", render: () => <Fixture query="status=pursuing&role=post-se-lumen" /> };

export const Contacted: Story = { name: "Contacted, Outreach path", render: () => <Fixture query="status=pursuing&role=post-planning-dir" /> };

export const OutreachFollowUp: Story = { name: "Outreach, follow-up due", render: () => <Fixture query="status=pursuing&role=post-fulfillment-head" /> };

export const NoOpenRole: Story = { name: "Outreach, no open role", render: () => <Fixture query="status=pursuing&pursuit=pur-outreach-copperline&tab=people" /> };

// A pursuit's Role tab: the role as it showed before it was started, its details beside (under it on smaller screens).
export const PursuitRole: Story = { name: "Pursuit, Role", render: () => <Fixture query="status=pursuing&role=post-pm-load&tab=role" /> };

const copperline = "status=pursuing&pursuit=pur-outreach-copperline&tab=role";
export const AttachPosting: Story = { render: () => <Fixture query={copperline} posting="attach" /> };
export const AddRole: Story = { render: () => <Fixture query="status=all" /> };
export const SavedPosting: Story = { render: () => <Fixture query="status=pursuing&role=post-pm-load&tab=role" posting="saved" /> };

// Same employer and title, different site: even a closed pursuit still owns its posting.
export const AlreadyLinked: Story = {
  render: () => <Fixture query={copperline} posting="attach" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "Attach a role" }));
    const dialog = within(await page().findByRole("dialog", { name: "Attach a role" }));
    await userEvent.click(await dialog.findByRole("button", { name: /Product Manager, Fulfillment Software.*Columbus/ }));
    await expect(await dialog.findByRole("button", { name: "Open pursuit" })).toBeVisible();
    await expect(dialog.queryByRole("button", { name: "Confirm link" })).not.toBeInTheDocument();
  },
};

// With no open role, the Role tab holds what the company does and the direction it's for.
export const NoOpenRoleRole: Story = { name: "Outreach, no open role, Role", render: () => <Fixture query="status=pursuing&pursuit=pur-outreach-copperline&tab=role" /> };

export const NextContact: Story = {
  name: "Next contact",
  render: () => <Fixture query="status=pursuing&role=post-planning-dir-2" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("tab", { name: /People/ }));
  },
};

export const AnswersAndAsk: Story = {
  name: "Answers and Ask",
  render: () => <Fixture query="status=pursuing&role=post-se-lumen" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("tab", { name: /Answers/ }));
    await userEvent.click(await pane.findByRole("button", { name: "Ask about this role" }));
  },
};

export const PausedAsk: Story = {
  render: () => <Fixture query="status=pursuing&role=post-se-lumen" pausedAsk />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await pane.findByRole("tab", { name: /Overview/ });
    const ask = pane.queryByRole("button", { name: "Ask about this role" });
    if (ask) await userEvent.click(ask);
    else await userEvent.keyboard("/");
  },
};

export const TeachFromSentLetter: Story = {
  name: "Teach without changing a sent letter",
  render: () => <Fixture query="status=pursuing&role=post-sc-coldchain" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("tab", { name: /Letter/ }));
    const sent = (await pane.findByText(/^Dear hiring team,/)).textContent;
    await userEvent.click(await pane.findByRole("button", { name: "Teach" }));
    const dialog = within(await page().findByRole("dialog", { name: "Teach CareerBot" }));
    await userEvent.type(dialog.getByRole("textbox"), "Open with a specific problem I solved instead of counting years.");
    await userEvent.click(dialog.getByRole("button", { name: "Save preference" }));
    await waitFor(() => expect(page().queryByRole("dialog", { name: "Teach CareerBot" })).not.toBeInTheDocument());
    await expect((await pane.findByText(/^Dear hiring team,/)).textContent).toBe(sent);
    await expect(pane.getByText(/kept as sent/i)).toBeVisible();
  },
};

// The cover letter written again with a note (Pursuits — large, letter, write again with guidance).
export const LetterWriteAgain: Story = {
  name: "Letter, write again with a note",
  render: () => <Fixture query="status=pursuing&role=post-se-lumen" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("tab", { name: /Letter/ }));
    await userEvent.click(await pane.findByRole("button", { name: /^Write again/ }));
  },
};

export const People: Story = {
  render: () => <Fixture query="status=pursuing&role=post-pm-load" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("tab", { name: /People/ }));
    await userEvent.click(await pane.findByRole("button", { name: /^Rafael Duarte/ }));
  },
};

export const AddContact: Story = {
  name: "Add a contact",
  render: () => <Fixture query="status=pursuing&role=post-pm-load" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("tab", { name: /People/ }));
    await userEvent.click(await pane.findByRole("button", { name: "Add a contact" }));
  },
};

export const Closed: Story = { render: () => <Fixture query="status=closed&role=post-systems-dir" /> };

export const ByDirection: Story = { name: "By direction", render: () => <Fixture query="status=pursuing" /> };

export const NoDirections: Story = { name: "No directions yet", render: () => <Fixture query="status=all" empty /> };

// All roles for Startup Operations, Posted within 7 days: none are that new, so the list says so (no loader).
export const NonePostedRecently: Story = {
  name: "None posted recently",
  render: () => <Fixture query="status=all" />,
  play: async ({ canvasElement }) => {
    const pane = inPane(canvasElement);
    await userEvent.click(await pane.findByRole("button", { name: "Direction: All" }));
    await userEvent.click(await page().findByRole("option", { name: "Startup Operations" }));
    await userEvent.click(await pane.findByRole("button", { name: "Filter" }));
    await userEvent.click(await page().findByRole("option", { name: "Posted within" }));
    await userEvent.click(await page().findByRole("radio", { name: "7 days" }));
    await userEvent.keyboard("{Escape}");
    await pane.findByText("No roles posted in the last 7 days", undefined, { timeout: 3000 });
  },
};

// All roles with Against your limits open: each role's limit is a long tag, which ends in an ellipsis (its words in a
// tooltip) so the role's title and company keep their width.
export const AgainstYourLimits: Story = {
  name: "Against your limits",
  render: () => <Fixture query="status=all&direction=dir-solutions" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: /Set aside by your limits/ }));
  },
};

// An internal move: a pursuit at Brightwater Provisions, where Wren works now. The title carries the Internal move tag
// and the Overview has What you know: the box to say it, then what was sorted, by kind, to approve.
const internal = "status=pursuing&role=post-pm-planning";

export const InternalMoveEmpty: Story = { name: "Internal move, nothing said yet", render: () => <Fixture query={internal} internal="empty" /> };

export const InternalMoveSorted: Story = { name: "Internal move, sorted to approve", render: () => <Fixture query={internal} internal="waiting" /> };

export const InternalMoveDecided: Story = { name: "Internal move, approved and left out", render: () => <Fixture query={internal} internal="mixed" /> };

// A long name and long sentences wrap; nothing is cut and nothing scrolls sideways.
export const InternalMoveLongName: Story = { name: "Internal move, long name", render: () => <Fixture query={internal} internal="long" /> };

export const InternalMoveLongNamePhone: Story = { name: "Internal move, long name, phone", globals: { viewport: { value: "mobile2" } }, render: () => <Fixture query={internal} internal="long" /> };

export const InternalMoveMenu: Story = {
  name: "Internal move ⋯",
  render: () => <Fixture query={internal} internal="waiting" />,
  play: async ({ canvasElement }) => {
    await userEvent.click(await inPane(canvasElement).findByRole("button", { name: "More for Product Manager, Planning Systems" }));
  },
};
