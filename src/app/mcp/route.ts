import { passOn } from "../chatProxy";

// CareerBot's MCP server, at the site's address (chatProxy.ts).
const on = (req: Request) => passOn(req, "/mcp");
export { on as GET, on as POST, on as DELETE, on as OPTIONS };
