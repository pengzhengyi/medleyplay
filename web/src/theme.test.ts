import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyTheme, savedTheme } from "./theme";

beforeEach(() => {
  // The window frame's colors, as index.html sets them before the first paint.
  document.head.insertAdjacentHTML(
    "beforeend",
    `<meta name="theme-color" content="#eef2f0" media="(prefers-color-scheme: light)">
     <meta name="theme-color" content="#0e1514" media="(prefers-color-scheme: dark)">`,
  );
});

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.remove();
});

/** The frame color for a light system, then for a dark one. */
function frameColors(): (string | null)[] {
  return [...document.querySelectorAll('meta[name="theme-color"]')].map((meta) =>
    meta.getAttribute("content"),
  );
}

describe("the theme", () => {
  it("follows the system until a browser chooses one", () => {
    expect(savedTheme()).toBe("system");
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it("forces the theme chosen, and remembers it", () => {
    applyTheme("dark");

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(savedTheme()).toBe("dark");
  });

  it("goes back to following the system", () => {
    applyTheme("light");

    applyTheme("system");

    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(savedTheme()).toBe("system");
  });

  it("colors the window frame with the theme chosen, whatever the system's", () => {
    applyTheme("dark");

    expect(frameColors()).toEqual(["#0e1514", "#0e1514"]);
  });

  it("colors the window frame as the system's theme again once it follows the system", () => {
    applyTheme("light");

    applyTheme("system");

    expect(frameColors()).toEqual(["#eef2f0", "#0e1514"]);
  });

  it("ignores a saved value it doesn't know", () => {
    localStorage.setItem("medleyplay.theme", "sepia");

    expect(savedTheme()).toBe("system");
  });
});
