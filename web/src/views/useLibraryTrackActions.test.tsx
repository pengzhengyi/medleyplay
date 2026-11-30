import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { downloadUnderWayOf, trackOf } from "../testing/server";
import { trackActionsOf } from "../testing/views";
import { TrackTable } from "./TrackTable";
import { type LibraryTrackActions, useLibraryTrackActions } from "./useLibraryTrackActions";

const SONG = trackOf(1, "Morning");
const TRACKS = [SONG];
const EMPTY = <p>No songs.</p>;

/** Library row actions, including the Library's album editing and download commands. */
function libraryActions(): LibraryTrackActions {
  return {
    ...trackActionsOf(),
    statusOf: vi.fn(),
    onEditAlbum: vi.fn(),
    onUseAlbumCover: vi.fn<LibraryTrackActions["onUseAlbumCover"]>().mockResolvedValue(undefined),
    onUploadAlbumCover: vi
      .fn<LibraryTrackActions["onUploadAlbumCover"]>()
      .mockResolvedValue("cover"),
    onKeepDownloaded: vi.fn<LibraryTrackActions["onKeepDownloaded"]>().mockResolvedValue(undefined),
  };
}

function Table({ actions }: { readonly actions: LibraryTrackActions }) {
  return (
    <TrackTable
      tracks={TRACKS}
      playingId={undefined}
      actions={useLibraryTrackActions(actions)}
      empty={EMPTY}
    />
  );
}

it("skips unchanged row rendering while commands use the latest callbacks", async () => {
  const original = libraryActions();
  const view = render(<Table actions={original} />);
  expect(original.statusOf).toHaveBeenCalled();
  vi.mocked(original.statusOf).mockClear();
  const latest = { ...original, onPlay: vi.fn() };

  view.rerender(<Table actions={latest} />);

  expect(original.statusOf).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Morning" }));
  expect(latest.onPlay).toHaveBeenCalledExactlyOnceWith(TRACKS, 0);
  expect(original.onPlay).not.toHaveBeenCalled();
});

it("redraws lookup and download status when their readers change", () => {
  const original = libraryActions();
  const view = render(<Table actions={original} />);
  const looking: LibraryTrackActions = {
    ...original,
    statusOf: () => ({ kind: "looking", label: "Finding details" }),
  };

  view.rerender(<Table actions={looking} />);

  expect(screen.getByRole("img", { name: "Finding details" })).toBeVisible();
  view.rerender(
    <Table
      actions={{
        ...original,
        downloadOf: () =>
          downloadUnderWayOf(1, { state: "running", progress: { fraction: 0.42, message: "" } }),
      }}
    />,
  );
  expect(screen.getByRole("img", { name: "Downloading 42%" })).toBeVisible();
});

it("updates eligibility in an open menu and invokes its latest action", async () => {
  const original = libraryActions();
  const view = render(<Table actions={original} />);
  await userEvent.click(screen.getByRole("button", { name: "More actions for Morning" }));
  expect(screen.queryByRole("menuitem", { name: "Find details online" })).toBeNull();
  const latest: LibraryTrackActions = {
    ...original,
    canFind: (lookup) => lookup.enricher === "bilibili-details",
    onFind: vi.fn(),
  };

  view.rerender(<Table actions={latest} />);
  await userEvent.click(await screen.findByRole("menuitem", { name: "Find details online" }));

  expect(latest.onFind).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ enricher: "bilibili-details" }),
    SONG,
  );
  expect(original.onFind).not.toHaveBeenCalled();
});
