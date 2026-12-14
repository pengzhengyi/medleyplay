/**
 * @file Editing an album of songs of their own: its name, artist, year, and genre, on every song.
 *
 * A detail the songs agree on starts filled; one they don't starts blank, and is left
 * as each song has it unless typed. Saving sends only what changed, to every song at
 * once, as the household's own value; emptying a detail drops the household's value,
 * so what the files say shows again. An album that is one file is edited as that file,
 * in Edit details, instead.
 */

import { type SubmitEvent, useId, useRef, useState } from "react";

import { type AlbumNameCorrection, type Detail, type Track, coverUrl } from "../api";
import { albumArtistOf, albumSongCountOf, albumYearOf } from "../library/views";
import { useWords } from "../locale";
import { ChineseConversionButton } from "./ChineseConversionButton";
import { Cover } from "./Cover";
import { KindMark } from "./KindMark";
import { Modal } from "./Modal";
import { PictureEditor } from "./dialogs";
import { PictureFrame } from "./PictureFrame";
import { useNameSimplification } from "./useNameSimplification";

/** The album details edited here, each with its label and how its songs show it. */
const FIELDS = [
  { detail: "album", label: "Album", read: (track: Track) => track.album },
  { detail: "album_artist", label: "Album artist", read: albumArtistOf },
  {
    detail: "year",
    label: "Year",
    read: (track: Track) => (track.year === null ? "" : String(track.year)),
  },
  { detail: "genre", label: "Genre", read: (track: Track) => track.genre },
] as const satisfies readonly {
  readonly detail: Detail;
  readonly label: string;
  readonly read: (track: Track) => string;
}[];

type AlbumDetail = (typeof FIELDS)[number]["detail"];

/** The changes to save: a value for each detail typed, `null` for one emptied. */
export type AlbumChanges = Partial<Record<AlbumDetail, string | number | null>>;

/** What the songs agree on for each detail, or `undefined` where they differ. */
function sharedOf(songs: readonly Track[]): Record<AlbumDetail, string | undefined> {
  const shared = (read: (track: Track) => string) => {
    const values = new Set(songs.map(read));
    return values.size === 1 ? [...values][0] : undefined;
  };
  return Object.fromEntries(FIELDS.map(({ detail, read }) => [detail, shared(read)])) as Record<
    AlbumDetail,
    string | undefined
  >;
}

/**
 * Edit the album `songs` make up; `onSave` sets the changes on every one of them,
 * `onUseCover` a cover found on MusicBrainz or approved from a model, and
 * `onUploadCover` an image from this device, answering the cover it became.
 */
export function EditAlbum({
  songs,
  onSave,
  onUseCover,
  onUploadCover,
  onClose,
}: {
  readonly songs: readonly Track[];
  readonly onSave: (changes: AlbumChanges, correction?: AlbumNameCorrection) => Promise<void>;
  readonly onUseCover: (cover: string) => Promise<void>;
  readonly onUploadCover: (image: File) => Promise<string>;
  readonly onClose: () => void;
}) {
  const t = useWords();
  const fieldId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [shared] = useState(() => sharedOf(songs));
  const [draft, setDraft] = useState<Record<AlbumDetail, string>>(() => ({
    album: shared.album ?? "",
    album_artist: shared.album_artist ?? "",
    year: shared.year ?? "",
    genre: shared.genre ?? "",
  }));
  const [saving, setSaving] = useState(false);
  const conversion = useNameSimplification(
    draft.album,
    songs.every((song) => song.segment_of === null),
    saving,
  );
  const [error, setError] = useState("");
  const [cover, setCover] = useState(() => {
    const covers = new Set(songs.map((song) => song.cover));
    return covers.size === 1 ? ([...covers][0] ?? undefined) : undefined;
  });
  const [replacingCover, setReplacingCover] = useState(false);

  const changes: AlbumChanges = {};
  for (const { detail } of FIELDS) {
    const typed = draft[detail].trim();
    if (typed === (shared[detail] ?? "")) {
      continue;
    }
    changes[detail] = typed === "" ? null : detail === "year" ? Number(typed) : typed;
  }
  const changed = Object.keys(changes).length > 0;

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!changed || saving) return;
    setSaving(true);
    setError("");
    try {
      const first = songs[0];
      if (
        first !== undefined &&
        conversion.convertedFrom === first.album &&
        changes.album !== undefined
      ) {
        await onSave(changes, {
          artist: albumArtistOf(first),
          name: first.album,
          members: songs.map(({ id }) => id),
          field: "album",
        });
      } else {
        await onSave(changes);
      }
      dialog.current?.close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      ref={dialog}
      className="edit-album"
      labelledBy="edit-album-title"
      locked={saving}
      onClose={onClose}
    >
      <form className="card dialog-layout" onSubmit={(event) => void save(event)}>
        <div className="dialog-body">
          <h2 id="edit-album-title">{t("Edit album")}</h2>
          {shared.album !== undefined && shared.album !== "" && (
            <p className="edit-album-name">
              <KindMark
                kind="album"
                reason="named"
                lyrics={{ artist: shared.album_artist ?? "", album: shared.album }}
                besideTitle
              />
              {shared.album}
            </p>
          )}
          <p className="hint">{t("album_edit_scope", { count: songs.length })}</p>
          <p className="hint">
            {t("Only changes are saved. Clear a shared value to show each song's own details.")}
          </p>
          <div className="edit-album-fields">
            {FIELDS.map(({ detail, label }) => (
              <div key={detail} className="edit-album-field">
                <label className="edit-album-label" htmlFor={`${fieldId}-${detail}`}>
                  {t(label)}
                </label>
                <div className="metadata-input-row">
                  <input
                    id={`${fieldId}-${detail}`}
                    className="edit-album-box"
                    type={detail === "year" ? "number" : "text"}
                    inputMode={detail === "year" ? "numeric" : undefined}
                    min={detail === "year" ? 1 : undefined}
                    max={detail === "year" ? 9999 : undefined}
                    maxLength={detail === "year" ? undefined : 512}
                    value={draft[detail]}
                    disabled={saving}
                    placeholder={
                      shared[detail] === undefined ? t("Varies; each keeps its own") : undefined
                    }
                    {...(detail === "album" ? conversion.input : {})}
                    onChange={(event) => {
                      const { value } = event.currentTarget;
                      setDraft((now) => ({ ...now, [detail]: value }));
                    }}
                  />
                  {detail === "album" && conversion.available && (
                    <ChineseConversionButton
                      undo={conversion.undo}
                      disabled={conversion.disabled}
                      onClick={() => {
                        conversion.apply((album) => {
                          setDraft((now) => ({ ...now, album }));
                        });
                      }}
                    />
                  )}
                </div>
                {detail === "album" && conversion.failed && (
                  <small className="hint" role="alert">
                    {t("Could not load Chinese conversion. The draft is unchanged.")}
                  </small>
                )}
              </div>
            ))}
          </div>
          {shared.album !== undefined && shared.album !== "" && (
            <div className="edit-album-cover">
              <PictureFrame
                className="edit-album-frame"
                replaceLabel={cover === undefined ? "Add album cover" : "Replace album cover"}
                save={
                  cover === undefined
                    ? undefined
                    : { href: coverUrl(cover, "original"), name: shared.album }
                }
                busy={saving}
                onReplace={() => {
                  setReplacingCover(true);
                }}
              >
                <Cover size="original" cover={cover ?? null} className="edit-album-cover-image" />
              </PictureFrame>
            </div>
          )}
          {replacingCover && shared.album !== undefined && (
            <PictureEditor
              sources={{
                kind: "cover",
                of: shared.album,
                shown: cover,
                album: { album: shared.album, artist: shared.album_artist ?? "" },
                songCount: albumSongCountOf(songs),
                albumYear: albumYearOf(songs),
                pictured: { kind: "album", album: shared.album, artist: shared.album_artist ?? "" },
                upload: async (image) => {
                  setCover(await onUploadCover(image));
                },
                use: async (chosen) => {
                  await onUseCover(chosen);
                  setCover(chosen);
                },
              }}
              onClose={() => {
                setReplacingCover(false);
              }}
            />
          )}
        </div>
        <div className="dialog-actions">
          {error !== "" && (
            <p className="error" role="alert">
              {t("Could not save the album details: {{detail}}", { detail: error })}
            </p>
          )}
          <footer className="dialog-buttons">
            <button
              type="submit"
              title={t("album_edit_saves", { count: songs.length })}
              className="dialog-button"
              disabled={!changed || saving}
              aria-busy={saving}
            >
              {t("Save")}
            </button>
          </footer>
        </div>
      </form>
    </Modal>
  );
}
