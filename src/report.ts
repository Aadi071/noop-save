import { timeOf } from "./kinds.js";
import { KINDS, type Change, type FormResult, type Report } from "./types.js";

export const FORMATS = ["text", "json", "github"] as const;
export type Format = (typeof FORMATS)[number];

export interface Style {
  /** Leave out what the record contains. */
  hideValues?: boolean;
}

const MOST = 60;

const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** Make characters visible that cannot be seen, or that change how the text around them is shown. */
const visible = (text: string): string => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (char) => (char === "\t" ? " " : `\\u{${char.codePointAt(0)!.toString(16)}}`));

/** The report without texts that the app showed. */
function hideTexts(report: Report): Report {
  return {
    ...report,
    forms: report.forms.map((form) => ({
      ...form,
      reason: form.reason.replace(/((?:answered \d+|opened a dialog)): "(?:[^"\\]|\\.)*"/, "$1"),
    })),
  };
}

/** The report without anything that the app contains, so without the values of a record too. */
export function hide(report: Report): Report {
  return { ...report, forms: hideTexts(report).forms.map((form) => ({ ...form, changes: form.changes.map(({ before: _, after: __, ...change }) => change) })) };
}

const changed = ({ forms }: Report): FormResult[] => forms.filter(({ status }) => status === "changed");
const unchecked = ({ forms }: Report): FormResult[] => forms.filter(({ status }) => status === "unchecked");

/** A finding counts more than a form that could not be checked, because it is certain. */
export const exitCode = (report: Report): 0 | 1 | 2 => (changed(report).length ? 1 : unchecked(report).length ? 2 : 0);

/** Both values, cut around the first place where they differ. */
function valuesOf({ before, after }: Change): [string, string] {
  const [a, b] = [before, after].map((value) => (value === undefined ? "missing" : visible(JSON.stringify(value)))) as [string, string];
  if (Math.max(a.length, b.length) <= MOST) return [a, b];
  let same = 0;
  while (same < Math.min(a.length, b.length) && a[same] === b[same]) same++;
  const from = same > 20 ? same - 10 : 0;
  const cut = (text: string): string => `${from && text.length > from ? "…" : ""}${text.length > from ? text.slice(from, from + MOST) : text}${text.length > from + MOST ? "…" : ""}`;
  return [cut(a), cut(b)];
}

/** What happened, in words. */
function describe(change: Change, { comparable, timezones }: FormResult): string {
  const { kind, after, when } = change;
  let label: string = KINDS[kind];
  if (kind === "blank" && after === "") label = "empty value became blank text";
  if (kind === "time" && typeof after === "string" && timeOf(after) && after.length === 10) label = "time of day lost";
  // Without the same start, a second time zone could not show the same mistake again.
  const zone = change.timezones.length < timezones.length ? `, ${comparable ? "only " : ""}in ${change.timezones.join(" and ")}` : "";
  return `${label}${zone}${when === "open" ? ", by only opening the page" : ""}`;
}

export function headline(report: Report): string {
  const [bad, open, all] = [changed(report).length, unchecked(report).length, report.forms.length];
  const good = all - bad - open;
  return [
    bad && `${count(bad, "form")} ${bad === 1 ? "changes" : "change"} data without being touched`,
    open && `${count(open, "form")} could not be checked`,
    (good || !all) && `${count(good, "form")} ok`,
  ].filter(Boolean).join(", ");
}

const verdict = ({ status, reason, changes }: FormResult): string =>
  status === "same" ? `ok: ${reason}` : status === "unchecked" ? `could not check: ${reason}` : `${count(new Set(changes.map(({ field }) => field)).size, "field")} changed`;

export function text(given: Report, { hideValues = false }: Style = {}): string {
  const report = hideValues ? hideTexts(given) : given;
  const lines: string[] = [];
  const wide = Math.max(0, ...report.forms.map(({ page }) => page.length));
  for (const form of report.forms) {
    lines.push(`${visible(form.page).padEnd(wide)}   ${visible(verdict(form))}`);
    const rows = form.changes.map((change) => ({ field: visible(change.field || "(the whole record)"), values: valuesOf(change), what: describe(change, form) }));
    const widest = (pick: (row: (typeof rows)[number]) => string): number => Math.max(...rows.map((row) => pick(row).length));
    for (const { field, values, what } of rows) {
      const shown = hideValues ? "" : `${values[0].padEnd(widest((row) => row.values[0]))}  →  ${values[1].padEnd(widest((row) => row.values[1]))}   `;
      lines.push(`  ${field.padEnd(widest((row) => row.field))}   ${shown}${what}`);
    }
    if (form.status === "changed" && form.reason) lines.push(`  Save also failed: ${visible(form.reason)}`);
    if (rows.length) lines.push("");
  }
  if (lines.at(-1) !== "") lines.push("");
  for (const note of report.notes) lines.push(`Note: ${visible(note)}`);
  if (report.notes.length) lines.push("");
  return [...lines, `${headline(report)}.`].join("\n");
}

/** Text from the app goes into code marks, so it cannot add links, mentions or markup to a comment. */
function code(value: string): string {
  const flat = visible(value) || " ";
  const longest = Math.max(0, ...[...flat.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  // Markdown takes one space away at each end, but only when both ends have one.
  const space = longest || /^ .* $/.test(flat) ? " " : "";
  return `${fence}${space}${flat}${space}${fence}`;
}

/** A comment for the pull request. `limit` keeps it below the size that GitHub accepts. */
export function markdown(given: Report, { hideValues = false }: Style = {}, limit = 60_000): string {
  const report = hideValues ? hideTexts(given) : given;
  const top = ["### noop-save", "", `${headline(report)}.`, ""];
  const lines = [...top];
  for (const form of changed(report)) {
    lines.push(`**${code(form.page)}**: ${verdict(form)}`, "");
    for (const change of form.changes) {
      const [before, after] = valuesOf(change);
      lines.push(`- ${code(change.field || "(the whole record)")}: ${describe(change, form)}${hideValues ? "" : `. ${code(before)} → ${code(after)}`}`);
    }
    if (form.reason) lines.push(`- Save also failed: ${code(form.reason)}`);
    lines.push("");
  }
  for (const form of unchecked(report)) lines.push(`**${code(form.page)}** could not be checked: ${code(form.reason)}`, "");
  if (report.notes.length) lines.push(...report.notes.map((note) => `- Note: ${code(note)}`), "");
  lines.push("<sub>Every form was opened and saved without typing anything, and its record was read before and after.</sub>");
  const full = lines.join("\n");
  return full.length <= limit ? full : [...top, "The full list is too long for a comment. It is in the log of this job."].join("\n");
}
