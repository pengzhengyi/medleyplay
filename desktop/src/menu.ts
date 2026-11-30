/**
 * @file The menu-bar menu, worked out from what the app knows; the main process builds it.
 */

import type { State } from "./supervisor.js";

/** What clicking an item does; the main process carries it out. */
export type Action =
  | "open-player"
  | "open-browser"
  | "toggle-share"
  | "copy-address"
  | "show-data-folder"
  | "restart"
  | "toggle-login"
  | "login-settings"
  | "open-log"
  | "connect-help"
  | "check-updates"
  | "open-update"
  | "quit";

export interface Item {
  label: string;
  type?: "normal" | "checkbox" | "separator";
  enabled?: boolean;
  checked?: boolean;
  action?: Action;
}

/** Whether the app opens at login, as macOS reports its login item. */
export type LoginStatus = "enabled" | "requires-approval" | "not-registered" | "not-found";

/** Where the update check stands: not checking, checking, or a newer release is out. */
export type UpdateView =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "available"; version: string };

export interface MenuView {
  state: State;
  appVersion: string;
  /** Whether the server listens on the network, not only on this computer. */
  shared: boolean;
  /** The address other devices use, or `undefined` when none is known. */
  address: string | undefined;
  login: LoginStatus;
  update: UpdateView;
}

const SEPARATOR: Item = { label: "", type: "separator" };

function status(state: State, port: number | undefined): string {
  switch (state.kind) {
    case "starting":
      return "medleyplay is starting…";
    case "running":
      return "medleyplay is running";
    case "attached":
      return `Using medleyplay ${state.ready.version}, started elsewhere`;
    case "stopping":
      return "medleyplay is stopping…";
    case "stopped":
      return "medleyplay is stopped";
    case "failed":
      switch (state.reason) {
        case "port-busy":
          return `Port ${String(port ?? 8000)} is used by another program`;
        case "crashed":
          return "medleyplay stopped after crashing";
        case "folder-held":
          return "Another program is using the data folder";
        case "spawn-failed":
          return "medleyplay couldn't start";
        case "failed":
          return "medleyplay stopped while starting";
      }
  }
}

/**
 * Return whether the app may restart the server: one it started, not while it starts or
 * stops. The menu's Restart Server and Share on Network, and the offline page's link,
 * all follow it.
 */
export function canRestart(state: State): boolean {
  return state.kind !== "attached" && state.kind !== "starting" && state.kind !== "stopping";
}

function updateItem(update: UpdateView): Item {
  switch (update.kind) {
    case "available":
      return { label: `Update to medleyplay ${update.version}…`, action: "open-update", enabled: true };
    case "checking":
      return { label: "Checking for Updates…", enabled: false };
    case "idle":
      return { label: "Check for Updates…", action: "check-updates", enabled: true };
  }
}

/** Return the menu's items, top to bottom. */
export function menuItems(view: MenuView): Item[] {
  const { state } = view;
  const ready = state.kind === "running" || state.kind === "attached" ? state.ready : undefined;
  const restartable = canRestart(state);
  const items: Item[] = [
    { label: status(state, ready?.port), enabled: false },
  ];
  if (state.kind === "attached" && state.ready.version !== view.appVersion) {
    items.push({ label: `This app is medleyplay ${view.appVersion}`, enabled: false });
  }
  items.push(
    SEPARATOR,
    { label: "Open Player", action: "open-player", enabled: true },
    { label: "Open in Browser", action: "open-browser", enabled: ready !== undefined },
    SEPARATOR,
    {
      label: "Share on Network",
      type: "checkbox",
      checked: view.shared,
      action: "toggle-share",
      enabled: restartable,
    },
  );
  if (view.shared && view.address !== undefined && state.kind === "running") {
    items.push({ label: `Copy ${view.address}`, action: "copy-address", enabled: true });
  }
  if (view.shared) {
    items.push({ label: "Can't Connect?", action: "connect-help", enabled: true });
  }
  items.push(
    SEPARATOR,
    { label: "Show Data Folder", action: "show-data-folder", enabled: ready !== undefined },
    { label: "Open Log", action: "open-log", enabled: ready?.log !== undefined },
    {
      label: "Restart Server",
      action: "restart",
      enabled: restartable,
    },
    SEPARATOR,
    {
      label: "Start at Login",
      type: "checkbox",
      checked: view.login === "enabled" || view.login === "requires-approval",
      action: "toggle-login",
      enabled: true,
    },
  );
  if (view.login === "requires-approval") {
    items.push({ label: "Allow in Login Items…", action: "login-settings", enabled: true });
  }
  items.push(SEPARATOR, updateItem(view.update), { label: "Quit medleyplay", action: "quit", enabled: true });
  return items;
}
