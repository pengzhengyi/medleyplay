/**
 * @file The queue: what plays next, in order, to drag into another order or remove.
 *
 * Its History tab, beside it, lists what played.
 *
 * A mouse or pen drags a Track by its handle; a finger holds the handle first.
 * From the keyboard, Space picks it up, the arrow keys move it, and Space drops it.
 * Songs of one split file queued one after another show under a row naming the
 * file and where they start in it, such as *3 of 11*, to fold away or remove at once.
 */

import {
  type Announcements,
  DndContext,
  type DragEndEvent,
  type UniqueIdentifier,
  closestCenter,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowDownIcon,
  ArrowLineDownIcon,
  ArrowLineUpIcon,
  ArrowUpIcon,
  CaretRightIcon,
  CornersInIcon,
  CornersOutIcon,
  DotsSixVerticalIcon,
  DotsThreeIcon,
  XIcon,
} from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  type ComponentPropsWithRef,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { Track } from "../api";
import { formatQueueLength } from "../format";
import { songsByFile } from "../library/playOrder";
import { type Words, useFormattingLocale, useWords } from "../locale";
import { type Entry, upNext } from "../player/queue";
import type { Player } from "../player/usePlayer";
import { useHistory } from "../player/useHistory";
import type { SleepTimer } from "../player/useSleepTimer";
import { useNow } from "../useNow";
import { Cover } from "./Cover";
import { ClearQuestion, HistoryLengthControl, HistoryList } from "./HistoryPanel";
import { Hint } from "./Hint";
import { KindMarkWithWords } from "./KindMark";
import { QueueActionMenu, QueueTools } from "./QueueTools";
import { QueueWindow, type QueueWindowItemProps } from "./QueueWindow";
import type { QueueWindowRow } from "./queueWindowRows";
import { SleepTimerMenu } from "./SleepTimerMenu";
import { useReorderSensors } from "./useReorderSensors";

const MODIFIERS = [restrictToVerticalAxis, restrictToParentElement];

type Tab = "queue" | "history";
const TABS: readonly (readonly [Tab, string])[] = [
  ["queue", "Up next"],
  ["history", "History"],
];

function rowLabels(t: Words) {
  return {
    missingTrack: t("A Track no longer here"),
    dragToReorder: t("Drag to reorder"),
    sortable: t("sortable"),
    playNow: t("Play now"),
    moreActions: t("More actions"),
    moveToTop: t("Move to top"),
    moveUp: t("Move up"),
    moveDown: t("Move down"),
    moveToEnd: t("Move to end"),
    remove: t("Remove"),
  };
}

type RowLabels = ReturnType<typeof rowLabels>;
type PlaceOf = (key: string) => { readonly place: number; readonly last: number } | undefined;
const QueuePlacesContext = createContext<PlaceOf>(() => undefined);
const QueuePanelIdContext = createContext("queue");
const QueueLengthContext = createContext("");
const QueueActionsContext = createContext<Pick<
  ComponentPropsWithRef<typeof QueueTools>,
  "sleep" | "clear"
> | null>(null);
type SummaryControls = Omit<
  ComponentPropsWithRef<typeof QueueTools>,
  "sleep" | "clear" | "length" | "display"
>;

function QueueLength() {
  const t = useWords();
  const length = useContext(QueueLengthContext);
  return length === "" ? (
    <p className="empty">{t("Nothing queued. Add a Track from the list to play it later.")}</p>
  ) : (
    <p className="queue-length">{length}</p>
  );
}

function QueueSummary({
  controls,
  display,
}: {
  readonly controls: SummaryControls;
  readonly display?: ReactNode;
}) {
  const actions = useContext(QueueActionsContext);
  return (
    actions && <QueueTools {...controls} {...actions} length={<QueueLength />} display={display} />
  );
}

function useQueueViewFit(minimized: boolean) {
  const switcher = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLSelectElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const [fits, setFits] = useState(true);
  const usesSelect = minimized || !fits;

  useLayoutEffect(() => {
    const navigation = switcher.current;
    const header = navigation?.parentElement;
    const full = tabs.current;
    const buttons = actions.current;
    if (minimized || !header || !full || !buttons) return;
    const measure = () => {
      if (header.clientWidth === 0) return;
      const style = getComputedStyle(header);
      const room =
        header.clientWidth -
        Number.parseFloat(style.paddingInlineStart) -
        Number.parseFloat(style.paddingInlineEnd) -
        Number.parseFloat(style.columnGap) -
        buttons.getBoundingClientRect().width;
      const narrow = window.innerWidth <= 640 || full.getBoundingClientRect().width > room;
      if (narrow === (full.getAttribute("aria-hidden") === "true")) return;
      restoreFocus.current = navigation.contains(document.activeElement);
      setFits(!narrow);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(header);
    observer?.observe(full);
    observer?.observe(buttons);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [minimized]);

  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    const control = usesSelect
      ? view.current
      : tabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    control?.focus({ preventScroll: true });
  }, [usesSelect]);

  return { switcher, tabs, view, actions, usesSelect };
}

/** What plays after the current Track, and in its History tab, what played. */
export function QueuePanel({
  player,
  sleep,
  tracks,
  id = "queue",
  announceIn,
  headerRef,
  showFoldAll = false,
  windowed = false,
  minimized = false,
  onResize,
  onClose,
}: {
  readonly player: Player;
  /** The sleep timer for this player. */
  readonly sleep: SleepTimer;
  readonly tracks: ReadonlyMap<number, Track>;
  /** The panel's id, for a second panel on the page such as Now Playing's. */
  readonly id?: string;
  /** Where dragging is announced: inside a modal dialog, which leaves the page behind inert. */
  readonly announceIn?: HTMLElement | null;
  readonly headerRef?: Ref<HTMLElement>;
  readonly showFoldAll?: boolean;
  readonly windowed?: boolean;
  readonly minimized?: boolean;
  readonly onResize?: () => void;
  readonly onClose?: () => void;
}) {
  const words = useWords();
  const locale = useFormattingLocale();
  const [tab, setTab] = useState<Tab>("queue");
  const [showAll, setShowAll] = useState(false);
  const { switcher, tabs, view, actions, usesSelect } = useQueueViewFit(minimized);
  const history = useHistory(tab === "history");
  // Whether History's Clear is asking once more.
  const [asking, setAsking] = useState(false);
  const historyActions = useRef<HTMLButtonElement>(null);
  const historyQuestion = useRef<HTMLButtonElement>(null);
  const openingHistoryQuestion = useRef(false);
  useLayoutEffect(() => {
    if (asking) historyQuestion.current?.focus({ preventScroll: true });
  }, [asking]);
  const entries = useMemo(() => upNext(player.queue), [player.queue]);
  const now = useNow();
  // The split files whose songs are folded away, by the file's id.
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const rows = useMemo(
    () => (minimized ? [] : rowsOf(entries, tracks)),
    [entries, tracks, minimized],
  );
  const albums = useMemo(
    () => rows.flatMap((row) => (row.kind === "album" ? [row.fileId] : [])),
    [rows],
  );
  const allExpanded = useMemo(() => albums.every((file) => !folded.has(file)), [albums, folded]);
  const fold = useCallback((file: number) => {
    setFolded((was) => {
      const next = new Set(was);
      if (!next.delete(file)) {
        next.add(file);
      }
      return next;
    });
  }, []);
  const foldAllLabel = allExpanded ? words("Collapse all") : words("Expand all");
  const resizeLabel = words(minimized ? "Expand queue" : "Minimize queue");
  const canFoldAll = !minimized && showFoldAll && albums.length > 0;
  const toggleAllGroups = useCallback(() => {
    setFolded(allExpanded ? new Set(albums) : new Set());
  }, [allExpanded, albums]);
  const keepViewFocused = useCallback(() => {
    const control =
      view.current ?? tabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    control?.focus({ preventScroll: true });
  }, [view, tabs]);
  const tools = useMemo(
    () => ({
      fold: canFoldAll
        ? { expanded: allExpanded, label: foldAllLabel, toggle: toggleAllGroups }
        : undefined,
      afterClear: keepViewFocused,
      container: announceIn,
      panelId: id,
    }),
    [canFoldAll, allExpanded, foldAllLabel, toggleAllGroups, keepViewFocused, announceIn, id],
  );
  const lengthMs = useMemo(() => {
    if (minimized) return undefined;
    const durations = entries.map((entry) => tracks.get(entry.trackId)?.duration_ms);
    return durations.every((duration) => typeof duration === "number")
      ? durations.reduce((sum, duration) => sum + duration, 0)
      : undefined;
  }, [entries, tracks, minimized]);
  // Only a queue playing on to its end ends at a time on the clock.
  const ending =
    player.status.kind === "playing" &&
    player.repeat === "off" &&
    lengthMs !== undefined &&
    player.duration !== undefined
      ? {
          now: new Date(now),
          at: new Date(now + lengthMs + Math.max(0, player.duration - player.position) * 1000),
        }
      : undefined;

  return (
    <QueuePanelIdContext value={id}>
      <section
        id={id}
        className={minimized ? "queue queue-compact" : "queue"}
        aria-label={words("Up next")}
      >
        <header ref={headerRef}>
          <div className="queue-switcher" ref={switcher}>
            {usesSelect && (
              <select
                ref={view}
                className="queue-view"
                aria-label={words("Up next or History")}
                aria-controls={`${id}-body`}
                value={tab}
                onChange={(event) => {
                  setTab(event.currentTarget.value === "history" ? "history" : "queue");
                }}
              >
                {TABS.map(([each, name]) => (
                  <option key={each} value={each}>
                    {words(name)}
                  </option>
                ))}
              </select>
            )}
            {!minimized && (
              <div
                ref={tabs}
                className="queue-tabs"
                role="tablist"
                aria-label={words("Up next or History")}
                aria-hidden={usesSelect || undefined}
                inert={usesSelect}
              >
                {TABS.map(([each, name]) => (
                  <button
                    key={each}
                    type="button"
                    role="tab"
                    id={`${id}-${each}-tab`}
                    aria-selected={tab === each}
                    aria-controls={`${id}-${each}`}
                    tabIndex={tab === each ? 0 : -1}
                    onClick={() => {
                      setTab(each);
                    }}
                    onKeyDown={(event: KeyboardEvent) => {
                      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                        const other = each === "queue" ? "history" : "queue";
                        setTab(other);
                        document.getElementById(`${id}-${other}-tab`)?.focus();
                      }
                    }}
                  >
                    {words(name)}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="queue-actions" ref={actions}>
            {minimized && tab === "queue" && (
              <SleepTimerMenu timer={sleep} container={announceIn} />
            )}
            {onResize !== undefined && (
              <Hint name={resizeLabel} keys={[]}>
                <button
                  type="button"
                  className="icon queue-resize"
                  aria-label={resizeLabel}
                  aria-expanded={!minimized}
                  aria-controls={`${id}-body`}
                  onClick={() => {
                    setAsking(false);
                    onResize();
                  }}
                >
                  {minimized ? <CornersOutIcon aria-hidden /> : <CornersInIcon aria-hidden />}
                </button>
              </Hint>
            )}
            {onClose !== undefined && (
              <Hint name={words("Close Up next")} keys={[]}>
                <button
                  type="button"
                  className="icon"
                  aria-label={words("Close Up next")}
                  onClick={onClose}
                >
                  <XIcon aria-hidden />
                </button>
              </Hint>
            )}
          </div>
        </header>
        <div className="queue-body" id={`${id}-body`}>
          {tab === "history" ? (
            <div
              role={usesSelect ? undefined : "tabpanel"}
              id={`${id}-history`}
              aria-labelledby={usesSelect ? undefined : `${id}-history-tab`}
            >
              {!minimized && (
                <div className="queue-tools">
                  <HistoryLengthControl history={history} />
                  <QueueActionMenu
                    label={words("More History actions")}
                    container={announceIn}
                    triggerRef={historyActions}
                    onCloseAutoFocus={(event) => {
                      if (!openingHistoryQuestion.current) return;
                      openingHistoryQuestion.current = false;
                      if (!historyQuestion.current) return;
                      event.preventDefault();
                      historyQuestion.current.focus({ preventScroll: true });
                    }}
                  >
                    <Menu.Item
                      className="track-menu-item queue-clear-action"
                      disabled={!history.plays?.length}
                      onSelect={() => {
                        openingHistoryQuestion.current = true;
                        setAsking(true);
                      }}
                    >
                      {words("Clear History")}
                    </Menu.Item>
                  </QueueActionMenu>
                </div>
              )}
              {asking && (
                <ClearQuestion
                  history={history}
                  keepRef={historyQuestion}
                  onDone={() => {
                    setAsking(false);
                    historyActions.current?.focus({ preventScroll: true });
                  }}
                />
              )}
              <HistoryList history={history} player={player} tracks={tracks} compact={minimized} />
            </div>
          ) : minimized ? (
            <CompactUpcoming
              entry={entries[0]}
              count={entries.length}
              player={player}
              tracks={tracks}
              container={announceIn}
              onSongAction={() => view.current?.focus()}
            />
          ) : (
            <QueueActionsContext
              value={{ sleep, clear: entries.length === 0 ? undefined : player.clear }}
            >
              <QueueLengthContext
                value={
                  entries.length === 0
                    ? ""
                    : formatQueueLength(entries.length, lengthMs, ending, { locale, t: words })
                }
              >
                <div
                  role={usesSelect ? undefined : "tabpanel"}
                  id={`${id}-queue`}
                  aria-labelledby={usesSelect ? undefined : `${id}-queue-tab`}
                >
                  {entries.length === 0 ? (
                    <QueueSummary controls={tools} />
                  ) : (
                    <QueueContents
                      entries={entries}
                      rows={rows}
                      tracks={tracks}
                      folded={folded}
                      onFold={fold}
                      playAt={player.playAt}
                      move={player.move}
                      remove={player.remove}
                      announceIn={announceIn}
                      windowed={windowed}
                      showAll={showAll}
                      onShowAllChange={setShowAll}
                      tools={tools}
                    />
                  )}
                </div>
              </QueueLengthContext>
            </QueueActionsContext>
          )}
        </div>
      </section>
    </QueuePanelIdContext>
  );
}

function CompactUpcoming({
  entry,
  count,
  player,
  tracks,
  container,
  onSongAction,
}: {
  readonly entry: Entry | undefined;
  readonly count: number;
  readonly player: Player;
  readonly tracks: ReadonlyMap<number, Track>;
  readonly container: HTMLElement | null | undefined;
  readonly onSongAction: () => void;
}) {
  const t = useWords();
  const labels = rowLabels(t);
  const key = entry?.key;
  const placeOf = useCallback<PlaceOf>(
    (asked) => (asked === key ? { place: 0, last: count - 1 } : undefined),
    [count, key],
  );
  if (entry === undefined) {
    return <p className="empty">{t("Nothing queued.")}</p>;
  }
  const track = tracks.get(entry.trackId);
  return (
    <QueuePlacesContext value={placeOf}>
      <ol>
        <li className="queue-compact-entry" key={entry.key}>
          <QueueItemBody
            entryKey={entry.key}
            title={track?.title ?? labels.missingTrack}
            track={track}
            t={t}
            labels={labels}
            container={container}
            playAt={(key, seconds) => {
              onSongAction();
              player.playAt(key, seconds);
            }}
            move={(key, to) => {
              onSongAction();
              player.move(key, to);
            }}
            remove={(key) => {
              onSongAction();
              player.remove(key);
            }}
          />
        </li>
      </ol>
    </QueuePlacesContext>
  );
}

const QueueContents = memo(function QueueContents({
  entries,
  rows,
  tracks,
  folded,
  onFold,
  playAt,
  move,
  remove,
  announceIn,
  windowed,
  showAll,
  onShowAllChange,
  tools,
}: {
  readonly entries: readonly Entry[];
  readonly rows: readonly Row[];
  readonly tracks: ReadonlyMap<number, Track>;
  readonly folded: ReadonlySet<number>;
  readonly onFold: (file: number) => void;
  readonly announceIn: HTMLElement | null | undefined;
  readonly windowed: boolean;
  readonly showAll: boolean;
  readonly onShowAllChange: (showAll: boolean) => void;
  readonly tools: SummaryControls;
} & Pick<Player, "playAt" | "move" | "remove">) {
  const words = useWords();
  const panelId = useContext(QueuePanelIdContext);
  const labels = useMemo(() => rowLabels(words), [words]);
  const songsIn = useMemo(() => songsByFile([...tracks.values()]), [tracks]);
  const places = useMemo(() => new Map(entries.map(({ key }, index) => [key, index])), [entries]);
  const menuPlaceOf = useCallback<PlaceOf>(
    (key) => {
      const place = places.get(key);
      return place === undefined ? undefined : { place, last: entries.length - 1 };
    },
    [entries.length, places],
  );
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<{
    readonly key: string;
    readonly title: string;
    readonly entries: readonly Entry[];
    readonly folded: ReadonlySet<number>;
  }>();
  const invalidated = drag !== undefined && (drag.entries !== entries || drag.folded !== folded);
  const [requestedMove, setRequestedMove] = useState<{
    readonly key: string;
    readonly from: number;
    readonly to: number;
  }>();
  const [finishedMove, setFinishedMove] = useState<{
    readonly key: string;
    readonly arrived: { readonly entry: Entry | undefined; readonly place: number } | undefined;
  }>();
  const keyboardRevision = useMemo(() => ({ entries, folded }), [entries, folded]);
  const commands = useRef({ playAt, move, remove, places, keyboardRevision });
  useLayoutEffect(() => {
    commands.current = { playAt, move, remove, places, keyboardRevision };
  }, [playAt, move, remove, places, keyboardRevision]);
  const keyboardMove = useCallback((source: string, target: string, revision: object) => {
    const current = commands.current;
    const to = current.places.get(target);
    if (
      current.keyboardRevision !== revision ||
      to === undefined ||
      !current.places.has(source) ||
      source === target
    )
      return false;
    current.move(source, to);
    return true;
  }, []);
  const playEntry = useCallback<Player["playAt"]>((key, seconds) => {
    commands.current.playAt(key, seconds);
  }, []);
  const removeEntry = useCallback<Player["remove"]>((key) => {
    commands.current.remove(key);
  }, []);
  const moveEntry = useCallback<Player["move"]>((key, to) => {
    const { places, move } = commands.current;
    const from = places.get(key);
    if (from !== undefined && from !== to) {
      setRequestedMove({ key, from, to });
      move(key, to);
    }
  }, []);
  if (requestedMove !== undefined) {
    const place = places.get(requestedMove.key);
    if (place !== requestedMove.from) {
      setRequestedMove(undefined);
      setFinishedMove({
        key: requestedMove.key,
        arrived: place === requestedMove.to ? { entry: entries[place], place } : undefined,
      });
    }
  }
  const focusMoved = useEffectEvent((key: string) => {
    if (document.activeElement !== document.body) return;
    const album = rows.find(
      (row) => row.kind === "album" && row.entries.some((entry) => entry.key === key),
    );
    const buttons = [
      ...(list.current?.querySelectorAll<HTMLButtonElement>("[data-queue-focus]") ?? []),
    ];
    const find = (key: string | undefined) =>
      buttons.find((button) => button.dataset.queueFocus === key);
    const target =
      find(key) ??
      find(album === undefined ? undefined : `album:${album.entries[0].key}`) ??
      list.current
        ?.closest(".queue")
        ?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
    target?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (!windowed && finishedMove !== undefined) focusMoved(finishedMove.key);
  }, [finishedMove, windowed]);
  const shown = useMemo(
    () =>
      rows.flatMap((row) => (row.kind === "album" && folded.has(row.fileId) ? [] : row.entries)),
    [rows, folded],
  );
  const sortableKeys = useMemo(() => shown.map((entry) => entry.key), [shown]);
  const sensors = useReorderSensors(!windowed);
  const titleOf = (entry: Entry | undefined) =>
    entry === undefined
      ? words("A Track")
      : (tracks.get(entry.trackId)?.title ?? words("A Track no longer here"));
  const placeOf = (id: UniqueIdentifier | undefined) =>
    typeof id === "string" ? (places.get(id) ?? -1) : -1;
  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      words("Picked up {{title}}.", { title: titleOf(entries[placeOf(active.id)]) }),
    // Over its own place, it hasn't moved yet: "Picked up" stays the last word.
    onDragOver: ({ active, over }) =>
      invalidated || over === null || over.id === active.id
        ? undefined
        : words("{{title}} would play {{place}}.", {
            title: titleOf(entries[placeOf(active.id)]),
            place: ordinal(placeOf(over.id), words),
          }),
    onDragEnd: ({ active, over }) =>
      words("{{title}} plays {{place}}.", {
        title: titleOf(entries[placeOf(active.id)]),
        place: ordinal(placeOf(over?.id ?? active.id), words),
      }),
    onDragCancel: ({ active }) =>
      words("{{title}} stays where it was.", {
        title: drag?.title ?? titleOf(entries[placeOf(active.id)]),
      }),
  };
  const drop = ({ active, over }: DragEndEvent) => {
    const to = placeOf(over?.id);
    if (!invalidated && to >= 0 && active.id !== over?.id) {
      move(String(active.id), to);
    }
    setDrag(undefined);
  };
  const displayRows = useMemo<readonly DisplayRow[]>(
    () =>
      rows.flatMap((row) => {
        const groupKey = row.kind === "album" ? `album:${row.entries[0]?.key ?? ""}` : undefined;
        const children: DisplayRow[] =
          row.kind === "album" && folded.has(row.fileId)
            ? []
            : row.entries.map((entry) => ({
                key: entry.key,
                entryKey: entry.key,
                ...(groupKey === undefined ? {} : { groupKey }),
                kind: "entry",
                entry,
                inAlbum: row.kind === "album",
              }));
        return row.kind === "album"
          ? [{ key: groupKey ?? "", kind: "album", row }, ...children]
          : children;
      }),
    [rows, folded],
  );
  const renderRow = (index: number, windowProps: QueueWindowItemProps = {}) => {
    const display = displayRows[index];
    if (!display) return null;
    if (display.kind === "entry")
      return (
        <QueueItem
          key={display.key}
          entry={display.entry}
          track={tracks.get(display.entry.trackId)}
          inAlbum={display.inAlbum}
          t={words}
          labels={labels}
          container={announceIn}
          playAt={playEntry}
          move={moveEntry}
          remove={removeEntry}
          {...windowProps}
        />
      );
    const row = display.row;
    const songs = songsIn.get(row.fileId) ?? [];
    const first = songs.findIndex((song) => song.id === row.entries[0]?.trackId);
    return (
      <AlbumRow
        key={display.key}
        focusKey={display.key}
        file={tracks.get(row.fileId)}
        place={first + 1}
        count={songs.length}
        folded={folded.has(row.fileId)}
        t={words}
        onFold={() => {
          onFold(row.fileId);
        }}
        onPlay={() => {
          const start = row.entries[0];
          if (start) playAt(start.key, 0);
        }}
        onRemove={() => {
          for (const entry of row.entries) remove(entry.key);
        }}
        {...windowProps}
      />
    );
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={MODIFIERS}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: words(
            "To reorder, press Space to pick the Track up, the arrow keys to move it, and Space again to drop it. Escape puts it back.",
          ),
        },
        ...(announceIn ? { container: announceIn } : {}),
      }}
      onDragEnd={drop}
      onDragStart={({ active }) => {
        if (windowed) {
          setDrag({
            key: String(active.id),
            title: titleOf(entries[placeOf(active.id)]),
            entries,
            folded,
          });
        }
      }}
      onDragCancel={() => {
        setDrag(undefined);
      }}
      cancelDrop={() => invalidated}
    >
      <QueuePlacesContext value={menuPlaceOf}>
        <SortableContext
          items={sortableKeys}
          strategy={verticalListSortingStrategy}
          disabled={invalidated}
        >
          {windowed ? (
            <QueueWindow
              rows={displayRows}
              renderSummary={(display) => <QueueSummary controls={tools} display={display} />}
              renderRow={renderRow}
              listRef={list}
              focusRequest={finishedMove}
              focusFallbackKey={
                finishedMove === undefined
                  ? undefined
                  : displayRows.find(
                      (row) =>
                        row.kind === "album" &&
                        row.row.entries.some((entry) => entry.key === finishedMove.key),
                    )?.key
              }
              overlayTitle={drag?.title}
              invalidated={invalidated}
              container={announceIn}
              keyboardCommands={{
                revision: keyboardRevision,
                titleOf: (key) => titleOf(entries[placeOf(key)]),
                positionOf: (key) => ordinal(placeOf(key), words),
                commit: keyboardMove,
              }}
              panelId={panelId}
              all={showAll}
              onAllChange={onShowAllChange}
            />
          ) : (
            <>
              <QueueSummary controls={tools} />
              <ol ref={list}>{displayRows.map((_, index) => renderRow(index))}</ol>
            </>
          )}
          <span className="visually-hidden" role="status">
            {finishedMove?.arrived !== undefined &&
              words("{{title}} plays {{place}}.", {
                title: titleOf(finishedMove.arrived.entry),
                place: ordinal(finishedMove.arrived.place, words),
              })}
          </span>
        </SortableContext>
      </QueuePlacesContext>
    </DndContext>
  );
});

/** A queued entry on its own, or songs of one split file queued one after another. */
type Row =
  | { readonly kind: "entry"; readonly entries: readonly [Entry] }
  | { readonly kind: "album"; readonly fileId: number; readonly entries: readonly Entry[] };

type DisplayRow = QueueWindowRow &
  (
    | { readonly kind: "entry"; readonly entry: Entry; readonly inAlbum: boolean }
    | { readonly kind: "album"; readonly row: Extract<Row, { readonly kind: "album" }> }
  );

/** Return `entries` as rows: two or more songs of one file in a row are one album's. */
function rowsOf(entries: readonly Entry[], tracks: ReadonlyMap<number, Track>): Row[] {
  const rows: Row[] = [];
  let run: Entry[] = [];
  let runFile: number | null = null;
  const end = () => {
    if (runFile !== null && run.length > 1) {
      rows.push({ kind: "album", fileId: runFile, entries: run });
    } else {
      rows.push(...run.map((entry): Row => ({ kind: "entry", entries: [entry] })));
    }
    run = [];
  };
  for (const entry of entries) {
    const file = tracks.get(entry.trackId)?.segment_of ?? null;
    if (file === null || file !== runFile) {
      end();
    }
    runFile = file;
    run.push(entry);
  }
  end();
  return rows;
}

/** The row naming a split file whose songs follow, where they start in it, and how many it has. */
function AlbumRow({
  focusKey,
  file,
  place,
  count,
  folded,
  onFold,
  onPlay,
  onRemove,
  t,
  windowTop,
  windowIndex,
  windowSetSize,
  windowKey,
  measureRef,
}: {
  readonly focusKey: string;
  readonly file: Track | undefined;
  /** The place in the file of the first song queued, from 1. */
  readonly place: number;
  readonly count: number;
  readonly folded: boolean;
  readonly onFold: () => void;
  /** Play its first song queued now. */
  readonly onPlay: () => void;
  readonly onRemove: () => void;
  readonly t: Words;
} & QueueWindowItemProps) {
  const title = file?.title ?? t("An album no longer here");
  const where = t("{{place}} of {{total}}", { place, total: count });
  return (
    <li
      className="queue-album"
      aria-label={t("{{title}}, {{where}}", { title, where })}
      ref={measureRef}
      data-index={windowIndex}
      data-queue-row={windowKey}
      aria-posinset={windowIndex === undefined ? undefined : windowIndex + 1}
      aria-setsize={windowSetSize}
      style={windowTop === undefined ? undefined : { top: windowTop }}
    >
      <button
        type="button"
        className="icon fold"
        data-queue-focus={focusKey}
        aria-expanded={!folded}
        aria-label={t(folded ? "Show the songs of {{title}}" : "Hide the songs of {{title}}", {
          title,
        })}
        title={folded ? t("Show its songs") : t("Hide its songs")}
        onClick={onFold}
      >
        <CaretRightIcon className="fold-caret" weight="bold" aria-hidden />
      </button>
      <KindMarkWithWords kind="album" reason="split" lyrics={file} t={t} />
      <button
        type="button"
        className="album-title"
        aria-label={t("Play {{title}} from song {{place}}", { title, place })}
        title={t("Play now")}
        onClick={onPlay}
      >
        {title}
      </button>
      <span className="album-place" title={t("From song {{where}}", { where })}>
        {where}
      </span>
      <button
        type="button"
        className="icon remove"
        aria-label={t("Remove the rest of {{title}}", { title })}
        title={t("Remove the rest of the album")}
        onClick={onRemove}
      >
        <XIcon weight="bold" aria-hidden />
      </button>
    </li>
  );
}

/**
 * One entry of what plays next: clicked anywhere but its own buttons, or its title
 * pressed, it plays now.
 */
const QueueItem = memo(function QueueItem({
  entry,
  track,
  inAlbum,
  t,
  labels,
  container,
  playAt,
  move,
  remove,
  windowTop,
  windowIndex,
  windowSetSize,
  windowKey,
  measureRef,
  droppableDisabled,
  sortingDisabled,
  onMenuOpenChange,
  keyboardSource,
  keyboardTarget,
}: {
  readonly entry: Entry;
  readonly track: Track | undefined;
  /** Whether it shows under its album's row. */
  readonly inAlbum: boolean;
  readonly t: Words;
  readonly labels: RowLabels;
  readonly container: HTMLElement | null | undefined;
} & Pick<Player, "playAt" | "move" | "remove"> &
  QueueWindowItemProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: entry.key,
    disabled: {
      draggable: sortingDisabled ?? false,
      droppable: (sortingDisabled ?? false) || (droppableDisabled ?? false),
    },
  });
  const rowRef = useCallback(
    (node: HTMLLIElement | null) => {
      setNodeRef(node);
      measureRef?.(node);
    },
    [setNodeRef, measureRef],
  );
  const title = track?.title ?? labels.missingTrack;
  const reorderLabel = useMemo(() => t("Reorder {{view}}", { view: title }), [t, title]);
  return (
    <li
      ref={rowRef}
      data-index={windowIndex}
      data-queue-row={windowKey}
      data-keyboard-source={keyboardSource ? true : undefined}
      data-keyboard-target={keyboardTarget ? true : undefined}
      aria-posinset={windowIndex === undefined ? undefined : windowIndex + 1}
      aria-setsize={windowSetSize}
      className={
        [inAlbum ? "in-album" : "", isDragging ? "dragging" : ""].join(" ").trim() || undefined
      }
      style={{
        top: windowTop,
        transform: sortingDisabled ? undefined : CSS.Translate.toString(transform),
        transition,
      }}
      onClick={(event) => {
        if (
          event.target instanceof Element &&
          event.currentTarget.contains(event.target) &&
          event.target.closest("button") === null
        ) {
          playAt(entry.key, 0);
        }
      }}
    >
      <button
        type="button"
        className="icon handle"
        ref={setActivatorNodeRef}
        aria-label={reorderLabel}
        title={labels.dragToReorder}
        {...attributes}
        {...listeners}
        aria-pressed={keyboardSource ? true : attributes["aria-pressed"]}
        data-sortable-handle=""
        aria-roledescription={labels.sortable}
      >
        <DotsSixVerticalIcon weight="bold" aria-hidden />
      </button>
      <QueueItemBody
        entryKey={entry.key}
        title={title}
        track={track}
        t={t}
        labels={labels}
        container={container}
        playAt={playAt}
        move={move}
        remove={remove}
        onMenuOpenChange={onMenuOpenChange}
      />
    </li>
  );
});

const QueueItemBody = memo(function QueueItemBody({
  entryKey,
  title,
  track,
  t,
  labels,
  container,
  playAt,
  move,
  remove,
  onMenuOpenChange,
}: {
  readonly entryKey: string;
  readonly title: string;
  readonly track: Track | undefined;
  readonly t: Words;
  readonly labels: RowLabels;
  readonly container: HTMLElement | null | undefined;
} & Pick<Player, "playAt" | "move" | "remove"> &
  Pick<QueueWindowItemProps, "onMenuOpenChange">) {
  const playLabel = useMemo(() => t("Play {{title}} now", { title }), [t, title]);
  return (
    <>
      <Cover size="small" cover={track?.cover ?? null} className="thumb" />
      {track !== undefined && (
        <KindMarkWithWords kind={track.kind} reason={track.kind_reason} lyrics={track} t={t} />
      )}
      <button
        type="button"
        className="entry-title"
        aria-label={playLabel}
        title={labels.playNow}
        onClick={() => {
          playAt(entryKey, 0);
        }}
      >
        {title}
      </button>
      <span className="entry-artist">{track?.artist}</span>
      <QueueItemMenu
        entryKey={entryKey}
        title={title}
        t={t}
        labels={labels}
        container={container}
        move={move}
        remove={remove}
        onMenuOpenChange={onMenuOpenChange}
      />
    </>
  );
});

function QueueItemMenu({
  entryKey,
  title,
  t,
  labels,
  container,
  move,
  remove,
  onMenuOpenChange,
}: {
  readonly entryKey: string;
  readonly title: string;
  readonly t: Words;
  readonly labels: RowLabels;
  readonly container: HTMLElement | null | undefined;
} & Pick<Player, "move" | "remove"> &
  Pick<QueueWindowItemProps, "onMenuOpenChange">) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    onMenuOpenChange?.(entryKey, true);
    return () => onMenuOpenChange?.(entryKey, false);
  }, [open, entryKey, onMenuOpenChange]);
  const actionLabel = useMemo(() => t("Up next actions for {{title}}", { title }), [t, title]);
  return (
    <Menu.Root modal={false} open={open} onOpenChange={setOpen}>
      <Menu.Trigger asChild>
        <QueueMenuButton
          type="button"
          className="icon queue-more"
          data-queue-focus={entryKey}
          aria-label={actionLabel}
          title={labels.moreActions}
          onClick={() => {
            setOpen((was) => !was);
          }}
        >
          <DotsThreeIcon weight="bold" aria-hidden />
        </QueueMenuButton>
      </Menu.Trigger>
      {open && (
        <Menu.Portal container={container}>
          <QueueItemMenuContent entryKey={entryKey} labels={labels} move={move} remove={remove} />
        </Menu.Portal>
      )}
    </Menu.Root>
  );
}

function QueueItemMenuContent({
  entryKey,
  labels,
  move,
  remove,
}: {
  readonly entryKey: string;
  readonly labels: RowLabels;
} & Pick<Player, "move" | "remove">) {
  const panelId = useContext(QueuePanelIdContext);
  const placeOf = useContext(QueuePlacesContext);
  const position = placeOf(entryKey);
  if (position === undefined) return null;
  const { place, last } = position;
  const moves = [
    { key: "top", label: labels.moveToTop, to: 0, icon: ArrowLineUpIcon },
    { key: "up", label: labels.moveUp, to: place - 1, icon: ArrowUpIcon },
    { key: "down", label: labels.moveDown, to: place + 1, icon: ArrowDownIcon },
    { key: "end", label: labels.moveToEnd, to: last, icon: ArrowLineDownIcon },
  ];
  return (
    <Menu.Content
      data-queue-menu={entryKey}
      data-queue-panel={panelId}
      className="track-menu"
      align="end"
      sideOffset={4}
      collisionPadding={8}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
    >
      {moves.map(({ key, label, to, icon: Icon }) => (
        <Menu.Item
          key={key}
          className="track-menu-item"
          disabled={to < 0 || to > last || to === place}
          onSelect={() => {
            move(entryKey, to);
          }}
        >
          <Icon className="track-menu-icon" aria-hidden />
          {label}
        </Menu.Item>
      ))}
      <Menu.Separator className="track-menu-separator" />
      <Menu.Item
        className="track-menu-item"
        onSelect={() => {
          remove(entryKey);
        }}
      >
        <XIcon className="track-menu-icon" aria-hidden />
        {labels.remove}
      </Menu.Item>
    </Menu.Content>
  );
}

// Open on click, not pointer down, so a swipe starting on the button scrolls.
function QueueMenuButton(props: ComponentPropsWithRef<"button">) {
  return <button {...props} onPointerDown={undefined} />;
}

/** Return "next", "second", and so on, for a place in what plays next. */
function ordinal(place: number, t: Words): string {
  const labels = ["next", "second", "third", "fourth", "fifth"];
  const label = labels[place];
  return label === undefined ? t("at place {{place}}", { place: place + 1 }) : t(label);
}
