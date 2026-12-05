/** @file Verify each required scenario ran and passed in a Playwright JSON report. */

import { readFileSync } from "node:fs";
import { basename } from "node:path";

import type { JSONReport, JSONReportSuite } from "@playwright/test/reporter";

const [path, files, ...expected] = process.argv.slice(2);
if (path === undefined || files === undefined || expected.length === 0) {
  throw new Error("Provide a Playwright report, its spec filenames, and the required cases.");
}
const specs = files.split(",");
const report = JSON.parse(readFileSync(path, "utf8")) as JSONReport;
const passed = new Set(report.suites.flatMap((suite) => passedCases(suite, specs)));
const missing = expected.filter((key) => !passed.has(key));
if (missing.length > 0) throw new Error(`Browser cases did not pass: ${missing.join(", ")}`);
console.log(`Required browser cases passed: ${expected.join(", ")}`);

function passedCases(suite: JSONReportSuite, specs: readonly string[]): string[] {
  const here = suite.specs
    .filter((spec) => specs.includes(basename(spec.file)))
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
  return [...here, ...(suite.suites ?? []).flatMap((child) => passedCases(child, specs))];
}
