# Contributing

Thank you for helping. Small pull requests are the easiest to review.

## Set up

```sh
npm ci
npx playwright install chromium
npm test
npm run typecheck
```

Tests and type checks build first, because some tests run the built command. All tests take a minute or two, because they use real browsers; `npx vitest run test/unit.test.ts` takes a second.

## The two rules

**Never say "ok" without knowing it.** When it is not certain that Save worked, the form is "could not check", with a reason that helps.

**A form that is right must stay quiet.** A check with false alarms gets turned off.

## Where things are

| File | Job |
|---|---|
| `src/run.ts` | All forms in all time zones, signing in, and putting records back |
| `src/check.ts` | One form in one time zone, step by step |
| `src/form.ts` | Waiting for the form, pressing Save, and deciding whether that worked |
| `src/watch.ts` | The requests of the page: which ones save something, and how they were answered |
| `src/guard.ts` | Which addresses may be touched |
| `src/compare.ts` | What is different between two records, and what every save changes |
| `src/kinds.ts` | The name of a change |
| `src/readers.ts` | Reading a record, and loading readers and scripts |
| `src/config.ts` | The config file |
| `src/playwright.ts` | `expectNoopSave` for Playwright tests |
| `src/report.ts`, `src/github.ts` | Text, comment and job summary |

## Tests

`test/sample.ts` checks every page of the sample app with the real command. `save`, `page`, `records` and `around` have small apps for one case each. `unit` has the details of comparing. A bug fix needs a test that fails without it, and a new kind of change needs a page in `sample-app/server.mjs`.

## Good first contributions

- A result that is wrong, or a mistake that was missed
- A [reader](docs/readers.md) for another database, such as PostgreSQL or MongoDB
- The name of a field that every save changes in your framework, for `src/compare.ts`
