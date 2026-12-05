/** @file Make a signed-in Library with a named album for the accessibility journeys. */

import { expect, test } from "@playwright/test";

import type { Track } from "../../src/api";
import { ALICE } from "../fixtures";
import { MUSIC, SIGNED_IN } from "./fixtures";
import { scan } from "./scan";

test(
  "scan the first-run form before creating the fixture account and Library",
  { tag: "@initial-setup" },
  async ({ page, request }, info) => {
    await page.goto("/");
    const form = page.getByRole("form", { name: "Create the admin Account" });
    await expect(form.getByRole("button", { name: "Create Account" })).toBeVisible();
    await scan(page, "Initial setup", info);
    expect((await request.post("/api/setup", { data: ALICE })).status()).toBe(201);
    expect(
      (
        await request.post("/api/libraries", {
          data: { name: "Music", kind: "folder", path: `${MUSIC}/Music` },
        })
      ).status(),
    ).toBe(201);
    const songs = async () => (await (await request.get("/api/tracks")).json()) as Track[];
    await expect
      .poll(async () => (await songs()).map(({ title }) => title).sort())
      .toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(
      (
        await request.post("/api/tracks/details", {
          data: {
            track_ids: (await songs()).map(({ id }) => id),
            values: {
              album: "Fixture album",
              album_artist: "Fixture artist",
              artist: "Fixture artist",
            },
          },
        })
      ).ok(),
    ).toBe(true);
    await request.storageState({ path: SIGNED_IN });
  },
);
