import { passOn } from "../../chatProxy";

// What protects the MCP server, for a chat app that asks at the root (RFC 9728) (chatProxy.ts).
const on = (req: Request) => passOn(req, "/.well-known/oauth-protected-resource");
export { on as GET, on as OPTIONS };
