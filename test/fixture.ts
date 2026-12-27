import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "@playwright/test";
import { parseConfig, type Config } from "../src/config.js";
import { exitCode } from "../src/report.js";
import { check } from "../src/run.js";
import { SetupError, type Form, type FormResult, type Report } from "../src/types.js";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
const servers: Server[] = [];
let browser: Promise<Browser> | undefined;
export async function cleanUp(): Promise<void> {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  await (await browser)?.close();
}

export function folder(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "noop-save-test-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

export interface Asked {
  method: string;
  path: string;
  body: any;
  headers: IncomingMessage["headers"];
}
type Answer = { status?: number; html?: string; json?: unknown; headers?: Record<string, string> } | "never";

/** A server that answers with what the function returns. */
export async function serve(answer: (asked: Asked) => Answer | undefined) {
  const asked: Asked[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    const body: unknown = /json/.test(request.headers["content-type"] ?? "") && text ? JSON.parse(text) : text;
    const one = { method: request.method!, path: request.url!, body, headers: request.headers };
    if (one.path !== "/favicon.ico") asked.push(one);
    const given = answer(one) ?? { status: 404 };
    if (given === "never") return;
    const { status = 200, html, json, headers = {} } = given;
    response.writeHead(status, { "content-type": html === undefined ? "application/json" : "text/html; charset=utf-8", ...headers }).end(html ?? JSON.stringify(json));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, asked, writes: () => asked.filter(({ method }) => method !== "GET") };
}

/** A form that loads `/api/item`, shows its name, and sends everything back. */
export const page = ({ script = "", inside = "", button = "<button>Save</button>", send = "send(record)", headers = "{}" } = {}): string => `<!doctype html>
<form><input name="name">${inside}${button}</form>
<script>
  const form = document.querySelector("form");
  let record;
  const headers = ${headers};
  const send = (body, url = "/api/item", method = "PUT") => fetch(url, { method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
  fetch("/api/item", { headers }).then((answer) => answer.json()).then((data) => { record = data; form.name.value = data.name; });
  form.addEventListener("submit", (event) => { event.preventDefault(); ${send}; });
  ${script}
</script>`;

/** An app with one record and one page. `save` decides what is stored, or how Save is answered. */
export async function app(html: string, { record = { id: 1, name: "Desk lamp" } as Record<string, unknown>, save = (sent: any): any => sent, more = (_: Asked): Answer | undefined => undefined } = {}) {
  const state = { record: structuredClone(record) };
  const server = await serve((asked) => {
    const other = more(asked);
    if (other) return other;
    if (asked.path === "/edit") return { html };
    if (asked.path !== "/api/item") return undefined;
    if (asked.method === "GET") return { json: state.record };
    const saved = save(asked.body);
    if (saved === "never" || saved.status) return saved as Answer;
    state.record = saved;
    return { json: saved };
  });
  return { ...server, state };
}

export function cli(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // The variables of a real job must not get into the tests.
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GITHUB_/.test(name)));
    const child = spawn(process.execPath, [path.join(ROOT, "dist/cli.js"), ...args], { cwd, env: { ...clean, ...env } });
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** Close the page of an app from outside, as a crash would. */
export async function closePage(url: string): Promise<void> {
  const pages = (await browser)!.contexts().flatMap((context) => context.pages());
  await pages.find((one) => one.url().startsWith(url))?.close();
}

interface Run {
  form?: Partial<Form>;
  config?: Partial<Config>;
  files?: Record<string, string>;
  /** With one of these, the real command is used. Starting it takes a while, so the other tests share a browser. */
  args?: string[];
  env?: NodeJS.ProcessEnv;
}

/** Check `/edit`, in one time zone unless the test is about them. */
export async function run(url: string, { form = {}, config = {}, files = {}, args, env }: Run = {}) {
  const settings = JSON.stringify({ baseUrl: url, timezones: ["Asia/Kolkata"], timeout: 10_000, forms: [{ page: "/edit", record: "/api/item", ...form }], ...config });
  const dir = folder({ "noop-save.config.json": settings, ...files });
  let result: { code: number | null; stdout: string; stderr: string };
  if (args || env) result = await cli(["--format", "json", ...(args ?? [])], dir, env);
  else {
    try {
      const report = await check({ config: parseConfig(settings), dir, browser: await (browser ??= chromium.launch()) });
      result = { code: exitCode(report), stdout: JSON.stringify(report), stderr: "" };
    } catch (error) {
      if (!(error instanceof SetupError)) throw error;
      result = { code: 2, stdout: "", stderr: error.message };
    }
  }
  const report = result.stdout.startsWith("{") ? (JSON.parse(result.stdout) as Report) : undefined;
  return { ...result, report, form: report?.forms[0] as FormResult };
}
