import type { Page } from "@playwright/test";
import { checkOnce } from "./check.js";
import { address } from "./guard.js";
import { headline, text } from "./report.js";
import { sourceOf } from "./run.js";
import type { Form, FormResult, Kind, RecordReader, Report } from "./types.js";

export interface NoopSaveOptions extends Omit<Form, "page"> {
  /** The edit page. Leave it out when the test has already opened it. */
  page?: string;
  headers?: Record<string, string>;
  allowKinds?: Kind[];
  ignoreRequests?: string[];
  /** Hosts other than this computer that may be changed. */
  allowHosts?: string[];
  readers?: RecordReader[];
  /** In milliseconds. Default: 15000. */
  timeout?: number;
  /** Leave the values of the record out of the error message. */
  hideValues?: boolean;
}

/**
 * Press Save without typing anything, and throw when the record is not the same afterwards.
 * It checks the time zone of the test, so use `test.use({ timezoneId })` for another one.
 */
export async function expectNoopSave(page: Page, options: NoopSaveOptions = {}): Promise<FormResult> {
  const { page: given, headers = {}, allowKinds = [], ignoreRequests = [], allowHosts = [], readers = [], timeout = 15_000, hideValues = false, ...rest } = options;
  // Only the page knows the baseURL of the test.
  if (given !== undefined && !URL.canParse(given) && page.url() === "about:blank") await page.goto(given);
  const open = address(given ?? page.url(), page.url() === "about:blank" ? undefined : page.url(), allowHosts);
  const form: Form = { page: given ?? open.pathname, ...rest };
  const source = sourceOf(form.record, open, readers, allowHosts);
  const { status, reason, changes, expected, notes } = await checkOnce(page, {
    form, headers, allowHosts, ignoreRequests, timeout, rules: { ignore: form.ignore ?? [], allowKinds }, ...(given !== undefined && { open }), ...(source && { source }),
  });
  const timezones = [await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)];
  const result: FormResult = { page: form.page, record: form.record ?? null, status, reason, changes: changes.map((one) => ({ ...one, timezones })), expected, timezones, comparable: true, restored: null };
  if (status !== "same") {
    const report: Report = { baseUrl: open.origin, forms: [result], notes };
    throw new Error(`${headline(report)}\n\n${text(report, { hideValues })}`);
  }
  return result;
}
