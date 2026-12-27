import { readFileSync } from "node:fs";
import path from "node:path";
import { Ajv } from "ajv";
import { afterAll, expect, test } from "vitest";
import { app, cli, cleanUp, folder, page, ROOT, run } from "./fixture.js";

afterAll(cleanUp);

const wipe = "send({ id: 1, name: record.name })";
const record = { id: 1, name: "Desk lamp", phone: "+91 98" };

test("an address that is not this computer stops before anything is opened", async () => {
  const { url, asked } = await app(page());
  for (const [config, args] of [[{ baseUrl: "https://example.com" }, []], [{ forms: [{ page: "https://example.com/edit" }] }, []], [{ forms: [{ page: "/edit", record: "https://example.com/api" }] }, []], [{}, ["--base-url", "http://192.168.7.7"]]] as const) {
    const { code, stderr, stdout } = await run(url, { config: config as object, args: [...args] });
    expect([code, stdout]).toEqual([2, ""]);
    expect(stderr).toContain("is not this computer, and noop-save presses Save for real. Nothing was opened.");
  }
  expect(asked).toEqual([]);
});

test("a local page that saves to another host: the request is stopped, unless the host is named", async () => {
  const far = page({ send: 'send(record, "https://api.example.invalid/item").catch(() => {})' });
  const { url } = await app(far);
  const [stopped, named] = await Promise.all([run(url), run(url, { args: ["--allow-host", "api.example.invalid"] })]);
  expect(stopped.code).toBe(2);
  expect(stopped.form.reason).toBe("it saves to api.example.invalid, which is not this computer, so the request was stopped. If it is a test server, name it: --allow-host api.example.invalid");
  expect(named.form.reason).toMatch(/^OPTIONS|^PUT \/item net::ERR_NAME_NOT_RESOLVED/);
});

test("a WebSocket to another host never gets there", async () => {
  // A stopped one looks open to the page. A real one would fail, because the host does not exist.
  const html = page({ script: 'let socket = "failed"; new WebSocket("wss://api.example.invalid").onopen = () => (socket = "stopped");', send: "send({ ...record, socket })" });
  expect((await run((await app(html)).url)).form.changes).toMatchObject([{ field: "socket", after: "stopped" }]);
});

test("one page from the command line, text output, and hidden values", async () => {
  const { url } = await app(page({ send: wipe }), { record });
  const args = [`${url}/edit`, "--record", "/api/item", "--save", "Save"];
  const { code, stdout, stderr } = await cli(args, folder());
  expect(code).toBe(1);
  expect(stdout).toMatch(/\/edit {3}1 field changed\n {2}phone {3}"\+91 98" {2}→ {2}missing {3}value wiped/);
  expect(stdout).toContain("1 form changes data without being touched.");
  expect(stderr).toContain("Use test data only");
  const again = await app(page({ send: wipe }), { record });
  const hidden = await cli([`${again.url}/edit`, "--record", "/api/item", "--hide-values"], folder());
  expect(hidden.stdout).toContain("  phone   value wiped");
  expect(hidden.stdout).not.toContain("+91");
});

test("Git Bash on Windows changes a path that starts with a slash", async () => {
  const { url } = await app(page());
  const { stdout } = await cli(["C:/Program Files/Git/edit", "--base-url", url, "--record", "C:/Program Files/Git/api/item"], folder(), { MSYSTEM: "MINGW64" });
  expect(stdout).toContain("/edit   ok: saved, and nothing changed");
});

test("the JSON report follows its schema", async () => {
  const schema = JSON.parse(readFileSync(path.join(ROOT, "schema/report.schema.json"), "utf8")) as object;
  const validate = new Ajv({ allowUnionTypes: true }).compile(schema);
  const { url } = await app(page({ send: wipe }), { record });
  const { report } = await run(url, { config: { forms: [{ page: "/edit", record: "/api/item" }, { page: "/nothing" }] } });
  expect(report!.forms.map(({ status }) => status)).toEqual(["changed", "unchecked"]);
  expect(validate(report), JSON.stringify(validate.errors)).toBe(true);
});

test("wrong use", async () => {
  const dir = folder();
  const [none, both, unknown, help] = await Promise.all([cli([], dir), cli(["--save", "x"], dir), cli(["--formats", "x"], dir), cli(["--help"], dir)]);
  expect([none.code, none.stderr]).toEqual([2, expect.stringContaining("There is no form to check")]);
  expect(both.stderr).toContain("need the address of a page");
  expect([unknown.code, unknown.stderr]).toEqual([2, expect.stringContaining("Unknown option '--formats'")]);
  expect([help.code, help.stdout]).toEqual([0, expect.stringContaining("Usage:")]);
});
