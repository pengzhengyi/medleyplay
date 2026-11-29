import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DEFAULTS, lanAddress, loadSettings, saveSettings } from "./settings.js";

function folder(): string {
  return mkdtempSync(join(tmpdir(), "medleyplay-settings-"));
}

describe("the app's settings", () => {
  it("start as port 8000, not shared, on the server's own data folder", () => {
    expect(loadSettings(folder())).toEqual(DEFAULTS);
    expect(DEFAULTS).toEqual({ port: 8000, shared: false });
  });

  it("are kept between runs", () => {
    const kept = folder();

    saveSettings(kept, { port: 8123, shared: true, dataDir: "/Volumes/Music/medleyplay" });

    expect(loadSettings(kept)).toEqual({
      port: 8123,
      shared: true,
      dataDir: "/Volumes/Music/medleyplay",
    });
  });

  it("fall back to the defaults for a file that doesn't parse, or values that don't fit", () => {
    const broken = folder();
    writeFileSync(join(broken, "settings.json"), '{"port": "eighty", "shared": "yes"');
    const odd = folder();
    writeFileSync(join(odd, "settings.json"), '{"port": 70000, "shared": "yes", "dataDir": 3}');

    expect(loadSettings(broken)).toEqual(DEFAULTS);
    expect(loadSettings(odd)).toEqual(DEFAULTS);
  });

  it("are written as readable JSON", () => {
    const kept = folder();

    saveSettings(kept, { port: 8000, shared: true });

    expect(JSON.parse(readFileSync(join(kept, "settings.json"), "utf8"))).toEqual({
      port: 8000,
      shared: true,
    });
  });
});

describe("the address other devices use", () => {
  it("is the first private IPv4 address of this computer, on the server's port", () => {
    const address = lanAddress(
      {
        lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
        utun3: [{ address: "fe80::1", family: "IPv6", internal: false }],
        en0: [{ address: "192.168.1.20", family: "IPv4", internal: false }],
      },
      8000,
    );

    expect(address).toBe("http://192.168.1.20:8000");
  });

  it("is unknown off any network", () => {
    const address = lanAddress({ lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }] }, 8000);

    expect(address).toBeUndefined();
  });
});
