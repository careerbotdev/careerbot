import { passOn } from "../../../chatProxy";

const on = (req: Request) => passOn(req, "/.well-known/openid-configuration/mcp-auth");
export { on as GET, on as OPTIONS };
