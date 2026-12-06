/** @file The Albums view's windowed rows, reading mode, and route-local scroll position. */

import { defaultRangeExtractor, useWindowVirtualizer } from "@tanstack/react-virtual";
import {
  type RefObject,
  type KeyboardEvent,
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { lengthFormatter } from "../format";
import { type FavoriteGroups, isFavoriteAlbum } from "../library/favoriteGroups";
import type { Album } from "../library/views";
import { useWords } from "../locale";
import { AlbumLink, AlbumList } from "./AlbumList";
import { ArtworkGroup } from "./AdaptiveArtwork";
import {
  type AlbumAnchor,
  type AlbumPositions,
  albumIdentity,
  anchorIndex,
  retainedRows,
} from "./albumWindow";
import { type AlbumGeometry, useAlbumGeometry } from "./useAlbumGeometry";

function albumElement(root: HTMLElement, key: string): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>("[data-album-key]")].find(
    (item) => item.dataset.albumKey === key,
  );
}

function visibleAlbum(
  root: HTMLElement,
  keys: readonly string[],
  before: number,
): AlbumAnchor | undefined {
  const first = [...root.querySelectorAll<HTMLElement>("[data-album-key]")].find(
    (item) => item.getBoundingClientRect().bottom > before,
  );
  const key = first?.dataset.albumKey;
  if (first === undefined || key === undefined) return undefined;
  const index = keys.indexOf(key);
  return index < 0 ? undefined : { key, index, offset: first.getBoundingClientRect().top - before };
}

/** Retains complete catalog data while mounting only nearby rows and keyboard boundaries. */
export const AlbumGallery = memo(function AlbumGallery({
  albums,
  favorites,
  route,
  positions,
  heading,
}: {
  readonly albums: readonly Album[];
  readonly favorites: FavoriteGroups;
  readonly route: string;
  readonly positions: AlbumPositions;
  readonly heading?: RefObject<HTMLHeadingElement | null>;
}) {
  const t = useWords();
  const help = useId();
  const [saved] = useState(() => positions.read(route));
  const [all, setAll] = useState(saved?.all ?? false);
  const [restore, setRestore] = useState<AlbumAnchor | undefined>(saved?.anchor);
  const root = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const geometry = useAlbumGeometry(root, probe);
  const [catalog, setCatalog] = useState(() => ({
    albums,
    keys: albums.map(albumIdentity),
    generation: 0,
  }));
  if (catalog.albums !== albums) {
    const next = albums.map(albumIdentity);
    const changed =
      next.length !== catalog.keys.length || next.some((key, index) => key !== catalog.keys[index]);
    setCatalog({ albums, keys: next, generation: catalog.generation + (changed ? 1 : 0) });
  }
  const { keys, generation } = catalog;
  const anchor = useRef(saved?.anchor);
  const previousGeometry = useRef(geometry);
  const previousKeys = useRef(keys);
  const restoring = useRef(restore !== undefined);
  const correction = useRef(0);
  const supported = typeof ResizeObserver !== "undefined";

  const record = useEffectEvent(() => {
    const element = root.current;
    if (element === null || geometry === undefined || restoring.current || restore !== undefined)
      return;
    const bounds = element.getBoundingClientRect();
    const sizing = probe.current?.getBoundingClientRect();
    // Keep the last settled anchor while CSS and row measurements disagree.
    if (
      sizing === undefined ||
      Math.abs(bounds.width - geometry.width) > 0.5 ||
      Math.abs(bounds.top + window.scrollY - geometry.top) > 0.5 ||
      Math.abs(sizing.width - geometry.minimumWidth) > 0.5 ||
      Math.abs(sizing.height - geometry.rowExtraHeight) > 0.5
    )
      return;
    const current = visibleAlbum(element, keys, geometry.before);
    if (current === undefined) return;
    anchor.current = current;
    positions.save(route, { anchor: anchor.current, all });
  });

  useLayoutEffect(() => {
    const element = root.current;
    const title = heading?.current;
    return () => {
      if (element?.contains(document.activeElement)) {
        queueMicrotask(() => {
          if (
            title?.isConnected &&
            !title.parentElement?.parentElement?.querySelector(".album-gallery")
          ) {
            title.focus();
          }
        });
      }
    };
  }, [heading]);

  useLayoutEffect(() => {
    if (geometry === undefined) return;
    const changed =
      previousGeometry.current !== undefined &&
      (previousGeometry.current.width !== geometry.width ||
        previousGeometry.current.rowHeight !== geometry.rowHeight ||
        previousGeometry.current.columns !== geometry.columns ||
        previousGeometry.current.before !== geometry.before ||
        previousGeometry.current.top !== geometry.top ||
        previousGeometry.current.gap !== geometry.gap);
    const reordered =
      previousKeys.current.length !== keys.length ||
      previousKeys.current.some((key, index) => keys[index] !== key);
    previousGeometry.current = geometry;
    previousKeys.current = keys;
    if ((changed || reordered) && anchor.current !== undefined && restore === undefined) {
      restoring.current = true;
      correction.current = 0;
      setRestore(anchor.current);
    }
  }, [geometry, keys, restore]);

  useLayoutEffect(() => {
    const element = root.current;
    if (element === null || geometry === undefined || restore === undefined) return;
    const key = keys[anchorIndex(keys, restore)];
    if (key === undefined) {
      restoring.current = false;
      return;
    }
    const move = () => {
      const current = root.current === null ? undefined : albumElement(root.current, key);
      if (current === undefined || !restoring.current) return;
      const difference = current.getBoundingClientRect().top - geometry.before - restore.offset;
      window.scrollTo({ top: window.scrollY + difference, behavior: "instant" });
    };
    restoring.current = true;
    move();
    const frame = requestAnimationFrame(() => {
      if (correction.current === 0) {
        correction.current++;
        move();
      }
      restoring.current = false;
      setRestore(undefined);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [geometry, keys, restore, all]);

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        record();
      });
    };
    const cancel = () => {
      restoring.current = false;
      setRestore(undefined);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        ["Tab", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Space"].includes(
          event.code,
        )
      ) {
        cancel();
      }
    };
    const onPointer = (event: PointerEvent) => {
      if (
        event.clientX >= document.documentElement.clientWidth ||
        event.target instanceof Element
      ) {
        cancel();
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (!(event.target instanceof Node) || !root.current?.contains(event.target)) cancel();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", cancel, { passive: true });
    window.addEventListener("touchstart", cancel, { passive: true });
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    onScroll();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("touchstart", cancel);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
    };
  }, [geometry, all]);

  return (
    <ArtworkGroup>
      <div className="album-reading-mode">
        <button
          type="button"
          className="secondary"
          aria-pressed={all}
          aria-describedby={help}
          onClick={() => {
            const next = !all;
            restoring.current = false;
            setRestore(undefined);
            setAll(next);
            if (root.current !== null && geometry !== undefined) {
              anchor.current = visibleAlbum(root.current, keys, geometry.before);
            }
            const first = keys[0];
            if (first !== undefined) {
              positions.save(route, {
                all: next,
                anchor: anchor.current ?? { key: first, index: 0, offset: 0 },
              });
            }
          }}
        >
          {t("Show all albums")}
        </button>
        <small id={help}>{t("Full list for reading tools; slower for large libraries.")}</small>
      </div>
      <div ref={root} className="groups album-gallery">
        <div ref={probe} className="album-sizing" aria-hidden />
        {all || !supported ? (
          <AlbumList albums={albums} favorites={favorites} deferOffscreen adaptive />
        ) : geometry === undefined ? (
          <div className="album-loading" role="status">
            {t("Loading…")}
          </div>
        ) : (
          <WindowedAlbums
            albums={albums}
            keys={keys}
            generation={generation}
            favorites={favorites}
            geometry={geometry}
            restore={restore}
          />
        )}
      </div>
    </ArtworkGroup>
  );
});

function WindowedAlbums({
  albums,
  keys,
  generation,
  favorites,
  geometry,
  restore,
}: {
  readonly albums: readonly Album[];
  readonly keys: readonly string[];
  readonly generation: number;
  readonly favorites: FavoriteGroups;
  readonly geometry: AlbumGeometry;
  readonly restore: AlbumAnchor | undefined;
}) {
  const t = useWords();
  const lengthOf = lengthFormatter(t);
  const root = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<AlbumAnchor>();
  const [pending, setPending] = useState<{ key: string; generation: number }>();
  const requested = useRef(pending);
  const count = Math.ceil(albums.length / geometry.columns);
  const focusBefore = geometry.before + 8;
  const focusAfter = geometry.after + 8;
  const rowKeys = useMemo(
    () =>
      Array.from({ length: count }, (_, index) =>
        JSON.stringify(keys.slice(index * geometry.columns, (index + 1) * geometry.columns)),
      ),
    [keys, count, geometry.columns],
  );
  const [focusedRow = -1, pendingRow = -1, restoreRow = -1] = [
    focused === undefined ? -1 : anchorIndex(keys, focused),
    pending === undefined ? -1 : keys.indexOf(pending.key),
    restore === undefined ? -1 : anchorIndex(keys, restore),
  ].map((index) => (index < 0 ? -1 : Math.floor(index / geometry.columns)));
  const rangeExtractor = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) =>
      retainedRows(defaultRangeExtractor(range), count, [focusedRow, pendingRow, restoreRow]),
    [count, focusedRow, pendingRow, restoreRow],
  );
  const virtual = useWindowVirtualizer<HTMLDivElement>({
    count,
    estimateSize: () => geometry.rowHeight,
    overscan: 2,
    gap: geometry.gap,
    scrollMargin: geometry.top,
    scrollPaddingStart: focusBefore,
    scrollPaddingEnd: focusAfter,
    rangeExtractor,
    getItemKey: useCallback((index: number) => rowKeys[index] ?? index, [rowKeys]),
  });

  useLayoutEffect(() => {
    virtual.measure();
  }, [virtual, geometry.width, geometry.rowHeight]);

  useEffect(() => {
    const clear = () => {
      requested.current = undefined;
      setPending(undefined);
      setFocused(undefined);
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        clear();
      }
    };
    const onBlur = (event: FocusEvent) => {
      if (
        event.target instanceof Node &&
        event.target.isConnected &&
        root.current?.contains(event.target) &&
        (!(event.relatedTarget instanceof Node) || !root.current.contains(event.relatedTarget))
      ) {
        clear();
      }
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    return () => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
    };
  }, []);

  useLayoutEffect(() => {
    const element = root.current;
    if (element === null) return;
    if (pending !== undefined) {
      if (pending.generation === generation) {
        const target = albumElement(element, pending.key)?.querySelector("a");
        if (target !== null && target !== undefined) {
          target.focus({ preventScroll: true });
          virtual.scrollToIndex(Math.floor(keys.indexOf(pending.key) / geometry.columns), {
            align: "auto",
          });
        }
      }
      requested.current = undefined;
      // The requested row must commit before its link can take focus.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPending(undefined);
    } else if (focused !== undefined && document.activeElement === document.body) {
      const key = keys[anchorIndex(keys, focused)];
      if (key !== undefined) {
        albumElement(element, key)?.querySelector("a")?.focus({ preventScroll: true });
      }
    }
  }, [pending, generation, focused, keys, geometry, virtual]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    const item =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-album-key]")
        : null;
    if (requested.current?.generation !== generation) requested.current = undefined;
    const current = requested.current?.key ?? item?.dataset.albumKey;
    if (current === undefined) return;
    const index = keys.indexOf(current);
    const next = keys[index + (event.shiftKey ? -1 : 1)];
    if (next === undefined) {
      if (requested.current !== undefined) event.preventDefault();
      return;
    }
    if (requested.current !== undefined && item?.dataset.albumKey === next) {
      event.preventDefault();
      requested.current = undefined;
      setPending(undefined);
      return;
    }
    if (
      requested.current === undefined &&
      root.current !== null &&
      albumElement(root.current, next) !== undefined
    )
      return;
    event.preventDefault();
    const request = { key: next, generation };
    requested.current = request;
    setPending(request);
  };

  const style = {
    height: virtual.getTotalSize(),
    "--album-focus-before": `${String(focusBefore)}px`,
    "--album-focus-after": `${String(focusAfter)}px`,
  };
  return (
    <div
      ref={root}
      role="list"
      aria-label={t("Albums")}
      className="album-window"
      style={style}
      onKeyDown={onKeyDown}
      onFocusCapture={(event) => {
        const key = event.target.closest<HTMLElement>("[data-album-key]")?.dataset.albumKey;
        if (key !== undefined) {
          setFocused({ key, index: keys.indexOf(key), offset: 0 });
          requested.current = undefined;
          setPending(undefined);
        }
      }}
    >
      {virtual.getVirtualItems().map((row) => (
        <div
          key={row.key}
          ref={virtual.measureElement}
          data-index={row.index}
          role="presentation"
          className="album-row"
          style={{
            gridTemplateColumns: `repeat(${String(geometry.columns)}, minmax(0, 1fr))`,
            transform: `translateY(${String(row.start - geometry.top)}px)`,
          }}
        >
          {albums
            .slice(row.index * geometry.columns, (row.index + 1) * geometry.columns)
            .map((album, column) => {
              const key = keys[row.index * geometry.columns + column] ?? albumIdentity(album);
              const favorite = isFavoriteAlbum(favorites, album.artist, album.name);
              return (
                <div
                  key={key}
                  role="listitem"
                  aria-posinset={row.index * geometry.columns + column + 1}
                  aria-setsize={albums.length}
                  data-album-key={key}
                  className={favorite ? "favorite" : ""}
                >
                  <AlbumLink album={album} favorite={favorite} t={t} lengthOf={lengthOf} adaptive />
                </div>
              );
            })}
        </div>
      ))}
    </div>
  );
}
