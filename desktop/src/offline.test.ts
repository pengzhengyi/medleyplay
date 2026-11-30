import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

const PAGE = readFileSync(join(import.meta.dirname, "..", "static", "offline.html"), "utf8");

function inline(tag: "script" | "style"): string {
  const found = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(PAGE)?.[1];
  if (found === undefined) throw new Error(`The offline page has no <${tag}>.`);
  return found;
}

function policy(): string {
  const found = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(PAGE)?.[1];
  if (found === undefined) throw new Error("The offline page has no Content Security Policy.");
  return found;
}

function hashOf(code: string): string {
  return `'sha256-${createHash("sha256").update(code).digest("base64")}'`;
}

interface Shown {
  title: string;
  detail: string;
  restart: boolean;
}

/** What the page shows when opened with `query`, its script run against a stand-in page. */
function shown(query: string): Shown {
  const elements = {
    title: { textContent: "" },
    detail: { textContent: "" },
    restart: { hidden: true },
  };
  runInNewContext(inline("script"), {
    location: { search: query },
    URLSearchParams,
    document: { getElementById: (id: keyof typeof elements) => elements[id] },
  });
  return {
    title: elements.title.textContent,
    detail: elements.detail.textContent,
    restart: !elements.restart.hidden,
  };
}

describe("the offline page", () => {
  it("runs only its own script and style, and loads nothing", () => {
    const directives = policy().split(";").map((part) => part.trim());

    expect(directives).toEqual([
      "default-src 'none'",
      `style-src ${hashOf(inline("style"))}`,
      `script-src ${hashOf(inline("script"))}`,
    ]);
  });

  it("names the port another program holds, and offers Restart Server", () => {
    expect(shown("?why=port-busy&port=8123")).toMatchObject({
      title: "Port 8123 is used by another program",
      restart: true,
    });
  });

  it("offers no restart while the server starts", () => {
    expect(shown("?why=starting")).toMatchObject({ title: "medleyplay is starting…", restart: false });
  });

  it("offers no restart while the server stops", () => {
    expect(shown("?why=stopping")).toMatchObject({ title: "medleyplay is stopping…", restart: false });
  });

  it("says another program holds the data folder", () => {
    expect(shown("?why=folder-held")).toMatchObject({
      title: "Another program is using the data folder",
      restart: true,
    });
  });

  it.each(["crashed", "failed", "stopped"])("offers Restart Server once the server is %s", (why) => {
    expect(shown(`?why=${why}`).restart).toBe(true);
  });

  it("reads as stopped for a reason it doesn't know", () => {
    expect(shown("?why=%3Cb%3E")).toEqual({ title: "medleyplay is stopped", detail: "", restart: true });
  });
});
