/**
 * @file The app's main process: one copy of the app, its server, and the player window.
 *
 * `--smoke` starts the server on a scratch data folder, checks it answers and that the
 * bundled FFmpeg runs, and quits with 0, for CI. `--dev` runs the checkout's server
 * through uv on a scratch data folder.
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { app, BrowserWindow, dialog, session, shell } from "electron";

import { type Runtime, serverCommand } from "./command.js";
import { type Child, type Ready, ServerProcess, ServerRefused } from "./server.js";

const PORT = 8000;
const STOP_GRACE_MS = 15_000;
const PLAYER_SESSION = "persist:player";
/** The permissions the player may have; it needs none to play. */
const PERMITTED = new Set(["clipboard-sanitized-write", "fullscreen"]);

const smoke = process.argv.includes("--smoke");

let server: ServerProcess | undefined;
let player: BrowserWindow | undefined;
let quitting = false;
let stderrTail = "";

function runtime(): Runtime {
  if (app.isPackaged) return { packaged: process.resourcesPath };
  return {
    development: join(app.getAppPath(), ".."),
    scratch: join(app.getPath("temp"), "medleyplay-desktop"),
  };
}

/** Find a port free right now, for a smoke run beside a server already on 8000. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address === "object") resolve(address.port);
        else reject(new Error("No free port."));
      });
    });
  });
}

function startServer(port: number, dataDir?: string): Promise<Ready> {
  const command = serverCommand({
    runtime: runtime(),
    port,
    shared: false,
    environment: process.env,
    ...(dataDir === undefined ? {} : { dataDir }),
  });
  server = new ServerProcess(() => {
    const child = spawn(command.file, command.args, {
      env: command.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text: string) => {
      stderrTail = (stderrTail + text).slice(-4000);
    });
    return child as Child;
  });
  return server.start();
}

function openOutside(url: string): void {
  const { protocol } = new URL(url);
  if (protocol === "http:" || protocol === "https:") void shell.openExternal(url);
}

/** Open the player window, or bring it forward; it only ever shows the server's pages. */
function openPlayer(ready: Ready): void {
  if (player !== undefined && !player.isDestroyed()) {
    player.show();
    player.focus();
    return;
  }
  const origin = `http://127.0.0.1:${String(ready.port)}`;
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    title: "medleyplay",
    show: false,
    webPreferences: {
      partition: PLAYER_SESSION,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  const inside = (url: string) => url === origin || url.startsWith(`${origin}/`);
  const keepInside = (event: Electron.Event, url: string) => {
    if (!inside(url)) {
      event.preventDefault();
      openOutside(url);
    }
  };
  window.webContents.on("will-navigate", keepInside);
  window.webContents.on("will-redirect", keepInside);
  window.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  window.once("ready-to-show", () => {
    window.show();
  });
  window.on("closed", () => {
    player = undefined;
  });
  void window.loadURL(`${origin}/`);
  player = window;
}

function explain(error: unknown): string {
  if (!(error instanceof ServerRefused)) return String(error);
  switch (error.reason) {
    case "folder-in-use":
      return "medleyplay is already running on this data folder, started from a terminal or as a service. Stop it first, then open the app again.";
    case "port-busy":
      return `Port ${String(PORT)} is in use by another program. Quit that program, then open the app again.`;
    case "failed":
      return `The medleyplay server stopped while starting.\n\n${stderrTail.trim()}`;
    case "spawn-failed":
      return app.isPackaged
        ? "medleyplay's own Python couldn't be started. Install the app again."
        : "The server couldn't be started: uv isn't on the PATH.";
  }
}

/** Stop the server, giving it time to finish its Jobs, then quit. */
async function stopAndQuit(code = 0): Promise<void> {
  quitting = true;
  await server?.stop(STOP_GRACE_MS);
  app.exit(code);
}

async function runSmoke(): Promise<number> {
  const scratch = mkdtempSync(join(app.getPath("temp"), "medleyplay-smoke-"));
  const ready = await startServer(await freePort(), scratch);
  const page = await fetch(`http://127.0.0.1:${String(ready.port)}/`);
  if (page.status !== 200) throw new Error(`The player page answered ${String(page.status)}.`);
  if (app.isPackaged) {
    for (const program of ["ffmpeg", "ffprobe"]) {
      const run = spawnSync(join(process.resourcesPath, "ffmpeg", program), ["-version"]);
      if (run.status !== 0) throw new Error(`The bundled ${program} didn't run.`);
    }
  }
  console.log(`smoke: medleyplay ${ready.version} answered on port ${String(ready.port)}`);
  return 0;
}

async function run(): Promise<void> {
  await app.whenReady();
  session.fromPartition(PLAYER_SESSION).setPermissionRequestHandler((_, permission, decide) => {
    decide(PERMITTED.has(permission));
  });
  if (smoke) {
    let code = 1;
    try {
      code = await runSmoke();
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      console.error(explain(error));
    }
    await stopAndQuit(code);
    return;
  }
  let ready: Ready;
  try {
    ready = await startServer(PORT);
  } catch (error) {
    dialog.showErrorBox("medleyplay couldn't start", explain(error));
    await stopAndQuit(1);
    return;
  }
  void server?.whenExited().then(() => {
    if (!quitting) {
      dialog.showErrorBox("medleyplay stopped", explain(new ServerRefused("failed", null)));
      void stopAndQuit(1);
    }
  });
  openPlayer(ready);
  app.on("second-instance", () => {
    openPlayer(ready);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on("window-all-closed", () => {
    void stopAndQuit();
  });
  app.on("before-quit", (event) => {
    if (!quitting) {
      event.preventDefault();
      void stopAndQuit();
    }
  });
  void run();
}
