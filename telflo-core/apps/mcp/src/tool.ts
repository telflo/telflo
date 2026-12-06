/*
 * How a tool is defined: its name, words, input and output schemas and
 * annotations, and what it runs. Every tool:
 *
 * - answers the login's problem when the server has no usable login;
 * - answers its result as structured content under its output schema, the
 *   same JSON as text;
 * - answers any failure as a tool error (`errors.ts`), never a thrown one.
 */

import type { CallToolResult, McpServer, ToolAnnotations } from "@modelcontextprotocol/server";
import type { z } from "zod";
import { errorResult } from "./errors.js";
import type { Session, Signedin } from "./session.js";

/** A read: nothing changes, so a host may call it freely. */
export const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** A write that adds or changes something (nothing is ever deleted). */
export const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** A write that changes nothing more when repeated (a publish, an assignment). */
export const WRITE_IDEMPOTENT: ToolAnnotations = { ...WRITE, idempotentHint: true };

export interface ToolSpec<Input extends z.ZodObject, Output extends z.ZodObject> {
  name: string;
  title: string;
  description: string;
  input: Input;
  output: Output;
  annotations: ToolAnnotations;
}

/** A tool's result: its JSON as text, and as structured content. */
export function resultOf(value: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], structuredContent: value };
}

/** Registers one tool on the server, running against the session's client. */
export function defineTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  server: McpServer,
  session: Session,
  spec: ToolSpec<Input, Output>,
  // The result is checked against the output schema by the SDK as it answers (a mismatch is its error, never a wrong result).
  run: (args: z.output<Input>, client: Signedin) => Promise<object>,
): void {
  const handler = async (args: z.output<Input>): Promise<CallToolResult> => {
    if (session.kind === "unusable") return errorResult(session.problem);
    try {
      return resultOf((await run(args, session.client)) as Record<string, unknown>);
    } catch (error) {
      return errorResult(error);
    }
  };
  // The SDK infers a handler's arguments from a concrete schema; with this generic one, its overloads can't, so it's
  // called through a plain signature (the same method, the same arguments).
  const register = server.registerTool.bind(server) as unknown as (
    name: string,
    config: { title: string; description: string; inputSchema: Input; outputSchema: Output; annotations: ToolAnnotations },
    handler: (args: z.output<Input>) => Promise<CallToolResult>,
  ) => void;
  register(spec.name, { title: spec.title, description: spec.description, inputSchema: spec.input, outputSchema: spec.output, annotations: spec.annotations }, handler);
}
