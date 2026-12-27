import { expect, test } from "vitest";
import { checkPages, inConfig, names } from "./sample.js";

test("every page of the sample app is checked", () => {
  expect(inConfig).toEqual(names);
});

// The other half is in sample-2.test.ts, so that both can run at the same time.
test.for([0, 1, 2].map((part) => names.filter((_, i) => i % 6 === part)))("sample app: %j", checkPages);
