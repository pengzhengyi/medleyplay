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

export interface MenuView {
  state: State;
  appVersion: string;
  /** Whether the server listens on the network, not only on this computer. */
  shared: boolean;
  /** The address other devices use, or `undefined` when none is known. */
  address: string | undefined;
  login: LoginStatus;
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
    case "stopped":
      return "medleyplay is stopped";
    case "failed":
      switch (state.reason) {
        case "port-busy":
          return `Port ${String(port ?? 8000)} is used by another program`;
        case "crashed":
          return "medleyplay stopped after crashing";
        case "spawn-failed":
          return "medleyplay couldn't start";
        case "failed":
          return "medleyplay stopped while starting";
      }
  }
}

/** Return the menu's items, top to bottom. */
export function menuItems(view: MenuView): Item[] {
  const { state } = view;
  const ready = state.kind === "running" || state.kind === "attached" ? state.ready : undefined;
  const ours = state.kind !== "attached";
  const items: Item[] = [
    { label: status(state, ready?.port), enabled: false },
  ];
  if (state.kind === "attached" && state.ready.version !== view.appVersion) {
    items.push({ label: `This app is medleyplay ${view.appVersion}`, enabled: false });
  }
  items.push(
    SEPARATOR,
    { label: "Open Player", action: "open-player", enabled: ready !== undefined },
    { label: "Open in Browser", action: "open-browser", enabled: ready !== undefined },
    SEPARATOR,
    {
      label: "Share on Network",
      type: "checkbox",
      checked: view.shared,
      action: "toggle-share",
      enabled: ours && state.kind !== "starting",
    },
  );
  if (view.shared && view.address !== undefined && state.kind === "running") {
    items.push({ label: `Copy ${view.address}`, action: "copy-address", enabled: true });
  }
  items.push(
    SEPARATOR,
    { label: "Show Data Folder", action: "show-data-folder", enabled: ready !== undefined },
    {
      label: "Restart Server",
      action: "restart",
      enabled: ours && state.kind !== "starting",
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
  items.push(SEPARATOR, { label: "Quit medleyplay", action: "quit", enabled: true });
  return items;
}
