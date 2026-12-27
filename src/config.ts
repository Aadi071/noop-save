import { isObject } from "./kinds.js";
import { KINDS, SetupError, type Form, type Kind } from "./types.js";

export const CONFIG_FILE = "noop-save.config.json";

export const BROWSERS = ["chromium", "firefox", "webkit", "chrome", "msedge"] as const;

export interface Config {
  /** Such as `http://localhost:3000`. */
  baseUrl?: string;
  forms: Form[];
  /** A session that Playwright saved with `storageState`. */
  session?: string;
  /** A module whose default export signs in: `async (page) => { ... }`. */
  signIn?: string;
  /** Sent when reading records. `${NAME}` is replaced by the environment variable. */
  headers: Record<string, string>;
  ignore: string[];
  /** Kinds of change that are fine. */
  allowKinds: Kind[];
  /** Requests that have nothing to do with saving, by the start of their path. */
  ignoreRequests: string[];
  /** Modules that read records from somewhere else than an address. */
  readers: string[];
  timezones: string[];
  /** A command that puts the data back. */
  restore?: string;
  browser: (typeof BROWSERS)[number];
  /** How long to wait for a page or an answer, in milliseconds. */
  timeout: number;
}

export function defaults(): Config {
  // One on each side of UTC, because most mistakes with dates only show on one.
  return { forms: [], headers: {}, ignore: [], allowKinds: [], ignoreRequests: [], readers: [], timezones: ["Asia/Kolkata", "America/New_York"], browser: "chromium", timeout: 15_000 };
}

const isFilled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isFilled);
const isZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const TEXT = [isFilled, "a text"] as const;
const TEXTS = [isTexts, "a list of texts"] as const;

type Checks = Record<string, readonly [(value: unknown) => boolean, string]>;
const FORM: Checks = {
  page: TEXT, record: TEXT, confirm: TEXT, ready: TEXT, ignore: TEXTS,
  save: [(value) => value === false || isFilled(value), "the name of a button, or false"],
};
const SETTINGS: Checks = {
  baseUrl: TEXT, session: TEXT, signIn: TEXT, restore: TEXT,
  ignore: TEXTS, readers: TEXTS,
  forms: [(value) => Array.isArray(value) && value.every(isObject), "a list of forms"],
  headers: [(value) => isObject(value) && Object.values(value).every(isFilled), 'an object such as { "Authorization": "Bearer ${TOKEN}" }'],
  allowKinds: [(value) => isTexts(value) && value.every((one) => one in KINDS), `a list with some of: ${Object.keys(KINDS).join(", ")}`],
  ignoreRequests: [(value) => isTexts(value) && value.every((one) => /^\/./.test(one)), 'a list of paths, such as "/monitoring"'],
  timezones: [(value) => isTexts(value) && value.length > 0 && value.every(isZone), 'a list of time zones, such as "Asia/Kolkata"'],
  browser: [(value) => BROWSERS.includes(value as Config["browser"]), `one of: ${BROWSERS.join(", ")}`],
  timeout: [(value) => Number.isInteger(value) && (value as number) >= 1000, "a number of milliseconds, 1000 or more"],
};

function verify(given: Record<string, unknown>, checks: Checks, where: string): void {
  for (const [key, value] of Object.entries(given)) {
    if (key === "$schema") continue;
    const check = Object.hasOwn(checks, key) ? checks[key] : undefined;
    if (!check) throw new SetupError(`${where}: unknown setting "${key}"`);
    if (!check[0](value)) throw new SetupError(`${where}: "${key}" must be ${check[1]}`);
  }
}

export function parseConfig(text: string, file = CONFIG_FILE): Config {
  let given: unknown;
  try {
    given = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new SetupError(`${file} is not valid JSON: ${(error as Error).message}`);
  }
  if (!isObject(given)) throw new SetupError(`${file}: it must be an object`);
  verify(given, SETTINGS, file);
  const { $schema: _, ...config } = { ...defaults(), ...given } as Config & { $schema?: string };
  config.forms.forEach((form, i) => {
    const where = `${file}: ${form.page ? `form ${form.page}` : `form ${i + 1}`}`;
    verify(form as unknown as Record<string, unknown>, FORM, where);
    if (form.page === undefined) throw new SetupError(`${where} needs a "page"`);
  });
  return config;
}

export function fillIn(headers: Record<string, string>, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const fill = (value: string): string => value.replace(/\$\{(\w+)\}/g, (_, name: string) => {
    if (!env[name]) throw new SetupError(`The environment variable ${name} is not set. "headers" needs it`);
    return env[name];
  });
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, fill(value)]));
}
