/**
 * @file Which paths the menu opens. Opening a file or a package launches it, so the app
 * opens only the server's log and a plain folder, whatever path the server reports.
 */

import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, extname } from "node:path";

/** Whether `path` is the server's log: a regular file named `server.log`, not a link. */
export function isServerLog(path: string): boolean {
  try {
    return basename(path) === "server.log" && lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether `path` is a folder that opening only shows in Finder. A folder whose name has
 * an extension may be a package, such as an app, that opening would launch instead.
 */
export function isPlainFolder(path: string): boolean {
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() && extname(real) === "";
  } catch {
    return false;
  }
}
