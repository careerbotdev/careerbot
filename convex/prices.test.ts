import { expect, test } from "vitest";
import { dollars, marginCents, stripeFeeCents, topUpCents } from "./prices";

test("a top-up's price adds the plan's margin, rounded up to the cent; what a price leaves takes off its AI and Stripe's fee", () => {
  expect(topUpCents(10)).toBe(1000);
  expect(topUpCents(10, 25)).toBe(1250);
  expect(topUpCents(5, 33)).toBe(665);
  expect(topUpCents(7, 15)).toBe(805);
  expect(stripeFeeCents(1900)).toBe(85);
  // $19 a month with up to $5 of AI: $19 - $5 - $0.85.
  expect(marginCents(1900, 5)).toBe(1315);
  expect(marginCents(1000, 10)).toBe(-59);
  expect([dollars(1900), dollars(1250), dollars(-59)]).toEqual(["$19", "$12.50", "-$0.59"]);
});
