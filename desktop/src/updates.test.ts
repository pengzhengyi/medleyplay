import { describe, expect, it } from "vitest";

import { newerRelease, RELEASES } from "./updates.js";

/** One release as GitHub's API lists it, published unless the test says otherwise. */
function release(tag: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    html_url: `https://github.com/pengzhengyi/medleyplay/releases/tag/${tag}`,
    ...overrides,
  };
}

describe("a newer release of the app", () => {
  it("is the newest desktop release above the app's version", () => {
    const releases = [release("desktop-v1.1.0"), release("desktop-v1.2.0"), release("desktop-v1.0.0")];

    expect(newerRelease(releases, "1.0.0")).toEqual({
      version: "1.2.0",
      url: "https://github.com/pengzhengyi/medleyplay/releases/tag/desktop-v1.2.0",
    });
  });

  it("is none when the app is the newest", () => {
    expect(newerRelease([release("desktop-v1.2.0")], "1.2.0")).toBeUndefined();
    expect(newerRelease([release("desktop-v1.2.0")], "1.10.0")).toBeUndefined();
  });

  it("compares each part of the version as a number", () => {
    expect(newerRelease([release("desktop-v1.10.0")], "1.9.0")?.version).toBe("1.10.0");
  });

  it.each([
    ["a release of the server", release("v2.0.0")],
    ["a draft", release("desktop-v2.0.0", { draft: true })],
    ["a prerelease", release("desktop-v2.0.0", { prerelease: true })],
    ["a version with a suffix", release("desktop-v2.0.0-beta.1")],
    ["a page outside the repository", release("desktop-v2.0.0", { html_url: "https://example.com/" })],
  ])("passes over %s", (_, passedOver) => {
    expect(newerRelease([passedOver, release("desktop-v1.1.0")], "1.0.0")?.version).toBe("1.1.0");
  });

  it("is none for an answer that isn't a list of releases", () => {
    expect(newerRelease({ message: "API rate limit exceeded" }, "1.0.0")).toBeUndefined();
  });

  it("is asked of the repository's releases", () => {
    expect(RELEASES).toBe("https://api.github.com/repos/pengzhengyi/medleyplay/releases?per_page=100");
  });
});
