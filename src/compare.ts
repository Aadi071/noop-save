import { isEmpty, isNothing, isObject, kindOf, timeOf } from "./kinds.js";
import type { FieldChange, Kind } from "./types.js";

export interface Rules {
  /** Names such as `updatedAt`, which count everywhere, or paths such as `customer.score`. */
  ignore: readonly string[];
  allowKinds: readonly Kind[];
}

export interface Difference {
  changes: FieldChange[];
  /** Fields that changed as expected. */
  expected: string[];
}

/** The same text for the same data, whatever the order of the fields is. Missing and null are the same. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (!isObject(value)) return JSON.stringify(value) ?? "null";
  return `{${Object.keys(value).filter((key) => !isNothing(value[key])).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}

export function compare(before: unknown, after: unknown, rules: Rules): Difference {
  const found: Difference = { changes: [], expected: [] };
  walk({ path: "", name: "", before, after }, rules, found);
  found.changes = found.changes.filter(({ kind }) => !rules.allowKinds.includes(kind));
  return found;
}

interface Pair {
  path: string;
  /** The name of the closest field. */
  name: string;
  before: unknown;
  after: unknown;
}

function walk(pair: Pair, rules: Rules, found: Difference): void {
  const { path, name, before, after } = pair;
  if (canonical(before) === canonical(after)) return;
  if (isIgnored(path, name, rules.ignore)) return;
  if (isExpected(name, before, after)) {
    found.expected.push(path);
    return;
  }
  if (Array.isArray(before) && Array.isArray(after) && before.length && after.length) return walkList(path, name, before, after, rules, found);
  if (isObject(before) && isObject(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      walk({ path: path ? `${path}.${key}` : key, name: key, before: before[key], after: after[key] }, rules, found);
    }
    return;
  }
  found.changes.push({ field: path, kind: kindOf(before, after), before, after });
}

const ID_KEYS = ["id", "_id", "uuid", "documentId", "key"];

function walkList(path: string, name: string, before: unknown[], after: unknown[], rules: Rules, found: Difference): void {
  const add = (kind: Kind, was: unknown = before, is: unknown = after, field = path): void => void found.changes.push({ field, kind, before: was, after: is });
  const [was, is] = [before.map(canonical), after.map(canonical)];
  if ([...was].sort().join() === [...is].sort().join()) return add("order");

  const rows = before.every(isObject) && after.every(isObject);
  const key = rows ? ID_KEYS.find((one) => [before, after].every((list) => new Set(list.map((row) => row[one]).filter((id) => !isNothing(id))).size === list.length)) : undefined;
  if (rows && key) {
    const shared = before.filter((row) => after.some((other) => other[key] === row[key]));
    if (shared.length) {
      const rest = after.filter((row) => shared.some((other) => other[key] === row[key]));
      before.forEach((row, i) => {
        const other = after.find((one) => one[key] === row[key]);
        if (other) walk({ path: `${path}[${i}]`, name, before: row, after: other }, rules, found);
        else add("wiped", row, undefined, `${path}[${i}]`);
      });
      after.forEach((row, i) => !rest.includes(row) && add("filled", undefined, row, `${path}[${i}]`));
      if (rest.some((row, i) => row[key] !== shared[i]![key])) add("order", shared.map((row) => row[key]), rest.map((row) => row[key]));
      return;
    }
    if (!isIgnored(`${path}.${key}`, key, rules.ignore)) add("recreated", before.map((row) => row[key]), after.map((row) => row[key]));
    // The new rows have a new id and new times. What else is different is worth telling.
    return byPlace(path, name, before, after, { ...rules, ignore: [...rules.ignore, key, "createdAt", "created_at"] }, found);
  }
  if (rows) return byPlace(path, name, before, after, rules, found);

  // Short values, such as tags: one line for the whole list.
  const left = [...is];
  const gone = was.filter((one) => {
    const at = left.indexOf(one);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
  if (!left.length) return add("wiped");
  if (!gone.length) return add("filled");
  const kinds = new Set(was.length === is.length ? before.flatMap((one, i) => (was[i] === is[i] ? [] : [kindOf(one, after[i])])) : []);
  add(kinds.size === 1 ? [...kinds][0]! : "changed");
}

function byPlace(path: string, name: string, before: unknown[], after: unknown[], rules: Rules, found: Difference): void {
  for (let i = 0; i < Math.max(before.length, after.length); i++) walk({ path: `${path}[${i}]`, name, before: before[i], after: after[i] }, rules, found);
}

/** `updatedAt` counts at every depth. `customer.score` and `items.position` count for one place, whatever the row is. */
function isIgnored(path: string, name: string, ignore: readonly string[]): boolean {
  const plain = path.replace(/\[\d+\]/g, "");
  return ignore.some((one) => one === name || one === path || one === plain);
}

const SAVED_AT = /^\$?((last_?)?(updated?|modified|edited|changed|saved|touched)(_?(at|on|time|date|timestamp|datetime))?|date_?(updated|modified|changed)|m_?time)$/i;
const SAVED_BY = /^((last_?)?(updated|modified|edited|changed|saved)_?by(_?(id|name|user))?|user_updated)$/i;
const VERSION = /^(_{0,2}v|_?rev|_?etag|(row_?|lock_?|record_?)?version|revision(_?(number|id))?|version_?number)$/i;

/** What every save changes: the time, the user and the version. Only in the direction that a save changes it. */
function isExpected(name: string, before: unknown, after: unknown): boolean {
  if (SAVED_AT.test(name)) {
    const at = (value: unknown): number | undefined => (typeof value === "number" && value > 1e9 ? value : timeOf(value)?.at);
    const [was, is] = [at(before), at(after)];
    return is !== undefined && (isEmpty(before) || (was !== undefined && is >= was));
  }
  if (SAVED_BY.test(name)) return !isEmpty(after);
  if (VERSION.test(name)) {
    const number = (value: unknown): number => (typeof value === "number" || /^\d+$/.test(String(value)) ? Number(value) : NaN);
    return number(after) > (isNothing(before) ? -1 : number(before)) || (/etag|rev/i.test(name) && typeof before === "string" && typeof after === "string" && after !== "");
  }
  return false;
}
