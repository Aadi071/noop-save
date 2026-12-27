import type { Kind } from "./types.js";

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** Missing and null mean the same in most APIs, so they are never told apart. */
export const isNothing = (value: unknown): value is null | undefined => value === null || value === undefined;
export const isEmpty = (value: unknown): boolean => isNothing(value) || value === "" || (typeof value === "object" && Object.values(value).every(isNothing));

const TIME = /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)\s?(Z|[+-]\d\d(?::?\d\d)?)?)?$/;

/** A date or time as text. Without a zone it is read as UTC, so the result is the same on every computer. */
export function timeOf(value: unknown): { day: string; at: number } | undefined {
  const [, day, clock = "00:00", zone = "Z"] = (typeof value === "string" && TIME.exec(value)) || [];
  if (!day) return undefined;
  const offset = zone === "Z" ? zone : `${zone.slice(0, 3)}:${zone.slice(3).replace(":", "") || "00"}`;
  const at = Date.parse(`${day}T${clock}${offset}`);
  return Number.isNaN(at) ? undefined : { day, at };
}

/** "007" and very long numbers are not numbers: writing them as one loses something. */
function numberOf(value: unknown): number | undefined {
  if (typeof value === "string" && !(/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value) && value.replace(/\D/g, "").length <= 15)) return undefined;
  return typeof value === "string" || typeof value === "number" ? Number(value) : undefined;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** What a reader sees of a text: without tags, entities and extra spaces. */
function words(text: string): string {
  return text
    .replace(/<\/?(address|article|blockquote|br|dd|div|dl|dt|figure|h[1-6]|hr|li|ol|p|pre|section|table|t[dhr]|ul)\b[^<>]*>/gi, " ")
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? all;
      const code = dec ? Number(dec) : parseInt(hex!, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .normalize("NFC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Name what happened to a value. Both are known to be different. */
export function kindOf(before: unknown, after: unknown): Kind {
  if (isEmpty(before) && isEmpty(after)) return "blank";
  if (isEmpty(after)) return "wiped";
  if (isEmpty(before)) return "filled";
  if (typeof before === "object" || typeof after === "object") return "changed";

  if (typeof before !== typeof after) {
    const [a, b] = [numberOf(before) ?? (typeof before === "boolean" ? Number(before) : undefined), numberOf(after) ?? (typeof after === "boolean" ? Number(after) : undefined)];
    const [text, other] = typeof before === "string" ? [before, after] : [after, before];
    const moment = typeof other === "number" && timeOf(text)?.at === other;
    return String(before) === String(after) || (a !== undefined && a === b) || moment ? "type" : "changed";
  }
  const [was, is] = [timeOf(before), timeOf(after)];
  if (was && is) return was.at === is.at ? "format" : was.day === is.day ? "time" : "day";
  const [a, b] = [numberOf(before), numberOf(after)];
  if (a !== undefined && b !== undefined) return a === b ? "format" : isRounded(a, String(after)) ? "rounded" : "changed";
  if (typeof before === "string" && typeof after === "string") {
    const lines = (text: string): string => text.replace(/\r\n?/g, "\n");
    if (lines(before) === lines(after)) return "newline";
    const seen = words(before);
    if (seen === words(after) && (seen || !before.trim())) return "text";
  }
  return "changed";
}

function isRounded(before: number, after: string): boolean {
  const places = after.split(".")[1]?.length ?? 0;
  const step = 10 ** -places;
  return !Number.isInteger(before) && String(before).length > after.length && Math.abs(before - Number(after)) < step;
}
