import { passOn } from "../../../chatProxy";

const on = (req: Request) => passOn(req, "/mcp-auth/.well-known/oauth-authorization-server");
export { on as GET, on as OPTIONS };
