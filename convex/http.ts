import { httpRouter } from "convex/server";
import { webhook as stripeWebhook } from "./stripe";
import { auth } from "./auth";
import { callback as driveCallback, connectRedirect as driveConnect } from "./drive";
import { authorized, connectRedirect, setup, webhook } from "./github";
import { appCreated, newApp } from "./githubApp";
import { handle as mcp, noStream } from "./mcp";
import { authorizationServer, preflight, protectedResource, register, token } from "./mcpAuth";
import { IMPORT_PATH, importUpload, importUploadOptions } from "./yourData";
import { UNSUBSCRIBE_PATH, unsubscribeRoute } from "./waitlist";

const http = httpRouter();
auth.addHttpRoutes(http);

// GitHub: creating CareerBot's GitHub App (operator, once), connecting a workspace, and the app's webhook.
http.route({ path: "/github/app/new", method: "GET", handler: newApp });
http.route({ path: "/github/app/created", method: "GET", handler: appCreated });
http.route({ path: "/github/connect", method: "GET", handler: connectRedirect });
http.route({ path: "/github/setup", method: "GET", handler: setup });
http.route({ path: "/github/authorized", method: "GET", handler: authorized });
http.route({ path: "/github/webhook", method: "POST", handler: webhook });
http.route({ path: "/stripe/webhook", method: "POST", handler: stripeWebhook });

// Google Drive: connecting a workspace (its own consent, drive.file only).
http.route({ path: "/google/drive/connect", method: "GET", handler: driveConnect });
http.route({ path: "/google/drive/callback", method: "GET", handler: driveCallback });

// Settings, Your data: the ZIP to import, stored as the signed-in sender's own import.
http.route({ path: IMPORT_PATH, method: "POST", handler: importUpload });
http.route({ path: IMPORT_PATH, method: "OPTIONS", handler: importUploadOptions });

// The waitlist's email: the link to be taken off the list, and mail apps' one-click unsubscribe.
http.route({ path: UNSUBSCRIBE_PATH, method: "GET", handler: unsubscribeRoute });
http.route({ path: UNSUBSCRIBE_PATH, method: "POST", handler: unsubscribeRoute });

// Chats (Claude, ChatGPT) connected to a person's CareerBot: the MCP server, how a chat finds where to sign in, and the
// sign-in itself (mcp.ts, mcpAuth.ts). Allowing happens in the app, at /connect.
http.route({ path: "/mcp", method: "POST", handler: mcp });
http.route({ path: "/mcp", method: "GET", handler: noStream });
http.route({ path: "/mcp", method: "DELETE", handler: noStream });
for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) http.route({ path, method: "GET", handler: protectedResource });
for (const path of [
  "/.well-known/oauth-authorization-server/mcp-auth",
  "/mcp-auth/.well-known/oauth-authorization-server",
  "/.well-known/openid-configuration/mcp-auth",
  "/mcp-auth/.well-known/openid-configuration",
]) {
  http.route({ path, method: "GET", handler: authorizationServer });
  http.route({ path, method: "OPTIONS", handler: preflight });
}
http.route({ path: "/mcp-auth/register", method: "POST", handler: register });
http.route({ path: "/mcp-auth/token", method: "POST", handler: token });
for (const path of ["/mcp", "/mcp-auth/register", "/mcp-auth/token", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"])
  http.route({ path, method: "OPTIONS", handler: preflight });

export default http;
