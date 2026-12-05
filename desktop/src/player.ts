/**
 * @file What the player window shows: the server's player, or the offline page saying why not.
 */

import type { State } from "./supervisor.js";

/**
 * The scheme the app serves its own pages on. A `file:` page can't read the app's ASAR
 * archive once the `grantFileProtocolExtraPrivileges` fuse is off, so the main process
 * serves them itself.
 */
export const APP_SCHEME = "medleyplay-app";
/** The offline page's address. */
export const OFFLINE = `${APP_SCHEME}://pages/offline.html`;
/** The offline page's *Restart Server* link; the main process catches the navigation. */
export const RESTART = "medleyplay:restart";

/** Return the address the player window loads while the server is in `state`. */
export function playerPage(state: State, port: number): string {
  if (state.kind === "running" || state.kind === "attached") {
    return `http://127.0.0.1:${String(state.ready.port)}/`;
  }
  const page = new URL(OFFLINE);
  page.searchParams.set("why", state.kind === "failed" ? state.reason : state.kind);
  page.searchParams.set("port", String(port));
  return page.href;
}

/** Return the name of the app's own page `url` asks for, or `undefined` for any other. */
export function appPage(url: string): string | undefined {
  const { protocol, host, pathname } = new URL(url);
  if (protocol !== `${APP_SCHEME}:` || host !== "pages") return undefined;
  return pathname === "/offline.html" ? "offline.html" : undefined;
}
