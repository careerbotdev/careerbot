import { expect, test } from "vitest";
import { githubEmail } from "./auth";

// Signing in with GitHub: which of the person's GitHub emails their account gets, and whether it counts as verified
// (CareerBot's AI without a card needs a verified email).

const emails = [
  { email: "ana@work.example", primary: true, verified: true },
  { email: "ana@home.example", primary: false, verified: false },
  { email: "ana@old.example", primary: false, verified: true },
];

test("the public email on their GitHub profile is the one used, verified only if GitHub has verified it", () => {
  expect(githubEmail("ana@old.example", emails)).toEqual({ email: "ana@old.example", verified: true });
  expect(githubEmail("ana@home.example", emails)).toEqual({ email: "ana@home.example", verified: false });
});

test("with no public email, or one GitHub doesn't list, their primary email is used", () => {
  expect(githubEmail(null, emails)).toEqual({ email: "ana@work.example", verified: true });
  expect(githubEmail("someone@else.example", emails)).toEqual({ email: "ana@work.example", verified: true });
  expect(githubEmail(null, [{ email: "ana@new.example", primary: true, verified: false }])).toEqual({ email: "ana@new.example", verified: false });
});

test("when GitHub's list of emails can't be read, the profile's email is used but isn't counted as verified", () => {
  expect(githubEmail("ana@work.example", [])).toEqual({ email: "ana@work.example", verified: false });
  expect(githubEmail(null, [])).toEqual({ email: null, verified: false });
});
