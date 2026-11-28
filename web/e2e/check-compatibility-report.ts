/** @file Fail CI if an expected browser scenario did not complete successfully. */

import { readFileSync } from "node:fs";
import { basename } from "node:path";

import type { JSONReport, JSONReportSuite } from "@playwright/test/reporter";

const expected = process.argv.slice(2);
if (expected.length === 0) throw new Error("No required compatibility cases were supplied");

const report = JSON.parse(readFileSync(".cache/compatibility-results.json", "utf8")) as JSONReport;
const passed = new Set(report.suites.flatMap(passedCases));
const missing = expected.filter((key) => !passed.has(key));
if (missing.length > 0) throw new Error(`Compatibility cases did not pass: ${missing.join(", ")}`);
console.log(`Required compatibility cases passed: ${expected.join(", ")}`);

function passedCases(suite: JSONReportSuite): string[] {
  const here = suite.specs
    .filter((spec) => basename(spec.file) === "compatibility.spec.ts")
    .flatMap((spec) =>
      spec.tests
        .filter(
          (test) =>
            test.expectedStatus === "passed" &&
            test.status === "expected" &&
            test.results.some((result) => result.status === "passed"),
        )
        .flatMap((test) => spec.tags.map((tag) => `${test.projectName}:${tag}`)),
    );
  return [...here, ...(suite.suites ?? []).flatMap(passedCases)];
}
