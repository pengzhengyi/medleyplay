/** @file Keeps the album song list within the visible area around its button. */

import { type RefObject, useLayoutEffect } from "react";

type Side = "above" | "below";

function fit(
  anchor: HTMLElement,
  box: HTMLElement,
  content: HTMLElement,
  clip: HTMLElement | null,
  preferred: Side,
): void {
  const viewport = window.visualViewport;
  const clipping = clip?.getBoundingClientRect();
  const bounds = anchor.getBoundingClientRect();
  const margin = 8;
  const x = viewport?.offsetLeft ?? 0;
  const y = viewport?.offsetTop ?? 0;
  const endX = x + (viewport?.width ?? document.documentElement.clientWidth);
  const endY = y + (viewport?.height ?? document.documentElement.clientHeight);
  const left = Math.max(x, clipping?.left ?? x) + margin;
  const right = Math.min(endX, clipping?.right ?? endX) - margin;
  const top = Math.max(y, clipping?.top ?? y) + margin;
  const bottom = Math.min(endY, clipping?.bottom ?? endY) - margin;
  box.style.setProperty("--album-list-width", `${String(Math.max(0, right - left))}px`);
  const width = box.getBoundingClientRect().width;
  const start = Math.max(left, Math.min(bounds.left, right - width));
  box.style.setProperty("--album-list-left", `${String(start - bounds.left)}px`);

  const gap = Number.parseFloat(getComputedStyle(box, "::before").height) || 0;
  const room = {
    above: Math.max(0, bounds.top - top - gap),
    below: Math.max(0, bottom - bounds.bottom - gap),
  };
  const other = preferred === "above" ? "below" : "above";
  const fullHeight = Math.ceil(content.getBoundingClientRect().height);
  const side = fullHeight <= room[preferred] || room[preferred] >= room[other] ? preferred : other;
  box.dataset.side = side;
  box.style.setProperty("--album-list-room", `${String(Math.floor(room[side]))}px`);
}

/** Prefer the usual side when it fits; otherwise use the side with more room. */
export function useAlbumListPlacement(
  anchor: RefObject<HTMLElement | null>,
  box: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  open: boolean,
  preferred: Side,
): void {
  useLayoutEffect(() => {
    const mark = anchor.current;
    const popup = box.current;
    const songs = content.current;
    if (!open || mark === null || popup === null || songs === null) return;
    const dialog = mark.closest("dialog");
    const clip = mark.closest<HTMLElement>(".np-body");
    const measure = () => {
      fit(mark, popup, songs, clip, preferred);
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    for (const target of [songs, mark, clip, mark.closest(".np-stage"), mark.closest(".player")]) {
      if (target !== null) observer?.observe(target);
    }
    const viewport = window.visualViewport;
    window.addEventListener("resize", measure);
    clip?.addEventListener("scroll", measure);
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    dialog?.addEventListener("animationend", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      clip?.removeEventListener("scroll", measure);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
      dialog?.removeEventListener("animationend", measure);
    };
  }, [anchor, box, content, open, preferred]);
}
