/*
 * The configuration commands' flags and words; the calls are the client's
 * (`api.configurations`, `workflows.pushVersion`). Nothing here prints; the
 * YAML is configuration text and never reaches an error's message.
 */

import { InvalidArgumentError } from "commander";
import { TelfloApiError } from "@telflo/client";
import { rewordedError } from "./validate.js";

/** A version's number as the routes take it: 1 to 999,999,999, written plainly. */
const VERSION_NUMBER = /^[1-9][0-9]{0,8}$/;

export const VERSION_NUMBER_REFUSED_MESSAGE = "expected a version number (a positive integer).";
export const PUSH_CHANGED_MESSAGE =
  "The configuration's latest version changed while it was being pushed: nothing was saved. Run telflo config push again.";
export const PUSH_UNAVAILABLE_MESSAGE = (message: string): string => `Couldn't validate the configuration, so nothing was saved: ${message}`;

/** The 409s a push answers when another save got there first. */
const PUSH_RACE_CODES: ReadonlySet<string> = new Set(["configuration_version_changed", "configuration_version_published"]);

/** Commander's parser for `--version <n>`: a refusal is a usage error (exit 2). */
export function parseVersionNumber(value: string): number {
  if (!VERSION_NUMBER.test(value)) throw new InvalidArgumentError(VERSION_NUMBER_REFUSED_MESSAGE);
  return Number(value);
}

/**
 * A push's refusal in the CLI's words: another save first (409) or nothing
 * checked (503) says nothing was saved, keeping the refusal's exit code and
 * code. Anything else as it is.
 */
export function pushRefusalOf(error: unknown): unknown {
  if (!(error instanceof TelfloApiError)) return error;
  if (error.status === 409 && PUSH_RACE_CODES.has(error.code ?? "")) return rewordedError(error, () => PUSH_CHANGED_MESSAGE);
  if (error.status === 503) return rewordedError(error, PUSH_UNAVAILABLE_MESSAGE);
  return error;
}
