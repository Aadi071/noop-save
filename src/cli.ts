#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { CONFIG_FILE, defaults, parseConfig, type Config } from "./config.js";
import { currentPullRequest, publish } from "./github.js";
import { exitCode, FORMATS, hide, markdown, text, type Format } from "./report.js";
import { check } from "./run.js";
import { SetupError, type Form } from "./types.js";

const HELP = `Usage:
  noop-save [options]             check all forms in ${CONFIG_FILE}
  noop-save <page...> [options]   check these pages

Opens an edit form, presses Save without typing anything, and compares the
record before and after. Save is pressed for real, so use test data only.

  npx noop-save http://localhost:3000/invoices/12/edit --record /api/invoices/12

Options:
  -r, --record <address>   where the record can be read as JSON
  -s, --save <name>        name of the button. Default: Save
      --session <file>     a session that Playwright saved with storageState
  -c, --config <file>      default: ${CONFIG_FILE}
      --base-url <url>     use this instead of "baseUrl" in the config file
      --allow-host <host>  also run on this host. Without it, only this computer
                           is allowed. Can be given several times
  -f, --format <name>      text (default), json, or github (summary and comment)
      --hide-values        only show the kind of change, not the values
      --headed             show the browser
  -h, --help               show this help
  -v, --version            show the version

Exit codes:
  0  no form changed anything
  1  at least one form changed a value
  2  a form could not be checked`;

function readConfig(file: string | undefined): { config: Config; dir: string } {
  const full = path.resolve(file ?? CONFIG_FILE);
  let given: string;
  try {
    given = readFileSync(full, "utf8");
  } catch (error) {
    if (file === undefined && (error as NodeJS.ErrnoException).code === "ENOENT") return { config: defaults(), dir: process.cwd() };
    throw new SetupError(`Could not read ${file ?? CONFIG_FILE}: ${(error as Error).message}`);
  }
  return { config: parseConfig(given, path.basename(full)), dir: path.dirname(full) };
}

/** Git Bash on Windows turns `/api/invoices/12` into `C:/Program Files/Git/api/invoices/12`. Turn it back. */
const webPath = (given: string): string => (process.env.MSYSTEM ? given.replace(/^[a-z]:\/(?:.*?\/)?(?:git|msys64|msys2)\//i, "/") : given);

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      record: { type: "string", short: "r" },
      save: { type: "string", short: "s" },
      session: { type: "string" },
      config: { type: "string", short: "c" },
      "base-url": { type: "string" },
      "allow-host": { type: "string", multiple: true, default: [] },
      format: { type: "string", short: "f", default: "text" },
      "hide-values": { type: "boolean", default: false },
      headed: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    console.log((JSON.parse(manifest) as { version: string }).version);
    return 0;
  }
  const format = values.format as Format;
  if (!FORMATS.includes(format)) throw new SetupError(`Unknown format: ${format}`);
  const { config, dir } = readConfig(values.config);
  if (values["base-url"] !== undefined) config.baseUrl = values["base-url"];
  if (values.session !== undefined) config.session = path.resolve(values.session);
  if (positionals.length) {
    const extra: Partial<Form> = { ...(values.record !== undefined && { record: webPath(values.record) }), ...(values.save !== undefined && { save: values.save }) };
    if (values.record !== undefined && positionals.length > 1) throw new SetupError("--record belongs to one page. List several forms in the config file");
    config.forms = positionals.map(webPath).map((page) => ({ ...config.forms.find((form) => form.page === page), page, ...extra }));
  } else if (values.record !== undefined || values.save !== undefined) throw new SetupError("--record and --save need the address of a page");

  const pull = format === "github" ? currentPullRequest() : undefined;
  const style = { hideValues: values["hide-values"] };
  try {
    const report = await check({ config, dir, allowHosts: values["allow-host"], headed: values.headed, onStart: (message) => console.error(`${message}\n`) });
    if (format === "json") console.log(JSON.stringify(style.hideValues ? hide(report) : report, null, 2));
    else console.log(text(report, style));
    const code = exitCode(report);
    if (format === "github") await publish(markdown(report, style), code !== 0, pull);
    return code;
  } catch (error) {
    // An older comment would now be wrong, so it must say that this check failed.
    if (format === "github" && error instanceof SetupError) {
      await publish("### noop-save\n\nThe check could not finish, so nothing is known about the forms. The log of this job has the reason.", false, pull);
    }
    throw error;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const expected = error instanceof SetupError || String((error as { code?: string }).code).startsWith("ERR_PARSE_ARGS");
    console.error(`noop-save: ${expected ? (error as Error).message : ((error as Error).stack ?? String(error))}`);
    process.exitCode = 2;
  },
);
