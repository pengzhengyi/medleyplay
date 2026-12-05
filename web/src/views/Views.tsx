/**
 * @file Each view of the Library, worked out from the Tracks the page already holds.
 */

import {
  CaretLeftIcon,
  XIcon,
  HeartIcon,
  PlayIcon,
  PlaylistIcon,
  ShuffleIcon,
  PencilSimpleIcon,
} from "@phosphor-icons/react";
import { Fragment, type ReactNode, memo, useMemo, useState } from "react";
import { Trans } from "react-i18next";

import type {
  ArtistNames,
  DownloadUnderWay,
  Mode,
  NameToTidy,
  Playlist,
  ArtistSplits,
  MissingCover,
  MissingDetailReview,
  MissingPhoto,
  SharedName,
  SplitOffers,
  Track,
  WaitingDevice,
} from "../api";
import { type ArtistLinks, NO_LINKS } from "../library/artistLinks";
import { type ArtistProfiles, artistProfiles } from "../library/artistProfileLinks";
import { coverUrl } from "../api";
import { type PreparedPages, playingPageReader } from "../library/playingPages";
import { formatLength, formatLibraryLength, initialOf, lengthFormatter } from "../format";
import {
  type FavoriteGroups,
  albumKey,
  canFavorite,
  favoriteSongsSuggesting,
  isFavoriteAlbum,
  isFavoriteArtist,
} from "../library/favoriteGroups";
import {
  type Album,
  type Artist,
  albumsOf,
  albumYearOf,
  artistsCalled,
  artistsOf,
  downloadedOf,
  favoritesOf,
  fold,
  search,
  albumArtistOf,
  tracksOfAlbum,
  tracksOfArtist,
} from "../library/views";
import { albumUnit, bySong, everyAlbum, inLibraryOrder, songsByFile } from "../library/playOrder";
import { querySaid } from "../library/query";
import { type Words, useWords } from "../locale";
import { type Route, hrefOf, navigate } from "../routes";
import { AlbumAbout } from "./AlbumAbout";
import { KindMarkWithWords } from "./KindMark";
import { AlbumHeading } from "./AlbumHeading";
import { AlbumLyricsAction, ArtistLyricsAction } from "./PageLyricsAction";
import { PictureHeading } from "./PictureHeading";
import { AlbumRatingNote } from "./AlbumRatingNote";
import { ArtistFacts, ArtistPicture } from "./ArtistAbout";
import { AlbumArtistCredit } from "./ArtistCreditLinks";
import { LocalArtistProfiles } from "./artistProfilesContext";
import { Cover } from "./Cover";
import { Downloading } from "./Downloading";
import { StorageFolderLocation } from "./StorageFolderLocation";
import { FavoriteHeart } from "./FavoriteHeart";
import { Hint } from "./Hint";
import { LazyPart } from "./LazyPart";
import { CleanUpView, InsightsView, SettingsView } from "./parts";
import type { Station } from "../library/useStation";
import { RadioView } from "./RadioView";
import { EditArtistButton } from "./EditArtist";
import { KeepDownloaded } from "./KeepDownloaded";
import { type TrackActions, TrackTable } from "./TrackTable";

/** The route id of Favorites, the Playlist of favorites the server keeps for each Account. */
export const FAVORITES = "favorites";

const UNKNOWN_ARTIST = "Unknown artist";
const UNKNOWN_ALBUM = "Unknown album";

/** What every view may show and do. */
export interface ViewProps {
  readonly route: Route;
  readonly tracks: readonly Track[];
  readonly playlists: readonly Playlist[];
  readonly playingId: number | undefined;
  readonly nextId?: number | undefined;
  readonly actions: TrackActions;
  /** Whether the Account may change what the household shares, such as the storage limit. */
  readonly admin: boolean;
  /** Whether medleyplay may contact music sites now, once the server has said. */
  readonly mode: Mode | null;
  /** Show the Mode a check of the network came to. */
  readonly onModeChecked: (mode: Mode) => void;
  /** Called after Settings changes which Tracks an enricher may be asked about. */
  readonly onEnrichersChanged: () => void;
  /** Called after Settings changes how a Track's kind is guessed. */
  readonly onKindsChanged: () => void;
  /** Called after Settings imports or forgets your album ratings. */
  readonly onRatingsChanged?: () => void;
  /** The devices waiting for an admin's answer. */
  readonly waitingDevices: readonly WaitingDevice[];
  /** The Downloads under way, oldest first; none, unless given. */
  readonly downloading?: readonly DownloadUnderWay[];
  readonly cancelDownload: (jobId: number) => Promise<void>;
  readonly dismissFailedDownloads?: (ids: readonly number[]) => Promise<void>;
  readonly videoLookups?: ReactNode;
  /** The station playing, and a way to start one. */
  readonly station: Station;
  readonly accountId: number;
  /** The artists and albums the Account favorited, and ways to change them. */
  readonly favorites: FavoriteGroups;
  /** Favorite the artist written `name`, or not: the one bound to `id`, else the one the name names. */
  readonly onFavoriteArtist: (name: string, favorite: boolean, id?: string) => void;
  readonly onFavoriteAlbum: (artist: string, name: string, favorite: boolean) => void;
  /** Which artist names are one artist, as the household linked them; none, unless given. */
  readonly links?: ArtistLinks;
  /** The Library's artist names and their links, and a way to read them again. */
  readonly artistNames?: { readonly names: ArtistNames; readonly reload: () => void };
  /** The names to tidy, and a way to read them again; none, unless given. */
  readonly namesToTidy?: { readonly names: readonly NameToTidy[]; readonly reload: () => void };
  readonly splitOffers?: { readonly names: SplitOffers; readonly reload: () => void };
  readonly artistSplits?: { readonly names: ArtistSplits; readonly reload: () => void };
  readonly sharedNames?: { readonly names: readonly SharedName[]; readonly reload: () => void };
  readonly missingPhotos?: {
    readonly artists: readonly MissingPhoto[];
    readonly reload: () => void;
    readonly answered: number;
  };
  readonly missingCovers?: {
    readonly albums: readonly MissingCover[];
    readonly reload: () => void;
    readonly answered: number;
    /** Read the songs again once covers found were used, so their albums show them. */
    readonly onUsed?: () => void;
  };
  readonly missingDetailsRevision?: string;
  readonly pageLyrics?: {
    readonly version: string;
    readonly editor: (track: Track) => ReactNode;
  };
  /** How many names wait to be cleaned up. */
  readonly toDo?: number;
}

/** The view `route` names; each route is a view of its own, opening with no filters on. */
export function CurrentView(given: ViewProps) {
  const t = useWords();
  // Search stays one view while its words change, so typing keeps what it has found; the
  // Library stays one view while it shows a song asked for, then drops it from the address.
  const key =
    given.route.view === "search" || given.route.view === "library"
      ? given.route.view
      : given.route.view === "album"
        ? hrefOf({ view: "album", artist: given.route.artist, name: given.route.name })
        : JSON.stringify(given.route);
  const { tracks, links, playingId, nextId } = given;
  const artistNames = given.artistNames?.names;
  const profiles = useMemo(
    () => artistProfiles(tracks, links, artistNames),
    [tracks, links, artistNames],
  );
  const reader = useMemo(() => playingPageReader(tracks, links), [tracks, links]);
  const pages = useMemo(() => reader.prepare(playingId, nextId), [reader, playingId, nextId]);
  const songs = reader.songs;
  const actions = useMemo(
    () => ({
      ...given.actions,
      hasAlbum: (artist: string, name: string) => tracksOfAlbum(songs, artist, name).length > 0,
    }),
    [given.actions, songs],
  );
  return (
    <>
      {[...pages.pictures].map((cover) => (
        <link key={cover} rel="prefetch" as="image" href={coverUrl(cover, "medium")} />
      ))}
      <LocalArtistProfiles value={profiles}>
        <Fragment key={key}>{viewOf({ ...given, actions }, pages, profiles, t)}</Fragment>
      </LocalArtistProfiles>
    </>
  );
}

/** The artist name most of `songs` write, or `undefined` for no songs. */
function mostWritten(songs: readonly Track[]): string | undefined {
  const counts = new Map<string, number>();
  for (const song of songs) {
    counts.set(song.artist, (counts.get(song.artist) ?? 0) + 1);
  }
  return [...counts].reduce<[string, number] | undefined>(
    (best, next) => (best === undefined || next[1] > best[1] ? next : best),
    undefined,
  )?.[0];
}

function viewOf(given: ViewProps, pages: PreparedPages, profiles: ArtistProfiles, t: Words) {
  // A Playlist names its Tracks by id among them all; every other view lists songs.
  const props = {
    ...given,
    tracks: pages.songs,
  };
  const { route } = props;
  switch (route.view) {
    case "library":
      return <LibraryItems {...props} tracks={given.tracks} />;
    case "radio":
      return (
        <RadioView
          tracks={props.tracks}
          station={props.station}
          onPlayAll={props.actions.onPlayAll}
          accountId={props.accountId}
          favorites={props.favorites}
        />
      );
    case "insights":
      return (
        <LazyPart doing="Loading…">
          <InsightsView.Component
            tracks={given.tracks}
            onPlay={props.actions.onPlay}
            toDo={props.toDo ?? 0}
          />
        </LazyPart>
      );
    case "artists":
      return <Artists tracks={props.tracks} favorites={props.favorites} links={props.links} />;
    case "artist": {
      // A link by a name alone that names several artists, as links once were, asks which.
      const called =
        route.id === undefined ? profiles.namedByRoute(route.name)?.artist_ids : undefined;
      const choices =
        called !== undefined && called.length > 1 && props.links !== undefined
          ? artistsCalled(props.tracks, props.links, called)
          : [];
      if (choices.length > 1) {
        return (
          <>
            <ViewHeading
              title={t("Which {{name}}?", { name: route.name })}
              back={{ view: "artists" }}
              backLabel={t("Artists")}
            >
              {t("{{count}} artists go by this name", { count: choices.length })}
            </ViewHeading>
            <ArtistList
              artists={choices}
              favorites={props.favorites}
              links={props.links}
              label={t("Artists called {{name}}", { name: route.name })}
            />
          </>
        );
      }
      // A page opened by an artist's id shows its songs by the name most of them write.
      const { name, songs } = pages.artist(route.name, route.id);
      // Another artist called the name than its first has its own songs, kept by its id.
      const links = props.links ?? NO_LINKS;
      const namesake = route.id !== undefined && links.isNamesake(route.id);
      const known = props.artistNames?.names;
      const group = links.groupOfBound(name, route.id);
      const named = profiles.namedByRoute(name);
      const profileId = route.id ?? ((called?.length ?? 0) <= 1 ? links.idOf(name) : undefined);
      const current =
        profileId !== undefined && songs.some((song) => song.artist_ids.includes(profileId));
      const libraryId =
        known?.profiles !== undefined && !profiles.namesNobody(name) && current
          ? profileId
          : undefined;
      const profile = libraryId === undefined ? undefined : known?.profiles?.[libraryId];
      const legacy =
        known?.profiles === undefined &&
        (route.id === undefined || current) &&
        !profiles.namesNobody(name);
      const linkedId =
        legacy && group.startsWith("artist:") ? group.slice(7) : profile?.musicbrainz_id;
      const artist = known?.artists.find(({ id }) => id === linkedId);
      const editable =
        libraryId === undefined
          ? artist
          : {
              libraryId,
              known: artist,
              shown_as: profile?.shown_as ?? null,
              about: profile?.about ?? null,
              photo: profile?.photo ?? null,
            };
      const shown = editable?.shown_as ?? name;
      const reload = props.artistNames?.reload;
      const title = shown || t(UNKNOWN_ARTIST);
      return (
        <AlbumPage
          songs={songs}
          playingId={props.playingId}
          actions={props.actions}
          heading={(playPlace) => (
            <PictureHeading
              title={title}
              back={{ view: "artists" }}
              backLabel={t("Artists")}
              playPlace={playPlace}
              className="artist-heading"
              picture={
                <ArtistPicture
                  key={libraryId ?? artist?.id ?? name}
                  name={shown || UNKNOWN_ARTIST}
                  songs={songs}
                  artist={artist}
                  libraryArtistId={libraryId}
                  profile={profile}
                  onPhotoUsed={name === "" ? undefined : reload}
                />
              }
              heart={
                canFavorite(name) &&
                (route.id === undefined || current) && (
                  <FavoriteHeart
                    kind="artist"
                    name={shown}
                    favorite={isFavoriteArtist(props.favorites, name, route.id)}
                    onChange={(favorite) => {
                      props.onFavoriteArtist(name, favorite, route.id);
                    }}
                    loved={favoriteSongsSuggesting(songs)}
                    suggestionKey={`${String(props.accountId)}:artist:${
                      namesake ? (route.id ?? "") : fold(name.trim())
                    }`}
                  />
                )
              }
              edit={
                editable !== undefined &&
                reload !== undefined && (
                  <EditArtistButton
                    key={libraryId ?? artist?.id}
                    artist={editable}
                    written={mostWritten(songs) ?? name}
                    onChanged={reload}
                  />
                )
              }
              action={
                libraryId !== undefined &&
                props.pageLyrics !== undefined && (
                  <ArtistLyricsAction
                    key={`${String(props.accountId)}:${libraryId}`}
                    artistId={libraryId}
                    name={title}
                    accountId={props.accountId}
                    songs={given.tracks}
                    online={props.mode?.online !== false}
                    version={props.pageLyrics.version}
                  />
                )
              }
            >
              {name !== "" && (
                <ArtistFacts
                  name={shown}
                  artist={artist}
                  note={profile?.about}
                  toLink={
                    !namesake && named !== undefined && !named.linked && named.look_up === "yes"
                  }
                />
              )}
            </PictureHeading>
          )}
          empty={<p className="empty">{t("No songs by this artist are in your Library now.")}</p>}
        />
      );
    }
    case "albums":
      return (
        <Albums
          tracks={props.tracks}
          favorites={props.favorites}
          actions={props.actions}
          artist={route.artist}
          links={props.links}
        />
      );
    case "album": {
      const { songs, file, cover } = pages.album(route.artist, route.name);
      const { onEditAlbum } = props.actions;
      return (
        <AlbumPage
          songs={songs}
          playingId={props.playingId}
          actions={props.actions}
          heading={(playPlace) => (
            <AlbumHeading
              title={route.name || t(UNKNOWN_ALBUM)}
              lyrics={{ artist: route.artist, album: route.name }}
              artist={
                route.artist.trim() === "" ? (
                  t(UNKNOWN_ARTIST)
                ) : (
                  <AlbumArtistCredit name={route.artist} songs={songs} />
                )
              }
              year={albumYearOf(songs)}
              back={{ view: "albums" }}
              backLabel={t("Albums")}
              playPlace={playPlace}
              cover={
                <AlbumAbout
                  album={route.name}
                  artist={route.artist}
                  onCloseRequestedEditor={
                    route.editCover
                      ? () => {
                          navigate(
                            { view: "album", artist: route.artist, name: route.name },
                            { replace: true },
                          );
                        }
                      : undefined
                  }
                  // A split file's songs share its cover, so the file is what changes.
                  songs={file === undefined ? songs : [file]}
                  cover={cover}
                  {...(route.name === ""
                    ? {}
                    : {
                        onUse: props.actions.onUseAlbumCover,
                        onUpload: props.actions.onUploadAlbumCover,
                      })}
                />
              }
              note={<AlbumRatingNote artist={route.artist} album={route.name} />}
              heart={
                canFavorite(route.name) && (
                  <FavoriteHeart
                    kind="album"
                    name={route.name}
                    favorite={isFavoriteAlbum(props.favorites, route.artist, route.name)}
                    onChange={(favorite) => {
                      props.onFavoriteAlbum(route.artist, route.name, favorite);
                    }}
                    loved={favoriteSongsSuggesting(songs)}
                    suggestionKey={`${String(props.accountId)}:album:${albumKey(route.artist, route.name)}`}
                  />
                )
              }
              edit={
                songs.length > 0 &&
                (file !== undefined || onEditAlbum !== undefined) && (
                  <Hint name={t("Edit details")} keys={[]}>
                    <button
                      type="button"
                      className="secondary outline edit-heading"
                      aria-label={t("Edit details")}
                      onClick={() => {
                        if (file === undefined) {
                          onEditAlbum?.(songs);
                        } else {
                          props.actions.onEditDetails(file);
                        }
                      }}
                    >
                      <PencilSimpleIcon aria-hidden />
                    </button>
                  </Hint>
                )
              }
              action={
                props.pageLyrics !== undefined &&
                route.name !== "" &&
                songs.length > 0 && (
                  <AlbumLyricsAction
                    key={props.accountId}
                    accountId={props.accountId}
                    album={route.name}
                    artist={route.artist}
                    songs={songs.filter((track) => track.kind === "song")}
                    online={props.mode?.online !== false}
                    version={props.pageLyrics.version}
                    lyricsOf={props.pageLyrics.editor}
                  />
                )
              }
            />
          )}
          empty={<p className="empty">{t("No songs from this album are in your Library now.")}</p>}
        />
      );
    }
    case "downloaded": {
      const shown = downloadedOf(props.tracks);
      const dismiss = props.dismissFailedDownloads;
      return (
        <Songs
          title={t("Downloaded")}
          railNamed
          {...props}
          actions={{ ...props.actions, dismissFailedDownloads: dismiss }}
          about={
            <>
              <StorageFolderLocation />
              {given.videoLookups}
              <Downloading
                downloads={given.downloading ?? []}
                tracks={given.tracks}
                admin={given.admin}
                accountId={given.accountId}
                cancelDownload={given.cancelDownload}
              />
              {dismiss !== undefined && <DismissFailedDownloads tracks={shown} dismiss={dismiss} />}
            </>
          }
          empty={
            <p className="empty">
              {t(
                "Nothing is downloaded yet. A song you add from a music site shows here as soon as it is added, while it downloads and after.",
              )}
            </p>
          }
        >
          {shown}
        </Songs>
      );
    }
    case "playlists":
      return <Playlists tracks={given.tracks} playlists={props.playlists} />;
    case "playlist":
      return <PlaylistView {...props} tracks={given.tracks} id={route.id} />;
    case "search":
      return <SearchResults {...props} query={route.query} />;
    case "settings":
      return (
        <LazyPart doing="Loading…">
          <SettingsView.Component
            admin={props.admin}
            route={route}
            mode={props.mode}
            onModeChecked={props.onModeChecked}
            onEnrichersChanged={props.onEnrichersChanged}
            onKindsChanged={props.onKindsChanged}
            onRatingsChanged={props.onRatingsChanged}
            waitingDevices={props.waitingDevices}
          />
        </LazyPart>
      );
    case "clean-up":
      return (
        <LazyPart doing="Loading…">
          <CleanUpView.Component
            admin={props.admin}
            tidy={props.namesToTidy ?? { names: [], reload: () => undefined }}
            artistNames={props.artistNames}
            // A split file may be all that writes a name, so its songs' names are tidied through it.
            tracks={given.tracks}
            {...(props.splitOffers === undefined ? {} : { splits: props.splitOffers })}
            {...(props.artistSplits === undefined ? {} : { artistSplits: props.artistSplits })}
            {...(props.sharedNames === undefined ? {} : { sharedNames: props.sharedNames })}
            {...(props.missingPhotos === undefined ? {} : { missingPhotos: props.missingPhotos })}
            {...(props.missingCovers === undefined ? {} : { missingCovers: props.missingCovers })}
            {...(props.missingDetailsRevision === undefined
              ? {}
              : {
                  missingDetails: {
                    revision: props.missingDetailsRevision,
                    onEdit: (trackId: number, review?: MissingDetailReview) => {
                      const track = given.tracks.find((each) => each.id === trackId);
                      if (track === undefined) return;
                      if (review === undefined) props.actions.onEditDetails(track);
                      else props.actions.onEditDetails(track, review);
                    },
                  },
                })}
            {...(props.actions.onUseAlbumCover === undefined ||
            props.actions.onUploadAlbumCover === undefined
              ? {}
              : {
                  albumCovers: {
                    onUse: props.actions.onUseAlbumCover,
                    onUpload: props.actions.onUploadAlbumCover,
                  },
                })}
            onEditSongs={(trackId) => {
              const file = props.tracks.find((track) => track.id === trackId);
              if (file !== undefined) {
                props.actions.onEditSongs(file);
              }
            }}
          />
        </LazyPart>
      );
  }
}

const EMPTY_LIBRARY = <NoMusic />;

/** Every song and album, a split file's songs folded under it. */
function LibraryItems({ tracks, playingId, actions, route, links }: ViewProps) {
  const t = useWords();
  const items = useMemo(() => tracks.filter((track) => track.segment_of === null), [tracks]);
  const songsIn = useMemo(() => songsByFile(tracks), [tracks]);
  const length = useMemo(() => {
    const played = inLibraryOrder(items, songsIn);
    const albums = items.filter((track) => track.kind === "album").length;
    return formatLibraryLength(albums, bySong(played).length, durationOf(played), t);
  }, [items, songsIn, t]);
  return (
    <>
      <ViewHeading title={t("Library")} railNamed>
        {items.length > 0 && length}
      </ViewHeading>
      <TrackTable
        tracks={items}
        songsIn={songsIn}
        playingId={playingId}
        actions={actions}
        empty={EMPTY_LIBRARY}
        focus={route.view === "library" ? route.focus : undefined}
        onFocused={showFocused}
        asked={
          route.view === "library" && (route.artist !== undefined || route.group !== undefined)
            ? {
                ...(route.artist !== undefined && {
                  artist: namesOf(tracksOfArtist(tracks, route.artist, links)),
                }),
                ...(route.group !== undefined && { group: route.group }),
              }
            : undefined
        }
        onAsked={showFocused}
      />
    </>
  );
}

/**
 * Once the Track asked for is shown, or the filter or grouping asked for is set, the
 * address drops it, so Back or a reload doesn't do it again over the listener's changes.
 */
const showFocused = () => {
  navigate({ view: "library" }, { replace: true });
};

function DismissFailedDownloads({
  tracks,
  dismiss,
}: {
  readonly tracks: readonly Track[];
  readonly dismiss: (ids: readonly number[]) => Promise<void>;
}) {
  const words = useWords();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const jobs = [
    ...new Set(tracks.flatMap(({ download_failure_job_id: id }) => (id === null ? [] : [id]))),
  ];
  if (jobs.length === 0) return null;
  return (
    <div className="failed-download-actions">
      {error !== "" && <span role="alert">{error}</span>}
      <button
        type="button"
        className="text"
        title={words("Songs stay in your Library.")}
        aria-busy={busy}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError("");
          dismiss(jobs)
            .catch((failure: unknown) => {
              setError(failure instanceof Error ? failure.message : String(failure));
            })
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        {words("Dismiss all failed downloads")}
      </button>
    </div>
  );
}

/** A heading, and Tracks in the song table. */
function Songs({
  title,
  railNamed,
  subtitle,
  subtitleTo,
  back,
  backLabel,
  heart,
  edit,
  about,
  children,
  empty,
  playingId,
  actions,
}: Omit<ViewProps, "tracks" | "route" | "playlists" | "admin" | "onEnrichersChanged"> & {
  readonly title: string;
  readonly railNamed?: boolean | undefined;
  /** Who the view is by, under its title; a route to their page makes it a link. */
  readonly subtitle?: string | undefined;
  readonly subtitleTo?: Route | undefined;
  readonly back?: Route;
  readonly backLabel?: string;
  /** A heart beside the title, for an artist or album that can be a favorite. */
  readonly heart?: ReactNode;
  /** A way to edit what the page is of, beside the title. */
  readonly edit?: ReactNode;
  /** What you said of the artist or album, shown under the heading. */
  readonly about?: ReactNode;
  readonly children: readonly Track[];
  readonly empty: ReactNode;
}) {
  const t = useWords();
  return (
    <>
      <ViewHeading
        title={title}
        railNamed={railNamed}
        subtitle={subtitle}
        subtitleTo={subtitleTo}
        back={back}
        backLabel={backLabel}
        heart={heart}
        edit={edit}
      >
        {children.length > 0 && formatLength(children.length, durationOf(children), t)}
      </ViewHeading>
      {about}
      <TrackTable tracks={children} playingId={playingId} actions={actions} empty={empty} />
    </>
  );
}

/**
 * An album's page: its heading, then its songs, then how many there are and how long they
 * last. Play and Shuffle sit in the heading but play what the table shows.
 */
function AlbumPage({
  songs,
  playingId,
  actions,
  heading,
  empty,
}: {
  readonly songs: readonly Track[];
  readonly playingId: number | undefined;
  readonly actions: TrackActions;
  /** The heading, given where its Play and Shuffle go. */
  readonly heading: (playPlace: (place: HTMLDivElement | null) => void) => ReactNode;
  readonly empty: ReactNode;
}) {
  const t = useWords();
  const [playPlace, setPlayPlace] = useState<HTMLDivElement | null>(null);
  return (
    <>
      {heading(setPlayPlace)}
      <TrackTable
        tracks={songs}
        playingId={playingId}
        actions={actions}
        empty={empty}
        playAllIn={playPlace}
      />
      {songs.length > 0 && (
        <p className="album-length">{formatLength(songs.length, durationOf(songs), t)}</p>
      )}
    </>
  );
}

function ViewHeading({
  title,
  railNamed,
  subtitle,
  subtitleTo,
  back,
  backLabel,
  heart,
  edit,
  children,
}: {
  readonly title: string;
  readonly railNamed?: boolean | undefined;
  readonly subtitle?: string | undefined;
  /** The page of who `subtitle` names, making it a link. */
  readonly subtitleTo?: Route | undefined;
  readonly back?: Route | undefined;
  readonly backLabel?: string | undefined;
  readonly heart?: ReactNode;
  readonly edit?: ReactNode;
  readonly children?: ReactNode;
}) {
  const beside = [heart, edit].some((each) => each !== undefined && each !== false);
  // A view headed by its rail name; a minimized rail's menu says it already.
  const named = railNamed ? true : undefined;
  return (
    <header className="view-heading">
      {back !== undefined && (
        <a className="back" href={hrefOf(back)}>
          <CaretLeftIcon weight="bold" aria-hidden />
          {backLabel}
        </a>
      )}
      {beside ? (
        <div className="view-title">
          <h2 className="section" data-rail-named={named}>
            {title}
          </h2>
          {heart}
          {edit}
        </div>
      ) : (
        <h2 className="section" data-rail-named={named}>
          {title}
        </h2>
      )}
      {subtitle !== undefined && (
        <p className="subtitle">
          {subtitleTo === undefined ? subtitle : <a href={hrefOf(subtitleTo)}>{subtitle}</a>}
        </p>
      )}
      {children !== undefined && children !== false && <p className="meta">{children}</p>}
    </header>
  );
}

function Artists({
  tracks,
  favorites,
  links,
}: {
  readonly tracks: readonly Track[];
  readonly favorites: FavoriteGroups;
  readonly links: ArtistLinks | undefined;
}) {
  const t = useWords();
  const artists = useMemo(() => artistsOf(tracks, links), [tracks, links]);
  return (
    <>
      <ViewHeading title={t("Artists")} railNamed>
        {artists.length > 0 && t("{{count}} artists", { count: artists.length })}
      </ViewHeading>
      {artists.length === 0 ? (
        <NoMusic />
      ) : (
        <ArtistList artists={artists} favorites={favorites} links={links} />
      )}
    </>
  );
}

const ArtistList = memo(function ArtistList({
  artists,
  favorites,
  links = NO_LINKS,
  label,
}: {
  readonly artists: readonly Artist[];
  readonly favorites: FavoriteGroups;
  readonly links: ArtistLinks | undefined;
  readonly label?: string;
}) {
  const t = useWords();
  const lengthOf = lengthFormatter(t);
  return (
    <ul className="groups" aria-label={label ?? t("Artists")}>
      {artists.map((artist) => (
        <li
          key={artist.id ?? artist.link}
          className={isFavoriteArtist(favorites, artist.link, artist.id) ? "favorite" : ""}
        >
          <a
            href={hrefOf({
              view: "artist",
              name: artist.link,
              ...(artist.id !== undefined && { id: artist.id }),
            })}
          >
            <span className="tile-frame">
              <Cover
                size="medium"
                cover={links.photoOf(links.groupOfBound(artist.link, artist.id), artist.id)}
                className="avatar"
              >
                {initialOf(artist.name)}
              </Cover>
              {isFavoriteArtist(favorites, artist.link, artist.id) && <FavoriteBadge />}
            </span>
            <span className="group-name">{artist.name || t(UNKNOWN_ARTIST)}</span>
            {artist.onAlbum !== undefined && (
              <span className="group-meta group-album">
                {t("on {{album}}", { album: artist.onAlbum })}
              </span>
            )}
            <span className="group-meta">{lengthOf(artist.count, artist.durationMs)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
});

function Albums({
  tracks,
  favorites,
  actions,
  artist,
  links,
}: {
  readonly tracks: readonly Track[];
  readonly favorites: FavoriteGroups;
  readonly actions: TrackActions;
  /** Show only the albums this artist sings on, by any name it goes by. */
  readonly artist?: string | undefined;
  readonly links?: ArtistLinks | undefined;
}) {
  const t = useWords();
  const allAlbums = useMemo(() => albumsOf(tracks), [tracks]);
  const albums = useMemo(() => {
    if (artist === undefined) {
      return allAlbums;
    }
    const sung = new Set(
      tracksOfArtist(tracks, artist, links).map((track) =>
        albumKeyOf(albumArtistOf(track), track.album),
      ),
    );
    return allAlbums.filter((album) => sung.has(albumKeyOf(album.artist, album.name)));
  }, [allAlbums, tracks, artist, links]);
  // Each album plays whole, in its track order, in the order the albums are listed.
  const playable = useMemo(
    () => everyAlbum(tracks.filter((track) => track.availability === "ok")),
    [tracks],
  );
  return (
    <>
      <ViewHeading title={t("Albums")} railNamed>
        {albums.length > 0 && t("{{count}} albums", { count: albums.length })}
      </ViewHeading>
      {albums.length > 0 && (
        <div className="play-all">
          <button
            type="button"
            aria-label={t("Play every album")}
            disabled={playable.length === 0}
            onClick={() => {
              actions.onPlayAll(playable, false, albumUnit);
            }}
          >
            <PlayIcon weight="fill" aria-hidden />
            {t("Play")}
          </button>
          <button
            type="button"
            className="secondary"
            aria-label={t("Shuffle the albums")}
            title={t("Each album plays whole, in its order")}
            disabled={playable.length === 0}
            onClick={() => {
              actions.onPlayAll(playable, true, albumUnit);
            }}
          >
            <ShuffleIcon weight="bold" aria-hidden />
            {t("Shuffle")}
          </button>
        </div>
      )}
      {artist !== undefined && (
        <div className="filters-on">
          <span className="filtered-count" role="status">
            {t("{{shown}} of {{total}} albums", {
              shown: albums.length,
              total: allAlbums.length,
            })}
          </span>
          <a
            className="chip"
            href={hrefOf({ view: "albums" })}
            aria-label={t("Remove the filter Artist: {{artist}}", { artist })}
          >
            {t("{{field}}: {{value}}", { field: t("Artist"), value: artist })}
            <XIcon weight="bold" aria-hidden />
          </a>
        </div>
      )}
      {albums.length > 0 ? (
        <AlbumList albums={albums} favorites={favorites} deferOffscreen />
      ) : allAlbums.length > 0 ? (
        <p className="empty">{t("No albums match this artist filter.")}</p>
      ) : (
        <NoMusic />
      )}
    </>
  );
}

/** The names `tracks` write their artist by, each once, most written first. */
function namesOf(tracks: readonly Track[]): string[] {
  const counts = new Map<string, number>();
  for (const track of tracks) {
    counts.set(track.artist, (counts.get(track.artist) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

/** An album's key: its artist and name, compared folded. */
const albumKeyOf = (artist: string, name: string) => fold(`${artist}\n${name}`);

const AlbumList = memo(function AlbumList({
  albums,
  favorites,
  deferOffscreen = false,
}: {
  readonly albums: readonly Album[];
  readonly favorites: FavoriteGroups;
  readonly deferOffscreen?: boolean;
}) {
  const t = useWords();
  const lengthOf = lengthFormatter(t);
  return (
    <ul className={deferOffscreen ? "groups deferred-gallery" : "groups"} aria-label={t("Albums")}>
      {albums.map((album) => {
        const favorite = isFavoriteAlbum(favorites, album.artist, album.name);
        return (
          <li key={`${album.artist}\n${album.name}`} className={favorite ? "favorite" : ""}>
            <a href={hrefOf({ view: "album", artist: album.artist, name: album.name })}>
              <span className="tile-frame">
                <Cover size="medium" cover={album.cover} className="cover-tile">
                  {initialOf(album.name)}
                </Cover>
                {favorite && <FavoriteBadge />}
              </span>
              <span className="group-name">
                <KindMarkWithWords
                  t={t}
                  kind="album"
                  reason="named"
                  lyrics={{ artist: album.artist, album: album.name }}
                  besideTitle
                />
                {album.name || t(UNKNOWN_ALBUM)}
              </span>
              <span className="group-meta">
                {t("{{artist}}, {{length}}", {
                  artist: album.artist || t(UNKNOWN_ARTIST),
                  length: lengthOf(album.count, album.durationMs),
                })}
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
});

/** A favorite artist's or album's mark on its tile. */
function FavoriteBadge() {
  const t = useWords();
  return (
    <span className="favorite-badge" title={t("Favorite")}>
      <HeartIcon weight="fill" aria-hidden />
      <span className="visually-hidden">{t("Favorite")}</span>
    </span>
  );
}

function Playlists({
  tracks,
  playlists,
}: {
  readonly tracks: readonly Track[];
  readonly playlists: readonly Playlist[];
}) {
  const t = useWords();
  // Favorites is worked out from the hearts here, so a heart counts at once.
  const favorites = favoritesOf(tracks);
  return (
    <>
      <ViewHeading title={t("Playlists")} railNamed />
      <ul className="groups" aria-label={t("Playlists")}>
        {playlists.some((playlist) => playlist.builtin === FAVORITES) && (
          <li>
            <a href={hrefOf({ view: "playlist", id: FAVORITES })}>
              <span className="cover-tile favorites" aria-hidden>
                <HeartIcon weight="fill" />
              </span>
              <span className="group-name">{t("Favorites")}</span>
              <span className="group-meta">
                {formatLength(favorites.length, durationOf(favorites), t)}
              </span>
            </a>
          </li>
        )}
        {ownPlaylists(playlists).map((playlist) => {
          const held = tracksOfPlaylist(tracks, playlist);
          const length = formatLength(held.length, durationOf(held), t);
          return (
            <li key={playlist.id}>
              <a href={hrefOf({ view: "playlist", id: playlist.id })}>
                <span className="cover-tile" aria-hidden>
                  <PlaylistIcon weight="duotone" />
                </span>
                <span className="group-name">{playlist.name}</span>
                <span className="group-meta">
                  {playlist.unreadable !== ""
                    ? t("Smart playlist rules unavailable")
                    : playlist.rules === null
                      ? length
                      : t("Smart, {{length}}", { length })}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function PlaylistView({ id, ...props }: ViewProps & { readonly id: string }) {
  const t = useWords();
  const playlist = props.playlists.find((each) => each.id === id);
  // The switch shows once the Playlist is read; Favorites' is the Playlist the server keeps.
  const keepOf = (shown: Playlist | undefined) => {
    const change = props.actions.onKeepDownloaded;
    return shown === undefined || change === undefined ? undefined : (
      <KeepDownloaded playlist={shown} onChange={change} />
    );
  };
  if (id === FAVORITES || playlist?.builtin === FAVORITES) {
    return (
      <Songs
        title={t("Favorites")}
        back={{ view: "playlists" }}
        backLabel={t("Playlists")}
        {...props}
        about={keepOf(playlist ?? props.playlists.find((each) => each.builtin === FAVORITES))}
        empty={
          <p className="empty">{t("No favorites yet. Tap a song's heart to keep it here.")}</p>
        }
      >
        {favoritesOf(props.tracks)}
      </Songs>
    );
  }
  if (playlist === undefined) {
    return (
      <>
        <ViewHeading
          title={t("Playlist")}
          back={{ view: "playlists" }}
          backLabel={t("Playlists")}
        />
        <p className="empty">{t("This Playlist isn't here any more.")}</p>
      </>
    );
  }
  if (playlist.unreadable !== "") {
    const version = /^The rules are version (\d+), newer than this server reads\.$/u.exec(
      playlist.unreadable,
    )?.[1];
    return (
      <>
        <ViewHeading
          title={playlist.name}
          back={{ view: "playlists" }}
          backLabel={t("Playlists")}
        />
        <p className="empty" role="status">
          {version === undefined
            ? t("The smart playlist's rules could not be read. {{detail}}", {
                detail: playlist.unreadable,
              })
            : t("The rules are version {{version}}, newer than this server reads.", { version })}
        </p>
        {keepOf(playlist)}
      </>
    );
  }
  return (
    <Songs
      title={playlist.name}
      back={{ view: "playlists" }}
      backLabel={t("Playlists")}
      {...props}
      about={keepOf(playlist)}
      empty={<p className="empty">{t("This Playlist has no songs yet.")}</p>}
    >
      {tracksOfPlaylist(props.tracks, playlist)}
    </Songs>
  );
}

function SearchResults({ query, ...props }: ViewProps & { readonly query: string }) {
  const t = useWords();
  const found = useMemo(
    () => search(props.tracks, query, props.links),
    [props.tracks, query, props.links],
  );
  const said = querySaid(query, t);
  if (said === "") {
    return (
      <>
        <ViewHeading title={t("Search")} />
        <p className="empty">
          {t("Type a song, an artist, or an album to find it in your Library.")}
        </p>
      </>
    );
  }
  const nothing =
    found.tracks.length === 0 && found.artists.length === 0 && found.albums.length === 0;
  return (
    <>
      <ViewHeading title={t("Results for {{query}}", { query: said })} />
      {nothing && (
        <p className="empty">{t("Nothing in your Library matches {{query}}.", { query: said })}</p>
      )}
      {found.artists.length > 0 && (
        <section aria-label={t("Artists found")}>
          <h3 className="found">{t("Artists")}</h3>
          <ArtistList artists={found.artists} favorites={props.favorites} links={props.links} />
        </section>
      )}
      {found.albums.length > 0 && (
        <section aria-label={t("Albums found")}>
          <h3 className="found">{t("Albums")}</h3>
          <AlbumList albums={found.albums} favorites={props.favorites} />
        </section>
      )}
      {found.tracks.length > 0 && (
        <section aria-label={t("Songs found")}>
          <h3 className="found">{t("Songs")}</h3>
          <TrackTable
            tracks={found.tracks}
            playingId={props.playingId}
            actions={props.actions}
            empty={null}
          />
        </section>
      )}
    </>
  );
}

const NO_MUSIC =
  "No music yet. An admin adds a music folder of your own in <api>the API</api>, and its songs appear here.";

function NoMusic() {
  const t = useWords();
  return (
    <p className="empty">
      <Trans
        t={t}
        i18nKey={NO_MUSIC}
        defaults={NO_MUSIC}
        components={{ api: <a href="/docs">API</a> }}
      />
    </p>
  );
}

/** Return the Account's own Playlists, leaving out the ones the server keeps. */
function ownPlaylists(playlists: readonly Playlist[]): Playlist[] {
  return playlists.filter((playlist) => playlist.builtin === null);
}

/** Return a Playlist's Tracks the page holds, in its order, a Track as often as it appears. */
function tracksOfPlaylist(tracks: readonly Track[], playlist: Playlist): Track[] {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  return playlist.track_ids.flatMap((id) => {
    const track = byId.get(id);
    return track === undefined ? [] : [track];
  });
}

function durationOf(tracks: readonly Track[]): number {
  return tracks.reduce((total, track) => total + (track.duration_ms ?? 0), 0);
}
