import { passOn } from "../../chatProxy";

// A chat app registering itself to connect (chatProxy.ts).
const on = (req: Request) => passOn(req, "/mcp-auth/register");
export { on as POST, on as OPTIONS };
