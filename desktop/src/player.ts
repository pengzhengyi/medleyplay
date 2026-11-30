/**
 * @file What the player window shows: the server's player, or the offline page saying why not.
 */

import { pathToFileURL } from "node:url";

import type { State } from "./supervisor.js";

/** The offline page's *Restart Server* link; the main process catches the navigation. */
export const RESTART = "medleyplay:restart";

/** Return the address the player window loads while the server is in `state`. */
export function playerPage(state: State, port: number, offlineFile: string): string {
  if (state.kind === "running" || state.kind === "attached") {
    return `http://127.0.0.1:${String(state.ready.port)}/`;
  }
  const page = pathToFileURL(offlineFile);
  page.searchParams.set("why", state.kind === "failed" ? state.reason : state.kind);
  page.searchParams.set("port", String(port));
  return page.href;
}
