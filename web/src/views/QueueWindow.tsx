/** @file An opt-in queue window retaining rows needed by focus, menus, and dragging. */

import { DragOverlay, useDndContext } from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor } from "@dnd-kit/modifiers";
import { defaultRangeExtractor, observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import "./QueueWindow.css";
import { ListDisplay } from "./ListDisplay";
import {
  indexQueueRows,
  queueDragRows,
  retainedQueueRows,
  type QueueWindowRow,
} from "./queueWindowRows";
import { useQueueKeyboardMove, type QueueKeyboardCommands } from "./useQueueKeyboardMove";

export interface QueueWindowItemProps {
  readonly windowTop?: number | undefined;
  readonly windowIndex?: number | undefined;
  readonly windowSetSize?: number | undefined;
  readonly windowKey?: string | undefined;
  readonly measureRef?: ((node: HTMLLIElement | null) => void) | undefined;
  readonly droppableDisabled?: boolean | undefined;
  readonly sortingDisabled?: boolean | undefined;
  readonly keyboardSource?: boolean | undefined;
  readonly keyboardTarget?: boolean | undefined;
  readonly onMenuOpenChange?: ((key: string, open: boolean) => void) | undefined;
}

interface FocusRequest {
  readonly key: string;
  readonly last: boolean;
}

interface Anchor {
  readonly key: string;
  readonly offset: number;
  readonly rows: readonly QueueWindowRow[];
}

const OVERLAY_MODIFIERS = [restrictToFirstScrollableAncestor];
const controlsOf = (row: Element) => [
  ...row.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
];

function measureQueueHeader(pane: HTMLElement) {
  const header = pane.querySelector<HTMLElement>(":scope > header");
  const sticky = header !== null && getComputedStyle(header).position === "sticky";
  const bounds = header?.getBoundingClientRect();
  return {
    sticky,
    height: sticky ? (bounds?.height ?? 0) : 0,
    inset: sticky && bounds ? Math.max(0, bounds.bottom - pane.getBoundingClientRect().top) : 0,
  };
}

function showRow(pane: HTMLElement, row: HTMLElement, inset: number): void {
  const box = row.getBoundingClientRect();
  const bounds = pane.getBoundingClientRect();
  const top = bounds.top + inset;
  if (box.top < top) pane.scrollTop += box.top - top;
  else if (box.bottom > bounds.bottom) pane.scrollTop += box.bottom - bounds.bottom;
}

function queueRowHeight(element: Element): number {
  const style = getComputedStyle(element);
  const height = element.getBoundingClientRect().height;
  return height > 0
    ? height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0)
    : 64;
}

/** Render selected queue rows inside their existing scroll panel, with a complete-list fallback. */
export function QueueWindow({
  rows,
  length,
  renderRow,
  listRef,
  focusRequest,
  focusFallbackKey,
  overlayTitle,
  invalidated,
  container,
  keyboardCommands,
  panelId,
  all,
  onAllChange,
}: {
  readonly rows: readonly QueueWindowRow[];
  readonly length: ReactNode;
  readonly renderRow: (index: number, props: QueueWindowItemProps) => ReactNode;
  readonly listRef: RefObject<HTMLOListElement | null>;
  readonly focusRequest: { readonly key: string } | undefined;
  readonly focusFallbackKey: string | undefined;
  readonly overlayTitle: string | undefined;
  readonly invalidated: boolean;
  readonly container: HTMLElement | null | undefined;
  readonly keyboardCommands: QueueKeyboardCommands;
  readonly panelId: string;
  readonly all: boolean;
  readonly onAllChange: (all: boolean) => void;
}) {
  const { active, over } = useDndContext();
  const renderAll = all || rows.length <= 50;
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const [margin, setMargin] = useState(0);
  const [headerInset, setHeaderInset] = useState(0);
  const [focused, setFocused] = useState<string>();
  const [menus, setMenus] = useState<readonly string[]>([]);
  const [pending, setPending] = useState<FocusRequest>();
  const [restoreKey, setRestoreKey] = useState<string>();
  const [geometryRevision, setGeometryRevision] = useState(0);
  const anchor = useRef<Anchor | undefined>(undefined);
  const previousRows = useRef(rows);
  const anchorPending = useRef(false);
  const geometry = useRef({ width: 0, font: "", headerHeight: 0, sticky: false });
  const restorationFrame = useRef<number | undefined>(undefined);
  const probe = useRef<HTMLSpanElement>(null);
  const consumedFocus = useRef(focusRequest);
  const consumedKeyboardFocus = useRef<object | undefined>(undefined);
  const selfKeyboardDrop = useRef<readonly string[] | undefined>(undefined);
  const activeKey = typeof active?.id === "string" ? active.id : undefined;
  const overKey = typeof over?.id === "string" ? over.id : activeKey;
  const dragKeys = invalidated
    ? []
    : [activeKey, overKey].filter((key): key is string => key !== undefined);
  const indexed = useMemo(() => indexQueueRows(rows), [rows]);
  const keyboardKeys = useMemo(
    () => indexed.entries.flatMap((index) => rows[index]?.entryKey ?? []),
    [rows, indexed],
  );
  const keyboard = useQueueKeyboardMove(
    keyboardKeys,
    {
      ...keyboardCommands,
      commit: (source, target, revision) => {
        const expected = [...keyboardKeys];
        const from = expected.indexOf(source);
        const to = expected.indexOf(target);
        if (from >= 0 && to >= 0) {
          expected.splice(from, 1);
          expected.splice(to, 0, source);
          selfKeyboardDrop.current = expected;
        }
        if (restorationFrame.current !== undefined) {
          cancelAnimationFrame(restorationFrame.current);
          restorationFrame.current = undefined;
        }
        const moved = keyboardCommands.commit(source, target, revision);
        if (!moved) selfKeyboardDrop.current = undefined;
        return moved;
      },
    },
    listRef,
    active !== null,
  );
  const logicalKeys = keyboard.destination
    ? [keyboard.destination.source, keyboard.destination.target]
    : [];
  const cancelKeyboardMove = keyboard.cancel;
  const keyboardFocus = keyboard.onFocus;
  const clearKeyboardFocusRequest = keyboard.clearFocusRequest;
  dragKeys.push(...logicalKeys);
  const dragRows = queueDragRows(rows, dragKeys, indexed);
  const pins = [...menus, focused, pending?.key, restoreKey, keyboard.focusRequest?.key].filter(
    (key): key is string => key !== undefined,
  );
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => pane,
    getItemKey: (index) => rows[index]?.key ?? index,
    estimateSize: () => 64,
    initialRect: { width: 400, height: 400 },
    observeElementRect: (instance, changed) =>
      observeElementRect(instance, (rect) => {
        changed({ width: rect.width || 400, height: rect.height || 400 });
      }),
    overscan: 4,
    scrollMargin: margin,
    scrollPaddingStart: headerInset,
    enabled: !renderAll,
    rangeExtractor: (range) =>
      retainedQueueRows(rows, defaultRangeExtractor(range), pins, dragKeys, indexed),
    measureElement: queueRowHeight,
  });
  const onMenuOpenChange = useCallback((key: string, open: boolean) => {
    setMenus((was) =>
      open ? (was.includes(key) ? was : [...was, key]) : was.filter((each) => each !== key),
    );
  }, []);

  const recordAnchor = useCallback(() => {
    if (!pane) return;
    const header = measureQueueHeader(pane);
    if (
      !listRef.current ||
      anchorPending.current ||
      geometry.current.width !== pane.clientWidth ||
      geometry.current.headerHeight !== header.height ||
      geometry.current.sticky !== header.sticky ||
      geometry.current.font !== getComputedStyle(document.documentElement).fontSize
    )
      return;
    if (pane.scrollTop === 0) {
      anchor.current = undefined;
      return;
    }
    const top = pane.getBoundingClientRect().top + header.inset;
    const row = [...listRef.current.querySelectorAll<HTMLElement>("[data-queue-row]")].find(
      (element) => element.getBoundingClientRect().bottom > top + 1,
    );
    const key = row?.dataset.queueRow;
    if (row && key) anchor.current = { key, offset: row.getBoundingClientRect().top - top, rows };
  }, [pane, listRef, rows]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const panel = list?.closest<HTMLElement>(".queue");
    if (!list || !panel) return;
    setPane(panel);
    const originalScrollPadding = panel.style.scrollPaddingBlockStart;
    const header = measureQueueHeader(panel);
    geometry.current = {
      width: panel.clientWidth,
      font: getComputedStyle(document.documentElement).fontSize,
      headerHeight: header.height,
      sticky: header.sticky,
    };
    const updateInset = () => {
      const inset = measureQueueHeader(panel).inset;
      setHeaderInset(inset);
      panel.style.scrollPaddingBlockStart = `${String(inset)}px`;
    };
    const update = () => {
      setMargin(
        list.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop,
      );
      const nextFont = getComputedStyle(document.documentElement).fontSize;
      const measuredHeader = measureQueueHeader(panel);
      updateInset();
      if (
        geometry.current.width !== panel.clientWidth ||
        geometry.current.font !== nextFont ||
        geometry.current.headerHeight !== measuredHeader.height ||
        geometry.current.sticky !== measuredHeader.sticky
      ) {
        geometry.current = {
          width: panel.clientWidth,
          font: nextFont,
          headerHeight: measuredHeader.height,
          sticky: measuredHeader.sticky,
        };
        anchorPending.current = true;
        setRestoreKey(anchor.current?.key);
        setGeometryRevision((revision) => revision + 1);
        if (!renderAll) {
          // A mounted row may have reported its new height before the reset.
          const sizes = [...list.querySelectorAll<HTMLLIElement>(":scope > li[data-index]")].map(
            (row) => [Number(row.dataset.index), queueRowHeight(row)] as const,
          );
          virtualizer.measure();
          // Rebuild the estimates before resizeItem compares them with the mounted heights.
          virtualizer.getTotalSize();
          for (const [index, size] of sizes) virtualizer.resizeItem(index, size);
        }
      }
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(panel);
    observer?.observe(document.documentElement);
    if (probe.current) observer?.observe(probe.current);
    for (const child of panel.children) if (child !== list) observer?.observe(child);
    window.addEventListener("resize", update);
    panel.addEventListener("scroll", updateInset);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
      panel.removeEventListener("scroll", updateInset);
      panel.style.scrollPaddingBlockStart = originalScrollPadding;
    };
  }, [listRef, virtualizer, renderAll]);

  useLayoutEffect(() => {
    if (previousRows.current !== rows) {
      anchorPending.current = true;
      previousRows.current = rows;
      const expected = selfKeyboardDrop.current;
      selfKeyboardDrop.current = undefined;
      if (
        expected?.length === keyboardKeys.length &&
        expected.every((key, index) => key === keyboardKeys[index])
      ) {
        anchorPending.current = false;
        anchor.current = undefined;
        setRestoreKey(undefined);
        return;
      }
    }
    if (!anchorPending.current || !pane) return;
    const saved = anchor.current;
    if (!saved) {
      anchorPending.current = false;
      return;
    }
    let index = rows.findIndex((row) => row.key === saved.key);
    if (index < 0) {
      const former = saved.rows.findIndex((row) => row.key === saved.key);
      const group = saved.rows[former]?.groupKey;
      index = rows.findIndex((row) => row.key === group);
      if (index < 0) {
        const surviving = saved.rows
          .slice(former)
          .find((row) => rows.some((current) => current.key === row.key));
        index = surviving ? rows.findIndex((row) => row.key === surviving.key) : rows.length - 1;
      }
    }
    if (index >= 0) {
      const key = rows[index]?.key;
      setRestoreKey(key);
      const restore = () => {
        const element = [
          ...(listRef.current?.querySelectorAll<HTMLElement>("[data-queue-row]") ?? []),
        ].find((element) => element.dataset.queueRow === key);
        if (element) {
          pane.scrollTop +=
            element.getBoundingClientRect().top -
            pane.getBoundingClientRect().top -
            measureQueueHeader(pane).inset -
            saved.offset;
        } else if (!renderAll)
          virtualizer.scrollToIndex(index, { align: "start", behavior: "auto" });
      };
      restore();
      if (restorationFrame.current !== undefined) cancelAnimationFrame(restorationFrame.current);
      restorationFrame.current = requestAnimationFrame(() => {
        restore();
        restorationFrame.current = requestAnimationFrame(() => {
          restore();
          anchorPending.current = false;
          restorationFrame.current = undefined;
          setRestoreKey(undefined);
        });
      });
      return;
    }
    anchorPending.current = false;
  }, [rows, pane, listRef, renderAll, virtualizer, geometryRevision, keyboardKeys, headerInset]);
  useEffect(
    () => () => {
      if (restorationFrame.current !== undefined) cancelAnimationFrame(restorationFrame.current);
    },
    [],
  );

  useEffect(() => {
    if (!pane) return;
    pane.addEventListener("scroll", recordAnchor);
    return () => {
      pane.removeEventListener("scroll", recordAnchor);
    };
  }, [pane, recordAnchor]);

  useEffect(() => {
    if (!pane) return;
    const cancel = () => {
      selfKeyboardDrop.current = undefined;
      cancelKeyboardMove(false);
    };
    pane.addEventListener("pointerdown", cancel, true);
    return () => {
      pane.removeEventListener("pointerdown", cancel, true);
    };
  }, [pane, cancelKeyboardMove]);

  useEffect(() => {
    const focus = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      keyboardFocus(event.target);
      const row = event.target.closest<HTMLElement>("[data-queue-row]");
      if (row && listRef.current?.contains(row)) setFocused(row.dataset.queueRow);
      else if (
        event.target.closest<HTMLElement>("[data-queue-menu]")?.dataset.queuePanel !== panelId
      ) {
        setFocused(undefined);
        setPending(undefined);
        cancelKeyboardMove(false);
      }
    };
    document.addEventListener("focusin", focus);
    return () => {
      document.removeEventListener("focusin", focus);
    };
  }, [listRef, cancelKeyboardMove, keyboardFocus, panelId]);

  useLayoutEffect(() => {
    const request = pending;
    if (!request) return;
    const index = rows.findIndex((row) => row.key === request.key);
    const element = [
      ...(listRef.current?.querySelectorAll<HTMLElement>("[data-queue-row]") ?? []),
    ].find((element) => element.dataset.queueRow === request.key);
    if (index < 0) {
      setPending(undefined);
      return;
    }
    if (element) {
      if (!renderAll) virtualizer.scrollToIndex(index, { align: "auto", behavior: "auto" });
      else if (pane) showRow(pane, element, headerInset);
      const buttons = controlsOf(element);
      (request.last ? buttons.at(-1) : buttons[0])?.focus({ preventScroll: true });
      setPending(undefined);
    }
  }, [pending, rows, listRef, virtualizer, renderAll, pane, headerInset]);

  useLayoutEffect(() => {
    if (!focusRequest || consumedFocus.current === focusRequest) return;
    consumedFocus.current = focusRequest;
    if (document.activeElement !== document.body) return;
    const row = rows.find((row) => row.entryKey === focusRequest.key);
    const fallback = rows.find((row) => row.key === focusFallbackKey);
    if (row) setPending({ key: row.key, last: true });
    else if (fallback) setPending({ key: fallback.key, last: false });
  }, [focusRequest, focusFallbackKey, rows]);

  useLayoutEffect(() => {
    const request = keyboard.focusRequest;
    if (!request || consumedKeyboardFocus.current === request) return;
    consumedKeyboardFocus.current = request;
    clearKeyboardFocusRequest();
    const activeElement = document.activeElement;
    const sourceRow =
      activeElement instanceof Element
        ? activeElement.closest<HTMLElement>("[data-queue-row]")
        : null;
    if (activeElement === document.body || sourceRow?.dataset.queueRow === request.key) {
      setPending({ key: request.key, last: false });
    }
  }, [keyboard.focusRequest, clearKeyboardFocusRequest]);

  useLayoutEffect(() => {
    const target = keyboard.destination?.target;
    if (!target || !pane) return;
    const index = indexed.byKey.get(target);
    if (index === undefined) return;
    if (!renderAll) virtualizer.scrollToIndex(index, { align: "auto", behavior: "auto" });
    else {
      const element = [
        ...(listRef.current?.querySelectorAll<HTMLElement>("[data-queue-row]") ?? []),
      ].find((row) => row.dataset.queueRow === target);
      if (!element) return;
      showRow(pane, element, headerInset);
    }
  }, [keyboard.destination, pane, renderAll, indexed, virtualizer, listRef, headerInset]);

  const onKeyDown = (event: KeyboardEvent<HTMLOListElement>) => {
    const cancelingKeyboardMove = event.key === "Tab" && keyboard.destination !== undefined;
    if (keyboard.onKeyDown(event)) return;
    if (event.key !== "Tab" || active || renderAll || !(event.target instanceof Element)) return;
    const element = event.target.closest<HTMLElement>("[data-queue-row]");
    if (!element) return;
    const index = rows.findIndex((row) => row.key === element.dataset.queueRow);
    const buttons = controlsOf(element);
    if (event.target !== (event.shiftKey ? buttons[0] : buttons.at(-1))) return;
    const next = rows[index + (event.shiftKey ? -1 : 1)];
    if (!next) return;
    const mounted = [
      ...(listRef.current?.querySelectorAll<HTMLElement>("[data-queue-row]") ?? []),
    ].some((row) => row.dataset.queueRow === next.key);
    if (mounted && !cancelingKeyboardMove) return;
    event.preventDefault();
    setPending({ key: next.key, last: event.shiftKey });
  };
  const visibleStart = virtualizer.range?.startIndex ?? 0;
  const visibleEnd = virtualizer.range?.endIndex ?? 0;
  const items = renderAll
    ? rows.map((row, index) => ({ key: row.key, index, start: 0 }))
    : virtualizer.getVirtualItems();

  return (
    <>
      <span
        ref={probe}
        aria-hidden="true"
        style={{
          position: "absolute",
          width: "1rem",
          height: "1rem",
          visibility: "hidden",
          pointerEvents: "none",
        }}
      />
      {!renderAll || all ? (
        <div className="list-display-summary">
          {length}
          <ListDisplay
            all={all}
            iconOnly
            disabled={active !== null || keyboard.destination !== undefined}
            onChange={(next) => {
              recordAnchor();
              anchorPending.current = true;
              setPending(undefined);
              setMenus([]);
              setFocused(undefined);
              onAllChange(next);
            }}
          />
        </div>
      ) : (
        length
      )}
      <ol
        role="list"
        key={all ? "all" : "window"}
        ref={listRef}
        className={renderAll ? undefined : "queue-window"}
        style={renderAll ? undefined : { height: virtualizer.getTotalSize() }}
        onKeyDownCapture={onKeyDown}
      >
        {items.map((item) =>
          renderRow(item.index, {
            windowKey: rows[item.index]?.key,
            windowTop: renderAll ? undefined : item.start - margin,
            windowIndex: renderAll ? undefined : item.index,
            windowSetSize: renderAll ? undefined : rows.length,
            measureRef: renderAll ? undefined : virtualizer.measureElement,
            droppableDisabled:
              !renderAll &&
              !dragRows.includes(item.index) &&
              (item.index < visibleStart - 4 || item.index > visibleEnd + 4),
            sortingDisabled: invalidated,
            keyboardSource: keyboard.destination?.source === rows[item.index]?.entryKey,
            keyboardTarget: keyboard.destination?.target === rows[item.index]?.entryKey,
            onMenuOpenChange,
          }),
        )}
      </ol>
      <span className="visually-hidden" role="status" aria-live="polite">
        {keyboard.announcement}
      </span>
      {createPortal(
        <DragOverlay dropAnimation={null} modifiers={OVERLAY_MODIFIERS}>
          {active && !invalidated ? (
            <div className="queue-drag-preview" aria-hidden="true">
              {overlayTitle}
            </div>
          ) : null}
        </DragOverlay>,
        container ?? document.body,
      )}
    </>
  );
}
