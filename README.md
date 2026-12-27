# noop-save

Open your edit forms, press Save without typing anything, and check that nothing changed.

Edit forms can damage data without anyone noticing. Somebody opens an invoice, looks at it, and presses Save. The due date moves by a day, an empty note becomes `""`, and the phone number that the form never showed is gone. No test fails, because every test types something first.

```
$ npx noop-save

/invoices/12/edit   2 fields changed
  due    "2026-01-05T20:00:00Z"  →  "2026-01-06"   day moved, only in Asia/Kolkata
  due    "2026-01-05T20:00:00Z"  →  "2026-01-05"   time of day lost, only in America/New_York
  note   null                    →  ""             empty value became blank text

/customers/7/edit   1 field changed
  phone   "+91 98450 12345"  →  missing   value wiped

/users/7/edit       ok: saved, and nothing changed
/settings/1/edit    ok: Save is disabled until something changes

2 forms change data without being touched, 2 forms ok.
```

> **It presses Save for real.** Use an app on your own computer with test data. Other addresses are refused, unless you name the host.

## Use it

You need Node 22.12 or newer, and [Playwright](https://playwright.dev) 1.51 or newer in your project:

```sh
npm install -D @playwright/test
npx playwright install chromium
```

Start your app, and give it one edit page and the address where the same record can be read as JSON:

```sh
npx noop-save http://localhost:3000/invoices/12/edit --record /api/invoices/12 --save "Save changes"
```

For more forms, write `noop-save.config.json`, and run `npx noop-save`:

```json
{
  "baseUrl": "http://localhost:3000",
  "session": "playwright/.auth/admin.json",
  "restore": "npm run db:seed",
  "forms": [
    { "page": "/invoices/12/edit", "record": "/api/invoices/12", "save": "Save changes" },
    { "page": "/users/7/edit", "record": "/api/users/7" }
  ]
}
```

| Option | Meaning |
|---|---|
| `-r, --record` | Where the record can be read as JSON |
| `-s, --save` | Name of the button. Default: `Save` |
| `--session` | A session that Playwright saved with `storageState` |
| `-c, --config` | Another config file |
| `--base-url` | Use this instead of `baseUrl` in the config file |
| `--allow-host` | Also run on this host, such as a test server or a container |
| `-f, --format` | `text`, `json`, or `github` (job summary and pull request comment) |
| `--hide-values` | Only show the kind of change, not the values of the record |
| `--headed` | Show the browser |

The exit code is 0 when no form changed anything, 1 when at least one did, and 2 when a form could not be checked. JSON output follows [`schema/report.schema.json`](schema/report.schema.json).

### In a Playwright test

After `npm install -D noop-save`:

```ts
import { expectNoopSave } from "noop-save/playwright";

test.use({ timezoneId: "Asia/Kolkata" });

test("saving an untouched invoice changes nothing", async ({ page }) => {
  await page.goto("/invoices/12/edit");
  await expectNoopSave(page, { record: "/api/invoices/12", save: "Save changes" });
});
```

### In GitHub Actions

```yaml
name: Untouched forms
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  noop-save:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npm run start:test & npx wait-on http://localhost:3000
      - run: npx noop-save --format github
        env:
          GITHUB_TOKEN: ${{ github.token }}
```

One comment is kept up to date, and none is made when nothing is wrong. The comment shows values of your test data; `--hide-values` leaves them out. Pull requests from forks may not write comments, so for those the result is in the job summary only. Use the `pull_request` trigger; `pull_request_target` is refused.

## What it does

For each form, once in India and once in New York, because most mistakes with dates only show on one side of UTC:

1. Read the record, twice. What differs without doing anything is left out.
2. Open the page, and wait until the form shows values of the record and nothing moves anymore.
3. Read the record again, to tell apart what only opening the page changes.
4. Press Save, and wait for the answers.
5. Read the record once more, and compare.
6. Put the record back, when you gave a way to do it.

It is a pass when nothing changed, when Save is disabled, or when Save sends nothing.

It is **not** a pass when the server answers with an error, when the form refuses its own values, when a dialog opens, or when the form never fills. Then the report says "could not check", and why.

## Kinds of change

| Kind | Example |
|---|---|
| `wiped` | `"+91 98…"` → missing, `null` or `""` |
| `filled` | `null` → `"Afghanistan"`, the first option of a list |
| `blank` | `null` → `""` |
| `day` | `2026-01-05T20:00Z` → `2026-01-06` |
| `time` | `08:30:45` → `08:30:00` |
| `type` | `12` → `"12"` |
| `rounded` | `0.2846` → `0.28` |
| `text` | The same words with other markup or spaces |
| `newline` | `\n` → `\r\n`, as every normal HTML form sends it |
| `format` | `…T09:00:00Z` → `…T09:00:00.000Z` |
| `order` | The same items in another order |
| `recreated` | Rows were deleted and made again, so their ids are new |
| `changed` | Anything else |

A missing field and `null` count as the same. What every save changes is left out: `updatedAt`, `updated_by`, `version`, `__v`, `etag` and the like, but only in the right direction. An `updatedAt` that becomes empty is a finding.

## Config

| Setting | Meaning |
|---|---|
| `baseUrl` | Such as `http://localhost:3000` |
| `forms` | See below |
| `session` | A file that Playwright saved with `storageState`. The file is never changed, so when your app gives out a new token each time, use `signIn` instead |
| `signIn` | A module that signs in: `export default async (page) => { … }` |
| `headers` | Sent when reading records, such as `{ "Authorization": "Bearer ${TOKEN}" }`. `${TOKEN}` comes from the environment. Not needed when the page itself sends a token |
| `restore` | A command that puts the data back after each check |
| `ignore` | Fields that may change. `"score"` counts everywhere, `"owner.score"` in one place |
| `allowKinds` | Kinds of change that are fine, such as `["blank", "format"]` |
| `ignoreRequests` | Paths of requests that are not a save, such as `["/monitoring"]` |
| `readers` | [Readers of your own](docs/readers.md), for records that are not at an address |
| `timezones` | Default: `["Asia/Kolkata", "America/New_York"]` |
| `browser` | `chromium` (default), `firefox`, `webkit`, `chrome` or `msedge` |
| `timeout` | How long to wait for a page or an answer, in milliseconds. Default: 15000 |

Each form has:

| Setting | Meaning |
|---|---|
| `page` | The edit page of one record |
| `record` | Where that record can be read. Without it, the request is compared with what the page loaded, which is less certain |
| `save` | Name of the button, a selector such as `"css=#save"`, or `false` for a form that saves by itself. Do not select by position: the third button can be Delete |
| `confirm` | Name of the button to press after Save |
| `ready` | A selector to wait for, when the form shows no value of the record |
| `ignore` | More fields that may change, for this form |

### Putting the data back

Without `restore`, the record stays as Save left it. A value that is already damaged looks unchanged in the next run, so reset your test data first.

The command gets two environment variables: `NOOP_SAVE_RECORD` with the address of the record, and `NOOP_SAVE_ORIGINAL` with a file that holds the original JSON. It can use them, as [`sample-app/restore.mjs`](sample-app/restore.mjs) does, or reset the whole database. Afterwards the record is read again, to be sure that it worked.

## Safety

- Only `localhost`, `127.x.x.x`, `0.0.0.0` and `[::1]` are allowed. An address in your local network is not, because others may use that server. `--allow-host` is an option of the command and not a setting, so nobody runs it on a server by accident.
- A page on your computer can still talk to a server that others use. Requests that would change something there are stopped, and the report says so. WebSockets to other hosts are cut off.
- **What it cannot see:** your local app may itself be connected to a real database, or pass requests on to a real server. Check that before you start.

## Limits

- You list the pages. It does not find them by itself.
- One page with one Save button. No forms with several steps, no uploads, no forms that create something.
- It sees what the record address shows. A field that the API hides can be damaged without a finding. A [reader](docs/readers.md) for your database sees everything.
- It checks the records you list, and only what is in them. A record with an empty note finds the mistake with empty notes. A record where every field is filled does not.
- Changes in other records are not seen.
- A disabled Save is a pass, because nothing can be saved. The same form can still damage a field when somebody edits another one, and that is not found.

## Try it on a broken app

[`sample-app`](sample-app/server.mjs) has fourteen mistakes that real forms have, and four forms that are right:

```sh
git clone https://github.com/Aadi071/noop-save && cd noop-save
npm ci && npm run build && npx playwright install chromium
npm run sample                                              # in one terminal
node dist/cli.js -c sample-app/noop-save.config.json        # in another
```

## Contributing

Bug reports, ideas and readers are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)
