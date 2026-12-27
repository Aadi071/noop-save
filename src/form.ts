import type { Locator, Page } from "@playwright/test";
import { canonical } from "./compare.js";
import { isObject, timeOf } from "./kinds.js";
import type { Form } from "./types.js";
import type { Watcher, Write } from "./watch.js";

/** Nothing is known about the form. The message says why. */
export class Unchecked extends Error {}

const STEP = 100;
/** Values and requests have to be still for this long. */
const STILL = 500;
/** How long a click on Save may take to send something. */
const REACTION = 3_000;
/** How long a form without a Save button may take to save by itself. */
const AUTOSAVE = 5_000;

interface Look {
  /** What the text fields show. */
  texts: string[];
  /** Everything a user can set, for noticing that something still changes. */
  all: string;
  /** Fields that the app marks as wrong. */
  marked: string[];
  /** Fields that keep the browser from sending the form of the Save button. */
  blocking: string[];
  dialogs: string[];
}

/** Runs in the page. Looks into open shadow roots too. */
function lookAtPage(save: Element | null): Look {
  const found: Element[] = [];
  const collect = (root: Document | ShadowRoot): void => {
    for (const element of root.querySelectorAll("*")) {
      found.push(element);
      if (element.shadowRoot) collect(element.shadowRoot);
    }
  };
  collect(document);
  const isShown = (element: Element): boolean => element.getClientRects().length > 0;
  const nameOf = (element: Element): string => {
    const labels = (element as HTMLInputElement).labels;
    return (element.getAttribute("name") || element.getAttribute("aria-label") || labels?.[0]?.textContent || element.id || element.tagName.toLowerCase()).trim().slice(0, 60);
  };
  const [texts, all, marked, dialogs]: string[][] = [[], [], [], []];
  for (const element of found) {
    const field = element as HTMLInputElement;
    const tag = element.tagName;
    if (tag === "INPUT" && /^(checkbox|radio)$/.test(field.type)) all!.push(`${field.name}=${field.checked}`);
    else if (tag === "INPUT" && /^(hidden|password|file|submit|button|image|reset)$/.test(field.type)) all!.push(field.type === "hidden" ? field.value : "");
    else if (tag === "INPUT" || tag === "TEXTAREA") {
      texts!.push(field.value);
    } else if (tag === "SELECT") {
      const select = element as unknown as HTMLSelectElement;
      texts!.push(select.value, select.selectedOptions[0]?.text ?? "");
    } else if ((element as HTMLElement).isContentEditable && !element.parentElement?.isContentEditable) texts!.push((element as HTMLElement).innerText);
    else if (/^(combobox|switch|checkbox|radio)$/.test(element.getAttribute("role") ?? "")) all!.push(`${element.textContent}${element.getAttribute("aria-checked")}`);
    if (element.getAttribute("aria-invalid") === "true" && isShown(element)) marked!.push(nameOf(element));
    if ((element.matches("dialog[open]") || /^(alert)?dialog$/.test(element.getAttribute("role") ?? "")) && isShown(element)) {
      dialogs!.push((element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 100));
    }
  }
  const form = (save as HTMLButtonElement | null)?.form;
  const checked = form && !form.noValidate && !(save as HTMLButtonElement).formNoValidate ? [...form.elements] as HTMLInputElement[] : [];
  const blocking = checked.filter((one) => one.willValidate && !one.validity.valid).map(nameOf);
  return { texts: texts!, all: JSON.stringify([texts, all]), marked: marked!, blocking, dialogs: dialogs! };
}

async function look(page: Page, save?: Locator): Promise<Look | undefined> {
  // While the page moves to another address, there is nothing to look at.
  return page.evaluate(lookAtPage, save ? await save.elementHandle() : null).catch(() => undefined);
}

export function buttonIn(page: Page, name: string): Locator {
  return name.startsWith("css=") ? page.locator(name) : page.getByRole("button", { name, exact: true });
}

/** The button, when there is exactly one that can be seen. */
async function onlyButton(page: Page, name: string): Promise<Locator> {
  const button = buttonIn(page, name).filter({ visible: true });
  const count = await button.count();
  if (count === 1) return button;
  if (count > 1) throw new Unchecked(`there are ${count} buttons "${name}". Name one with a selector, such as "css=form#edit button[type=submit]"`);
  const names = await page.getByRole("button").filter({ visible: true }).evaluateAll((all) => all.map((one) => (one.getAttribute("aria-label") || (one as HTMLInputElement).value || one.textContent || "").replace(/\s+/g, " ").trim()));
  const likely = (one: string): number => Number(!/\b(save|update|submit|apply|store|publish|done|ok)\b/i.test(one));
  const named = [...new Set(names.filter(Boolean))].sort((a, b) => likely(a) - likely(b)).slice(0, 8).map((one) => JSON.stringify(one.slice(0, 40)));
  const unnamed = names.filter((one) => !one).length;
  const others = [...named, ...(unnamed ? [`${unnamed} without a name, which need a selector such as "css=header button.save"`] : [])].join(", ");
  throw new Unchecked(`there is no button "${name}" on ${new URL(page.url()).pathname}. ${others ? `It has: ${others}` : "It has no buttons"}`);
}

/** Texts and numbers of the record that a filled form would show. */
function shownValues(record: unknown, name = ""): string[] {
  if (Array.isArray(record)) return record.flatMap((one) => shownValues(one, name));
  if (isObject(record)) return Object.entries(record).flatMap(([key, value]) => shownValues(value, key));
  if (/^_?id$|(Id|_id|At|_at)$/.test(name) || typeof record === "boolean" || record === null || record === undefined) return [];
  const text = String(record).trim();
  return text.length < 2 ? [] : [text];
}

function isFilled({ texts }: Look, values: readonly string[]): boolean {
  const shown = texts.map((one) => one.replace(/\s+/g, " ").trim()).filter(Boolean);
  return values.some((value) => {
    const text = value.replace(/<[^<>]*>/g, " ").replace(/\s+/g, " ").trim();
    const day = timeOf(value)?.day;
    // A date can be one day off. That is one of the mistakes to find, so the month is enough.
    return shown.some((one) => one === text || one === value || (day !== undefined && one.startsWith(day.slice(0, 7))) || (one !== "" && Number(one.replace(/[,\s]/g, "")) === Number(value)));
  });
}

/**
 * Wait until the form is filled and nothing moves anymore.
 * A form that is saved too early sends empty fields, which would look like a mistake in the app.
 */
export async function untilFilled(page: Page, form: Form, record: unknown, watcher: Watcher, timeout: number): Promise<void> {
  const end = Date.now() + timeout;
  if (form.ready !== undefined) {
    await page.locator(form.ready).first().waitFor({ timeout }).catch(() => {
      throw new Unchecked(`"${form.ready}" did not appear within ${timeout / 1000} seconds`);
    });
  }
  const values = form.ready === undefined ? shownValues(record) : [];
  let before = "";
  let since = Date.now();
  let last: Look | undefined;
  for (; Date.now() < end; await page.waitForTimeout(STEP)) {
    const now = await look(page);
    const save = form.save === false ? "" : await buttonIn(page, form.save ?? "Save").first().isEnabled({ timeout: STEP }).catch(() => "none");
    const all = `${now?.all}${save}`;
    if (!now || all !== before) [before, since] = [all, Date.now()];
    last = now;
    if (!now || save === "none" || Date.now() - since < STILL || !watcher.quietFor(STILL)) continue;
    // A page with only switches has no text to look for.
    if (!values.length || (!now.texts.length && now.all !== "[[],[]]") || isFilled(now, values)) return;
  }
  if (form.save !== false) await onlyButton(page, form.save ?? "Save");
  if (last && !isFilled(last, values) && values.length) {
    throw new Unchecked(`the form showed no value of the record within ${timeout / 1000} seconds. If it is filled, name something to wait for with "ready"`);
  }
  throw new Unchecked(`the page was still busy after ${timeout / 1000} seconds`);
}

export interface Pressed {
  /** Requests that changed something, and got an answer. */
  writes: readonly Write[];
  /** Why nothing had to be compared. */
  reason?: string;
}

/** Press Save, and wait until everything that it started is done. Throws when it cannot be known that Save worked. */
export async function pressSave(page: Page, form: Form, watcher: Watcher, timeout: number): Promise<Pressed> {
  if (form.save === false) {
    await settle(page, watcher, AUTOSAVE, timeout);
    return outcome(page, watcher, undefined, "it saved nothing by itself");
  }
  const button = await onlyButton(page, form.save ?? "Save");
  if (!(await button.isEnabled()) || (await button.getAttribute("aria-disabled")) === "true") {
    return { writes: [], reason: "Save is disabled until something changes" };
  }
  const start = await look(page, button);
  const url = page.url();
  watcher.forget();
  // Without this, Playwright answers "Are you sure?" with no.
  const agree = (dialog: { accept(): Promise<void> }): void => void dialog.accept().catch(() => {});
  page.on("dialog", agree);
  try {
    await button.click({ timeout }).catch((error: Error) => {
      throw new Unchecked(`Save could not be pressed: ${error.message.split("\n")[0]}`);
    });
    if (form.confirm !== undefined) {
      const second = buttonIn(page, form.confirm).filter({ visible: true }).last();
      await second.click({ timeout: REACTION }).catch(() => {
        throw new Unchecked(`there was no button "${form.confirm}" after pressing Save`);
      });
    }
    await settle(page, watcher, REACTION, timeout);
  } finally {
    page.off("dialog", agree);
  }
  return outcome(page, watcher, { url, look: start }, "Save sent nothing");
}

/** Wait for a first request, and then until it is quiet. */
async function settle(page: Page, watcher: Watcher, reaction: number, timeout: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < reaction && !watcher.writes().length) await page.waitForTimeout(STEP);
  while (!watcher.quietFor(STILL)) {
    if (Date.now() - start > reaction + timeout) {
      const open = watcher.writes().find(({ status, problem }) => status === undefined && problem === undefined);
      if (open) throw new Unchecked(`${open.method} ${open.url.pathname} got no answer within ${timeout / 1000} seconds`);
      return;
    }
    await page.waitForTimeout(STEP);
  }
}

async function outcome(page: Page, watcher: Watcher, start: { url: string; look: Look | undefined } | undefined, nothingSent: string): Promise<Pressed> {
  const writes = watcher.writes().filter(({ stopped }) => !stopped);
  const stopped = watcher.writes().find((one) => one.stopped);
  const wrong = writes.find(({ problem }) => problem !== undefined);
  if (wrong) throw new Unchecked(`${wrong.method} ${wrong.url.pathname} ${wrong.problem}`);
  if (!writes.length && stopped) {
    throw new Unchecked(`it saves to ${stopped.url.host}, which is not this computer, so the request was stopped. If it is a test server, name it: --allow-host ${stopped.url.host}`);
  }
  // Another page has other fields, which say nothing about this form.
  const moved = start && new URL(start.url).pathname !== new URL(page.url()).pathname;
  const now = start && !moved ? await look(page) : undefined;
  const refused = [...new Set([...(writes.length || moved ? [] : start?.look?.blocking ?? []), ...(now?.marked.filter((name) => !start?.look?.marked.includes(name)) ?? [])])];
  if (refused.length) throw new Unchecked(`the form does not accept the values that it was filled with: ${refused.join(", ")}`);
  if (writes.length) return { writes };
  if (start && now) {
    const dialog = now.dialogs.find((one) => !start.look?.dialogs.includes(one));
    if (dialog !== undefined) throw new Unchecked(`Save opened a dialog: ${JSON.stringify(dialog)}. Name the button to press in it with "confirm"`);
    const [was, is] = [new URL(start.url), new URL(page.url())];
    if ([...is.searchParams.keys()].some((key) => !was.searchParams.has(key))) {
      throw new Unchecked("the browser sent the form by itself, before the app was ready. Name something to wait for with \"ready\"");
    }
  }
  return { writes, reason: nothingSent };
}

export interface Guess {
  url: string;
  before: unknown;
  after: unknown;
}

/** Without a record: find the loaded data that a request sends back, and only look at the fields that both have. */
export function guessRecord(loaded: Watcher["loaded"], sent: unknown): Guess | undefined {
  let best: (Guess & { score: number }) | undefined;
  for (const after of objectsIn(sent)) {
    const keys = Object.keys(after);
    for (const { url, body } of loaded) {
      for (const before of objectsIn(body)) {
        const shared = keys.filter((key) => key in before);
        if (shared.length < 2 || shared.length < keys.length / 2) continue;
        const score = shared.length + shared.filter((key) => canonical(before[key]) === canonical(after[key])).length;
        if (!best || score >= best.score) best = { url, before: pick(before, shared), after: pick(after, shared), score };
      }
    }
  }
  return best;
}

const pick = (from: Record<string, unknown>, keys: string[]): Record<string, unknown> => Object.fromEntries(keys.map((key) => [key, from[key]]));

function objectsIn(value: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 5) return [];
  if (Array.isArray(value)) return value.slice(0, 500).flatMap((one) => objectsIn(one, depth + 1));
  return isObject(value) ? [value, ...Object.values(value).flatMap((one) => objectsIn(one, depth + 1))] : [];
}
