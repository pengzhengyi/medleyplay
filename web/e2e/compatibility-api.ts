/** @file The Windows browser smoke test's API. Audio comes from the preview server. */

import type { Page } from "@playwright/test";

import type { Account, Features, Mode, PlaybackAnswer } from "../src/api";
import { trackOf } from "../src/testing/tracks";
import { ALICE, COMPATIBILITY_AUDIO } from "./fixtures";

const track = trackOf(1, "Alpha", { duration_ms: COMPATIBILITY_AUDIO.seconds * 1000 });
const account: Account = {
  id: 1,
  username: ALICE.username,
  display_name: ALICE.display_name,
  role: "admin",
};
const features: Features = { multiple_accounts: false, providers: {}, ai_set_up: false };
const mode: Mode = {
  setting: "offline",
  online: false,
  reason: "set_offline",
  network: null,
  since: track.added_at,
  checked_at: null,
  online_at: null,
  held_jobs: 0,
};
const playback: PlaybackAnswer = {
  state: "ready",
  source_id: 1,
  audio_url: `/${COMPATIBILITY_AUDIO.name}`,
  media_type: "audio/wav",
  start_ms: null,
  end_ms: null,
};
const answers: Record<string, unknown> = {
  "GET /api/device": { presence: "allowed", label: "LAN browser", code: null },
  "GET /api/me": account,
  "GET /api/me/preferences": {
    shortcuts: null,
    history_length: null,
    lyrics_match_confirmation: null,
    revision: 0,
  },
  "GET /api/features": features,
  "GET /api/mode": mode,
  "GET /api/tracks": [track],
  "POST /api/tracks/1/playback": playback,
  "GET /api/tracks/1/lyrics": null,
  "GET /api/playlists": [],
  "GET /api/favorites": { artists: [], albums: [] },
  "GET /api/links/lookups": [],
  "GET /api/downloads": [],
};

const unavailable = new Set([
  "GET /api/enrichers/bilibili-details",
  "GET /api/enrichers/musicbrainz",
  "GET /api/enrichers/ai-details",
  "GET /api/enrichers/lyrics",
  "GET /api/artist-names",
  "GET /api/names-to-tidy",
  "GET /api/split-offers",
  "GET /api/artist-splits",
  "GET /api/shared-names",
  "GET /api/artist-photos/missing",
  "GET /api/album-covers/missing",
  "POST /api/artist-photos/find",
  "POST /api/album-covers/missing/find",
]);

/** Answer the client scenario without proxying to any server. Return unrecognized requests. */
export async function compatibilityApi(page: Page): Promise<readonly string[]> {
  const unexpected: string[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const key = `${request.method()} ${new URL(request.url()).pathname}`;
    if (Object.hasOwn(answers, key)) {
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(answers[key]) });
    } else if (key === "GET /api/events") {
      await route.fulfill({ contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
    } else if (/^PUT \/api\/plays\/[^/]+$/.test(key)) {
      await route.fulfill({ json: track });
    } else if (/^PUT \/api\/plays\/[^/]+\/listened$/.test(key)) {
      await route.fulfill({ status: 204 });
    } else {
      if (!unavailable.has(key)) unexpected.push(key);
      await route.fulfill({ status: 404 });
    }
  });
  return unexpected;
}
