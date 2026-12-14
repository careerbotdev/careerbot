import type { TourDef } from "@/components/Tour";

// Companies: the list by rating, rating one, and the open company with its fit, roles and details.
export const COMPANIES_TOUR: TourDef = {
  id: "companies",
  name: "Companies",
  steps: [
    { title: "Companies", body: "Target and Maybe both watch open roles into Pursuits. Maybe doesn’t lower their final job rank: job fit, preferences and newness decide that. Companies can be worth considering without being dream employers." },
    { target: "companies.list", title: "Targets, Maybe, Found, Set aside", body: "Targets and Maybe are the companies you rated. Found holds new ones, best fit first. Set aside holds ones you passed on, ones that don’t fit your goals, and ones that aren’t a place to work. On a row, T rates it Target, M Maybe and R Not for me; J and K move through the list." },
    { target: "companies.filters", side: "bottom", title: "Filter and sort", body: "Filter by direction (or reason on Set aside) and change the list order right in the bar." },
    { target: "companies.rating", side: "bottom", title: "Your rating", body: "Target, Maybe or Not for me for the open company; U restores the old rating and reason. Not for me stops watching and steers discovery away from similar companies when learning is on. An unrated company is not watched. The list’s Select offers all three together on desktop and phone." },
    { target: "companies.about", title: "About", body: "What the company does, read from its website. Fill in details, in the list’s ⋯, reads the ones not filled in yet." },
    { target: "companies.fit", title: "Directions", body: "How well the company fits each of your directions, and why." },
    { target: "companies.roles", title: "Open roles", body: "Its best open roles for your directions, ranked. Open one to see it in Pursuits, or all of them from the link below." },
    { target: "companies.details", side: "left", title: "Details", body: "Its website and job board, which you can edit with E, how much of the board has been read, when its roles were read and its fit checked, and the people you know there. Check again reads its board afresh and says what it costs first." },
    { target: "companies.more", side: "bottom", title: "Find companies and more", body: "Use + to Find companies (shows each search and its Apollo credits first). Inside ⋯: Fill in details, Select several and Search settings: companies you like, industries, your goals and your ratings." },
  ],
};
