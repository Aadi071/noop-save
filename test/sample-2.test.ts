import { test } from "vitest";
import { checkPages, names } from "./sample.js";

test.for([3, 4, 5].map((part) => names.filter((_, i) => i % 6 === part)))("sample app: %j", checkPages);
