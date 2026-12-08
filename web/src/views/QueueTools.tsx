/** @file The action row beneath the queue's view switcher. */

import {
  ArrowsInLineVerticalIcon,
  ArrowsOutLineVerticalIcon,
  DotsThreeIcon,
} from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { type ReactNode, type Ref, useLayoutEffect, useRef, useState } from "react";

import { useWords } from "../locale";
import type { SleepTimer } from "../player/useSleepTimer";
import { Hint } from "./Hint";
import { SleepTimerMenu } from "./SleepTimerMenu";

/** Draws actions outside the scroll panel without treating their clicks as outside clicks. */
export function QueueActionMenu({
  label,
  container,
  triggerRef,
  onCloseAutoFocus,
  children,
}: {
  readonly label: string;
  readonly container?: HTMLElement | null | undefined;
  readonly triggerRef?: Ref<HTMLButtonElement>;
  readonly onCloseAutoFocus?: (event: Event) => void;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Menu.Root modal={false} open={open} onOpenChange={setOpen}>
      <Hint name={label} keys={[]} hideContent={open}>
        <Menu.Trigger asChild>
          <button ref={triggerRef} type="button" className="icon" aria-label={label}>
            <DotsThreeIcon weight="bold" aria-hidden />
          </button>
        </Menu.Trigger>
      </Hint>
      <Menu.Portal container={container}>
        <Menu.Content
          className="track-menu queue-action-menu"
          align="end"
          sideOffset={4}
          collisionPadding={8}
          onCloseAutoFocus={onCloseAutoFocus}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

interface AlbumFold {
  readonly expanded: boolean;
  readonly label: string;
  readonly toggle: () => void;
}

/** Fits the queue length and controls in one row, moving album folding into More when needed. */
export function QueueTools({
  length,
  sleep,
  fold,
  display,
  clear,
  afterClear,
  container,
  panelId,
}: {
  readonly length: ReactNode;
  readonly sleep: SleepTimer;
  readonly fold: AlbumFold | undefined;
  readonly display?: ReactNode;
  readonly clear: (() => void) | undefined;
  readonly afterClear: () => void;
  readonly container: HTMLElement | null | undefined;
  readonly panelId: string;
}) {
  const t = useWords();
  const row = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const foldButton = useRef<HTMLButtonElement>(null);
  const cleared = useRef(false);
  const [foldInMenu, setFoldInMenu] = useState(false);
  const canFold = fold !== undefined;
  const hasDisplay = display != null;

  useLayoutEffect(() => {
    if (!canFold || !row.current || !more.current) return;
    const element = row.current;
    const trigger = more.current;
    const measure = () => {
      if (element.clientWidth === 0) return;
      const spaceForLength =
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 7;
      const gap = Number.parseFloat(getComputedStyle(element).columnGap);
      const controlCount = hasDisplay ? 4 : 3;
      const required =
        spaceForLength + controlCount * (trigger.getBoundingClientRect().width + gap);
      const narrow = element.clientWidth < required;
      if (narrow && document.activeElement === foldButton.current) {
        trigger.focus({ preventScroll: true });
      }
      setFoldInMenu(narrow);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    observer?.observe(trigger);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [canFold, hasDisplay]);

  const FoldIcon = fold?.expanded ? ArrowsInLineVerticalIcon : ArrowsOutLineVerticalIcon;
  return (
    <div className="queue-tools" ref={row}>
      {length}
      <SleepTimerMenu timer={sleep} container={container} />
      {fold !== undefined && !foldInMenu && (
        <Hint name={fold.label} keys={[]}>
          <button
            ref={foldButton}
            type="button"
            className="icon"
            aria-label={fold.label}
            aria-controls={`${panelId}-queue`}
            onClick={fold.toggle}
          >
            <FoldIcon aria-hidden />
          </button>
        </Hint>
      )}
      {display}
      {clear !== undefined && (
        <QueueActionMenu
          label={t("More queue actions")}
          container={container}
          triggerRef={more}
          onCloseAutoFocus={(event) => {
            if (!cleared.current) return;
            cleared.current = false;
            event.preventDefault();
            afterClear();
          }}
        >
          {fold !== undefined && foldInMenu && (
            <>
              <Menu.Item className="track-menu-item" onSelect={fold.toggle}>
                <FoldIcon aria-hidden />
                {fold.label}
              </Menu.Item>
              <Menu.Separator className="track-menu-separator" />
            </>
          )}
          <Menu.Item
            className="track-menu-item queue-clear-action"
            onSelect={() => {
              cleared.current = true;
              afterClear();
              clear();
            }}
          >
            {t("Clear Up next")}
          </Menu.Item>
        </QueueActionMenu>
      )}
    </div>
  );
}
