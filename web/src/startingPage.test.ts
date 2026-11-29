import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { applyTheme } from "./theme";

/** `index.html`, parsed. */
function page(): Document {
  // Tests run from `web/`, where the page lives.
  const html = readFileSync(join(process.cwd(), "index.html"), "utf8");
  return new DOMParser().parseFromString(html, "text/html");
}

/** The inline script of `index.html`, which runs before the app's own script. */
function startingScript(): string {
  const inline = [...page().scripts].find((script) => script.src === "");
  if (inline === undefined) {
    throw new Error("index.html has no inline script.");
  }
  return inline.text;
}

/** Run the page's inline script as the browser does before the first paint. */
function startPage(): void {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the page's own script, under test
  const run = new Function(startingScript()) as () => void;
  run();
}

/** Put the page's `theme-color` metas in this document, and return their colors. */
function frameColors(): () => (string | null)[] {
  const metas = [...page().querySelectorAll('meta[name="theme-color"]')].map((meta) =>
    document.importNode(meta, true),
  );
  document.head.append(...metas);
  return () => metas.map((meta) => meta.getAttribute("content"));
}

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.remove();
});

describe("the page before its script runs", () => {
  it.each(["light", "dark"] as const)("shows the %s theme this browser chose", (theme) => {
    applyTheme(theme);
    delete document.documentElement.dataset.theme;

    startPage();

    expect(document.documentElement.dataset.theme).toBe(theme);
  });

  it("colors the window frame with the theme this browser chose", () => {
    applyTheme("dark");
    const colors = frameColors();

    startPage();

    expect(colors()).toEqual(["#0e1514", "#0e1514"]);
  });

  it("leaves the window frame to the system's scheme when the browser chose none", () => {
    const colors = frameColors();

    startPage();

    expect(colors()).toEqual(["#eef2f0", "#0e1514"]);
  });

  it("follows the system when this browser chose it, or nothing", () => {
    applyTheme("system");

    startPage();

    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("ignores a value it does not know", () => {
    localStorage.setItem("medleyplay.theme", "sepia");

    startPage();

    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
