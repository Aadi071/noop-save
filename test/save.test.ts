import { afterAll, expect, test } from "vitest";
import { app, cleanUp, closePage, page, run } from "./fixture.js";

afterAll(cleanUp);

test("only updatedAt changes: that is not a finding", async () => {
  const { url, writes } = await app(page(), { record: { id: 1, name: "Desk lamp", updatedAt: "2026-01-01T00:00:00Z" }, save: (sent) => ({ ...sent, updatedAt: "2026-02-01T00:00:00Z" }) });
  const { code, form } = await run(url);
  expect(form).toMatchObject({ status: "same", reason: "saved, and nothing changed", changes: [], expected: ["updatedAt"], restored: true });
  expect([code, writes().length]).toEqual([0, 1]);
});

test("a save that fails is not a pass, and the answer of the server is told", async () => {
  const { url } = await app(page(), { save: () => ({ status: 400, json: { message: "Name is too short" } }) });
  const { code, form, stdout } = await run(url);
  expect(code).toBe(2);
  expect(form).toMatchObject({ status: "unchecked", reason: 'PUT /api/item answered 400: "Name is too short"', restored: true });
  expect((await run(url, { args: ["--hide-values"] })).stdout).not.toContain("too short");
  expect(stdout).toContain("too short");
});

test("a save that fails halfway and still changed something is a finding", async () => {
  const state = { name: "Desk lamp", phone: "123" };
  const { url } = await app(page({ send: 'send({ name: "Desk lamp" }).then(() => send({}, "/api/tags", "POST"))' }), {
    record: { id: 1, ...state },
    more: ({ path }) => (path === "/api/tags" ? { status: 500, json: {} } : undefined),
  });
  const { code, form } = await run(url);
  expect(code).toBe(1);
  expect(form.changes.map(({ field, kind }) => `${field} ${kind}`)).toEqual(["id wiped", "phone wiped"]);
  expect(form.reason).toBe("POST /api/tags answered 500");
});

test("GraphQL: errors come with status 200, and questions are not a save", async () => {
  const graphql = (query: string): string => page({ send: `send({ query: ${JSON.stringify(query)} }, "/graphql", "POST")` });
  const more = ({ path }: { path: string }) => (path === "/graphql" ? { json: { errors: [{ message: "Not allowed" }] } } : undefined);
  const [failed, question] = await Promise.all([run((await app(graphql("mutation { save }"), { more })).url), run((await app(graphql("query { me }"), { more })).url)]);
  expect(failed.form).toMatchObject({ status: "unchecked", reason: 'POST /graphql answered 200: "Not allowed"' });
  expect(question.form).toMatchObject({ status: "same", reason: "Save sent nothing" });
});

test("a page that is gone is only a problem of that form", async () => {
  let gone = false;
  const { url } = await app(page(), {
    save: (sent) => {
      if (!gone) void closePage(url);
      return (gone = true) && sent;
    },
    more: ({ path }) => (path === "/fine" ? { html: page() } : undefined),
  });
  const { report } = await run(url, { config: { forms: [{ page: "/edit", record: "/api/item" }, { page: "/fine", record: "/api/item" }] } });
  expect(report!.forms.map(({ status, reason }) => `${status}: ${reason}`)).toEqual(["unchecked: the page was closed, or it crashed", "same: saved, and nothing changed"]);
});

test("a record that cannot be read after Save", async () => {
  let saved = false;
  const { url } = await app(page(), { save: (sent) => ((saved = true), sent), more: ({ method, path }) => (saved && method === "GET" && path === "/api/item" ? { status: 404 } : undefined) });
  expect((await run(url)).form).toMatchObject({ status: "unchecked", reason: "the record /api/item answered 404", restored: null });
});

test("a server that never answers", async () => {
  const { url } = await app(page(), { save: () => "never" });
  const { code, form } = await run(url, { config: { timeout: 5000 } });
  expect(code).toBe(2);
  expect(form.reason).toBe("PUT /api/item got no answer within 5 seconds");
});

test("a form that does not accept its own values", async () => {
  const { url, writes } = await app(page({ inside: '<input name="email" required>' }));
  const { code, form } = await run(url);
  expect(form.reason).toBe("the form does not accept the values that it was filled with: email");
  expect([code, writes()]).toEqual([2, []]);
});

test("fields of another form, or of the next page, say nothing about this one", async () => {
  const other = '<form><input name="newsletter" required></form>';
  const [quiet, moves] = await Promise.all([
    run((await app(page({ send: "0" }) + other)).url),
    run((await app(page({ send: 'send(record).then(() => (location.href = "/list"))' }), { more: ({ path }) => (path === "/list" ? { html: "<input name=search required aria-invalid=true>" } : undefined) })).url),
  ]);
  expect([quiet.form.reason, moves.form.reason]).toEqual(["Save sent nothing", "saved, and nothing changed"]);
});

test("a field that is marked as wrong after Save", async () => {
  const { url } = await app(page({ send: 'send(record).then(() => form.name.setAttribute("aria-invalid", "true"))' }));
  expect((await run(url)).form.reason).toBe("the form does not accept the values that it was filled with: name");
});

test("a form that never fills is not saved", async () => {
  const { url, writes } = await app(page().replace("form.name.value = data.name;", ""));
  const { code, form } = await run(url, { config: { timeout: 5000 } });
  expect(form.reason).toContain("showed no value of the record within 5 seconds");
  expect([code, writes()]).toEqual([2, []]);
});

test("what changes by itself is left out, and told", async () => {
  let reads = 0;
  const { url } = await app(page({ send: "send({ id: 1 })" }), { more: ({ method, path }) => (method === "GET" && path === "/api/item" && reads++ < 3 ? { json: { id: 1, name: "Desk lamp", now: reads } } : undefined) });
  const { form, report } = await run(url);
  expect(form.changes.map(({ field }) => field)).toEqual(["name"]);
  expect(report!.notes[0]).toBe("/edit: left out, because it changes without doing anything: now");
});
