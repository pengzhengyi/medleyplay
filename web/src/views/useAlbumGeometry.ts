/** @file Measures the gallery's CSS sizing and the page bars that cover its viewport. */
// cspell:ignore loadingdone

import { type RefObject, useLayoutEffect, useState } from "react";

import { albumColumns } from "./albumWindow";

/** Pixel geometry shared by row layout, measurement, and scrolling. */
export interface AlbumGeometry {
  readonly width: number;
  readonly minimumWidth: number;
  readonly rowExtraHeight: number;
  readonly columns: number;
  readonly rowHeight: number;
  readonly gap: number;
  readonly top: number;
  readonly before: number;
  readonly after: number;
}

/** Observes CSS-sized probes as well as width, so enlarged text also changes columns. */
export function useAlbumGeometry(
  gallery: RefObject<HTMLDivElement | null>,
  probe: RefObject<HTMLDivElement | null>,
): AlbumGeometry | undefined {
  const [geometry, setGeometry] = useState<AlbumGeometry>();
  useLayoutEffect(() => {
    const element = gallery.current;
    const sizing = probe.current;
    if (element === null || sizing === null || typeof ResizeObserver === "undefined") return;
    const bars = [...document.querySelectorAll<HTMLElement>(".top, .views, .player")];
    const measure = () => {
      const box = element.getBoundingClientRect();
      const size = sizing.getBoundingClientRect();
      if (box.width <= 0 || size.width <= 0) return;
      const gap = Number.parseFloat(getComputedStyle(element).rowGap) || 0;
      const columns = albumColumns(box.width, size.width, gap);
      let before = 0;
      let after = 0;
      for (const bar of bars) {
        const rect = bar.getBoundingClientRect();
        const position = getComputedStyle(bar).position;
        if (
          (position !== "sticky" && position !== "fixed") ||
          rect.height > window.innerHeight / 2 ||
          rect.right <= box.left ||
          rect.left >= box.right
        )
          continue;
        if (rect.top < window.innerHeight / 2) before = Math.max(before, rect.bottom);
        else after = Math.max(after, window.innerHeight - rect.top);
      }
      const next = {
        width: box.width,
        minimumWidth: size.width,
        rowExtraHeight: size.height,
        columns,
        rowHeight: (box.width - gap * (columns - 1)) / columns + size.height,
        gap,
        top: box.top + window.scrollY,
        before,
        after,
      };
      setGeometry((old) =>
        old !== undefined &&
        (Object.keys(next) as (keyof AlbumGeometry)[]).every((key) => old[key] === next[key])
          ? old
          : next,
      );
    };
    const observer = new ResizeObserver(measure);
    for (const target of [element, sizing, ...bars, element.closest("main")]) {
      if (target !== null) observer.observe(target);
    }
    measure();
    window.addEventListener("resize", measure);
    const fonts = (document as { readonly fonts?: FontFaceSet }).fonts;
    fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      fonts?.removeEventListener("loadingdone", measure);
    };
  }, [gallery, probe]);
  return geometry;
}
