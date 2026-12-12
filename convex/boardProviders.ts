// Job boards CareerBot can read without the company's credentials. Each was checked against a real company's board.
export const BOARD_PROVIDERS = [
  "greenhouse",
  "lever",
  "ashby",
  "workday",
  "smartrecruiters",
  "breezy",
  "personio",
  "rippling",
  "gem",
  "workable",
  "recruitee",
  "bamboohr",
  "pinpoint",
  "teamtailor",
  "jobvite",
  "icims",
  "oracle",
  "jazzhr",
  "dover",
  "eightfold",
  // A DirectEmployers career site (the National Labor Exchange's), a company's own or its group's.
  "directemployers",
  // A company's own career site, read from its sitemap and job pages' markup.
  "careersite",
  "apollo",
] as const;
export type BoardProvider = (typeof BOARD_PROVIDERS)[number];
