import { describe, expect, it } from "vitest";

import { playerPage, RESTART } from "./player.js";
import type { Ready } from "./server.js";

const READY: Ready = { port: 8123, pid: 4242, dataDir: "/Users/a/Music/medleyplay", version: "1.0.0" };
const OFFLINE = "/Applications/medleyplay.app/Contents/Resources/app.asar/static/offline.html";

describe("the page the player window shows", () => {
  it.each(["running", "attached"] as const)("is the server's player while %s", (kind) => {
    expect(playerPage({ kind, ready: READY }, 8000, OFFLINE)).toBe("http://127.0.0.1:8123/");
  });

  it("is the offline page, saying why, while the server is down", () => {
    const page = new URL(playerPage({ kind: "failed", reason: "port-busy" }, 8000, OFFLINE));

    expect(page.protocol).toBe("file:");
    expect(page.pathname).toBe(OFFLINE);
    expect(Object.fromEntries(page.searchParams)).toEqual({ why: "port-busy", port: "8000" });
  });

  it.each([
    [{ kind: "starting" } as const, "starting"],
    [{ kind: "stopped" } as const, "stopped"],
    [{ kind: "failed", reason: "crashed" } as const, "crashed"],
  ])("says the server is %o", (state, why) => {
    expect(new URL(playerPage(state, 8000, OFFLINE)).searchParams.get("why")).toBe(why);
  });

  it("restarts the server through the offline page's link", () => {
    expect(RESTART).toBe("medleyplay:restart");
  });
});
