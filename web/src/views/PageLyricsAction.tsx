/** @file Review or save Auto-Match picks for the saved songs of an album or artist. */

import { MagicWandIcon } from "@phosphor-icons/react";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  api,
  type LyricsMatch,
  type LyricsMatchPage,
  type LyricsRosterSong,
  type Track,
} from "../api";
import { useWords } from "../locale";
import { PageLyricsPick } from "./PageLyricsPick";
import { SongLyricsButton } from "./AlbumLyricsMatch";
import { Modal } from "./Modal";
import { useAiSetUp } from "./aiSetUp";
import { SongsCard, SongsHeading } from "./SongsCard";
import { SongsControlsContext } from "./songsControls";
import { feedback } from "./useAlbumLyricsMatch";
import { usePageLyricsOpening } from "./usePageLyricsOpening";

const MAX_SONGS = 300;

function resultIsActive(match: LyricsMatch): boolean {
  return match.state === "searching" || match.state === "choosing" || match.state === "waiting";
}

interface ActionProps {
  readonly accountId: number;
  readonly songs: readonly Track[];
  readonly version: string;
  readonly online: boolean;
  readonly lyricsOf: (song: Track) => ReactNode;
}

export function AlbumLyricsAction({
  album,
  artist,
  ...props
}: ActionProps & { readonly album: string; readonly artist: string }) {
  const page = useMemo((): LyricsMatchPage => ({ kind: "album", album, artist }), [album, artist]);
  return <PageLyricsAction {...props} page={page} name={album} />;
}

export function ArtistLyricsAction({
  artistId,
  name,
  ...props
}: Omit<ActionProps, "lyricsOf"> & { readonly artistId: string; readonly name: string }) {
  const page = useMemo((): LyricsMatchPage => ({ kind: "artist", id: artistId }), [artistId]);
  return <PageLyricsAction {...props} page={page} name={name} />;
}

const songIds = (songs: readonly LyricsRosterSong[]) =>
  songs.map(({ id }) => id).sort((a, b) => a - b);

function PageLyricsAction({
  page,
  name,
  accountId,
  songs,
  version,
  online,
  lyricsOf,
}: Omit<ActionProps, "lyricsOf"> & {
  readonly page: LyricsMatchPage;
  readonly name: string;
  readonly lyricsOf?: ActionProps["lyricsOf"];
}) {
  const t = useWords();
  const ai = useAiSetUp();
  const dialog = useRef<HTMLDialogElement>(null);
  const entry = useRef<HTMLButtonElement>(null);
  const title = useId();
  const backTo = useRef<HTMLButtonElement>(null);
  const reads = useRef(0);
  const [results, setResults] = useState<readonly LyricsMatch[]>([]);
  const [roster, setRoster] = useState<readonly LyricsRosterSong[]>();
  const [skips, setSkips] = useState<readonly LyricsMatch[]>([]);
  const [reread, setReread] = useState(0);
  const [readError, setReadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorLocked, setEditorLocked] = useState(false);
  const [panel, setPanel] = useState<{
    readonly track: Track | undefined;
    readonly pick?: number;
  }>();
  const artist = page.kind === "artist";
  const displayed = artist ? roster : songs;
  const artistCatalog = artist ? songs : undefined;
  const ids = displayed === undefined ? [] : songIds(displayed);
  const rosterChanged = artist
    ? t("The artist's songs changed. Reopen Match lyrics to see the current songs.")
    : t("The album's songs changed. Reopen Match lyrics to see the current songs.");
  const why =
    displayed === undefined
      ? ""
      : ids.length === 0
        ? artist
          ? t("There are no saved songs by this artist.")
          : t("Split into songs first.")
        : ids.length > MAX_SONGS
          ? artist
            ? t("An artist can have at most 300 songs to Auto-Match. Match by album instead.")
            : t("An album can have at most 300 songs to Auto-Match.")
          : !online
            ? t("Go Online to auto-match lyrics.")
            : ai.missing
              ? ai.why
              : "";
  const refresh = () => {
    reads.current += 1;
    setReread((count) => count + 1);
  };
  const opening = usePageLyricsOpening(
    page,
    accountId,
    ids,
    why,
    rosterChanged,
    dialog,
    (matches) => {
      setSkips(matches.filter(({ job_id, state }) => job_id === null && state === "skipped"));
      refresh();
    },
  );
  const { open, showRoster } = opening;
  const local = useMemo(
    () => new Map(open && !artist ? songs.map((song) => [song.id, song]) : []),
    [open, songs, artist],
  );
  useEffect(() => {
    if (!open) return;
    const read = ++reads.current;
    api.pageLyricsMatches(page).then(
      ({ matches, songs: savedSongs }) => {
        if (read !== reads.current) return;
        if (savedSongs !== undefined) {
          setRoster(savedSongs);
          showRoster(songIds(savedSongs));
        }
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
  }, [open, page, showRoster, version, online, artistCatalog, reread]);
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
  const picks = (displayed ?? []).flatMap(({ id }) => {
    const result = matches.get(id);
    return result?.state === "ready" && result.choice_job_id != null ? [result.choice_job_id] : [];
  });
  const save = async () => {
    if (saving || picks.length === 0) return;
    setSaving(true);
    setSaveError("");
    try {
      const savedIds = new Set(await api.savePageLyricsPicks(page, picks));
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
    setRoster(undefined);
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
            <section className="songs-panel dialog-layout" hidden={panel !== undefined}>
              <div className="dialog-body">
                <SongsHeading
                  id={panel === undefined ? title : undefined}
                  title={t("Match lyrics")}
                  album={name}
                />
                {why && <p role="status">{why}</p>}
                {opening.phase === "checking" && !why && (!artist || !readError) && (
                  <p role="status" aria-busy="true">
                    {artist
                      ? t("Reading the artist's saved songs…")
                      : t("Reading lyrics preferences…")}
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
                {opening.changed && <p role="status">{rosterChanged}</p>}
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
                  {displayed?.map((song) => {
                    const track = local.get(song.id);
                    const match = matches.get(song.id);
                    const status = match === undefined ? undefined : feedback(match, t);
                    const canOpen = track !== undefined || status?.choiceJobId != null;
                    return (
                      <li key={song.id} className="album-lyrics-song">
                        {canOpen ? (
                          <SongLyricsButton
                            song={song.title}
                            saved
                            match={status}
                            onOpen={(button) => {
                              backTo.current = button;
                              const pick = status?.choiceJobId;
                              setPanel(pick == null ? { track } : { track, pick });
                            }}
                          />
                        ) : (
                          <span aria-hidden />
                        )}
                        <span>{song.title}</span>
                        <small
                          className="album-lyrics-song-status"
                          aria-hidden={canOpen}
                          role={canOpen ? undefined : "status"}
                        >
                          {status?.note}
                        </small>
                      </li>
                    );
                  })}
                </ol>
              </div>
              <div className="dialog-actions">
                {saved && <p role="status">{t("Saved lyrics.")}</p>}
                {saveError && <p role="alert">{t(saveError)}</p>}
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
              </div>
            </section>
            {panel !== undefined && (
              <div
                className={
                  panel.pick === undefined && panel.track !== undefined
                    ? "album-lyrics-review dialog-layout"
                    : "album-lyrics-review"
                }
              >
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
                    {panel.track === undefined ? null : lyricsOf?.(panel.track)}
                  </SongsControlsContext>
                ) : (
                  <PageLyricsPick
                    page={page}
                    pick={panel.pick}
                    heading={title}
                    onBack={back}
                    onEdit={
                      panel.track === undefined
                        ? undefined
                        : () => {
                            setPanel({ track: panel.track });
                          }
                    }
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
