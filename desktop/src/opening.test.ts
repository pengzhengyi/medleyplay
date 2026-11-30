import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { isServerLog, isPlainFolder } from "./opening.js";

function folder(): string {
  return mkdtempSync(join(tmpdir(), "medleyplay-opening-"));
}

describe("a log the menu opens", () => {
  it("is the server's log file", () => {
    const log = join(folder(), "server.log");
    writeFileSync(log, "INFO: started\n");

    expect(isServerLog(log)).toBe(true);
  });

  it.each([
    ["a file of another name", (at: string) => writeFileSync(join(at, "server.command"), ""), "server.command"],
    ["a folder", (at: string) => mkdirSync(join(at, "server.log")), "server.log"],
    ["a link", (at: string) => symlinkSync("/bin/sh", join(at, "server.log")), "server.log"],
    ["missing", () => undefined, "server.log"],
  ])("is not %s", (_, make, name) => {
    const at = folder();
    make(at);

    expect(isServerLog(join(at, name))).toBe(false);
  });
});

describe("a data folder the menu opens", () => {
  it.each([
    ["a folder", (at: string) => mkdirSync(join(at, "medleyplay")), "medleyplay"],
    [
      "a link to a folder",
      (at: string) => {
        mkdirSync(join(at, "elsewhere"));
        symlinkSync(join(at, "elsewhere"), join(at, "medleyplay"));
      },
      "medleyplay",
    ],
  ])("is %s", (_, make, name) => {
    const at = folder();
    make(at);

    expect(isPlainFolder(join(at, name))).toBe(true);
  });

  it.each([
    ["a package, which opening would launch", (at: string) => mkdirSync(join(at, "Tool.app")), "Tool.app"],
    [
      "a link to a package",
      (at: string) => {
        mkdirSync(join(at, "Tool.app"));
        symlinkSync(join(at, "Tool.app"), join(at, "medleyplay"));
      },
      "medleyplay",
    ],
    ["a file", (at: string) => writeFileSync(join(at, "medleyplay"), ""), "medleyplay"],
    ["missing", () => undefined, "medleyplay"],
  ])("is not %s", (_, make, name) => {
    const at = folder();
    make(at);

    expect(isPlainFolder(join(at, name))).toBe(false);
  });
});
