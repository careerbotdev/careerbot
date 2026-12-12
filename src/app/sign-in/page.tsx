import { OnToPlan } from "./OnToPlan";

// Sign in, from the website's header and footer, and sign-up from its pricing page (?plan=, the plan chosen). Signed
// out, the frame (Shell) shows the sign-in here as it does at any address (the demo's entry on the demo's build); once
// signed in (back from Google or GitHub), this goes on to the chosen plan's checkout, or to Today.
export default function SignInPage() {
  return <OnToPlan />;
}
