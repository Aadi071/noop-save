import path from "node:path";
import { pathToFileURL } from "node:url";
import type { APIRequestContext } from "@playwright/test";
import { Unchecked } from "./form.js";
import { SetupError, type RecordReader } from "./types.js";

/** The server wants to know who is asking. */
export class SignInNeeded extends Unchecked {}

/** Read a record from its address, with the cookies of the page. */
export async function readHttp(request: APIRequestContext, url: URL, headers: Record<string, string>): Promise<unknown> {
  const where = `the record ${url.pathname}${url.search}`;
  // An answer from a cache would hide what Save did.
  const response = await request.get(url.href, { headers: { accept: "application/json", "cache-control": "no-cache", ...headers }, maxRedirects: 0 }).catch((error: Error) => {
    throw new Unchecked(`${where} could not be read: ${error.message.split("\n")[0]!.replace(/^apiRequestContext\.get: /, "")}`);
  });
  const status = response.status();
  if (status === 401 || status === 403) throw new SignInNeeded(`${where} answered ${status}. Give a "session", a "signIn" script or "headers"`);
  if (status >= 300 && status < 400) throw new Unchecked(`${where} moved to ${response.headers().location ?? "another address"}`);
  if (status >= 400) throw new Unchecked(`${where} answered ${status}`);
  try {
    return await response.json() as unknown;
  } catch {
    throw new Unchecked(`${where} is not JSON`);
  }
}

export async function importDefault(file: string, dir: string, what: string): Promise<unknown> {
  try {
    return ((await import(pathToFileURL(path.resolve(dir, file)).href)) as { default?: unknown }).default;
  } catch (error) {
    throw new SetupError(`Could not load the ${what} ${file}: ${(error as Error).message}`);
  }
}

export async function loadReaders(files: readonly string[], dir: string): Promise<RecordReader[]> {
  const all = await Promise.all(files.map(async (file) => {
    const readers = [await importDefault(file, dir, "reader")].flat() as Partial<RecordReader>[];
    if (!readers.every((one) => typeof one?.name === "string" && /^[a-z][\w-]*$/i.test(one.name) && typeof one.read === "function")) {
      throw new SetupError(`${file} is not a reader. Its default export needs a "name" and "read"`);
    }
    return readers as RecordReader[];
  }));
  return all.flat();
}
