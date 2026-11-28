/** @file Scan the rendered state using axe's WCAG A and AA rules through 2.2. */

import type { Page, TestInfo } from "@playwright/test";
import axe, { type AxeResults } from "axe-core";

declare global {
  interface Window {
    axe: typeof axe;
  }
}

const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

/** Require applicable rules to run and reject automated violations. */
export function requireAccessible(
  result: Pick<AxeResults, "passes" | "violations" | "incomplete">,
): void {
  const failed = result.incomplete.flatMap(({ id, error }) =>
    error === undefined ? [] : [`${id}: ${error.message}`],
  );
  if (failed.length > 0) {
    throw new Error(`Accessibility rules failed to run: ${failed.join("; ")}`);
  }
  if (result.passes.length + result.violations.length === 0) {
    throw new Error("No applicable accessibility rules ran.");
  }
  if (result.violations.length > 0) {
    throw new Error(
      result.violations
        .map(
          ({ id, nodes }) =>
            `${id}: ${nodes.map((node) => `${node.target.join(" ")} (${node.html})`).join("; ")}`,
        )
        .join("\n"),
    );
  }
}

/** Scan the current document after the test has confirmed the intended state is open. */
export async function scan(page: Page, state: string, info: TestInfo): Promise<void> {
  await page.addScriptTag({ content: axe.source });
  const result = await page.evaluate(async (values) => {
    await document.fonts.ready;
    return window.axe.run({ runOnly: { type: "tag", values } });
  }, tags);
  await info.attach(state, {
    contentType: "application/json",
    body: JSON.stringify({
      passed: result.passes.map(({ id }) => id),
      violations: result.violations,
      incomplete: result.incomplete,
    }),
  });
  requireAccessible(result);
}
