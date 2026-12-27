import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, BrowserContext, BrowserContextOptions, BrowserType, Page } from "@playwright/test";
import { checkOnce, isSame, type Once, type Result, type Source } from "./check.js";
import { canonical, type Rules } from "./compare.js";
import { fillIn, type Config } from "./config.js";
import { address, protect, protectSockets } from "./guard.js";
import { importDefault, loadReaders } from "./readers.js";
import { SetupError, type Change, type Form, type FormResult, type RecordReader, type Report } from "./types.js";

export interface Options {
  config: Config;
  /** Files in the config are found from here, and so is Playwright. */
  dir: string;
  /** Hosts other than this computer that may be changed. */
  allowHosts?: readonly string[];
  /** Show the browser. */
  headed?: boolean;
  /** Use this browser, and leave it open, instead of starting one. */
  browser?: Browser;
  /** Called once, before anything is opened. */
  onStart?(message: string): void;
}

interface Plan {
  form: Form;
  open: URL;
  source: Source | undefined;
}

export async function check({ config, dir, allowHosts = [], headed = false, browser: given, onStart }: Options): Promise<Report> {
  if (!config.forms.length) throw new SetupError('There is no form to check. Give the address of an edit page, or list "forms" in the config file');
  const readers = await loadReaders(config.readers, dir);
  const base = config.baseUrl === undefined ? undefined : address(config.baseUrl, undefined, allowHosts).href;
  const plans: Plan[] = config.forms.map((form) => {
    const open = address(form.page, base, allowHosts);
    return { form, open, source: sourceOf(form.record, open, readers, allowHosts) };
  });
  const headers = fillIn(config.headers);

  const hosts = [...new Set(plans.map(({ open }) => open.origin))].join(", ");
  onStart?.(`noop-save presses Save for real on ${hosts} (${plans.length} ${plans.length === 1 ? "form" : "forms"}, in ${config.timezones.join(" and ")}). Use test data only.`);

  const browser = given ?? await launch(await findPlaywright(dir), config.browser, headed);
  try {
    const settings: BrowserContextOptions = {
      ...(base && { baseURL: base }),
      ...(config.session !== undefined && { storageState: await readSession(path.resolve(dir, config.session), config.session) }),
      // Requests of a service worker could not be stopped.
      serviceWorkers: "block",
    };
    if (config.signIn !== undefined) settings.storageState = await signIn(browser, settings, config, dir, allowHosts);
    const report: Report = { baseUrl: base ?? plans[0]!.open.origin, forms: [], notes: [] };
    for (const plan of plans) report.forms.push(await checkForm(browser, settings, plan, { config, dir, headers, allowHosts }, report.notes));
    if (report.forms.some(({ restored, status }) => restored === false || (restored === null && status === "changed"))) {
      report.notes.push("The test data is not as it was before. Reset it before the next run, because a value that is already damaged looks unchanged.");
    }
    return report;
  } finally {
    if (!given) await browser.close();
  }
}

export function sourceOf(record: string | undefined, page: URL, readers: readonly RecordReader[], allowHosts: readonly string[]): Source | undefined {
  if (record === undefined) return undefined;
  const [, name, target] = /^([a-z][\w-]*):(?!\/\/)(.*)$/i.exec(record) ?? [];
  if (name === undefined) return { url: address(record, page.origin, allowHosts) };
  const reader = readers.find((one) => one.name === name);
  if (!reader) throw new SetupError(`There is no reader "${name}" for the record ${record}. Add its file to "readers"`);
  return { reader, target: target! };
}

interface Around {
  config: Config;
  dir: string;
  headers: Record<string, string>;
  allowHosts: readonly string[];
}

/** Check a form in every time zone, and put the record back after each. */
async function checkForm(browser: Browser, settings: BrowserContextOptions, { form, open, source }: Plan, around: Around, notes: string[]): Promise<FormResult> {
  const { config, allowHosts } = around;
  const rules: Rules = { ignore: [...config.ignore, ...(form.ignore ?? [])], allowKinds: config.allowKinds };
  const once: Once = { form, open, headers: around.headers, rules, allowHosts, ignoreRequests: config.ignoreRequests, timeout: config.timeout, ...(source && { source }) };
  const done: { timezone: string; result: Result }[] = [];
  let restored: boolean | null = source ? true : null;
  for (const timezone of config.timezones) {
    const context = await browser.newContext({ ...settings, timezoneId: timezone });
    try {
      await protectSockets(context, allowHosts);
      const result = await checkOnce(await context.newPage(), once);
      done.push({ timezone, result });
      notes.push(...result.notes.map((note) => `${form.page}: ${note}`).filter((note) => !notes.includes(note)));
      const isKnown = result.after !== undefined;
      if (source && result.before !== undefined && (!isKnown || canonical(result.before) !== canonical(result.after))) {
        let back = isKnown ? isSame(result.before, result.after, rules) : null;
        const problem = await putBack(source, result.before, form.record!, around);
        if (problem === undefined) {
          const now = await result.read();
          back = now !== undefined && isSame(result.before, now, rules);
          if (!back) notes.push(`${form.page}: the record is still different after putting it back`);
        } else if (problem) notes.push(`${form.page}: the record could not be put back: ${problem}`);
        restored = restored && back;
      }
      // Another time zone would fail in the same way.
      if (result.status === "unchecked") break;
    } finally {
      await renew(settings, context);
      await context.close();
    }
  }
  const failed = done.find(({ result }) => result.status === "unchecked");
  const merged = merge(done, rules);
  if (failed && merged.status === "changed" && done.length > 1) notes.push(`${form.page}: could not be checked in ${failed.timezone}: ${failed.result.reason}`);
  return { page: form.page, record: form.record ?? null, ...merged, restored };
}

type Session = Exclude<BrowserContextOptions["storageState"], string | undefined>;

/** Many apps give out a new token each time, and refuse the old one. Keep the newest, but nothing else that a page has stored, such as a draft. */
async function renew(settings: BrowserContextOptions, context: BrowserContext): Promise<void> {
  const old = settings.storageState as Session | undefined;
  const now = old && (await context.storageState().catch(() => undefined));
  if (!now) return;
  const origins = old.origins.map(({ origin, localStorage }) => {
    const stored = now.origins.find((one) => one.origin === origin)?.localStorage ?? [];
    return { origin, localStorage: localStorage.map((item) => stored.find(({ name }) => name === item.name) ?? item) };
  });
  settings.storageState = { cookies: now.cookies.length ? now.cookies : old.cookies, origins };
}

function merge(done: { timezone: string; result: Result }[], rules: Rules): Omit<FormResult, "page" | "record" | "restored"> {
  const changes = new Map<string, Change>();
  for (const { timezone, result } of done) {
    for (const change of result.changes) {
      // The new value can be another one each time, such as a new id.
      const key = JSON.stringify([change.field, change.kind, change.when]);
      const known = changes.get(key);
      if (known) known.timezones.push(timezone);
      else changes.set(key, { ...change, timezones: [timezone] });
    }
  }
  // The same field can change in another way in another time zone. Keep those together.
  const fields = [...new Set([...changes.values()].map(({ field }) => field))];
  const results = done.map(({ result }) => result);
  // Nothing can be said about a time zone in which it did not work.
  const known = done.filter(({ result }) => result.status !== "unchecked");
  const main = results.find(({ status }) => status === "changed") ?? results.find(({ status }) => status === "unchecked") ?? results[0]!;
  return {
    status: main.status,
    reason: main.status === "unchecked" && known.length ? `in ${done.at(-1)!.timezone}: ${main.reason}` : main.reason,
    changes: [...changes.values()].sort((a, b) => fields.indexOf(a.field) - fields.indexOf(b.field)),
    expected: [...new Set(results.flatMap(({ expected }) => expected))],
    timezones: (known.length ? known : done).map(({ timezone }) => timezone),
    comparable: results.length === 1 || results.every(({ before }) => before !== undefined && isSame(results[0]!.before, before, rules)),
  };
}

/** Undefined when it was put back, and otherwise the problem. The problem is empty when there is no way to do it. */
async function putBack(source: Source, original: unknown, record: string, { config, dir }: Around): Promise<string | undefined> {
  if ("reader" in source && source.reader.restore) {
    return source.reader.restore(source.target, original).then(() => undefined, (error: Error) => error.message);
  }
  if (config.restore === undefined) return "";
  const folder = await mkdtemp(path.join(tmpdir(), "noop-save-"));
  try {
    const file = path.join(folder, "original.json");
    await writeFile(file, JSON.stringify(original, null, 2));
    const env = { ...process.env, NOOP_SAVE_RECORD: "url" in source ? source.url.href : record, NOOP_SAVE_ORIGINAL: file };
    return await new Promise((resolve) => {
      const command = spawn(config.restore!, { cwd: dir, env, shell: true, stdio: ["ignore", "ignore", "pipe"] });
      let errors = "";
      command.stderr.on("data", (data) => (errors += data));
      command.on("error", (error) => resolve(error.message));
      command.on("close", (code) => resolve(code === 0 ? undefined : `"${config.restore}" stopped with code ${code}. ${errors.trim().split("\n").at(-1) ?? ""}`.trim()));
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function readSession(file: string, given: string): Promise<Session> {
  try {
    const { cookies = [], origins = [] } = JSON.parse(await readFile(file, "utf8")) as Partial<Session>;
    return { cookies, origins };
  } catch (error) {
    throw new SetupError(`Could not read the session file ${given}: ${(error as Error).message}`);
  }
}

async function signIn(browser: Browser, settings: BrowserContextOptions, config: Config, dir: string, allowHosts: readonly string[]): Promise<Session> {
  const script = await importDefault(config.signIn!, dir, "sign-in script");
  if (typeof script !== "function") throw new SetupError(`${config.signIn} needs a default export: async (page) => { ... }`);
  const context = await browser.newContext(settings);
  try {
    await protect(context, allowHosts);
    await protectSockets(context, allowHosts);
    const page = await context.newPage();
    page.setDefaultTimeout(config.timeout);
    await (script as (page: Page) => Promise<void>)(page);
    return await context.storageState();
  } catch (error) {
    throw new SetupError(`Signing in with ${config.signIn} failed: ${(error as Error).message}`);
  } finally {
    await context.close();
  }
}

type Playwright = Record<"chromium" | "firefox" | "webkit", BrowserType>;

/** The Playwright of the project, so that its version and its browsers are used. */
async function findPlaywright(dir: string): Promise<Playwright> {
  for (const from of [path.join(path.resolve(dir), "noop-save.js"), import.meta.url]) {
    for (const name of ["@playwright/test", "playwright", "playwright-core"]) {
      let file: string;
      try {
        file = createRequire(from).resolve(name);
      } catch {
        continue;
      }
      const loaded = (await import(pathToFileURL(file).href)) as Playwright & { default?: Playwright };
      return loaded.chromium ? loaded : loaded.default!;
    }
  }
  throw new SetupError("Playwright was not found in this project. Install it with:\n  npm install -D @playwright/test\n  npx playwright install chromium");
}

async function launch(playwright: Playwright, name: Config["browser"], headed: boolean): Promise<Browser> {
  const isChannel = name === "chrome" || name === "msedge";
  try {
    return await playwright[isChannel ? "chromium" : name].launch({ headless: !headed, ...(isChannel && { channel: name }) });
  } catch (error) {
    const { message } = error as Error;
    const missing = /Executable doesn't exist|is not found at/.test(message);
    throw new SetupError(missing ? `The browser "${name}" is not installed. Run: npx playwright install ${name}${name === "chromium" ? '\nOr use the Chrome that you have, with "browser": "chrome"' : ""}` : `The browser did not start: ${message.split("\n")[0]}`);
  }
}
