import { passOn } from "../../../chatProxy";

// What protects the MCP server and where to sign in (RFC 9728) (chatProxy.ts).
const on = (req: Request) => passOn(req, "/.well-known/oauth-protected-resource/mcp");
export { on as GET, on as OPTIONS };
