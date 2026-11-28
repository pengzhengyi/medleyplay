/** @file The accessibility server's synthetic Library and saved browser session. */

import path from "node:path";

export const MUSIC = path.resolve(import.meta.dirname, "../../.cache/accessibility-e2e");
export const SIGNED_IN = path.join(MUSIC, "alice.json");
