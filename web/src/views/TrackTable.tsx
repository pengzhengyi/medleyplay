/**
 * @file The song table: Tracks to sort, rate, and play, drawing only the rows on screen.
 *
 * The one module that knows TanStack Table and TanStack Virtual; the rest of the
 * client hands it Tracks and callbacks. Rows above and below the screen are
 * spacer rows hidden from screen readers, while `aria-rowcount` and
 * `aria-rowindex` count every Track.
 *
 * Given the songs of each split file, it is the Library: each item a row, a split
 * file's songs folded under it, and Play and Shuffle offering to play by album or
 * by song too.
 */

import {
  CaretDownIcon,
  CaretRightIcon,
  CaretUpIcon,
  DownloadSimpleIcon,
  HeartIcon,
  ArrowsInLineVerticalIcon,
  ArrowsOutLineVerticalIcon,
  ListPlusIcon,
  MusicNoteSimpleIcon,
  PlayIcon,
  QueueIcon,
  ShuffleIcon,
  SlidersHorizontalIcon,
  StarIcon,
  VinylRecordIcon,
} from "@phosphor-icons/react";
import {
  type ColumnDef,
  type ColumnFiltersState,
  type ColumnSizingState,
  type ColumnVisibilityState,
  type ExpandedState,
  type FilterFn,
  type GroupingState,
  type Row,
  columnFacetingFeature,
  columnFilteringFeature,
  columnGroupingFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createExpandedRowModel,
  createFacetedRowModel,
  createFilteredRowModel,
  createGroupedRowModel,
  createSortedRowModel,
  rowExpandingFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import {
  type ReactElement,
  type ReactNode,
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import type { CommunityRating, DownloadUnderWay, Playlist, Track } from "../api";
import { formatTime } from "../format";
import { heartTitleOf } from "../heart";
import type { CoverStatus } from "../library/lookups";
import { downloadDetailOf, downloadStateOf } from "../library/downloading";
import { type Words, useFormattingLocale, useWords } from "../locale";
import { albumUnit, byAlbum, bySong, fileUnit, inLibraryOrder } from "../library/playOrder";
import { ratingOf } from "../library/ratings";
import { albumArtistOf } from "../library/views";
import type { UnitOf } from "../player/usePlayer";
import { type LibraryGroup, hrefOf } from "../routes";
import { Cover } from "./Cover";
import type { CoverAlbum } from "./PictureEditor";
import { TrackArtistCredit } from "./ArtistCreditLinks";
import { Hint } from "./Hint";
import { type ChoiceField, genresOf } from "./filterChoices";
import { WHY } from "./unplayable";
import { type FilterField, type Filters, FiltersOn, SongFilters } from "./SongFilters";
import { KindMark } from "./KindMark";
import { DownloadFailed, MoreWays, TrackMenu, type TrackMenuActions } from "./TrackMenu";
import { STATUS_ICONS } from "./statusIcons";

/** What every cell may need: the page's callbacks, which Track is playing, and the songs of files. */
interface Meta {
  readonly t: Words;
  readonly added: Intl.DateTimeFormat;
  readonly actions: TrackActions;
  readonly downloadFailure: ((track: Track) => ReactNode) | undefined;
  readonly playingId: number | undefined;
  /** In the Library, the songs of each split file; elsewhere none. */
  readonly songsIn: ReadonlyMap<number, readonly Track[]> | undefined;
}

const features = tableFeatures({
  rowSortingFeature,
  columnVisibilityFeature,
  columnSizingFeature,
  columnResizingFeature,
  columnFilteringFeature,
  columnFacetingFeature,
  columnGroupingFeature,
  rowExpandingFeature,
  sortedRowModel: createSortedRowModel(),
  filteredRowModel: createFilteredRowModel(),
  facetedRowModel: createFacetedRowModel(),
  groupedRowModel: createGroupedRowModel(),
  expandedRowModel: createExpandedRowModel(),
  tableMeta: {} as Meta,
});

type Column = ColumnDef<typeof features, Track>;

const columnClass = (id: string) => id.replaceAll("_", "-");

const STARS = [1, 2, 3, 4, 5] as const;
// A row with its cover, as measured; rows are measured once on screen.
const ROW_HEIGHT = 54;
/** How long a Track asked for stays lit once shown. */
const LIT_MS = 2500;
const SAVED = "medleyplay.columns.v1";

/** Compare as people read names: by locale, numbers in order, ignoring case. */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byText = (a: Row<typeof features, Track>, b: Row<typeof features, Track>, id: string) =>
  collator.compare(a.getValue<string>(id), b.getValue<string>(id));
const byNumber = (a: Row<typeof features, Track>, b: Row<typeof features, Track>, id: string) =>
  (a.getValue<number | null>(id) ?? -1) - (b.getValue<number | null>(id) ?? -1);
/** Your rating first; the songs you haven't rated by what listeners elsewhere did, below any of yours. */
const ratingKey = (track: Track) =>
  ratingOf(track) ?? (track.community === null ? -2 : track.community.rating / 10 - 1);
const byRating = (a: Row<typeof features, Track>, b: Row<typeof features, Track>) =>
  ratingKey(a.original) - ratingKey(b.original);

/** Each site that rates songs, as the page names it. */
const SOURCES: Readonly<Record<string, string>> = { musicbrainz: "MusicBrainz" };

/** How a rating from elsewhere reads: `MusicBrainz: 3.7 from 24 votes`, saying when it is the album's. */
function heardFrom(community: CommunityRating, t: Words): string {
  const site = SOURCES[community.source] ?? community.source;
  const who = community.of === "album" ? t("{{site}}, the album", { site }) : site;
  const rating = (Math.round(community.rating * 10) / 10).toFixed(1);
  return t("{{source}}: {{rating}} from {{count}} votes", {
    source: who,
    rating,
    count: community.votes,
  });
}

/** How much of the star `stars` a rating from elsewhere fills, to the nearest half. */
function partOf(rating: number, stars: number): "full" | "half" | "none" {
  const halves = Math.round(rating * 2) / 2;
  return halves >= stars ? "full" : halves >= stars - 0.5 ? "half" : "none";
}

type TrackFilter = FilterFn<typeof features, Track>;

/** The text is the value, or one of the values, as an artist's names. */
const isText: TrackFilter = (row, id, value) => {
  const text = row.getValue<string>(id);
  return Array.isArray(value) ? value.includes(text) : text === value;
};
const hasGenre: TrackFilter = (row, id, value) =>
  genresOf(row.getValue<string>(id)).includes(String(value));
const isYear: TrackFilter = (row, id, value) =>
  String(row.getValue<number | null>(id) ?? "") === value;
const isRated: TrackFilter = (row, id, value) => {
  const rating = row.getValue<number | null>(id);
  return value === "unrated" ? rating === null : rating !== null && rating >= Number(value);
};
const isOn: TrackFilter = (row, id) =>
  row.getValue<number | boolean>(id) === 1 || row.getValue(id) === true;

/** The columns a filter of the panel works on. */
const FILTER_COLUMNS: Record<FilterField, string> = {
  kind: "kind",
  artist: "artist",
  album: "album",
  genre: "genre",
  year: "year",
  rating: "rating",
  favorite: "favorite",
  playable: "playable",
};

/** What the table can be grouped by, as the Group by control names it. */
const GROUP_BY: readonly { id: string; label: string }[] = [
  { id: "album", label: "Album" },
  { id: "artist", label: "Artist" },
  { id: "album_artist", label: "Album artist" },
  { id: "year", label: "Year" },
  { id: "genre", label: "Genre" },
];

/** How a group's row names it, from its first song: `生如夏花 · 朴树`. */
function groupName(by: string, track: Track, t: Words): string {
  switch (by) {
    case "album":
      return `${track.album || t("No album")} · ${albumArtistOf(track) || t("No artist")}`;
    case "artist":
      return track.artist || t("No artist");
    case "album_artist":
      return albumArtistOf(track) || t("No artist");
    case "year":
      return track.year === null ? t("No year") : String(track.year);
    default:
      return track.genre || t("No genre");
  }
}

const filtersOf = (state: ColumnFiltersState): Filters =>
  Object.fromEntries(
    (Object.entries(FILTER_COLUMNS) as [FilterField, string][]).flatMap(([field, column]) => {
      const found = state.find((each) => each.id === column);
      return found === undefined ? [] : [[field, found.value]];
    }),
  );

/** What the table does when a Track is chosen, queued, rated, or added to a Playlist. */
export interface TrackActions extends TrackMenuActions {
  /** Play `shown`, the Tracks in the order the table shows them, from its entry `index`. */
  readonly onPlay: (shown: readonly Track[], index: number, unitOf?: UnitOf) => void;
  /** Play every Track of `playable` from the first, in the table's order or shuffled. */
  readonly onPlayAll: (playable: readonly Track[], shuffled: boolean, unitOf?: UnitOf) => void;
  readonly onFavorite: (track: Track, favorite: boolean) => void;
  readonly onRate: (track: Track, rating: number | null) => void;
  /** What the Track's cover shows of a lookup asked about it, if any. */
  readonly statusOf: (track: Track) => CoverStatus | undefined;
  /** The Track's Download, while one is under way. */
  readonly downloadOf: (track: Track) => DownloadUnderWay | undefined;
  readonly dismissFailedDownloads?: ((ids: readonly number[]) => Promise<void>) | undefined;
  /** Whether a split file's album has songs on its details page. */
  readonly hasAlbum?: (artist: string, name: string) => boolean;
  /** Edit the album `songs`, songs of their own, make up; an album that is one file is edited as it. */
  readonly onEditAlbum?: (songs: readonly Track[]) => void;
  /** Make `cover`, a cover kept already, the cover of `songs`: an album's songs, or its one file. */
  readonly onUseAlbumCover?: (
    songs: readonly Track[],
    cover: string,
    subject: CoverAlbum,
  ) => Promise<void>;
  /** Make the image `image` the cover of `songs`, answering the cover it became. */
  readonly onUploadAlbumCover?: (
    songs: readonly Track[],
    image: File,
    subject: CoverAlbum,
  ) => Promise<string>;
  /** Switch whether a Playlist keeps its songs downloaded. */
  readonly onKeepDownloaded?: (playlist: Playlist, keep: boolean) => Promise<void>;
}

/** The columns a browser shows and their widths, as it last left them. */
interface Layout {
  readonly visibility: ColumnVisibilityState;
  readonly sizing: ColumnSizingState;
}

const DEFAULT_LAYOUT: Layout = {
  visibility: { plays: false, added: false, album_artist: false, year: false, genre: false },
  sizing: {},
};
const MAX_COLUMN_WIDTH = 1600;
// A column only filters and groups read; it is never shown.
const NEVER_SHOWN: ColumnVisibilityState = { playable: false, kind: false };
const layoutListeners = new Set<() => void>();
let temporaryLayout: string | undefined;

function savedLayout(): string | null {
  if (temporaryLayout !== undefined) return temporaryLayout;
  try {
    return localStorage.getItem(SAVED);
  } catch {
    return null;
  }
}

function layoutOf(stored: string | null): Layout {
  try {
    const saved: unknown = JSON.parse(stored ?? "null");
    if (typeof saved === "object" && saved !== null && "visibility" in saved && "sizing" in saved) {
      return saved as Layout;
    }
  } catch {
    // An unreadable saved layout starts from the default.
  }
  return DEFAULT_LAYOUT;
}

function followLayout(listener: () => void): () => void {
  layoutListeners.add(listener);
  return () => {
    layoutListeners.delete(listener);
  };
}

function changeLayout(change: (layout: Layout) => Layout): void {
  const next = JSON.stringify(change(layoutOf(savedLayout())));
  try {
    localStorage.setItem(SAVED, next);
    temporaryLayout = undefined;
  } catch {
    temporaryLayout = next;
  }
  for (const listener of layoutListeners) listener();
}

/** Where this browser keeps whether the table's folds start open or folded. */
const FOLDS = "medleyplay.folds";

/** Whether every fold starts open or folded, as *Expand all* or *Collapse all* last chose. */
type Folds = "open" | "folded";

function savedFolds(): Folds | undefined {
  try {
    const saved = localStorage.getItem(FOLDS);
    return saved === "open" || saved === "folded" ? saved : undefined;
  } catch {
    return undefined;
  }
}

function saveFolds(folds: Folds): void {
  try {
    localStorage.setItem(FOLDS, folds);
  } catch {
    // Best effort: the next visit folds as it would by default.
  }
}

/** What a Track's cover shows of its Download: a spinner while it runs, or a clock while it waits. */
function DownloadCoverBadge({
  download,
  playing,
}: {
  readonly download: DownloadUnderWay;
  readonly playing: boolean;
}) {
  const t = useWords();
  const locale = useFormattingLocale();
  const label = downloadDetailOf(download, downloadStateOf(download, t), { locale, t });
  return (
    <CoverBadge
      status={{ kind: download.job.state === "running" ? "looking" : "waiting", label }}
      playing={playing}
    />
  );
}

/** How far a row's Download has got, beside its title: a download mark and a word or two. */
function DownloadNote({ download }: { readonly download: DownloadUnderWay }) {
  const t = useWords();
  const locale = useFormattingLocale();
  const status = downloadStateOf(download, t);
  const detail = downloadDetailOf(download, status, { locale, t });
  const percentage = /^\d+%$/u.test(status) && download.job.state === "running";
  return (
    <span className="why downloading" title={detail}>
      <DownloadSimpleIcon weight="bold" aria-hidden />
      {percentage && <span className="visually-hidden">{detail}</span>}
      <span className="download-note-label" aria-hidden={percentage || undefined}>
        {status}
      </span>
    </span>
  );
}

/**
 * Tracks in a table; with no Tracks, `empty` shows instead. Given `songsIn`, the songs
 * of each split file, it is the Library: `tracks` are its items.
 */
export const TrackTable = memo(function TrackTable({
  tracks,
  playingId,
  empty,
  actions,
  downloadFailure,
  filtering = true,
  songsIn,
  focus,
  onFocused,
  asked,
  onAsked,
  playAllIn,
}: {
  readonly tracks: readonly Track[];
  readonly playingId: number | undefined;
  readonly empty: ReactNode;
  readonly actions: TrackActions;
  readonly downloadFailure?: (track: Track) => ReactNode;
  readonly filtering?: boolean;
  readonly songsIn?: ReadonlyMap<number, readonly Track[]> | undefined;
  /** A Track to show: scrolled to, lit for a moment, and its title focused. */
  readonly focus?: number | undefined;
  /** Called once the Track asked for is shown, so it isn't shown again. */
  readonly onFocused?: (() => void) | undefined;
  /**
   * What a link asks the table to show: only the songs of an artist, by the names given, in
   * place of the filters on; grouped so. Each is set once, as a choice of the listener's.
   */
  readonly asked?:
    { readonly artist?: readonly string[]; readonly group?: LibraryGroup } | undefined;
  /** Called once what was asked is set, so it isn't set again. */
  readonly onAsked?: (() => void) | undefined;
  /**
   * Where Play and Shuffle go, when not above the table: an element of the page's heading,
   * or `null` while it is not there yet, which shows neither.
   */
  readonly playAllIn?: HTMLElement | null | undefined;
}) {
  const words = useWords();
  const locale = useFormattingLocale();
  const added = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }), [locale]);
  const stored = useSyncExternalStore(followLayout, savedLayout);
  const layout = useMemo(() => layoutOf(stored), [stored]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [grouping, setGrouping] = useState<GroupingState>([]);
  // Folds start as *Expand all* or *Collapse all* last chose in this browser; until one
  // is chosen, groups open when made and a split file's songs stay folded until asked for.
  const [folds, setFolds] = useState(savedFolds);
  const foldsFor = (grouped: boolean): ExpandedState =>
    folds === "open" ? true : folds === "folded" || (!grouped && songsIn !== undefined) ? {} : true;
  const [expanded, setExpanded] = useState<ExpandedState>(() => foldsFor(false));
  // What a link last asked, so asking it again sets it again.
  const askedKey =
    asked === undefined ? undefined : JSON.stringify([asked.artist ?? null, asked.group ?? null]);
  const [applied, setApplied] = useState<string | undefined>(undefined);
  if (askedKey !== applied) {
    setApplied(askedKey);
    if (asked?.artist !== undefined) {
      const [only] = asked.artist;
      setColumnFilters([
        {
          id: FILTER_COLUMNS.artist,
          value: asked.artist.length === 1 && only !== undefined ? only : asked.artist,
        },
      ]);
    }
    if (asked?.group !== undefined) {
      setExpanded(true);
      setGrouping([asked.group]);
    }
  }
  const askedDone = useEffectEvent(() => {
    onAsked?.();
  });
  useEffect(() => {
    if (askedKey !== undefined) {
      askedDone();
    }
  }, [askedKey]);
  // Grouped, the Library lists every song in its split file's place, as other tables do.
  const nested = songsIn !== undefined && grouping.length === 0;
  const data = useMemo(
    () => (songsIn === undefined || nested ? tracks : inLibraryOrder(tracks, songsIn)),
    [tracks, songsIn, nested],
  );

  // A Playlist may hold a Track twice, so a row is a Track and how often it came before.
  // Unlike its place, that stays when a song is added or removed elsewhere, so the other
  // rows, and any menu open in them, stay.
  const repeats = useMemo(() => {
    const seen = new Map<number, number>();
    return data.map((track) => {
      const before = seen.get(track.id) ?? 0;
      seen.set(track.id, before + 1);
      return before;
    });
  }, [data]);

  const table = useTable({
    features,
    columns: COLUMNS,
    defaultColumn: { maxSize: MAX_COLUMN_WIDTH },
    // The columns stay put, so a new callback or Track playing doesn't sort again.
    meta: {
      actions,
      downloadFailure,
      playingId,
      songsIn: nested ? songsIn : undefined,
      t: words,
      added,
    },
    data,
    // Grouped, `data` holds no split file, so no row has songs under it.
    getSubRows: (track) => (track.split ? songsIn?.get(track.id) : undefined),
    // A split file stays while a filter keeps any of its songs, showing only those.
    filterFromLeafRows: nested,
    // A song under a split file keeps its place in the file.
    getRowId: (track, index, parent) =>
      `${String(track.id)}:${String(parent === undefined ? (repeats[index] ?? index) : index)}`,
    enableMultiSort: false,
    columnResizeMode: "onChange",
    // A grouped column stays where it is, rather than moving first.
    groupedColumnMode: false,
    // Groups open when made; choosing another grouping opens them all again.
    autoResetExpanded: false,
    state: {
      columnVisibility: { ...DEFAULT_LAYOUT.visibility, ...layout.visibility, ...NEVER_SHOWN },
      columnSizing: layout.sizing,
      columnFilters,
      grouping,
      expanded,
    },
    onColumnFiltersChange: setColumnFilters,
    onGroupingChange: setGrouping,
    onExpandedChange: setExpanded,
    onColumnVisibilityChange: (change) => {
      changeLayout((now) => ({
        ...now,
        visibility: typeof change === "function" ? change(now.visibility) : change,
      }));
    },
    onColumnSizingChange: (change) => {
      changeLayout((now) => ({
        ...now,
        sizing: typeof change === "function" ? change(now.sizing) : change,
      }));
    },
  });

  const rows = table.getRowModel().rows;
  // The rows scroll with the page, so the virtualizer needs where they start on it.
  const body = useRef<HTMLTableSectionElement>(null);
  const [top, setTop] = useState(0);
  const hasTracks = tracks.length > 0;
  useEffect(() => {
    const element = body.current;
    if (element === null || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      setTop(element.getBoundingClientRect().top + window.scrollY);
    });
    observer.observe(document.body);
    return () => {
      observer.disconnect();
    };
  }, [hasTracks]);
  const virtual = useWindowVirtualizer({
    count: rows.length,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    scrollMargin: top,
  });
  // A Track asked for: whatever hides it gives way once, then it is lit once, and the
  // effect below scrolls to it.
  const [lit, setLit] = useState<number | undefined>(undefined);
  const [revealed, setRevealed] = useState<number | undefined>(undefined);
  const [shown, setShown] = useState<number | undefined>(undefined);
  const focusAt = focus === undefined ? -1 : rows.findIndex((row) => row.original.id === focus);
  if (focus !== undefined && focusAt < 0 && revealed !== focus) {
    // A filter hides it, or it is a song of a split file folded away, or in a folded group.
    setRevealed(focus);
    setColumnFilters([]);
    const file = [...(songsIn ?? new Map<number, readonly Track[]>()).entries()].find(([, songs]) =>
      songs.some((song) => song.id === focus),
    )?.[0];
    const parent = table.getCoreRowModel().rows.find((row) => row.original.id === file);
    setExpanded((was) =>
      parent === undefined || was === true ? true : { ...was, [parent.id]: true },
    );
  }
  if (focus !== undefined && focusAt >= 0 && shown !== focus) {
    setShown(focus);
    setLit(focus);
  }
  useEffect(() => {
    if (focus === undefined || focusAt < 0) {
      return undefined;
    }
    virtual.scrollToIndex(focusAt, { align: "center" });
    // Once its row is drawn: its title takes focus, and only then is the request done.
    const moved = requestAnimationFrame(() => {
      body.current
        ?.querySelector<HTMLElement>(`tr[data-track="${String(focus)}"] button.title`)
        ?.focus({ preventScroll: true });
      onFocused?.();
    });
    return () => {
      cancelAnimationFrame(moved);
    };
  }, [focus, focusAt, virtual, onFocused]);
  useEffect(() => {
    if (lit === undefined) {
      return undefined;
    }
    const fade = setTimeout(() => {
      setLit(undefined);
    }, LIT_MS);
    return () => {
      clearTimeout(fade);
    };
  }, [lit]);
  const items = virtual.getVirtualItems();
  const before = (items[0]?.start ?? top) - top;
  const after = virtual.getTotalSize() - ((items.at(-1)?.end ?? top) - top);
  // A spacer row has a cell per column, so a column the layout hides goes from it too.
  const columns = table.getVisibleLeafColumns().map((column) => column.id);
  const playRows = table.getPreExpandedRowModel().rows;
  const nestedSongs = nested ? songsIn : undefined;
  const playable = useMemo(
    () => queueOf(playRows, nestedSongs).filter((track) => track.availability === "ok"),
    [playRows, nestedSongs],
  );
  const unitOf = songsIn === undefined ? undefined : fileUnit;
  const playAll = (list: readonly Track[], shuffled: boolean, unit?: UnitOf) => {
    if (unit === undefined) {
      actions.onPlayAll(list, shuffled);
    } else {
      actions.onPlayAll(list, shuffled, unit);
    }
  };
  const ways = (shuffled: boolean) => {
    return [
      {
        label: words(shuffled ? "Shuffle by album" : "Play by album"),
        icon: <VinylRecordIcon />,
        onSelect: () => {
          playAll(byAlbum(playable), shuffled, albumUnit);
        },
      },
      {
        label: words(shuffled ? "Shuffle by song" : "Play by song"),
        icon: <MusicNoteSimpleIcon />,
        onSelect: () => {
          playAll(bySong(playable), shuffled);
        },
      },
    ];
  };
  const filters = filtersOf(columnFilters);
  const favoritesOnly =
    columnFilters.length === 1 && filters.favorite && playable.every((track) => track.favorite);
  const queueHint = favoritesOnly
    ? words("Replace Up next with playable favorites in this list.")
    : columnFilters.length > 0
      ? words("Replace Up next using the filtered list.")
      : words("Replace Up next with all playable items here.");
  const withQueueHint = (button: ReactElement) =>
    playable.length === 0 ? (
      button
    ) : (
      <Hint name={queueHint} keys={[]}>
        {button}
      </Hint>
    );
  const choiceRows = (field: ChoiceField) => {
    const model = table.getColumn(FILTER_COLUMNS[field])?.getFacetedRowModel();
    return field === "kind" ? model?.flatRows : model?.rows;
  };
  const setFilter = (field: FilterField, value: Filters[FilterField]) => {
    table.getColumn(FILTER_COLUMNS[field])?.setFilterValue(value);
  };
  const by = grouping[0] ?? "";

  const playButtons = (
    <div className="play-all">
      <span className={songsIn === undefined ? undefined : "split-button"}>
        {withQueueHint(
          <button
            type="button"
            aria-label={words("Play all")}
            disabled={playable.length === 0}
            onClick={() => {
              playAll(playable, false, unitOf);
            }}
          >
            <PlayIcon weight="fill" aria-hidden />
            {words("Play")}
          </button>,
        )}
        {songsIn !== undefined && (
          <MoreWays
            label={words("More ways to play")}
            ways={ways(false)}
            disabled={playable.length === 0}
          />
        )}
      </span>
      <span className={songsIn === undefined ? undefined : "split-button secondary"}>
        {withQueueHint(
          <button
            type="button"
            className="secondary"
            aria-label={words("Shuffle all")}
            disabled={playable.length === 0}
            onClick={() => {
              playAll(playable, true, unitOf);
            }}
          >
            <ShuffleIcon weight="bold" aria-hidden />
            {words("Shuffle")}
          </button>,
        )}
        {songsIn !== undefined && (
          <MoreWays
            label={words("More ways to shuffle")}
            ways={ways(true)}
            disabled={playable.length === 0}
          />
        )}
      </span>
    </div>
  );

  if (tracks.length === 0) {
    return <>{empty}</>;
  }
  return (
    <>
      {playAllIn !== undefined && playAllIn !== null && createPortal(playButtons, playAllIn)}
      <div className="table-tools">
        {playAllIn === undefined && playButtons}
        <details className="dropdown columns-menu">
          <summary>
            <SlidersHorizontalIcon weight="regular" aria-hidden />
            {words("Columns")}
          </summary>
          <ul>
            {table
              .getAllLeafColumns()
              .filter((column) => column.getCanHide())
              .map((column) => {
                const name = words(LABELS[column.id] ?? "");
                return (
                  <li key={column.id}>
                    <label className="column-visibility">
                      <input
                        type="checkbox"
                        checked={column.getIsVisible()}
                        onChange={column.getToggleVisibilityHandler()}
                      />
                      {name}
                    </label>
                    {column.getCanResize() && column.getIsVisible() && (
                      <ColumnWidth
                        name={name}
                        width={column.id in layout.sizing ? column.getSize() : undefined}
                        min={column.columnDef.minSize ?? 20}
                        max={column.columnDef.maxSize ?? MAX_COLUMN_WIDTH}
                        reset={() => {
                          column.resetSize();
                        }}
                        onWidth={(width) => {
                          table.setColumnSizing((sizing) => ({ ...sizing, [column.id]: width }));
                        }}
                      />
                    )}
                  </li>
                );
              })}
          </ul>
        </details>
        {filtering && (
          <SongFilters
            filters={filters}
            choiceRows={choiceRows}
            prepare={items.length > 0}
            onChange={setFilter}
          />
        )}
        <label className="group-by">
          {words("Group by")}
          <select
            className="group-by-select"
            value={by}
            onChange={(event) => {
              setExpanded(foldsFor(event.target.value !== ""));
              setGrouping(event.target.value === "" ? [] : [event.target.value]);
            }}
          >
            <option value="">{words("None")}</option>
            {GROUP_BY.map((each) => (
              <option key={each.id} value={each.id}>
                {words(each.label)}
              </option>
            ))}
          </select>
        </label>
        {table.getCanSomeRowsExpand() && (
          <button
            type="button"
            className="fold-all"
            onClick={() => {
              const open = !table.getIsAllRowsExpanded();
              setExpanded(open ? true : {});
              const chosen: Folds = open ? "open" : "folded";
              setFolds(chosen);
              saveFolds(chosen);
            }}
          >
            {table.getIsAllRowsExpanded() ? (
              <>
                <ArrowsInLineVerticalIcon aria-hidden />
                {words("Collapse all")}
              </>
            ) : (
              <>
                <ArrowsOutLineVerticalIcon aria-hidden />
                {words("Expand all")}
              </>
            )}
          </button>
        )}
      </div>
      <FiltersOn
        filters={filters}
        shown={table.getFilteredRowModel().rows.length}
        total={data.length}
        counted={songsIn === undefined ? "songs" : "songs and albums"}
        onRemove={(field) => {
          setFilter(field, undefined);
        }}
        onClear={() => {
          setColumnFilters([]);
        }}
      />
      <table className="tracks" aria-rowcount={rows.length + 1}>
        <thead>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id} aria-rowindex={1}>
              {group.headers.map((header) => {
                const { column } = header;
                const sorted = column.getIsSorted();
                const label = words(LABELS[column.id] ?? "");
                return (
                  <th
                    key={header.id}
                    scope="col"
                    className={columnClass(column.id)}
                    style={column.id in layout.sizing ? { width: header.getSize() } : undefined}
                    aria-sort={
                      sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined
                    }
                  >
                    {column.getCanSort() ? (
                      <button
                        type="button"
                        className="sort"
                        onClick={column.getToggleSortingHandler()}
                      >
                        {HIDDEN_LABELS.has(column.id) ? (
                          <span className="visually-hidden">{label}</span>
                        ) : (
                          label
                        )}
                        {sorted === "asc" && <CaretUpIcon weight="bold" aria-hidden />}
                        {sorted === "desc" && <CaretDownIcon weight="bold" aria-hidden />}
                      </button>
                    ) : (
                      <span className="visually-hidden">{label}</span>
                    )}
                    {column.getCanResize() && (
                      <div
                        className={column.getIsResizing() ? "resizer resizing" : "resizer"}
                        aria-hidden
                        onMouseDown={header.getResizeHandler()}
                        onTouchStart={header.getResizeHandler()}
                        onDoubleClick={() => {
                          column.resetSize();
                        }}
                      />
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody ref={body}>
          {before > 0 && (
            <tr aria-hidden className="spacer">
              {columns.map((id) => (
                <td key={id} className={columnClass(id)} style={{ height: before }} />
              ))}
            </tr>
          )}
          {items.map((item) => {
            const row = rows[item.index];
            if (row === undefined) {
              return null;
            }
            const track = row.original;
            if (row.getIsGrouped()) {
              return (
                <tr
                  key={row.id}
                  ref={virtual.measureElement}
                  data-index={item.index}
                  aria-rowindex={item.index + 2}
                  className="group"
                >
                  {columns.map((id) =>
                    id === "title" ? (
                      <th key={id} scope="rowgroup" className={`${columnClass(id)} group-cell`}>
                        <button
                          type="button"
                          className="group-toggle"
                          aria-expanded={row.getIsExpanded()}
                          onClick={row.getToggleExpandedHandler()}
                        >
                          {row.getIsExpanded() ? (
                            <CaretDownIcon weight="bold" aria-hidden />
                          ) : (
                            <CaretRightIcon weight="bold" aria-hidden />
                          )}
                          {`${groupName(by, track, words)} · ${words("song_count", { count: row.getLeafRows().length })}`}
                        </button>
                      </th>
                    ) : (
                      // A cell per column, as a spacer row has, so a column hidden by width goes too.
                      <td key={id} className={`${columnClass(id)} group-cell`} />
                    ),
                  )}
                </tr>
              );
            }
            return (
              <tr
                key={row.id}
                ref={virtual.measureElement}
                data-index={item.index}
                aria-rowindex={item.index + 2}
                className={
                  [
                    row.depth > 0 ? "child" : "",
                    row.depth > 0 && row.getParentRow()?.subRows.at(-1)?.id === row.id
                      ? "last-child"
                      : "",
                    track.availability === "ok" ? "" : "unplayable",
                    track.id === lit ? "lit" : "",
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                data-track={track.id}
                aria-current={track.id === playingId ? "true" : undefined}
                // A click on the row plays its song, as its title does; the title stays the
                // control for the keyboard and screen readers.
                onClick={(event) => {
                  const target = event.target as Element;
                  if (
                    track.availability !== "ok" ||
                    // A menu or dialog the row opens is elsewhere on the page.
                    !event.currentTarget.contains(target) ||
                    target.closest(OWN_CONTROLS) !== null ||
                    // A click that ends selecting text is for the text.
                    (window.getSelection()?.toString() ?? "") !== ""
                  ) {
                    return;
                  }
                  playFrom(table, row);
                }}
              >
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className={columnClass(cell.column.id)}>
                    <table.FlexRender cell={cell} />
                  </td>
                ))}
              </tr>
            );
          })}
          {after > 0 && (
            <tr aria-hidden className="spacer">
              {columns.map((id) => (
                <td key={id} className={columnClass(id)} style={{ height: after }} />
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
});

const LABELS: Record<string, string> = {
  favorite: "Favorite",
  title: "Title",
  artist: "Artist",
  album: "Album",
  album_artist: "Album artist",
  year: "Year",
  genre: "Genre",
  time: "Time",
  rating: "Rating",
  plays: "Plays",
  added: "Added",
  actions: "Actions",
};

function ColumnWidth({
  name,
  width,
  min,
  max,
  reset,
  onWidth,
}: {
  readonly name: string;
  readonly width: number | undefined;
  readonly min: number;
  readonly max: number;
  readonly reset: () => void;
  readonly onWidth: (width: number) => void;
}) {
  const t = useWords();
  const [draft, setDraft] = useState<string | null>(null);
  const accept = () => {
    if (draft !== null && draft !== "" && Number.isFinite(Number(draft))) {
      onWidth(Math.max(min, Math.min(max, Math.round(Number(draft)))));
    }
    setDraft(null);
  };
  return (
    <div className="column-width">
      <label className="column-width-label">
        {t("Width (px)")}
        <input
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          aria-label={t("{{column}} width in pixels", { column: name })}
          value={draft ?? width ?? ""}
          placeholder={t("Auto")}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
          }}
          onBlur={accept}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              accept();
            }
          }}
        />
      </label>
      <button
        type="button"
        className="secondary outline"
        aria-label={t("Reset {{column}} width", { column: name })}
        onClick={() => {
          setDraft(null);
          reset();
        }}
      >
        {t("Reset")}
      </button>
    </div>
  );
}

/** Columns whose header shows an icon's worth of room, so their name is for screen readers. */
const HIDDEN_LABELS = new Set(["favorite"]);

const meta = (table: { readonly options: { readonly meta?: Meta } }): Meta => {
  const found = table.options.meta;
  if (found === undefined) {
    throw new Error("The song table's cells need its meta.");
  }
  return found;
};

type SongRow = Row<typeof features, Track>;

interface Rows {
  readonly rows: readonly SongRow[];
}

/** What `playFrom` and `queueOf` read of the table. */
interface Played {
  readonly options: { readonly meta?: Meta };
  readonly getRowModel: () => Rows;
  readonly getPreExpandedRowModel: () => Rows;
}

/**
 * Return the Tracks the table plays, in its order. In the Library, a split file plays
 * as its filtered songs unless the listener selects the file or a single song within it.
 */
function queueOf(
  rows: readonly SongRow[],
  songsIn: ReadonlyMap<number, readonly Track[]> | undefined,
  selected?: Track,
): Track[] {
  if (songsIn === undefined) {
    // A group's row is no song; its songs play in their place, folded away or not.
    const songsOf = (rows: readonly SongRow[]): Track[] =>
      rows.flatMap((each) => (each.getIsGrouped() ? songsOf(each.subRows) : [each.original]));
    return songsOf(rows);
  }
  return rows.flatMap((row) => {
    if (!row.original.split) {
      return [row.original];
    }
    if (selected && (selected.id === row.original.id || selected.segment_of === row.original.id)) {
      return [selected];
    }
    const songs = songsIn.get(row.original.id) ?? [];
    // A file the filters keep for itself, as an album, plays as all its songs.
    if (row.subRows.length === 0) {
      return songs;
    }
    const kept = new Set(row.subRows.map((song) => song.original.id));
    return songs.filter((song) => kept.has(song.id));
  });
}

/** Play the selected Track with the surrounding items in table order. */
function playFrom(table: Played, row: SongRow) {
  const { actions, songsIn } = meta(table);
  const chosen = row.original;
  const queue = queueOf(table.getPreExpandedRowModel().rows, songsIn, chosen);
  const index = queue.indexOf(chosen);
  if (songsIn === undefined) {
    actions.onPlay(queue, index);
  } else {
    actions.onPlay(queue, index, (track) => (track.id === chosen.id ? undefined : fileUnit(track)));
  }
}

/** What on a row does its own thing when clicked, rather than playing the row's song. */
const OWN_CONTROLS = "button, a, input, select, textarea, label, summary, .stars";

const COLUMNS: Column[] = [
  {
    id: "favorite",
    accessorFn: (track) => (track.favorite ? 1 : 0),
    sortFn: byNumber,
    filterFn: isOn,
    sortDescFirst: true,
    enableResizing: false,
    cell: ({ row: { original: track }, table }) => (
      <button
        type="button"
        className={track.favorite ? "icon heart on" : "icon heart"}
        aria-label={meta(table).t("Favorite {{title}}", { title: track.title })}
        aria-pressed={track.favorite}
        title={heartTitleOf(track.title, track.favorite, meta(table).t)}
        onClick={() => {
          meta(table).actions.onFavorite(track, !track.favorite);
        }}
      >
        <HeartIcon weight={track.favorite ? "fill" : "regular"} aria-hidden />
      </button>
    ),
  },
  {
    id: "title",
    accessorKey: "title",
    sortFn: byText,
    enableHiding: false,
    enableResizing: false,
    cell: ({ row, table }) => {
      const track = row.original;
      const playable = track.availability === "ok";
      const { actions, downloadFailure, playingId, t } = meta(table);
      const download = actions.downloadOf(track);
      const nestedHere = meta(table).songsIn !== undefined;
      return (
        <div className={row.depth > 0 ? "title-cell child" : "title-cell"}>
          {nestedHere && row.depth === 0 && (
            <span className="fold-slot">
              {row.getCanExpand() && (
                <button
                  type="button"
                  className="icon fold"
                  aria-expanded={row.getIsExpanded()}
                  aria-label={t(
                    row.getIsExpanded()
                      ? "Hide the songs of {{title}}"
                      : "Show the songs of {{title}}",
                    { title: track.title },
                  )}
                  title={t(row.getIsExpanded() ? "Hide its songs" : "Show its songs")}
                  onClick={row.getToggleExpandedHandler()}
                >
                  <CaretRightIcon className="fold-caret" weight="bold" aria-hidden />
                </button>
              )}
            </span>
          )}
          <span className="thumb-frame">
            <Cover size="small" cover={track.cover} className="thumb" />
            {download === undefined ? (
              <CoverBadge status={actions.statusOf(track)} playing={track.id === playingId} />
            ) : (
              <DownloadCoverBadge download={download} playing={track.id === playingId} />
            )}
          </span>
          <KindMark kind={track.kind} reason={track.kind_reason} lyrics={track} />
          <button
            type="button"
            className="title"
            onClick={() => {
              playFrom(table, row);
            }}
            disabled={!playable}
          >
            {track.title}
          </button>
          {!playable &&
            (download === undefined ? (
              <span className="why">{t(WHY[track.availability] ?? "")}</span>
            ) : (
              <DownloadNote download={download} />
            ))}
          {track.download_failed &&
            (downloadFailure === undefined ? (
              <DownloadFailed
                track={track}
                onAddFile={actions.onAddFile}
                dismiss={actions.dismissFailedDownloads}
              />
            ) : (
              downloadFailure(track)
            ))}
          <span className="subtitle">
            <TrackArtistCredit track={track} />
          </span>
        </div>
      );
    },
  },
  {
    id: "artist",
    accessorKey: "artist",
    sortFn: byText,
    filterFn: isText,
    size: 200,
    minSize: 80,
    cell: ({ row }) => <TrackArtistCredit track={row.original} />,
  },
  {
    id: "album",
    accessorKey: "album",
    sortFn: byText,
    filterFn: isText,
    // Two albums of one name by two artists are two groups.
    getGroupingValue: (track) => `${track.album}\u001f${albumArtistOf(track)}`,
    size: 200,
    minSize: 80,
    cell: ({ row: { original: track }, table }) => {
      const name = track.album;
      const artist = albumArtistOf(track);
      if (name.trim() === "" || (track.split && !meta(table).actions.hasAlbum?.(artist, name))) {
        return name;
      }
      return (
        <a className="album-link" href={hrefOf({ view: "album", artist, name })}>
          {name}
        </a>
      );
    },
  },
  {
    id: "album_artist",
    accessorFn: albumArtistOf,
    sortFn: byText,
    size: 200,
    minSize: 80,
    cell: ({ row }) => <TrackArtistCredit track={row.original} album />,
  },
  {
    id: "year",
    accessorKey: "year",
    sortFn: byNumber,
    sortDescFirst: false,
    filterFn: isYear,
    enableResizing: false,
  },
  { id: "genre", accessorKey: "genre", sortFn: byText, filterFn: hasGenre, size: 160, minSize: 80 },
  {
    id: "time",
    accessorKey: "duration_ms",
    sortFn: byNumber,
    sortDescFirst: false,
    enableResizing: false,
    cell: (info) => formatTime((info.getValue<number | null>() ?? 0) / 1000),
  },
  {
    id: "rating",
    accessorFn: ratingOf,
    sortFn: byRating,
    filterFn: isRated,
    sortDescFirst: false,
    enableResizing: false,
    cell: ({ row: { original: track }, table }) => (
      <RatingStars track={track} onRate={meta(table).actions.onRate} />
    ),
  },
  {
    id: "plays",
    accessorKey: "play_count",
    sortFn: byNumber,
    sortDescFirst: false,
    enableResizing: false,
  },
  {
    id: "added",
    accessorFn: (track) => Date.parse(track.added_at),
    sortFn: byNumber,
    sortDescFirst: false,
    enableResizing: false,
    cell: (info) => meta(info.table).added.format(info.getValue<number>()),
  },
  {
    id: "playable",
    accessorFn: (track) => track.availability === "ok",
    filterFn: isOn,
    enableSorting: false,
    enableHiding: false,
  },
  {
    id: "kind",
    accessorKey: "kind",
    filterFn: isText,
    enableSorting: false,
    enableHiding: false,
  },
  {
    id: "actions",
    enableSorting: false,
    enableHiding: false,
    enableResizing: false,
    cell: ({ row: { original: track }, table }) => {
      const playable = track.availability === "ok";
      const { actions, downloadFailure, t } = meta(table);
      return (
        <>
          <button
            type="button"
            className="icon"
            onClick={() => {
              actions.onPlayNext(track);
            }}
            disabled={!playable}
            aria-label={t("Play {{title}} next", { title: track.title })}
            title={t("Play next")}
          >
            <QueueIcon weight="light" aria-hidden />
          </button>
          <button
            type="button"
            className="icon"
            onClick={() => {
              actions.onAdd(track);
            }}
            disabled={!playable}
            aria-label={t("Add {{title}} to the queue", { title: track.title })}
            title={t("Add to the queue")}
          >
            <ListPlusIcon weight="light" aria-hidden />
          </button>
          <TrackMenu
            track={track}
            actions={actions}
            queueing
            downloadDetails={downloadFailure === undefined}
          />
        </>
      );
    },
  },
];

/**
 * What lies over a song's cover: a lookup asked about it, or else bars while it plays,
 * so the title beside the cover never moves.
 */
function CoverBadge({
  status,
  playing,
}: {
  readonly status: CoverStatus | undefined;
  readonly playing: boolean;
}) {
  const t = useWords();
  if (status !== undefined) {
    return (
      <span
        className={`cover-badge ${status.kind}`}
        role="img"
        aria-label={status.label}
        title={status.label}
      >
        {STATUS_ICONS[status.kind]}
      </span>
    );
  }
  return playing ? (
    <span className="cover-badge" role="img" aria-label={t("Playing")} title={t("Playing")}>
      <span className="bars" aria-hidden>
        <span />
        <span />
        <span />
      </span>
    </span>
  ) : null;
}

/**
 * The stars of `track`: your own rating, in the accent; else your rating of its album,
 * in the accent too and said to be the album's; else what listeners elsewhere rated it,
 * in grey, to the nearest half. Choosing a star rates the song yourself.
 */
function RatingStars({
  track,
  onRate,
}: {
  readonly track: Track;
  readonly onRate: (track: Track, rating: number | null) => void;
}) {
  const t = useWords();
  const album = track.rating === null ? track.album_rating : null;
  const heard = ratingOf(track) === null ? track.community : null;
  const said =
    album !== null
      ? t("From your album rating: {{rating}}", { rating: t("star_count", { count: album }) })
      : heard === null
        ? undefined
        : heardFrom(heard, t);
  const saying = useId();
  const shown = ratingOf(track);
  return (
    <fieldset
      className={heard !== null ? "stars heard" : album !== null ? "stars from-album" : "stars"}
      title={said}
      aria-describedby={said === undefined ? undefined : saying}
    >
      <legend className="visually-hidden">{t("Rate {{title}}", { title: track.title })}</legend>
      {said !== undefined && (
        <span id={saying} className="visually-hidden">
          {said}
        </span>
      )}
      {STARS.map((stars) => {
        const part = heard === null ? undefined : partOf(heard.rating, stars);
        return (
          <button
            key={stars}
            type="button"
            className="icon star"
            aria-label={t("star_count", { count: stars })}
            aria-pressed={track.rating === stars}
            data-community={part}
            data-from-album={album !== null && stars <= album ? "true" : undefined}
            onClick={() => {
              onRate(track, track.rating === stars ? null : stars);
            }}
          >
            <span className="star-shape" aria-hidden>
              <StarIcon
                weight={
                  shown !== null && stars <= shown ? "fill" : part === "full" ? "fill" : "light"
                }
              />
              {part === "half" && <StarIcon className="star-half" weight="fill" />}
            </span>
          </button>
        );
      })}
    </fieldset>
  );
}
