import type { Page, Request, Response } from "@playwright/test";
import { mayTouch } from "./guard.js";
import { isObject } from "./kinds.js";

export interface Write {
  method: string;
  url: URL;
  /** The host may not be touched, so the request was stopped. */
  stopped: boolean;
  request: Request;
  status?: number;
  /** Why it did not work. */
  problem?: string;
}

/** Requests of the tools around the app, such as error reports of the Next.js dev server. */
const DEV_TOOLS = /^\/(__|_next\/|_nuxt\/|@)/;
/** These never end, or say nothing about the form. */
const BACKGROUND = /^(eventsource|websocket|ping|media|image|font|manifest)$/;
const SLOW = 5_000;

export type Watcher = ReturnType<typeof watch>;

/** Follow what a page sends, from now on. */
export function watch(page: Page, allowHosts: readonly string[], ignoreRequests: readonly string[]) {
  const pending = new Map<Request, number>();
  const answers: Promise<void>[] = [];
  const loaded: { url: string; body: unknown }[] = [];
  const signs = new Map<string, string>();
  let writes: Write[] = [];
  let lastChange = Date.now();

  const started = (request: Request): void => {
    const type = request.resourceType();
    if (BACKGROUND.test(type)) return;
    const url = new URL(request.url());
    const sign = request.headers().authorization;
    if (sign) signs.set(url.origin, sign);
    pending.set(request, Date.now());
    lastChange = Date.now();
    if (/^(GET|HEAD|OPTIONS)$/.test(request.method()) || isRead(request) || DEV_TOOLS.test(url.pathname) || ignoreRequests.some((one) => url.pathname.startsWith(one))) return;
    writes.push({ method: request.method(), url, stopped: !mayTouch(url, allowHosts), request });
  };
  const ended = (request: Request): void => {
    if (pending.delete(request)) lastChange = Date.now();
  };
  const finished = (request: Request): void => {
    answers.push(answer(request).catch(() => {}).finally(() => ended(request)));
  };
  const answered = (response: Response): void => {
    const write = writes.find((one) => one.request === response.request());
    if (!write) return;
    write.status = response.status();
    if (write.status >= 400) write.problem = `answered ${write.status}`;
  };
  const failed = (request: Request): void => {
    const write = writes.find((one) => one.request === request);
    // An app that moves to another page after saving stops reading the answer. The save itself worked.
    if (write && write.status === undefined) write.problem = request.failure()?.errorText ?? "no answer";
    ended(request);
  };
  const answer = async (request: Request): Promise<void> => {
    const write = writes.find((one) => one.request === request);
    const response = await request.response();
    if (!response) return;
    const json = async (): Promise<unknown> => (/\bjson\b/.test(response.headers()["content-type"] ?? "") ? response.json() : undefined);
    if (write) {
      const body = await json().catch(() => undefined);
      const wrong = isObject(body) && Array.isArray(body.errors) && body.errors.length > 0;
      if (write.problem || wrong) write.problem = [`answered ${response.status()}`, messageIn(body)].filter(Boolean).join(": ");
    } else if (/^(fetch|xhr)$/.test(request.resourceType()) && response.ok()) {
      const body = await json();
      if (body !== undefined) loaded.push({ url: request.url(), body });
    }
  };

  page.on("request", started).on("response", answered).on("requestfinished", finished).on("requestfailed", failed);
  return {
    /** JSON that the page read. */
    loaded: loaded as readonly { url: string; body: unknown }[],
    /** What was sent to change something, since the last `forget`. */
    writes: (): readonly Write[] => writes,
    forget: (): void => void (writes = []),
    /** The Authorization header that the page uses for this server. */
    sign: (origin: string): string | undefined => signs.get(origin),
    /** Nothing was sent or answered for this long. A request that takes very long does not count, because it may never end. */
    quietFor: (ms: number): boolean => {
      const now = Date.now();
      const busy = [...pending].some(([request, since]) => now - since < SLOW || writes.some((one) => one.request === request));
      return !busy && now - lastChange >= ms;
    },
    stop: async (): Promise<void> => {
      page.off("request", started).off("response", answered).off("requestfinished", finished).off("requestfailed", failed);
      await Promise.all(answers);
    },
  };
}

/** GraphQL sends its questions as POST too. */
function isRead(request: Request): boolean {
  const body = bodyOf(request);
  const list = Array.isArray(body) ? body : [body];
  return list.length > 0 && list.every((one) => isObject(one) && typeof one.query === "string" && /^\s*(#.*\s+)*(query\b|\{|fragment\b)/.test(one.query) && !/(^|\})\s*mutation\b/.test(one.query));
}

/** The JSON or form fields that a request sends. */
export function bodyOf(request: Request): unknown {
  const text = request.postData();
  if (!text) return undefined;
  const type = request.headers()["content-type"] ?? "";
  if (type.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The short text that most APIs give with an error. */
function messageIn(body: unknown): string | undefined {
  if (!isObject(body)) return undefined;
  const first = Array.isArray(body.errors) ? (body.errors[0] as unknown) : body.error;
  const text = [body.message, isObject(first) ? first.message : first, body.title, body.detail].find((one) => typeof one === "string" && one !== "");
  return text === undefined ? undefined : JSON.stringify((text as string).slice(0, 200));
}
