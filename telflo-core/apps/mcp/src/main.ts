/*
 * The bin's run: `telflo-mcp --version` prints the version; otherwise the
 * server serves over stdio until its host closes it. It writes nothing but
 * the protocol: no log, no banner.
 */

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createTelfloServer } from "./server.js";
import { sessionOf } from "./session.js";
import { VERSION } from "./version.js";

export async function main(argv: readonly string[]): Promise<void> {
  if (argv.slice(2).includes("--version")) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  await createTelfloServer(sessionOf()).connect(new StdioServerTransport());
}
