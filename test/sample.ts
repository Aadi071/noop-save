import { readFileSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import type { Config } from "../src/config.js";
import type { Report } from "../src/types.js";
import { cli, folder, ROOT } from "./fixture.js";

const { start } = (await import("../sample-app/server.mjs" as string)) as { start(): Promise<{ url: string; stored: Map<string, unknown>; close(): void }> };
const config = JSON.parse(readFileSync(path.join(ROOT, "sample-app/noop-save.config.json"), "utf8")) as Config;

/** What each page of the sample app does, in the words of the report. */
const PLANTED: Record<string, string[]> = {
  "invoices/12": ["due day Asia/Kolkata", "due time America/New_York", "note blank both"],
  "customers/7": ["phone wiped both"],
  "products/5": ["stock type both"],
  "profiles/3": ["country filled both"],
  "accounts/4": ["plan changed both"],
  "holidays/2": ["day day America/New_York"],
  "events/6": ["day day Asia/Kolkata"],
  "reminders/9": ["at time both"],
  "contracts/8": ["signedAt format both"],
  "articles/1": ["body text both"],
  "notices/1": ["text newline both"],
  "rates/5": ["price rounded both"],
  "teams/2": ["onCall order both"],
  "orders/3": ["lines recreated both"],
  "users/7": [],
  "settings/1": [],
  "labels/1": [],
  "slow/1": [],
};
export const names = Object.keys(PLANTED);
export const inConfig = config.forms.map(({ page }) => page.slice(1).replace("/edit", ""));

/** Run the real command on a few pages of a new sample app. Every mistake must be found, with the right name, and put back. */
export async function checkPages(part: string[]): Promise<void> {
  const app = await start();
  const before = structuredClone(app.stored);
  const forms = config.forms.filter(({ page }) => part.some((name) => page === `/${name}/edit`));
  const dir = folder({ "noop-save.config.json": JSON.stringify({ ...config, baseUrl: app.url, forms }), "restore.mjs": readFileSync(path.join(ROOT, "sample-app/restore.mjs"), "utf8") });
  const { stdout, stderr, code } = await cli(["--format", "json"], dir);
  app.close();
  expect(stderr).toMatch(new RegExp(`^noop-save presses Save for real on ${app.url} \\(${part.length} forms`));
  const { forms: results, notes } = JSON.parse(stdout) as Report;
  const found = Object.fromEntries(results.map(({ page, changes }) => [page.slice(1).replace("/edit", ""), changes.map(({ field, kind, timezones }) => `${field} ${kind} ${timezones.length === 2 ? "both" : timezones[0]}`).sort()]));
  expect(found).toEqual(Object.fromEntries(part.map((name) => [name, PLANTED[name]])));
  expect(code).toBe(part.some((name) => PLANTED[name]!.length) ? 1 : 0);
  expect(results.every(({ comparable, restored }) => comparable && restored)).toBe(true);
  expect(notes).toEqual([]);
  // Only pages without a finding may keep a new updatedAt.
  for (const name of part) expect(app.stored.get(name)).toMatchObject({ ...(before.get(name) as object), updatedAt: expect.any(String) });
}
