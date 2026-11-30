/**
 * @file The app's main process: one copy of the app, its menu-bar menu, its server, and the
 * player window.
 *
 * `--smoke` starts the server on a scratch data folder, checks it answers, that the
 * bundled FFmpeg makes a thumbnail and reads a song, and that the offline page shows,
 * and quits with 0, for CI.
 * `--smoke-hold` starts the server the same way, prints its process id, and waits to be
 * killed, so CI can check the server stops with the app. `--dev` runs the checkout's
 * server through uv on a scratch data folder.
 */

import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  nativeImage,
  powerMonitor,
  protocol,
  session,
  shell,
  Tray,
} from "electron";

import { infoCommand, pythonCommand, type Runtime, serverCommand } from "./command.js";
import {
  type Action,
  canRestart,
  type Item,
  type LoginStatus,
  menuItems,
  type UpdateView,
} from "./menu.js";
import { isPlainFolder, isServerLog } from "./opening.js";
import { APP_SCHEME, appPage, playerPage, RESTART } from "./player.js";
import { type Child, type Ready, runningServer, ServerProcess } from "./server.js";
import { lanAddress, loadSettings, saveSettings, type Settings } from "./settings.js";
import { FIXTURE_CHECK, fixtureProblems } from "./smoke.js";
import { type Run, type State, Supervisor } from "./supervisor.js";
import { newerRelease, RELEASES, type Release } from "./updates.js";

const run = promisify(execFile);

const STOP_GRACE_MS = 15_000;
const INFO_TIMEOUT_MS = 15_000;
const PLAYER_SESSION = "persist:player";
/** The permissions the player may have; it needs none to play. */
const PERMITTED = new Set(["clipboard-sanitized-write", "fullscreen"]);
/** The first update check waits for the app to settle; later ones come every six hours. */
const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60_000;
const CHECK_TIMEOUT_MS = 15_000;
/** After sleep, a check comes at once if the last one is this old; timers don't run asleep. */
const CHECK_AFTER_SLEEP_MS = 60 * 60_000;
const CONNECT_HELP =
  "https://github.com/pengzhengyi/medleyplay/blob/main/docs/desktop-app.md#when-devices-cant-connect";
const LOGIN_ITEMS_PANE = "x-apple.systempreferences:com.apple.LoginItems-Settings.extension";
const LOGIN_STATUSES = new Set<string>(["enabled", "requires-approval", "not-registered", "not-found"]);

const smoke = process.argv.includes("--smoke");
const hold = process.argv.includes("--smoke-hold");

let settings: Settings;
let supervisor: Supervisor;
let tray: Tray | undefined;
let player: BrowserWindow | undefined;
let quitting = false;
let update: UpdateView = { kind: "idle" };
let release: Release | undefined;
/** When the last check began, by the wall clock, which goes on while the Mac sleeps. */
let lastCheck = 0;

function runtime(): Runtime {
  if (app.isPackaged) return { packaged: process.resourcesPath };
  return {
    development: join(app.getAppPath(), ".."),
    scratch: join(app.getPath("temp"), "medleyplay-desktop"),
  };
}

function staticFile(name: string): string {
  return join(app.getAppPath(), "static", name);
}

function folderOption(dataDir: string | undefined): { dataDir?: string } {
  return dataDir === undefined ? {} : { dataDir };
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

/** Start the server once, on `port` and `dataDir`, listening on the network if `shared`. */
function startRun(port: number, shared: boolean, dataDir: string | undefined): Run {
  const command = serverCommand({
    runtime: runtime(),
    port,
    shared,
    environment: process.env,
    ...folderOption(dataDir),
  });
  const server = new ServerProcess(() => {
    const child = spawn(command.file, command.args, {
      env: command.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    // The server's log goes to its captured log file; what it prints here is only drained.
    child.stderr.resume();
    return child as Child;
  });
  const ready = server.start();
  return {
    ready,
    exited: server.whenExited(),
    stop: async () => {
      await server.stop(STOP_GRACE_MS);
    },
  };
}

/** The server another program runs on the data folder, as `server info` describes it. */
async function findRunning(): Promise<Ready | undefined> {
  const command = infoCommand({
    runtime: runtime(),
    environment: process.env,
    ...folderOption(settings.dataDir),
  });
  try {
    const { stdout } = await run(command.file, command.args, {
      env: command.env,
      timeout: INFO_TIMEOUT_MS,
    });
    return runningServer(stdout);
  } catch {
    return undefined;
  }
}

function ready(state: State): Ready | undefined {
  return state.kind === "running" || state.kind === "attached" ? state.ready : undefined;
}

function loginStatus(): LoginStatus {
  const login = app.getLoginItemSettings();
  if (LOGIN_STATUSES.has(login.status)) return login.status as LoginStatus;
  return login.openAtLogin ? "enabled" : "not-registered";
}

function address(): string | undefined {
  return lanAddress(networkInterfaces(), ready(supervisor.state)?.port ?? settings.port);
}

function template(item: Item): MenuItemConstructorOptions {
  const { action } = item;
  return {
    label: item.label,
    type: item.type ?? "normal",
    enabled: item.enabled ?? true,
    checked: item.checked ?? false,
    ...(action === undefined ? {} : { click: () => void perform(action) }),
  };
}

function refreshMenu(): void {
  if (tray === undefined) return;
  const items = menuItems({
    state: supervisor.state,
    appVersion: app.getVersion(),
    shared: settings.shared,
    address: address(),
    login: loginStatus(),
    update,
  });
  tray.setContextMenu(Menu.buildFromTemplate(items.map(template)));
}

function openOutside(url: string): void {
  const { protocol } = new URL(url);
  if (protocol === "http:" || protocol === "https:") void shell.openExternal(url);
}

/** Serve the app's own pages to the player's session; anything else isn't found. */
function serveAppPages(): void {
  session.fromPartition(PLAYER_SESSION).protocol.handle(APP_SCHEME, (request) => {
    const name = appPage(request.url);
    if (name === undefined) return new Response(null, { status: 404 });
    return new Response(readFileSync(staticFile(name)), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  });
}

function playerWindow(show: boolean): BrowserWindow {
  return new BrowserWindow({
    width: 1280,
    height: 820,
    title: "medleyplay",
    show,
    webPreferences: {
      partition: PLAYER_SESSION,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
}

/** Show in the player window what the server's state allows: the player, or the offline page. */
function showState(state: State): void {
  if (player === undefined || player.isDestroyed()) return;
  const page = playerPage(state, settings.port);
  if (player.webContents.getURL() !== page) void player.loadURL(page);
}

/** Show `window` in front of other apps, giving the app its Dock icon back first. */
async function bringForward(window: BrowserWindow): Promise<void> {
  // An app without its Dock icon may show a window behind the others.
  await app.dock?.show();
  if (window.isDestroyed()) return;
  window.show();
  app.focus({ steal: true });
}

/** Open the player window, or bring it forward; it only ever shows the server's pages. */
function openPlayer(): void {
  if (player !== undefined && !player.isDestroyed()) {
    void bringForward(player);
    return;
  }
  const window = playerWindow(false);
  const inside = (url: string) => {
    const server = ready(supervisor.state);
    if (server === undefined) return false;
    const origin = `http://127.0.0.1:${String(server.port)}`;
    return url === origin || url.startsWith(`${origin}/`);
  };
  const keepInside = (event: Electron.Event, url: string) => {
    if (inside(url)) return;
    event.preventDefault();
    if (url !== RESTART) openOutside(url);
    // Only the offline page offers it, but any page could ask: allow what the menu allows.
    else if (canRestart(supervisor.state)) void perform("restart");
  };
  window.webContents.on("will-navigate", keepInside);
  window.webContents.on("will-redirect", keepInside);
  window.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  window.once("ready-to-show", () => {
    void bringForward(window);
  });
  window.on("closed", () => {
    player = undefined;
    // Closing the window leaves medleyplay running in the menu bar, with no Dock icon.
    app.dock?.hide();
  });
  player = window;
  showState(supervisor.state);
}

async function perform(action: Action): Promise<void> {
  const server = ready(supervisor.state);
  switch (action) {
    case "open-player":
      openPlayer();
      return;
    case "open-browser":
      if (server !== undefined) void shell.openExternal(`http://127.0.0.1:${String(server.port)}/`);
      return;
    case "toggle-share":
      settings = { ...settings, shared: !settings.shared };
      saveSettings(app.getPath("userData"), settings);
      await supervisor.restart();
      return;
    case "copy-address": {
      const shown = address();
      if (shown !== undefined) clipboard.writeText(shown);
      return;
    }
    case "show-data-folder":
      if (server === undefined) return;
      if (isPlainFolder(server.dataDir)) {
        void shell.openPath(server.dataDir);
      } else {
        shell.showItemInFolder(server.dataDir);
      }
      return;
    case "restart":
      await supervisor.restart();
      return;
    case "toggle-login": {
      const status = loginStatus();
      app.setLoginItemSettings({ openAtLogin: status !== "enabled" && status !== "requires-approval" });
      refreshMenu();
      return;
    }
    case "open-log":
      if (server?.log === undefined) return;
      if (isServerLog(server.log)) {
        void shell.openPath(server.log);
      } else {
        shell.showItemInFolder(server.log);
      }
      return;
    case "connect-help":
      openOutside(CONNECT_HELP);
      return;
    case "login-settings":
      void shell.openExternal(LOGIN_ITEMS_PANE);
      return;
    case "check-updates":
      await checkForUpdates(true);
      return;
    case "open-update":
      if (release !== undefined) openOutside(release.url);
      return;
    case "quit":
      await stopAndQuit();
      return;
  }
}

/**
 * Ask GitHub whether a newer release is out. Only an asked-for check says when there is
 * none, or when it couldn't tell; a scheduled one stays quiet.
 */
async function checkForUpdates(asked: boolean): Promise<void> {
  if (update.kind === "checking") return;
  const before = update;
  lastCheck = Date.now();
  update = { kind: "checking" };
  refreshMenu();
  try {
    const answer = await fetch(RELEASES, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "medleyplay-desktop" },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!answer.ok) throw new Error(`GitHub answered ${String(answer.status)}.`);
    release = newerRelease(await answer.json(), app.getVersion());
    update = release === undefined ? { kind: "idle" } : { kind: "available", version: release.version };
    if (asked && release === undefined) {
      // Without a Dock icon, a dialog may open behind other apps.
      app.focus({ steal: true });
      void dialog.showMessageBox({
        message: "medleyplay is up to date",
        detail: `Version ${app.getVersion()} is the newest.`,
      });
    }
  } catch {
    update = before;
    if (asked) {
      app.focus({ steal: true });
      void dialog.showMessageBox({
        type: "warning",
        message: "medleyplay couldn't check for updates",
        detail: "Check the connection to the internet, then try again.",
      });
    }
  }
  refreshMenu();
}

/** Stop a server the app started, giving it time to finish its Jobs, then quit. */
async function stopAndQuit(code = 0): Promise<void> {
  quitting = true;
  await supervisor.stop();
  app.exit(code);
}

/** Watch the server; each start reads `current()` again, so a changed setting takes effect. */
function supervise(current: () => Settings): Supervisor {
  return new Supervisor({
    start: () => {
      const { port, shared, dataDir } = current();
      return startRun(port, shared, dataDir);
    },
    findRunning,
    clock: {
      now: () => performance.now(),
      wait: (ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }),
    },
    onChange: (state) => {
      refreshMenu();
      showState(state);
    },
  });
}

/** Check the packed app's server, FFmpeg, and the server's thumbnailer; return the exit code. */
async function runSmoke(scratch: string, server: Ready): Promise<number> {
  const page = await fetch(`http://127.0.0.1:${String(server.port)}/`);
  if (page.status !== 200) throw new Error(`The player page answered ${String(page.status)}.`);
  if (app.isPackaged) {
    const command = pythonCommand({ runtime: runtime(), environment: process.env }, [
      // Not the current folder on the import path; the environment still applies.
      "-P",
      "-c",
      FIXTURE_CHECK,
      scratch,
    ]);
    const { stdout } = await run(command.file, command.args, { env: command.env });
    const problems = fixtureProblems(stdout);
    if (problems.length > 0) throw new Error(problems.join("\n"));
  }
  await checkOfflinePage(scratch);
  console.log(`smoke: medleyplay ${server.version} answered on port ${String(server.port)}`);
  return 0;
}

/** Check the offline page shows in a hidden player window, and keep a picture of it. */
async function checkOfflinePage(scratch: string): Promise<void> {
  const window = playerWindow(false);
  try {
    await window.loadURL(playerPage({ kind: "failed", reason: "port-busy" }, 8000));
    const title: unknown = await window.webContents.executeJavaScript(
      'document.getElementById("title").textContent',
    );
    if (title !== "Port 8000 is used by another program") {
      throw new Error(`The offline page shows ${JSON.stringify(title)}.`);
    }
    writeFileSync(join(scratch, "offline.png"), (await window.webContents.capturePage()).toPNG());
    console.log(`smoke: the offline page shows; its picture is ${join(scratch, "offline.png")}`);
  } finally {
    window.destroy();
  }
}

async function smokeRun(): Promise<void> {
  const scratch = mkdtempSync(join(app.getPath("temp"), "medleyplay-smoke-"));
  const port = await freePort();
  settings = { port, shared: false, dataDir: scratch };
  supervisor = supervise(() => settings);
  await supervisor.start();
  const server = ready(supervisor.state);
  if (server === undefined) {
    console.error(`smoke: the server didn't start (${JSON.stringify(supervisor.state)})`);
    await stopAndQuit(1);
    return;
  }
  if (hold) {
    console.log(`smoke-hold: server pid ${String(server.pid)}`);
    return;
  }
  let code = 1;
  try {
    code = await runSmoke(scratch, server);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
  }
  await stopAndQuit(code);
}

async function main(): Promise<void> {
  await app.whenReady();
  serveAppPages();
  const playerSession = session.fromPartition(PLAYER_SESSION);
  playerSession.setPermissionRequestHandler((_, permission, decide) => {
    decide(PERMITTED.has(permission));
  });
  playerSession.setPermissionCheckHandler((_, permission) => PERMITTED.has(permission));
  if (smoke || hold) {
    await smokeRun();
    return;
  }
  app.dock?.hide();
  settings = loadSettings(app.getPath("userData"));
  supervisor = supervise(() => settings);
  tray = new Tray(nativeImage.createFromPath(staticFile("trayTemplate.png")));
  tray.setToolTip("medleyplay");
  refreshMenu();
  const atLogin = app.getLoginItemSettings().wasOpenedAtLogin;
  if (!atLogin) openPlayer();
  app.on("second-instance", openPlayer);
  app.on("activate", openPlayer);
  // Addresses may change while asleep: show the one the network gives now.
  powerMonitor.on("resume", () => {
    refreshMenu();
    if (app.isPackaged && Date.now() - lastCheck > CHECK_AFTER_SLEEP_MS) {
      void checkForUpdates(false);
    }
  });
  // Waiting for the server here would cancel a logout or shutdown: let the quit go on.
  // Closing the server's input still stops it cleanly, after the app has gone.
  powerMonitor.on("shutdown", () => {
    quitting = true;
    void supervisor.stop();
  });
  if (app.isPackaged) {
    setTimeout(() => {
      void checkForUpdates(false);
      setInterval(() => void checkForUpdates(false), CHECK_EVERY_MS);
    }, FIRST_CHECK_MS);
  }
  await supervisor.start();
}

// Before the app is ready: the app's pages are a standard, secure origin of their own.
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  // The app lives in the menu bar: closing its last window doesn't quit it.
  app.on("window-all-closed", () => undefined);
  app.on("before-quit", (event) => {
    if (!quitting) {
      event.preventDefault();
      void stopAndQuit();
    }
  });
  void main();
}
