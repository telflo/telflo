/*
 * Reading from the person at the terminal: the hidden prompt for a token, a
 * visible line for a choice, and one line from a stdin that isn't a terminal.
 *
 * Both prompts at a terminal read in raw mode: the hidden one echoes nothing
 * (not even a star), the visible one echoes what is typed. Enter ends them;
 * Backspace removes a character; Ctrl-C and Ctrl-D stop them. Every way out
 * puts the terminal back as it was. Prompts go to stderr, so stdout stays the
 * command's output.
 *
 * The visible prompt reads in raw mode, not as a cooked line, because a line
 * read right after a raw one loses its first line on Windows: the console
 * read libuv left waiting in raw mode takes the next keys and drops them, so
 * `telflo login`'s organization number, asked right after the browser flow's
 * hidden prompt, came back as "Nothing was entered." Reading both the same
 * way keeps the console in one mode between them.
 */

import { EXIT, ExitError, getIo, writeErr } from "./output.js";

/** The longest token line the CLI reads: anything longer isn't a token. */
export const MAXIMUM_LINE_BYTES = 4096;

export const CANCELLED_MESSAGE = "Cancelled.";
export const NOTHING_ENTERED_MESSAGE = "Nothing was entered.";
export const LINE_TOO_LONG_MESSAGE = `The input is longer than ${MAXIMUM_LINE_BYTES} bytes.`;

const CTRL_C = "\u0003";
const CTRL_D = "\u0004";
const BACKSPACES = new Set(["\u007f", "\b"]);

type Input = ReturnType<typeof getIo>["stdin"];

/** Whether the CLI's stdin is a terminal. */
export function stdinIsTerminal(): boolean {
  return getIo().stdin.isTTY === true;
}

/**
 * A hidden answer at the terminal: `question` on stderr, nothing echoed.
 * Ctrl-C is exit 3 ("Cancelled."), Ctrl-D before anything is typed exit 2;
 * either way the terminal is restored. `signal` closes the prompt from outside
 * (the browser flow answered first), the terminal restored and the promise
 * refused as a Ctrl-C would be. `ignoreEmpty`: an Enter with nothing typed (or
 * only spaces) is ignored and the prompt keeps waiting (the browser flow's,
 * where the browser may still answer: an empty Enter must not end the login);
 * Ctrl-D and a closed stdin still end it.
 */
export function readHidden(question: string, options: { signal?: AbortSignal; ignoreEmpty?: boolean } = {}): Promise<string> {
  getIo().stderr(question);
  return readRaw({ ...options, echo: false });
}

/**
 * The terminal's raw read behind both prompts. `echo` writes each character
 * typed to stderr (and takes it back for Backspace); a stream with no raw mode
 * echoes for itself, so it is never echoed twice.
 */
function readRaw(options: { signal?: AbortSignal; ignoreEmpty?: boolean; echo: boolean }): Promise<string> {
  const stdin = getIo().stdin;
  const { signal, ignoreEmpty = false } = options;
  return new Promise<string>((resolve, reject) => {
    let typed = "";
    const raw = typeof stdin.setRawMode === "function";
    const echo = options.echo && raw;
    // A visible answer of only spaces is nothing, as a line read says; a hidden one is the token as typed.
    const nothing = (): boolean => (options.echo ? typed.trim() === "" : typed === "");
    const finish = (outcome: () => void): void => {
      signal?.removeEventListener("abort", onAbort);
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onEnd);
      if (raw) stdin.setRawMode?.(false);
      stdin.pause();
      getIo().stderr("\n");
      outcome();
    };
    const onEnd = (): void => finish(() => (nothing() ? reject(new ExitError(NOTHING_ENTERED_MESSAGE, EXIT.USAGE)) : resolve(typed)));
    const onData = (chunk: Buffer | string): void => {
      for (const character of chunk.toString()) {
        if (character === CTRL_C) return finish(() => reject(new ExitError(CANCELLED_MESSAGE, EXIT.AUTH)));
        if ((character === "\r" || character === "\n") && ignoreEmpty && typed.trim() === "") {
          if (echo && typed !== "") getIo().stderr("\b \b".repeat([...typed].length));
          typed = "";
          continue;
        }
        if (character === "\r" || character === "\n" || character === CTRL_D) return onEnd();
        if (BACKSPACES.has(character)) {
          if (echo && typed !== "") getIo().stderr("\b \b");
          typed = [...typed].slice(0, -1).join("");
        } else if (Buffer.byteLength(typed) < MAXIMUM_LINE_BYTES && !(options.echo && character < " ")) {
          // A visible answer keeps no control character, so none is echoed to the terminal.
          typed += character;
          if (echo) getIo().stderr(character);
        }
      }
    };
    const onAbort = (): void => finish(() => reject(new ExitError(CANCELLED_MESSAGE, EXIT.AUTH)));
    if (raw) stdin.setRawMode?.(true);
    stdin.on("data", onData);
    stdin.on("end", onEnd);
    signal?.addEventListener("abort", onAbort, { once: true });
    stdin.resume();
    if (signal?.aborted === true) onAbort();
  });
}

/** One line from `stdin` (a pipe, a file): at most 4 KiB, the newline dropped. Exit 2 for nothing or too much. */
export function readLine(stdin: Input = getIo().stdin): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let buffered = Buffer.alloc(0);
    const finish = (outcome: () => void): void => {
      stdin.removeListener("data", onData);
      stdin.removeListener("end", onEnd);
      stdin.removeListener("error", onError);
      stdin.pause();
      outcome();
    };
    const settle = (): void => {
      const newline = buffered.indexOf(0x0a);
      const end = newline === -1 ? buffered.length : newline;
      if (end > MAXIMUM_LINE_BYTES) return finish(() => reject(new ExitError(LINE_TOO_LONG_MESSAGE, EXIT.USAGE)));
      const text = buffered.subarray(0, end).toString("utf8").replace(/\r$/, "");
      finish(() => (text.trim() === "" ? reject(new ExitError(NOTHING_ENTERED_MESSAGE, EXIT.USAGE)) : resolve(text)));
    };
    const onData = (chunk: Buffer | string): void => {
      buffered = Buffer.concat([buffered, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
      if (buffered.includes(0x0a) || buffered.length > MAXIMUM_LINE_BYTES) settle();
    };
    const onEnd = (): void => settle();
    const onError = (): void => finish(() => reject(new ExitError(NOTHING_ENTERED_MESSAGE, EXIT.USAGE)));
    stdin.on("data", onData);
    stdin.on("end", onEnd);
    stdin.on("error", onError);
    stdin.resume();
  });
}

/**
 * A visible answer (a number from a list, a server's URL): `question` on
 * stderr. At a terminal it is read raw and echoed, as the hidden prompt reads
 * (the file's comment says why); from a pipe or a file, one line.
 */
export async function ask(question: string): Promise<string> {
  writeErr(question);
  return stdinIsTerminal() ? readRaw({ echo: true }) : readLine();
}
