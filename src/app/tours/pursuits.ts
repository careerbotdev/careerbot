import type { TourDef } from "@/components/Tour";

// Pursuits: the tabs and filters, the list, a role's Start/Interested/Not for me, a pursuit's status and tabs, J and K.
export const PURSUITS_TOUR: TourDef = {
  id: "pursuits",
  name: "Pursuits",
  steps: [
    { title: "Pursuits", body: "The roles ranked for your directions and the pursuits you’ve started, in one place. Open a role to decide on it; start it to track the application." },
    { target: "pursuits.tabs", title: "Tabs", body: "All roles lists every ranked role, best first. Interested keeps the roles you marked until you start them. Pursuing holds what’s under way, Closed what has ended." },
    { target: "pursuits.filters", title: "Filters", body: "Direction shows one direction’s roles and pursuits. On All roles and Interested, + Filter narrows by work fit, preference gaps or missing details. Clear puts them back." },
    { target: "pursuits.list", title: "The list", body: "The score measures how well the work fits. Check the advice below the company before you decide. Open Set aside by your limits to inspect firm conflicts without changing your ratings." },
    { target: "pursuits.role", title: "Deciding on a role", body: "Start (S) begins a pursuit of the role, free. Interested (I) keeps it in mind. Not for me (R) sets it aside at once, and U undoes; Not for me with a note, in ⋯, asks why first." },
    { target: "pursuits.status", title: "A pursuit", body: "Status records where it stands; set Closed with the reason when it ends, and Undo takes a change back. The tabs below hold its Overview, the Role as it was posted, Resume, Letter, Answers, People and Notes." },
    { target: "pursuits.keys", title: "Keys", body: "J and K move to the next and previous item in the list. Esc closes the one open." },
    { target: "pursuits.more", title: "More for Pursuits", body: "Add a role and By direction sit beside this menu. Inside: Select several to rate many roles at once, paid Rank again and Check roles again runs, and a shortcut to Roles and reminders settings." },
  ],
};
