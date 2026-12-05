import { describe, expect, it } from "vitest";

import { canRestart, type Item, type MenuView, menuItems } from "./menu.js";
import type { Ready } from "./server.js";

const READY: Ready = { port: 8000, pid: 4242, dataDir: "/Users/a/Music/medleyplay", version: "1.0.0" };

/** The menu of a server the app runs, not shared, starting at login. */
function view(overrides: Partial<MenuView> = {}): MenuView {
  return {
    state: { kind: "running", ready: READY },
    appVersion: "1.0.0",
    shared: false,
    address: "http://192.168.1.20:8000",
    login: "enabled",
    update: { kind: "idle" },
    ...overrides,
  };
}

function item(items: Item[], label: string): Item {
  const found = items.find((entry) => entry.label === label);
  if (found === undefined) throw new Error(`No "${label}" in ${items.map((e) => e.label).join(", ")}`);
  return found;
}

function labels(items: Item[]): string[] {
  return items.filter((entry) => entry.type !== "separator").map((entry) => entry.label);
}

describe("the menu-bar menu", () => {
  it("says the server is running and opens the player", () => {
    const items = menuItems(view());

    expect(item(items, "medleyplay is running").enabled).toBe(false);
    expect(item(items, "Open Player").enabled).toBe(true);
    expect(item(items, "Open in Browser").enabled).toBe(true);
  });

  it.each([
    [{ kind: "failed", reason: "port-busy" } as const, "Port 8000 is used by another program"],
    [{ kind: "failed", reason: "crashed" } as const, "medleyplay stopped after crashing"],
    [{ kind: "failed", reason: "spawn-failed" } as const, "medleyplay couldn't start"],
    [{ kind: "starting" } as const, "medleyplay is starting…"],
    [{ kind: "stopping" } as const, "medleyplay is stopping…"],
  ])("says what the server does while it is %o", (state, status) => {
    const items = menuItems(view({ state }));

    expect(item(items, status).enabled).toBe(false);
    expect(item(items, "Open in Browser").enabled).toBe(false);
  });

  it("always opens the player window, which says why the server is down", () => {
    const items = menuItems(view({ state: { kind: "failed", reason: "crashed" } }));

    expect(item(items, "Open Player").enabled).toBe(true);
  });

  it.each([{ kind: "starting" } as const, { kind: "stopping" } as const])(
    "offers no restart or sharing while the server is %o",
    (state) => {
      const items = menuItems(view({ state }));

      expect(item(items, "Restart Server").enabled).toBe(false);
      expect(item(items, "Share on Network").enabled).toBe(false);
      expect(canRestart(state)).toBe(false);
    },
  );

  it("offers Restart Server once the server failed", () => {
    const items = menuItems(view({ state: { kind: "failed", reason: "crashed" } }));

    expect(item(items, "Restart Server")).toMatchObject({ enabled: true, action: "restart" });
  });

  it("names the version of a server another program started, and leaves it alone", () => {
    const items = menuItems(
      view({ state: { kind: "attached", ready: { ...READY, version: "0.9.0" } } }),
    );

    expect(item(items, "Using medleyplay 0.9.0, started elsewhere").enabled).toBe(false);
    expect(item(items, "Restart Server").enabled).toBe(false);
    expect(item(items, "Share on Network").enabled).toBe(false);
    expect(item(items, "Open Player").enabled).toBe(true);
  });

  it("warns when the server started elsewhere is another version than the app", () => {
    const items = menuItems(
      view({ state: { kind: "attached", ready: { ...READY, version: "0.9.0" } }, appVersion: "1.0.0" }),
    );

    expect(item(items, "This app is medleyplay 1.0.0").enabled).toBe(false);
  });

  it("gives no warning when the server started elsewhere is the app's version", () => {
    const items = menuItems(view({ state: { kind: "attached", ready: READY }, appVersion: "1.0.0" }));

    expect(labels(items).some((label) => label.startsWith("This app is"))).toBe(false);
  });

  it("shows the address other devices use while sharing on the network", () => {
    const items = menuItems(view({ shared: true }));

    expect(item(items, "Share on Network")).toMatchObject({ checked: true, action: "toggle-share" });
    expect(item(items, "Copy http://192.168.1.20:8000")).toMatchObject({
      enabled: true,
      action: "copy-address",
    });
  });

  it("opens the server's log once it names one", () => {
    const withLog = menuItems(view({ state: { kind: "running", ready: { ...READY, log: "/tmp/s.log" } } }));
    const withoutLog = menuItems(view());

    expect(item(withLog, "Open Log")).toMatchObject({ enabled: true, action: "open-log" });
    expect(item(withoutLog, "Open Log").enabled).toBe(false);
  });

  it("helps when devices can't connect while sharing", () => {
    const sharing = menuItems(view({ shared: true }));
    const notSharing = menuItems(view({ shared: false }));

    expect(item(sharing, "Can't Connect?")).toMatchObject({ action: "connect-help" });
    expect(labels(notSharing)).not.toContain("Can't Connect?");
  });

  it("says another program holds the data folder", () => {
    const items = menuItems(view({ state: { kind: "failed", reason: "folder-held" } }));

    expect(item(items, "Another program is using the data folder").enabled).toBe(false);
    expect(item(items, "Restart Server").enabled).toBe(true);
  });

  it("shows no address while the server listens on this computer only", () => {
    const items = menuItems(view({ shared: false }));

    expect(labels(items).some((label) => label.startsWith("Copy "))).toBe(false);
  });

  it("asks for approval in System Settings when macOS holds the login item", () => {
    const items = menuItems(view({ login: "requires-approval" }));

    expect(item(items, "Start at Login")).toMatchObject({ checked: true });
    expect(item(items, "Allow in Login Items…")).toMatchObject({ action: "login-settings" });
  });

  it("offers to check for updates", () => {
    const items = menuItems(view());

    expect(item(items, "Check for Updates…")).toMatchObject({ enabled: true, action: "check-updates" });
  });

  it("says it is checking while it checks", () => {
    const items = menuItems(view({ update: { kind: "checking" } }));

    expect(item(items, "Checking for Updates…").enabled).toBe(false);
  });

  it("offers the newer release once one is out", () => {
    const items = menuItems(view({ update: { kind: "available", version: "1.2.0" } }));

    expect(item(items, "Update to medleyplay 1.2.0…")).toMatchObject({
      enabled: true,
      action: "open-update",
    });
    expect(labels(items)).not.toContain("Check for Updates…");
  });

  it("ends with Quit", () => {
    const items = menuItems(view());

    expect(items.at(-1)).toMatchObject({ label: "Quit medleyplay", action: "quit" });
  });
});
