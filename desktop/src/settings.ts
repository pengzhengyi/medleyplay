/**
 * @file What the app remembers between runs, and the address other devices use.
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Settings {
  port: number;
  /** Whether the server listens on the network, not only on this computer. */
  shared: boolean;
  /** A data folder the person chose; otherwise the server's own default. */
  dataDir?: string;
}

export const DEFAULTS: Readonly<Settings> = { port: 8000, shared: false };

const FILE = "settings.json";

function valid(value: unknown): value is Settings {
  if (typeof value !== "object" || value === null) return false;
  const { port, shared, dataDir } = value as Record<string, unknown>;
  return (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535 &&
    typeof shared === "boolean" &&
    (dataDir === undefined || typeof dataDir === "string")
  );
}

/** Read the settings kept in `folder`, or the defaults when there are none that fit. */
export function loadSettings(folder: string): Settings {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(folder, FILE), "utf8"));
    return valid(parsed) ? parsed : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Keep `settings` in `folder`, replacing the file whole so a crash never leaves half of it. */
export function saveSettings(folder: string, settings: Settings): void {
  const path = join(folder, FILE);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  renameSync(`${path}.tmp`, path);
}

interface InterfaceAddress {
  address: string;
  family: string | number;
  internal: boolean;
}

/** The address other devices use, from this computer's network interfaces. */
export function lanAddress(
  interfaces: Record<string, InterfaceAddress[] | undefined>,
  port: number,
): string | undefined {
  for (const addresses of Object.values(interfaces)) {
    for (const entry of addresses ?? []) {
      const ipv4 = entry.family === "IPv4" || entry.family === 4;
      if (ipv4 && !entry.internal && !entry.address.startsWith("169.254.")) {
        return `http://${entry.address}:${String(port)}`;
      }
    }
  }
  return undefined;
}
