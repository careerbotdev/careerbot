import { passOn } from "../../chatProxy";

// A chat app exchanging a code or refresh token (chatProxy.ts).
const on = (req: Request) => passOn(req, "/mcp-auth/token");
export { on as POST, on as OPTIONS };
