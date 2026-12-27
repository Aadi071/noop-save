import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { app, cli, cleanUp, folder, page, serve } from "./fixture.js";

afterAll(cleanUp);

interface Comment {
  id: number;
  body: string;
  user: { type: string };
  author_association: string;
}

/** The part of GitHub's API that is used. A fork gets a token that can read but not write. */
async function github({ fork = false, comments = [] as Comment[] } = {}) {
  const { url, asked } = await serve(({ method, path, body }) => {
    if (method === "GET") return { json: comments };
    if (fork) return { status: 403, json: { message: "Resource not accessible by integration" } };
    if (method === "POST") {
      comments.push({ id: comments.length + 1, body: body.body, user: { type: "Bot" }, author_association: "NONE" });
      return { status: 201, json: comments.at(-1) };
    }
    const comment = comments.find(({ id }) => path.endsWith(`/comments/${id}`))!;
    comment.body = body.body;
    return { json: comment };
  });
  return { url, asked, comments };
}

/** An app that loses a field, until it is mended. */
async function job(api: string) {
  const state = { broken: true };
  const { url } = await app(page(), { record: { id: 1, name: "Desk lamp", phone: "123" }, save: (sent) => ({ ...sent, phone: state.broken ? null : "123" }) });
  const forms = [{ page: "/edit", record: "/api/item" }];
  const events = folder({ "event.json": JSON.stringify({ pull_request: { number: 7 } }) });
  let runs = 0;
  const push = async (env: NodeJS.ProcessEnv = {}, baseUrl = url) => {
    const summary = path.join(folder({ "summary.md": "" }), "summary.md");
    if (runs++) await fetch(`${url}/api/item`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: 1, name: "Desk lamp" }) });
    const result = await cli(["--format", "github"], folder({ "noop-save.config.json": JSON.stringify({ baseUrl, forms, timezones: ["UTC"], timeout: 10_000 }) }), {
      GITHUB_API_URL: api,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_EVENT_PATH: path.join(events, "event.json"),
      GITHUB_REPOSITORY: "me/app",
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_TOKEN: "token",
      ...env,
    });
    return { ...result, summary: readFileSync(summary, "utf8") };
  };
  return { state, push };
}

test("one comment, which is up to date after the mistake is mended, and after a check that could not finish", async () => {
  const outsider = { id: 99, body: "<!-- noop-save -->\nnot yours", user: { type: "User" }, author_association: "NONE" };
  const { url, comments } = await github({ comments: [outsider] });
  const { state, push } = await job(url);
  expect((await push()).code).toBe(1);
  expect(comments).toHaveLength(2);
  expect(comments[1]!.body).toContain("1 form changes data without being touched.");
  expect(comments[1]!.body).toContain('- `phone`: value wiped. `"123"` → `null`');

  state.broken = false;
  expect((await push()).code).toBe(0);
  expect(comments[1]!.body).toContain("1 form ok.");
  expect((await push({}, "https://example.com")).code).toBe(2);
  expect(comments[1]!.body).toContain("could not finish");
  expect(comments).toHaveLength(2);
  expect(comments[0]!.body).toBe(outsider.body);
});

test("a pull request from a fork still shows the result in the job summary", async () => {
  const { url, comments, asked } = await github({ fork: true });
  const { code, stdout, summary } = await (await job(url)).push();
  expect(code).toBe(1);
  expect(asked.map(({ method, path }) => `${method} ${path}`)).toContain("POST /repos/me/app/issues/7/comments");
  expect(comments).toEqual([]);
  expect(summary).toContain("**`/edit`**: 1 field changed");
  expect(stdout).toContain("this job may not write comments");
});

test("no comment is made when nothing is wrong, or without a token", async () => {
  const { url, comments, asked } = await github();
  const { state, push } = await job(url);
  expect((await push({ GITHUB_TOKEN: "" })).summary).toContain("1 form changes data");
  expect(asked).toEqual([]);
  state.broken = false;
  expect((await push()).summary).toContain("1 form ok");
  expect(comments).toEqual([]);
});

test("pull_request_target is refused", async () => {
  const { url, asked } = await github();
  const { code, stderr } = await (await job(url)).push({ GITHUB_EVENT_NAME: "pull_request_target" });
  expect([code, stderr]).toEqual([2, expect.stringContaining('Use the "pull_request" trigger')]);
  expect(asked).toEqual([]);
});
