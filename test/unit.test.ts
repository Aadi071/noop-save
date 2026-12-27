import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { compare } from "../src/compare.js";
import { fillIn, parseConfig } from "../src/config.js";
import { guessRecord } from "../src/form.js";
import { address, mayTouch } from "../src/guard.js";
import { kindOf } from "../src/kinds.js";
import { exitCode, markdown, text } from "../src/report.js";
import type { FormResult, Kind, Report } from "../src/types.js";

const diff = (before: unknown, after: unknown, ignore: string[] = [], allowKinds: Kind[] = []) => compare(before, after, { ignore, allowKinds });
const kinds = (before: unknown, after: unknown): string[] => diff(before, after).changes.map(({ field, kind }) => `${field}: ${kind}`);

describe("the kind of a change", () => {
  test.for<[Kind, unknown, unknown]>([
    ["blank", null, ""],
    ["blank", "", null],
    ["blank", null, []],
    ["filled", null, "Afghanistan"],
    ["filled", null, 0],
    ["filled", null, false],
    ["filled", "", "x"],
    ["filled", [], ["a"]],
    ["wiped", "+91 98", undefined],
    ["wiped", "x", null],
    ["wiped", "x", ""],
    ["wiped", ["a"], []],
    ["wiped", { a: 1 }, null],
    ["day", "2026-01-05T20:00Z", "2026-01-06"],
    ["day", "2026-01-05", "2026-01-04"],
    ["day", "2026-01-05T00:00:00Z", "2026-01-04T18:30:00.000Z"],
    ["day", "2026-01-05 20:00:00.123Z", "2026-01-06"],
    ["time", "2026-01-05T20:00:00Z", "2026-01-05"],
    ["time", "2026-01-05T20:00:30Z", "2026-01-05T20:00:00Z"],
    ["format", "2026-01-05T20:00:00Z", "2026-01-05T20:00:00.000Z"],
    ["format", "2026-01-05T20:00:00Z", "2026-01-06T01:30:00+05:30"],
    ["format", "2026-01-05T20:00:00Z", "2026-01-06T01:30:00+0530"],
    ["format", "2026-01-05", "2026-01-05T00:00:00Z"],
    ["format", "12.50", "12.5"],
    ["type", 12, "12"],
    ["type", "12.50", 12.5],
    ["type", true, "true"],
    ["type", true, 1],
    ["type", "2026-01-05T20:00:00Z", 1767643200000],
    ["text", "<p>Hi <b>you</b>!</p>", "<p>Hi <strong>you</strong>!</p>"],
    ["newline", "a\r\nb", "a\nb"],
    ["newline", "a\nb\r\nc", "a\r\nb\r\nc"],
    ["text", "a\n\nb", "a\r\nb"],
    ["text", "a &amp; b", "a & b"],
    ["text", " a", "a"],
    ["text", "  ", " "],
    ["rounded", 0.2846, 0.28],
    ["rounded", "12.345", "12.35"],
    ["rounded", 12.9, 12],
    ["changed", "a", "b"],
    ["changed", 12, "13"],
    ["changed", 100, 10],
    // Each of these loses something, so none may get a harmless name.
    ["changed", "01234", "1234"],
    ["changed", "01234", 1234],
    ["changed", "9007199254740993", 9007199254740992],
    ["changed", "now here", "nowhere"],
    ["changed", '<img src="a.png">', '<img src="b.png">'],
    ["changed", { id: 5 }, 5],
  ])("%s: %j to %j", ([kind, before, after]) => {
    expect(kindOf(before, after)).toBe(kind);
  });
});

describe("comparing records", () => {
  test("the same data gives nothing, whatever the order of its fields is", () => {
    expect(diff({ a: 1, b: { c: null } }, { b: {}, a: 1 })).toEqual({ changes: [], expected: [] });
  });

  test("a field that is missing is found, at every depth", () => {
    expect(kinds({ data: { name: "a", owner: { phone: "1", mail: "m" } } }, { data: { name: "a", owner: { mail: "m" } } })).toEqual(["data.owner.phone: wiped"]);
  });

  test("lists", () => {
    expect(kinds({ tags: ["b", "a"] }, { tags: ["a", "b"] })).toEqual(["tags: order"]);
    expect(kinds({ tags: ["a", "b"] }, { tags: ["b"] })).toEqual(["tags: wiped"]);
    expect(kinds({ tags: ["a"] }, { tags: ["a", "b"] })).toEqual(["tags: filled"]);
    expect(kinds({ ids: [1, 2] }, { ids: ["1", "2"] })).toEqual(["ids: type"]);
    expect(kinds({ tags: ["a", "b"] }, { tags: ["a", "c"] })).toEqual(["tags: changed"]);
    expect(kinds({ rows: [{ a: 1 }, { a: 2 }] }, { rows: [{ a: 1 }, { a: "2" }] })).toEqual(["rows[1].a: type"]);
  });

  test("rows with an id are matched by it", () => {
    const rows = [{ id: 1, n: 1 }, { id: 2, n: 2 }, { id: 3, n: 3 }];
    expect(kinds({ rows }, { rows: [rows[0], rows[2]] })).toEqual(["rows[1]: wiped"]);
    expect(kinds({ rows }, { rows: [...rows, { id: 4, n: 4 }] })).toEqual(["rows[3]: filled"]);
    expect(kinds({ rows }, { rows: [rows[2], rows[1], { id: 1, n: "1" }] })).toEqual(["rows[0].n: type", "rows: order"]);
  });

  test("rows that were made again are one finding, and what else changed in them is told", () => {
    const old = [{ id: 1, n: 1, createdAt: "2026-01-01T00:00:00Z" }, { id: 2, n: 2, createdAt: "2026-01-01T00:00:00Z" }];
    const made = [{ id: 7, n: 1, createdAt: "2026-02-01T00:00:00Z" }, { id: 8, n: null, createdAt: "2026-02-01T00:00:00Z" }];
    expect(kinds({ rows: old }, { rows: made })).toEqual(["rows: recreated", "rows[1].n: wiped"]);
  });

  test("ignored fields and allowed kinds", () => {
    const [before, after] = [{ score: 1, owner: { score: 1 }, rows: [{ at: 1 }], note: null }, { score: 2, owner: { score: 2 }, rows: [{ at: 2 }], note: "" }];
    expect(diff(before, after, ["score", "at"], ["blank"]).changes).toEqual([]);
    expect(diff(before, after, ["owner.score", "rows.at"]).changes.map(({ field }) => field)).toEqual(["score", "note"]);
  });
});

describe("changes that every save makes", () => {
  const [early, late] = ["2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"];
  test.for<[string, unknown, unknown]>([
    ["updatedAt", early, late], ["updated_at", early, late], ["lastModified", null, late], ["date_updated", early, late], ["updated", "2026-01-01 00:00:00.000Z", "2026-02-01 00:00:00.000Z"],
    ["$updatedAt", early, late], ["updatedAt", 1767225600000, 1769904000000], ["version", 3, 4], ["revision", "3", "4"], ["__v", 0, 1], ["_rev", "1-a", "2-b"], ["etag", "a", "b"],
    ["updatedBy", 1, 2], ["modified_by_id", null, 2], ["updatedBy", { id: 1, name: "a" }, { id: 2, name: "b" }],
  ])("%s from %j to %j is expected", ([name, before, after]) => {
    expect(diff({ [name]: before }, { [name]: after })).toEqual({ changes: [], expected: [name] });
  });

  test.for<[string, unknown, unknown]>([
    // The wrong direction, or a field of the user with such a name.
    ["updatedAt", late, early], ["updatedAt", late, null], ["version", 4, 3], ["version", "1.2.0", "1.3.0"], ["version", 4, null], ["updatedBy", 1, null], ["createdAt", early, late], ["updated", true, false],
  ])("%s from %j to %j is a finding", ([name, before, after]) => {
    expect(diff({ [name]: before }, { [name]: after }).changes).toHaveLength(1);
  });
});

describe("which addresses may be opened", () => {
  test.for(["http://localhost:3000", "http://app.localhost", "http://127.0.0.1:5173", "http://127.1", "http://0.0.0.0:8000", "http://[::1]:3000", "https://LOCALHOST"])("%s is this computer", (url) => {
    expect(address(url, undefined, []).href).toBeTruthy();
  });
  test.for(["https://example.com", "http://localhost.example.com", "http://127.0.0.1.example.com", "http://192.168.1.20", "http://10.0.0.5:3000", "http://localhost@example.com", "http://notlocalhost", "http://[::ffff:8.8.8.8]"])("%s is not", (url) => {
    expect(() => address(url, undefined, [])).toThrow("is not this computer");
    expect(address(url, undefined, [new URL(url).hostname]).href).toBeTruthy();
  });
  test("a named host is allowed with every port, and a host with a port only with that one", () => {
    expect(mayTouch(new URL("http://web:3000"), ["web"])).toBe(true);
    expect(mayTouch(new URL("http://web:3000"), ["web:3000"])).toBe(true);
    expect(mayTouch(new URL("http://web:4000"), ["web:3000"])).toBe(false);
    expect(mayTouch(new URL("http://api.web:3000"), ["web"])).toBe(false);
  });
  test("a record on another host is refused, and so is a file", () => {
    expect(() => address("https://api.example.com/1", "http://localhost", [])).toThrow("api.example.com");
    expect(() => address("//example.com/1", "http://localhost", [])).toThrow("example.com");
    expect(() => address("file:///etc/passwd", undefined, [])).toThrow("Not a web address");
    expect(() => address("/a", undefined, [])).toThrow('Set "baseUrl"');
  });
});

describe("the config file", () => {
  const form = { page: "/a" };
  test.for<[string, unknown]>([
    ["is not valid JSON", "{"], ["must be an object", []], ['unknown setting "form"', { form }], ['form 1 needs a "page"', { forms: [{}] }], ['form /a: unknown setting "url"', { forms: [{ ...form, url: "x" }] }],
    ['"save" must be the name of a button, or false', { forms: [{ ...form, save: true }] }], ['"allowKinds" must be a list with some of: wiped', { allowKinds: ["blanks"] }],
    ['"timezones" must be', { timezones: ["India"] }], ['"timezones" must be', { timezones: [] }], ['"browser" must be one of', { browser: "opera" }], ['"timeout" must be', { timeout: 5 }], ['"ignoreRequests" must be', { ignoreRequests: ["log"] }],
    ['unknown setting "toString"', { toString: 1 }],
  ])("%s", ([problem, given]) => {
    expect(() => parseConfig(typeof given === "string" ? given : JSON.stringify(given))).toThrow(problem);
  });
  test("the config file of the sample app and the one in the README are right", () => {
    expect(parseConfig(readFileSync("sample-app/noop-save.config.json", "utf8")).forms).toHaveLength(18);
    const [, example] = /```json\n(\{[^`]*"baseUrl"[^`]*)```/.exec(readFileSync("README.md", "utf8"))!;
    expect(parseConfig(example!).forms.length).toBeGreaterThan(0);
  });
  test("headers are filled in from the environment", () => {
    expect(fillIn({ authorization: "Bearer ${TOKEN}" }, { TOKEN: "abc" })).toEqual({ authorization: "Bearer abc" });
    expect(() => fillIn({ authorization: "Bearer ${TOKEN}" }, {})).toThrow("TOKEN is not set");
  });
});

test("without a record, the loaded data that is most like the request is used", () => {
  const list = { items: [{ id: 1, name: "a", note: null }, { id: 2, name: "b", note: null }] };
  const guess = guessRecord([{ url: "/list", body: list }, { url: "/me", body: { user: "x", role: "y" } }], { data: { id: 2, name: "b", note: "", extra: 1 } });
  expect(guess).toMatchObject({ url: "/list", before: { id: 2, name: "b", note: null }, after: { id: 2, name: "b", note: "" } });
  expect(guessRecord([{ url: "/me", body: { user: "x", role: "y" } }], { name: "a", note: "" })).toBeUndefined();
});

describe("the report", () => {
  const form: FormResult = { page: "/a", record: "/api/a", status: "changed", reason: "", changes: [], expected: [], timezones: ["Asia/Kolkata", "America/New_York"], comparable: true, restored: true };
  const report = (...forms: Partial<FormResult>[]): Report => ({ baseUrl: "http://localhost", forms: forms.map((one) => ({ ...form, ...one })), notes: [] });
  const change = { field: "due", kind: "day", before: "2026-01-05", after: "2026-01-04", when: "save", timezones: ["Asia/Kolkata"] } as const;

  test("a finding counts more than a form that could not be checked", () => {
    expect([exitCode(report({ status: "same" })), exitCode(report({ status: "same" }, { status: "unchecked" })), exitCode(report({ status: "unchecked" }, {}))]).toEqual([0, 2, 1]);
  });
  test('"only" is said when both time zones started from the same record', () => {
    expect(text(report({ changes: [{ ...change, timezones: [...change.timezones] }] }))).toContain("day moved, only in Asia/Kolkata");
    expect(text(report({ comparable: false, changes: [{ ...change, timezones: [...change.timezones] }] }))).toContain("day moved, in Asia/Kolkata");
  });
  test("hidden values do not make the description vague", () => {
    const changes = [{ field: "note", kind: "blank" as const, before: null, after: "", when: "save" as const, timezones: [] }, { ...change, kind: "time" as const, before: "2026-01-05T08:00Z", timezones: [] }];
    for (const show of [text, markdown]) {
      const shown = show(report({ changes }), { hideValues: true });
      expect(shown).toContain("empty value became blank text");
      expect(shown).toContain("time of day lost");
      expect(shown).not.toMatch(/2026|null/);
    }
  });
  test("long values are cut around the first difference", () => {
    const long = "word ".repeat(40);
    const shown = text(report({ changes: [{ field: "body", kind: "changed", before: `${long}old`, after: `${long}new`, when: "save", timezones: [] }] }));
    expect(shown).toMatch(/…word word old"\s+→\s+"?…word word new"/);
  });
  test("text of the app cannot add markup to a comment, or hide something in the terminal", () => {
    const changes = [{ ...change, kind: "changed" as const, before: "`](http://x) @team", after: "\u202Eabc\u001B[2J", timezones: [] }];
    expect(markdown(report({ changes }))).toContain('`` "`](http://x) @team" ``');
    expect(text(report({ changes }))).toContain("\\u{202e}abc\\u001b[2J");
  });
  test("a comment that is too long gets the short version", () => {
    const changes = Array.from({ length: 50 }, (_, i) => ({ ...change, field: `field${i}`, timezones: [] }));
    expect(markdown(report({ changes }), {}, 1000)).toContain("too long for a comment");
  });
});
