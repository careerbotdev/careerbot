import { passOn } from "../../../chatProxy";

const on = (req: Request) => passOn(req, "/mcp-auth/.well-known/openid-configuration");
export { on as GET, on as OPTIONS };
