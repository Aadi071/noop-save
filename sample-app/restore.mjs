// Puts one record back. noop-save gives its address, and a file with the original.
import { readFileSync } from "node:fs";

const { NOOP_SAVE_RECORD, NOOP_SAVE_ORIGINAL } = process.env;
const answer = await fetch(`${NOOP_SAVE_RECORD}?restore`, { method: "PUT", body: readFileSync(NOOP_SAVE_ORIGINAL, "utf8") });
process.exitCode = answer.ok ? 0 : 1;
