import { afterAll, expect, test } from "vitest";
import { app, cleanUp, page, run, serve } from "./fixture.js";

afterAll(cleanUp);

test('"ready" names what to wait for', async () => {
  const late = (ms: number, text = "ok"): string => page({
    script: `fetch("/api/item").then(() => setTimeout(() => form.insertAdjacentHTML("beforeend", "<i id=done>${text}</i>"), ${ms}));`,
    send: 'send({ ...record, late: !document.querySelector("#done") || undefined })',
  });
  const [early, right, hidden] = await Promise.all([
    run((await app(late(20_000))).url),
    run((await app(late(1500))).url, { form: { ready: "#done" } }),
    run((await app(late(0, ""))).url, { form: { ready: "#done" }, config: { timeout: 5000 } }),
  ]);
  expect(early.form.changes.map(({ field }) => field)).toEqual(["late"]);
  expect(right.form.status).toBe("same");
  expect(hidden.form.reason).toBe('"#done" did not appear within 5 seconds');
});

test("the wrong name, or two buttons with the same name", async () => {
  const two = page({ button: "<button>Save</button><button type=button>Save</button><button type=button hidden>Save</button><button>Update item</button><button><i></i></button>" });
  const [wrong, both, chosen] = await Promise.all([
    run((await app(two)).url, { form: { save: "Store" }, config: { timeout: 5000 } }),
    run((await app(two)).url),
    run((await app(two)).url, { form: { save: "css=button:not([type])>>nth=0" } }),
  ]);
  expect(wrong.form.reason).toBe('there is no button "Store" on /edit. It has: "Save", "Update item", 1 without a name, which need a selector such as "css=header button.save"');
  expect(both.form.reason).toContain('there are 2 buttons "Save"');
  expect(chosen.form.status).toBe("same");
});

test("questions after Save: a second button, and the one of the browser", async () => {
  const wipe = "send({ id: 1 })";
  const dialog = page({ send: 'form.insertAdjacentHTML("afterend", "<div role=dialog>Really save? <button id=yes>Yes</button></div>"); document.querySelector("#yes").onclick = () => ' + wipe });
  const [asked, answered, native] = await Promise.all([
    run((await app(dialog)).url),
    run((await app(dialog)).url, { form: { confirm: "Yes" } }),
    run((await app(page({ send: `confirm("Really?") && ${wipe}` }))).url),
  ]);
  expect(asked.form).toMatchObject({ status: "unchecked", reason: 'Save opened a dialog: "Really save? Yes". Name the button to press in it with "confirm"' });
  for (const { form } of [answered, native]) expect(form.changes.map(({ field, kind }) => `${field} ${kind}`)).toEqual(["name wiped"]);
});

test("a form that the browser sends by itself is not a pass", async () => {
  const { url } = await app(`<!doctype html><form><input name="name" value="Desk lamp"><button>Save</button></form>`);
  expect((await run(url)).form.reason).toContain("the browser sent the form by itself");
});

test("a normal HTML form that moves to another page", async () => {
  const state = { id: 1, name: "Desk lamp", note: null as string | null };
  const { url } = await serve(({ method, path, body }) => {
    if (path === "/api/item") return { json: state };
    if (path === "/list") return { html: "<h1>All items</h1>" };
    if (path !== "/edit") return undefined;
    if (method === "GET") return { html: `<form method="post"><input name="name" value="${state.name}"><input name="note" value="${state.note ?? ""}"><button>Save</button></form>` };
    Object.assign(state, Object.fromEntries(new URLSearchParams(body as string)));
    return { status: 303, headers: { location: "/list" } };
  });
  const { code, form } = await run(url);
  expect(form.changes).toEqual([{ field: "note", kind: "blank", before: null, after: "", when: "save", timezones: ["Asia/Kolkata"] }]);
  expect(code).toBe(1);
});

test("a form without a button that saves by itself", async () => {
  const auto = (send: string): string => page({ button: "", script: `setTimeout(() => ${send}, 1500);` });
  const [bad, good] = await Promise.all([run((await app(auto("send({ id: 1 })"))).url, { form: { save: false } }), run((await app(auto("0"))).url, { form: { save: false } })]);
  expect(bad.form.changes).toMatchObject([{ field: "name", kind: "wiped" }]);
  expect(good.form).toMatchObject({ status: "same", reason: "it saved nothing by itself" });
});

test("a change by only opening the page is told apart", async () => {
  const { url } = await app(page({ script: 'fetch("/api/item").then((answer) => answer.json()).then((data) => send({ ...data, views: (data.views ?? 0) + 1 }));' }), { record: { id: 1, name: "Desk lamp", views: 5 } });
  const { form, stdout } = await run(url);
  expect(form.changes[0]).toMatchObject({ field: "views", before: 5, after: 6, when: "open" });
  expect(stdout).toContain('"open"');
});
