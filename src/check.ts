import type { Page } from "@playwright/test";
import { canonical, compare, type Rules } from "./compare.js";
import { guessRecord, pressSave, Unchecked, untilFilled, type Pressed } from "./form.js";
import { mayTouch, protect } from "./guard.js";
import { readHttp, SignInNeeded } from "./readers.js";
import type { Change, Form, RecordReader } from "./types.js";
import { bodyOf, watch } from "./watch.js";

/** Where the record of a form is. */
export type Source = { url: URL } | { reader: RecordReader; target: string };

export interface Once {
  form: Form;
  /** Full address of the page. Without it, the page is already open. */
  open?: URL;
  source?: Source;
  headers: Record<string, string>;
  rules: Rules;
  allowHosts: readonly string[];
  ignoreRequests: readonly string[];
  timeout: number;
}

/** One form, in one time zone. */
export interface Result {
  status: "same" | "changed" | "unchecked";
  reason: string;
  changes: Omit<Change, "timezones">[];
  expected: string[];
  notes: string[];
  /** The record before and after. Both are undefined when it was not read. */
  before?: unknown;
  after?: unknown;
  /** Read the record once more, signed in as before. Undefined when that does not work. */
  read(): Promise<unknown>;
}

export async function checkOnce(page: Page, once: Once): Promise<Result> {
  const { form, open, source, rules, allowHosts, timeout } = once;
  const context = page.context();
  const watcher = watch(page, allowHosts, once.ignoreRequests);
  const unprotect = await protect(context, allowHosts);

  let headers = once.headers;
  const read = async (): Promise<unknown> => {
    if (!source) return undefined;
    if ("url" in source) return readHttp(context.request, source.url, headers);
    try {
      // Dates and the like become what they are in JSON.
      return JSON.parse(JSON.stringify((await source.reader.read(source.target)) ?? null)) as unknown;
    } catch (error) {
      throw new Unchecked(`the reader "${source.reader.name}" failed: ${(error as Error).message}`);
    }
  };
  const result: Result = { status: "unchecked", reason: "", changes: [], expected: [], notes: [], read: () => read().catch(() => undefined) };
  const visit = async (): Promise<void> => {
    if (!open) return;
    const response = await page.goto(open.href, { timeout }).catch((error: Error) => {
      throw new Unchecked(`the page could not be opened: ${error.message.split("\n")[0]!.replace(/^page\.goto: /, "")}`);
    });
    if (response && response.status() >= 400) throw new Unchecked(`the page answered ${response.status()}`);
  };
  const inPlace = (): void => {
    const now = new URL(page.url());
    if (!mayTouch(now, allowHosts)) throw new Unchecked(`the page moved to ${now.host}. Is the session still valid?`);
  };

  let started = false;
  try {
    try {
      result.before = await read();
    } catch (error) {
      if (!(error instanceof SignInNeeded) || !open || !source || !("url" in source)) throw error;
      // Many apps keep a token in the browser and send it along. Use the same one.
      await visit();
      const end = Date.now() + timeout;
      while (!watcher.sign(source.url.origin) && Date.now() < end && !watcher.quietFor(1000)) await page.waitForTimeout(100);
      const sign = watcher.sign(source.url.origin);
      if (sign) headers = { ...headers, authorization: sign };
      // Without a token, the page may still have renewed its cookies.
      result.before = await read();
    }
    // What is different without doing anything, such as the time of the server, says nothing about the form.
    const again = await read();
    const noise = compare(result.before, again, rules).changes.map(({ field }) => field);
    if (noise.length) result.notes.push(`left out, because it changes without doing anything: ${noise.join(", ")}`);
    const own: Rules = { ...rules, ignore: [...rules.ignore, ...noise] };
    const add = (when: Change["when"], before: unknown, after: unknown): void => {
      const { changes, expected } = compare(before, after, own);
      result.changes.push(...changes.map((change) => ({ ...change, when })));
      result.expected = [...new Set([...result.expected, ...expected])];
    };

    started = true;
    watcher.forget();
    await visit();
    inPlace();
    try {
      await untilFilled(page, form, result.before, watcher, timeout);
    } catch (error) {
      const now = new URL(page.url());
      inPlace();
      if (open && now.pathname !== open.pathname) throw new Unchecked(`the page moved to ${now.pathname}. Is the session still valid?`);
      throw error;
    }

    let opened = result.before;
    if (source && form.save !== false) {
      opened = await read();
      add("open", result.before, opened);
    }
    let pressed: Pressed;
    try {
      pressed = await pressSave(page, form, watcher, timeout);
    } catch (error) {
      // A save that failed can still have changed something.
      if (!(error instanceof Unchecked) || !source) throw error;
      result.after = await read();
      add("save", opened, result.after);
      if (!result.changes.length) throw error;
      return { ...result, status: "changed", reason: error.message };
    }
    if (source) {
      result.after = await read();
      add("save", opened, result.after);
      if (result.changes.length) return { ...result, status: "changed" };
      return { ...result, status: "same", reason: pressed.reason ?? "saved, and nothing changed" };
    }

    if (!pressed.writes.length) return { ...result, status: "same", reason: pressed.reason! };
    const guess = pressed.writes.map(({ request }) => guessRecord(watcher.loaded, bodyOf(request))).find(Boolean);
    if (!guess) throw new Unchecked('it is not clear which data the request belongs to. Give the address of the record as "record"');
    const { pathname, search } = new URL(guess.url);
    add("save", guess.before, guess.after);
    result.notes.push(`less certain: only the request was compared, with what the page loaded. For a full check, add "record": "${pathname}${search}"`);
    return result.changes.length ? { ...result, status: "changed" } : { ...result, status: "same", reason: "sent back what it loaded" };
  } catch (error) {
    const { message } = error as Error;
    const isGone = /has been closed|crashed/i.test(message);
    if (!(error instanceof Unchecked) && !isGone) throw error;
    // Opening the page may have changed the record, so the caller has to know how it is now.
    if (started && source) result.after ??= await result.read();
    return { ...result, status: "unchecked", reason: isGone ? "the page was closed, or it crashed" : message };
  } finally {
    await watcher.stop();
    await unprotect();
  }
}

/** Whether a record is as it was, apart from what every save changes. */
export const isSame = (before: unknown, after: unknown, rules: Rules): boolean =>
  canonical(before) === canonical(after) || compare(before, after, { ...rules, allowKinds: [] }).changes.length === 0;
