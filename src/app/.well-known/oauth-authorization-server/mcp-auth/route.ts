import { passOn } from "../../../chatProxy";

// CareerBot's sign-in for chats (RFC 8414) (chatProxy.ts).
const on = (req: Request) => passOn(req, "/.well-known/oauth-authorization-server/mcp-auth");
export { on as GET, on as OPTIONS };
