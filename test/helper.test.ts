import { spawn } from "node:child_process";
import path from "node:path";
import { expect, test } from "vitest";
import { ROOT } from "./fixture.js";

const { start } = (await import("../sample-app/server.mjs" as string)) as { start(): Promise<{ url: string; close(): void }> };

test("expectNoopSave works in a Playwright test", async () => {
  const app = await start();
  const child = spawn(process.execPath, [path.join(ROOT, "node_modules/@playwright/test/cli.js"), "test", "--config", "test/playwright", "--reporter", "line", "--workers", "2"], { cwd: ROOT, env: { ...process.env, APP_URL: app.url } });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  const code = await new Promise((resolve) => child.on("close", resolve));
  app.close();
  expect(output).toContain("4 passed");
  expect(code).toBe(0);
});
