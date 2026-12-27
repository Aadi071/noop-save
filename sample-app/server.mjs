// A small app with one planted bug of each kind. Every bug is one that real edit forms have.
// Start it with `npm run sample`, and then run `npx noop-save -c sample-app/noop-save.config.json`.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

/**
 * Each page has the stored record, its fields, what fills them, and what Save sends.
 * `fill` and `body` run in the browser. The server replaces the whole record with what it gets.
 */
const pages = {
  // blank: an empty text field gives "", not null. day: a time becomes the date where the user is.
  "invoices/12": {
    record: { number: "INV-0012", due: "2026-01-05T20:00:00Z", note: null },
    fields: `<input name="number"><input name="due" type="date"><textarea name="note"></textarea>`,
    fill: (form, r) => {
      const due = new Date(r.due);
      form.number.value = r.number;
      form.due.value = [due.getFullYear(), String(due.getMonth() + 1).padStart(2, "0"), String(due.getDate()).padStart(2, "0")].join("-");
      form.note.value = r.note ?? "";
    },
    body: (form) => ({ number: form.number.value, due: form.due.value, note: form.note.value }),
  },
  // wiped: the form does not know about the phone number, so it does not send it.
  "customers/7": {
    record: { name: "Asha Rao", email: "asha@example.com", phone: "+91 98450 12345" },
    fields: `<input name="name"><input name="email" type="email">`,
    fill: (form, r) => {
      form.name.value = r.name;
      form.email.value = r.email;
    },
    body: (form) => ({ name: form.name.value, email: form.email.value }),
  },
  // type: the value of an input is always text.
  "products/5": {
    record: { name: "Desk lamp", stock: 40 },
    fields: `<input name="name"><input name="stock" type="number">`,
    fill: (form, r) => {
      form.name.value = r.name;
      form.stock.value = r.stock;
    },
    body: (form) => ({ name: form.name.value, stock: form.stock.value }),
  },
  // filled: a select without an empty option shows, and sends, the first one.
  "profiles/3": {
    record: { name: "Jonas Weber", country: null },
    fields: `<input name="name"><select name="country"><option>Afghanistan</option><option>Germany</option><option>India</option></select>`,
    fill: (form, r) => {
      form.name.value = r.name;
      if (r.country) form.country.value = r.country;
    },
    body: (form) => ({ name: form.name.value, country: form.country.value }),
  },
  // changed: an old plan that is no longer in the list becomes the first one that is.
  "accounts/4": {
    record: { company: "Nordlicht GmbH", plan: "legacy-gold" },
    fields: `<input name="company"><select name="plan"><option>free</option><option>team</option></select>`,
    fill: (form, r) => {
      form.company.value = r.company;
      const known = [...form.plan.options].find((one) => one.value === r.plan);
      if (known) form.plan.value = r.plan;
    },
    body: (form) => ({ company: form.company.value, plan: form.plan.value }),
  },
  // day, but only west of UTC: a date without a time is read as midnight in UTC, and shown in local time.
  "holidays/2": {
    record: { title: "Spring break", day: "2026-03-10" },
    fields: `<input name="title"><input name="day" type="date">`,
    fill: (form, r) => {
      const day = new Date(r.day);
      form.title.value = r.title;
      form.day.value = [day.getFullYear(), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0")].join("-");
    },
    body: (form) => ({ title: form.title.value, day: form.day.value }),
  },
  // day, but only east of UTC: midnight in local time is still the day before in UTC.
  "events/6": {
    record: { title: "Launch party", day: "2026-04-21" },
    fields: `<input name="title"><input name="day" type="date">`,
    fill: (form, r) => {
      form.title.value = r.title;
      form.day.value = r.day;
    },
    body: (form) => ({ title: form.title.value, day: new Date(`${form.day.value}T00:00`).toISOString().slice(0, 10) }),
  },
  // time: the field for date and time has no seconds.
  "reminders/9": {
    record: { text: "Call the bank", at: "2026-02-01T08:30:45.000Z" },
    fields: `<input name="text"><input name="at" type="datetime-local">`,
    fill: (form, r) => {
      const at = new Date(r.at);
      form.text.value = r.text;
      form.at.value = new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    },
    body: (form) => ({ text: form.text.value, at: new Date(form.at.value).toISOString() }),
  },
  // format: the same moment, written in another way.
  "contracts/8": {
    record: { title: "Office rent", signedAt: "2026-01-05T09:00:00Z" },
    fields: `<input name="title"><input name="signedAt" type="hidden">`,
    fill: (form, r) => {
      form.title.value = r.title;
      form.signedAt.value = r.signedAt;
    },
    body: (form) => ({ title: form.title.value, signedAt: new Date(form.signedAt.value).toISOString() }),
  },
  // text: an editor writes its own markup.
  "articles/1": {
    record: { title: "Opening hours", body: "<p>Open&nbsp;on <b>Sunday</b></p>" },
    fields: `<input name="title"><div contenteditable id="body"></div>`,
    fill: (form, r) => {
      form.title.value = r.title;
      form.querySelector("#body").innerHTML = r.body;
    },
    body: (form) => ({ title: form.title.value, body: form.querySelector("#body").innerHTML.replaceAll("<b>", "<strong>").replaceAll("</b>", "</strong>").replaceAll("&nbsp;", " ") }),
  },
  // newline: a normal HTML form sends every line break as two characters.
  "notices/1": {
    record: { title: "Fire drill", text: "Leave the building.\nMeet at the gate." },
    fields: `<input name="title"><textarea name="text" wrap="hard" cols="80"></textarea>`,
    fill: (form, r) => {
      form.title.value = r.title;
      form.text.value = r.text;
    },
    body: (form) => Object.fromEntries(new URLSearchParams(new FormData(form)).entries().map(([name, value]) => [name, value.replace(/\r?\n/g, "\r\n")])),
  },
  // rounded: a price list with four decimals, and a form with two.
  "rates/5": {
    record: { name: "Electricity", price: 0.2846 },
    fields: `<input name="name"><input name="price">`,
    fill: (form, r) => {
      form.name.value = r.name;
      form.price.value = r.price.toFixed(2);
    },
    body: (form) => ({ name: form.name.value, price: Number(form.price.value) }),
  },
  // order: a list with several choices gives them in the order of the page, not in the order of the user.
  "teams/2": {
    record: { name: "Support", onCall: ["mia", "ben", "zoe"] },
    fields: `<input name="name"><select name="onCall" multiple><option>ben</option><option>mia</option><option>zoe</option></select>`,
    fill: (form, r) => {
      form.name.value = r.name;
      for (const one of form.onCall.options) one.selected = r.onCall.includes(one.value);
    },
    body: (form) => ({ name: form.name.value, onCall: [...form.onCall.selectedOptions].map((one) => one.value) }),
  },
  // recreated: the server deletes all lines and writes them again.
  "orders/3": {
    record: { customer: "Café Lumen", lines: [{ id: 31, item: "Beans", amount: 4 }, { id: 32, item: "Filters", amount: 10 }] },
    fields: `<input name="customer">`,
    fill: (form, r) => {
      form.customer.value = r.customer;
    },
    body: (form, r) => ({ customer: form.customer.value, lines: r.lines }),
    save: (sent) => ({ ...sent, lines: sent.lines.map((line) => ({ ...line, id: line.id + 100 })) }),
  },

  // These four have nothing wrong with them.
  "users/7": {
    record: { name: "Priya", bio: null, revision: 3 },
    fields: `<input name="name"><textarea name="bio"></textarea>`,
    fill: (form, r) => {
      form.name.value = r.name;
      form.bio.value = r.bio ?? "";
    },
    body: (form) => ({ name: form.name.value, bio: form.bio.value || null }),
    save: (sent, old) => ({ ...sent, revision: old.revision + 1 }),
  },
  "settings/1": {
    record: { siteName: "My shop" },
    fields: `<input name="siteName">`,
    disabled: true,
    fill: (form, r) => {
      form.siteName.value = r.siteName;
    },
    body: (form) => ({ siteName: form.siteName.value }),
  },
  "labels/1": {
    record: { label: "Fragile" },
    fields: `<input name="label">`,
    fill: (form, r) => {
      form.label.value = r.label;
    },
    // Nothing to send when nothing changed.
    body: (form, r) => (form.label.value === r.label ? undefined : { label: form.label.value }),
  },
  // The form can be seen, and saved, long before it is filled.
  "slow/1": {
    record: { name: "Slow but right" },
    fields: `<input name="name">`,
    delay: 2000,
    fill: (form, r) => {
      form.name.value = r.name;
    },
    body: (form) => ({ name: form.name.value }),
  },
};

const html = (name, { fields, fill, body, disabled = false, delay = 0 }) => `<!doctype html>
<title>${name}</title>
<form>${fields}<button${disabled ? " disabled" : ""}>Save</button></form>
<script>
  const [fill, body, form] = [${fill}, ${body}, document.querySelector("form")];
  let record;
  fetch("/api/${name}").then((answer) => answer.json()).then((data) => setTimeout(() => fill(form, (record = data)), ${delay}));
  form.addEventListener("input", () => (form.querySelector("button").disabled = false));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const sent = body(form, record);
    if (sent) await fetch("/api/${name}", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(sent) });
  });
</script>`;

export function start(port = 0) {
  const stored = new Map(Object.entries(pages).map(([name, { record }], i) => [name, { id: i + 1, ...structuredClone(record), updatedAt: "2026-01-01T00:00:00.000Z" }]));
  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://localhost");
    const [, api, name] = /^(\/api)?\/(\w+\/\d+)(?:\/edit)?$/.exec(pathname) ?? [];
    const page = pages[name];
    if (!page) return response.writeHead(404).end();
    if (!api) return response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html(name, page));
    if (request.method === "PUT") {
      let text = "";
      for await (const part of request) text += part;
      const [sent, old] = [JSON.parse(text), stored.get(name)];
      const saved = page.save ? page.save(sent, old) : sent;
      stored.set(name, searchParams.has("restore") ? sent : { id: old.id, ...saved, updatedAt: new Date().toISOString() });
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(stored.get(name)));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ url: `http://localhost:${server.address().port}`, stored, close: () => server.close() })));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { url } = await start(4173);
  console.log(`The sample app runs on ${url}`);
}
