// What CareerBot's plans and top-ups cost and leave, worked out the same way in Stripe's checkout (stripe.ts), the app
// and the plan builder. Pure module.

// Stripe's fee on a card payment in the US, as an estimate: 2.9% and 30¢.
export const STRIPE_FEE = { pct: 2.9, cents: 30 };

// The limits when setting a plan and when accepting a paid Checkout session, even if the plan has since changed.
export const MAX_TOP_UP = 500;
export const MAX_MARGIN_PCT = 300;

// What a top-up of `usd` dollars of AI costs, in cents, with the plan's margin on top: rounded up to the cent.
export const topUpCents = (usd: number, marginPct = 0) => Math.ceil(usd * (100 + marginPct) - 1e-6);

// Stripe's fee on a payment of `cents`, rounded to the cent.
export const stripeFeeCents = (cents: number) => Math.round((cents * STRIPE_FEE.pct) / 100 + STRIPE_FEE.cents);

// What a payment of `cents` leaves after the AI it pays for (aiUsd, at most) and Stripe's fee, in cents; negative when it
// doesn't cover them.
export const marginCents = (cents: number, aiUsd: number) => cents - Math.round(aiUsd * 100) - stripeFeeCents(cents);

// Cents as dollars, the cents shown only when there are some: "$19", "$12.50", "-$1.20".
export const dollars = (cents: number) => `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toFixed(Math.abs(cents) % 100 ? 2 : 0)}`;
