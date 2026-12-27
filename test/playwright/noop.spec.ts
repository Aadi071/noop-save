// Runs with the real Playwright test runner, started by helper.test.ts.
import { expect, test } from "@playwright/test";
import { expectNoopSave } from "noop-save/playwright";

test("a page that the test has opened", async ({ page }) => {
  await page.goto("/users/7/edit");
  const { status, expected } = await expectNoopSave(page, { record: "/api/users/7" });
  expect(status).toBe("same");
  expect(expected.sort()).toEqual(["revision", "updatedAt"]);
});

test("a page that still has to be opened", async ({ page }) => {
  const error = await expectNoopSave(page, { page: "/events/6/edit", record: "/api/events/6" }).catch((one: Error) => one);
  expect((error as Error).message).toContain('day   "2026-04-21"  →  "2026-04-20"   day moved');
});

test("the page keeps working for the test afterwards", async ({ page }) => {
  await page.goto("/labels/1/edit");
  await expectNoopSave(page, { record: "/api/labels/1" });
  page.once("dialog", (dialog) => dialog.accept("typed"));
  expect(await page.evaluate(() => prompt("Name?"))).toBe("typed");
});

test("another host is refused", async ({ page }) => {
  await expect(expectNoopSave(page, { page: "https://example.com/edit" })).rejects.toThrow("is not this computer");
});
