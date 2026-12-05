/** @file Open a lyrics-only album dialog and review or save its Auto-Match picks. */

import { MagicWandIcon } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { api, type LyricsMatch, type Track } from "../api";
import { useWords } from "../locale";
import { AlbumLyricsPick } from "./AlbumLyricsPick";
import { SongLyricsButton } from "./AlbumLyricsMatch";
import { Modal } from "./Modal";
import { useAiSetUp } from "./aiSetUp";
import { SongsCard, SongsHeading } from "./SongsCard";
import { SongsControlsContext } from "./songsControls";
import { feedback } from "./useAlbumLyricsMatch";
import { useAlbumLyricsOpening } from "./useAlbumLyricsOpening";

const MAX_SONGS = 300;

function resultIsActive(match: LyricsMatch): boolean {
  return match.state === "searching" || match.state === "choosing" || match.state === "waiting";
}

export function AlbumLyricsAction({
  album,
  artist,
  accountId,
  songs,
  version,
  online,
  lyricsOf,
}: {
  readonly album: string;
  readonly artist: string;
  readonly accountId: number;
  readonly songs: readonly Track[];
  readonly version: string;
  readonly online: boolean;
  readonly lyricsOf: (song: Track) => ReactNode;
}) {
  const t = useWords();
  const ai = useAiSetUp();
  const dialog = useRef<HTMLDialogElement>(null);
  const entry = useRef<HTMLButtonElement>(null);
  const title = useId();
  const backTo = useRef<HTMLButtonElement>(null);
  const reads = useRef(0);
  const [results, setResults] = useState<readonly LyricsMatch[]>([]);
  const [skips, setSkips] = useState<readonly LyricsMatch[]>([]);
  const [reread, setReread] = useState(0);
  const [readError, setReadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorLocked, setEditorLocked] = useState(false);
  const [panel, setPanel] = useState<{ readonly track: Track; readonly pick?: number }>();
  const ids = songs.map(({ id }) => id).sort((a, b) => a - b);
  const why =
    ids.length === 0
      ? t("Split into songs first.")
      : ids.length > MAX_SONGS
        ? t("An album can have at most 300 songs to Auto-Match.")
        : !online
          ? t("Go Online to auto-match lyrics.")
          : ai.missing
            ? ai.why
            : "";
  const refresh = () => {
    reads.current += 1;
    setReread((count) => count + 1);
  };
  const opening = useAlbumLyricsOpening(album, artist, accountId, ids, why, dialog, (matches) => {
    setSkips(matches.filter(({ job_id, state }) => job_id === null && state === "skipped"));
    refresh();
  });
  const { open } = opening;
  useEffect(() => {
    if (!open) return;
    const read = ++reads.current;
    api.albumLyricsMatches(album, artist).then(
      (matches) => {
        if (read !== reads.current) return;
        setResults(matches);
        setReadError("");
      },
      (failure: unknown) => {
        if (read === reads.current) {
          setReadError(failure instanceof Error ? failure.message : String(failure));
        }
      },
    );
    return () => {
      if (read === reads.current) reads.current += 1;
    };
  }, [open, album, artist, version, online, reread]);
  useLayoutEffect(() => {
    if (panel === undefined) backTo.current?.focus();
    else document.getElementById(title)?.focus();
  }, [panel, title]);
  const matches = new Map(skips.map((each) => [each.track_id, each]));
  for (const found of results) {
    const skipped = matches.get(found.track_id);
    if (
      skipped !== undefined &&
      resultIsActive(found) &&
      (found.job_id ?? 0) <= (skipped.previous_job_id ?? 0)
    ) {
      continue;
    }
    matches.set(found.track_id, found);
  }
  const picks = songs.flatMap(({ id }) => {
    const result = matches.get(id);
    return result?.state === "ready" && result.choice_job_id != null ? [result.choice_job_id] : [];
  });
  const save = async () => {
    if (saving || picks.length === 0) return;
    setSaving(true);
    setSaveError("");
    try {
      const savedIds = new Set(await api.saveAlbumLyricsPicks(album, artist, picks));
      setResults((prior) =>
        prior.map((row) =>
          savedIds.has(row.track_id) ? { ...row, state: "saved", choice_job_id: null } : row,
        ),
      );
      setSaved(true);
    } catch (failure) {
      setSaveError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      refresh();
      setSaving(false);
    }
  };
  const close = () => {
    if (dialog.current?.open) return;
    opening.close();
    reads.current += 1;
    setResults([]);
    setSkips([]);
    setReadError("");
    setSaveError("");
    setSaved(false);
    setPanel(undefined);
    entry.current?.focus({ preventScroll: true });
  };
  const back = () => {
    setPanel(undefined);
    refresh();
  };
  return (
    <>
      <button
        ref={entry}
        type="button"
        className="secondary outline album-lyrics-action"
        onClick={opening.show}
      >
        <MagicWandIcon aria-hidden />
        {t("Auto-Match lyrics")}
      </button>
      {open && (
        <Modal
          ref={dialog}
          className="album-lyrics-modal"
          labelledBy={title}
          locked={saving || editorLocked}
          onClose={close}
        >
          <SongsCard>
            <section className="songs-panel" hidden={panel !== undefined}>
              <SongsHeading
                id={panel === undefined ? title : undefined}
                title={t("Match lyrics")}
                album={album}
              />
              {why && <p role="status">{why}</p>}
              {opening.phase === "checking" && !why && (
                <p role="status" aria-busy="true">
                  {t("Reading lyrics preferences…")}
                </p>
              )}
              {opening.phase === "starting" && (
                <p role="status" aria-busy="true">
                  {t("Starting Auto-Match…")}
                </p>
              )}
              {opening.phase === "confirm" && !why && (
                <div className="songs-note">
                  <p>
                    {opening.count === 1
                      ? t("Search for lyrics for one saved song?")
                      : t("Search for lyrics for {{count}} saved songs?", {
                          count: opening.count,
                        })}{" "}
                    {t("This may make paid AI calls. Existing lyrics are kept.")}
                  </p>
                  <button
                    type="button"
                    className="fill-button"
                    onClick={opening.confirm}
                    disabled={opening.changed || saving}
                  >
                    {t("Start matching")}
                  </button>
                </div>
              )}
              {opening.changed && (
                <p role="status">
                  {t("The album's songs changed. Reopen Match lyrics to see the current songs.")}
                </p>
              )}
              {opening.error && !opening.changed && <p role="alert">{opening.error}</p>}
              {readError && (
                <div role="status">
                  {t("Could not read lyric search results: {{detail}}", { detail: readError })}{" "}
                  <button type="button" className="link-button" onClick={refresh}>
                    {t("Retry reading results")}
                  </button>
                </div>
              )}
              <ol className="song-rows" role="list">
                {songs.map((track) => {
                  const match = matches.get(track.id);
                  const status = match === undefined ? undefined : feedback(match, t);
                  return (
                    <li key={track.id} className="album-lyrics-song">
                      <SongLyricsButton
                        song={track.title}
                        saved
                        match={status}
                        onOpen={(button) => {
                          backTo.current = button;
                          const pick = status?.choiceJobId;
                          setPanel(pick == null ? { track } : { track, pick });
                        }}
                      />
                      <span>{track.title}</span>
                      <small className="album-lyrics-song-status" aria-hidden="true">
                        {status?.note}
                      </small>
                    </li>
                  );
                })}
              </ol>
              {picks.length > 0 && (
                <footer className="dialog-buttons">
                  <button
                    type="button"
                    className="dialog-button"
                    aria-busy={saving}
                    disabled={saving}
                    onClick={() => void save()}
                  >
                    {t("Save ready lyrics")}
                  </button>
                </footer>
              )}
              {saved && <p role="status">{t("Saved lyrics.")}</p>}
              {saveError && <p role="alert">{t(saveError)}</p>}
            </section>
            {panel !== undefined && (
              <div className="album-lyrics-review">
                {panel.pick === undefined ? (
                  <SongsControlsContext
                    value={{
                      headingId: title,
                      backLabel: "Match lyrics",
                      onBack: back,
                      onDone: back,
                      onLock: setEditorLocked,
                    }}
                  >
                    {lyricsOf(panel.track)}
                  </SongsControlsContext>
                ) : (
                  <AlbumLyricsPick
                    album={album}
                    artist={artist}
                    pick={panel.pick}
                    heading={title}
                    onBack={back}
                    onEdit={() => {
                      setPanel({ track: panel.track });
                    }}
                  />
                )}
              </div>
            )}
          </SongsCard>
        </Modal>
      )}
    </>
  );
}
