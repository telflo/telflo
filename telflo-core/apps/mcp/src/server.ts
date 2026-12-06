/*
 * The Telflo MCP server: its tools on one session (the login it started
 * with), and its instructions. Resources and prompts it has none.
 */

import { McpServer } from "@modelcontextprotocol/server";
import { INSTRUCTIONS } from "./instructions.js";
import type { Session } from "./session.js";
import { registerAccountTools } from "./tools/account.js";
import { registerCheckTools } from "./tools/checks.js";
import { registerConfigurationTools } from "./tools/configurations.js";
import { registerFleetTools } from "./tools/fleets.js";
import { VERSION } from "./version.js";

export function createTelfloServer(session: Session): McpServer {
  const server = new McpServer({ name: "telflo", version: VERSION }, { instructions: INSTRUCTIONS });
  registerAccountTools(server, session);
  registerConfigurationTools(server, session);
  registerCheckTools(server, session);
  registerFleetTools(server, session);
  return server;
}
