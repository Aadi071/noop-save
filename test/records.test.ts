import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { app, cleanUp, folder, page, ROOT, run, serve } from "./fixture.js";

afterAll(cleanUp);

const wipe = "send({ id: 1, name: record.name })";
const record = { id: 1, name: "Desk lamp", phone: "+91 98" };

test("a session that is no longer valid", async () => {
  const { url } = await app("", { record, more: ({ path }) => (path === "/edit" ? { status: 302, headers: { location: "/login" } } : path === "/login" ? { html: "<button>Log in</button>" } : undefined) });
  const { code, form } = await run(url, { config: { timeout: 5000 } });
  expect([code, form.reason]).toEqual([2, "the page moved to /login. Is the session still valid?"]);
});

test("signing in with a saved session, and with a script", async () => {
  const secret = await app(page(), { more: ({ path, method, headers }) => (path === "/login" ? (method === "POST" ? { json: {}, headers: { "set-cookie": "who=me; Path=/" } } : { html: `<button onclick="fetch('/login', { method: 'POST' }).then(() => (this.textContent = 'done'))">Log in</button>` }) : headers.cookie?.includes("who=me") ? undefined : { status: 401 }) });
  const session = { cookies: [{ name: "who", value: "me", domain: "localhost", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }], origins: [] };
  const script = 'export default async (page) => { await page.goto("/login"); await page.getByRole("button").click(); await page.getByText("done").waitFor(); };';
  const [none, saved, scripted, missing] = await Promise.all([
    run(secret.url),
    run(secret.url, { config: { session: "me.json" }, files: { "me.json": JSON.stringify(session) } }),
    run(secret.url, { config: { signIn: "./sign-in.mjs" }, files: { "sign-in.mjs": script } }),
    run(secret.url, { config: { session: "nobody.json" } }),
  ]);
  expect(none.form.reason).toMatch(/the page answered 401|answered 401\. Give a "session"/);
  expect([saved.form.status, scripted.form.status]).toEqual(["same", "same"]);
  expect([missing.code, missing.stderr]).toEqual([2, expect.stringContaining("Could not read the session file nobody.json")]);
});

test("a session that the app renews each time", async () => {
  let valid = 1;
  const { url } = await app(page({ headers: "{}" }), {
    more: ({ path, headers }) => {
      if (!headers.cookie?.includes(`turn=${valid}`)) return { status: 401 };
      return path === "/edit" ? { html: page(), headers: { "set-cookie": `turn=${++valid}; Path=/` } } : undefined;
    },
  });
  const session = { cookies: [{ name: "turn", value: "1", domain: "localhost", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" }], origins: [] };
  const { form } = await run(url, { config: { session: "me.json", timezones: ["Asia/Kolkata", "America/New_York"] }, files: { "me.json": JSON.stringify(session) } });
  expect(form).toMatchObject({ status: "same", timezones: ["Asia/Kolkata", "America/New_York"] });
});

test("the token that the page itself uses, and one from the environment", async () => {
  const more = ({ path, headers }: { path: string; headers: { authorization?: string } }) => (path !== "/edit" && headers.authorization !== "Bearer abc" ? { status: 401 } : undefined);
  const [own, given] = await Promise.all([
    run((await app(page({ headers: '{ authorization: "Bearer abc" }', send: wipe }), { record, more })).url),
    run((await app(page({ headers: '{ authorization: "Bearer abc" }', send: wipe }), { record, more })).url, { config: { headers: { Authorization: "Bearer ${NOOP_TOKEN}" } }, env: { NOOP_TOKEN: "abc" } }),
  ]);
  for (const { form } of [own, given]) expect(form.changes).toMatchObject([{ field: "phone", kind: "wiped" }]);
});

test("without a restore command, the data stays changed, and that is said", async () => {
  let saves = 0;
  const { url, state } = await app(page({ send: wipe }), { record: { ...record, updatedAt: "2026-01-01T00:00:00Z" }, save: (sent) => ({ ...sent, updatedAt: `2026-02-0${++saves}T00:00:00Z` }) });
  const { form, report } = await run(url, { config: { timezones: ["Asia/Kolkata", "America/New_York"] } });
  expect(state.record).toEqual({ id: 1, name: "Desk lamp", updatedAt: "2026-02-02T00:00:00Z" });
  // The second time zone has nothing left to lose, so it says nothing about "only".
  expect(form).toMatchObject({ restored: false, comparable: false, changes: [{ timezones: ["Asia/Kolkata"] }] });
  expect(report!.notes.at(-1)).toContain("Reset it before the next run");
});

test("a time zone in which it did not work is not counted", async () => {
  const both = { timezones: ["Asia/Kolkata", "America/New_York"] };
  const inIndia = "Intl.DateTimeFormat().resolvedOptions().timeZone.startsWith('Asia')";
  const html = page({ send: `${inIndia} ? ${wipe} : send({}, "/api/nothing", "POST")` });
  const { form, report } = await run((await app(html, { record })).url, { config: both });
  expect(form).toMatchObject({ status: "changed", reason: "", timezones: ["Asia/Kolkata"], changes: [{ field: "phone", timezones: ["Asia/Kolkata"] }] });
  expect(report!.notes[0]).toBe("/edit: could not be checked in America/New_York: POST /api/nothing answered 404");
  const fine = await run((await app(html.replace(wipe, "0"), { record })).url, { config: both });
  expect([fine.code, fine.form.reason]).toEqual([2, "in America/New_York: POST /api/nothing answered 404"]);
});

test("a value that is new every time is one finding", async () => {
  let saves = 0;
  const { url, state } = await app(page(), { record: { ...record, key: "a" }, save: (sent) => ({ ...sent, key: `new ${saves++}` }) });
  const { form } = await run(url, { config: { timezones: ["Asia/Kolkata", "America/New_York"] } });
  expect(form.changes).toMatchObject([{ field: "key", kind: "changed", timezones: ["Asia/Kolkata", "America/New_York"] }]);
  expect(state.record.key).toBe("new 1");
});

test("a restore command that fails, and one that does nothing", async () => {
  const [fails, idle] = await Promise.all(['node -e "console.error(\'no database\'); process.exit(3)"', 'node -e ""'].map(async (restore) => run((await app(page({ send: wipe }), { record })).url, { config: { restore } })));
  expect(fails!.report!.notes[0]).toMatch(/could not be put back: .* stopped with code 3\. no database/);
  expect(idle!.report!.notes[0]).toBe("/edit: the record is still different after putting it back");
  expect([fails!.form.restored, idle!.form.restored]).toEqual([false, false]);
});

test("without a record, the request is compared with what the page loaded", async () => {
  const send = (body: string): Promise<{ url: string }> => app(page({ send: body }), { record: { ...record, note: null } });
  const at = async (body: string) => run((await send(body)).url, { config: { forms: [{ page: "/edit" }], timezones: ["Asia/Kolkata", "America/New_York"] } });
  const [bad, good, odd] = await Promise.all([at('send({ ...record, note: "" })'), at("send(record)"), at('send({ x: 1, y: 2 })')]);
  expect(bad.report!.notes.at(-1)).toContain("Reset it before the next run");
  expect(bad.form).toMatchObject({ status: "changed", record: null, restored: null, comparable: false, changes: [{ field: "note", kind: "blank" }] });
  expect(bad.report!.notes[0]).toBe('/edit: less certain: only the request was compared, with what the page loaded. For a full check, add "record": "/api/item"');
  expect(good.form).toMatchObject({ status: "same", reason: "sent back what it loaded" });
  expect(odd.form.reason).toContain("not clear which data the request belongs to");
});

test("a record that cannot be read stops the form before Save is pressed", async () => {
  const { url, writes } = await app(page());
  for (const [address, reason] of [["/api/nothing", "the record /api/nothing answered 404"], ["/edit", "the record /edit is not JSON"]] as const) {
    expect((await run(url, { form: { record: address } })).form.reason).toBe(reason);
  }
  expect(writes()).toEqual([]);
});

test("a reader of your own sees what the API hides, and puts it back", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const file = path.join(folder(), "app.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE items (id INTEGER, name TEXT, secret TEXT); INSERT INTO items VALUES (1, 'Desk lamp', 'kept')");
  const get = (columns: string) => ({ ...db.prepare(`SELECT ${columns} FROM items`).get() });
  const { url } = await serve(({ method, path, body }) => {
    if (path === "/edit") return { html: page() };
    if (method === "PUT") db.prepare("UPDATE items SET name = ?, secret = NULL").run((body as { name: string }).name);
    return { json: get("id, name") };
  });
  const config = { readers: [path.join(ROOT, "examples/sqlite-reader.mjs")] };
  const { form, code } = await run(url, { form: { record: "sqlite:items/1" }, config, env: { DATABASE_FILE: file } });
  expect(form).toMatchObject({ restored: true, changes: [{ field: "secret", kind: "wiped", before: "kept" }] });
  expect([code, get("*")]).toEqual([1, { id: 1, name: "Desk lamp", secret: "kept" }]);
  expect((await run(url, { form: { record: "sqlite:items/9" }, config, env: { DATABASE_FILE: file } })).form.reason).toContain('the reader "sqlite" failed: There is no row 9');
  expect((await run(url, { form: { record: "mongo:items/9" } })).stderr).toContain('There is no reader "mongo"');
  db.close();
});
