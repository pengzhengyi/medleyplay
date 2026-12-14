/** @file Detects and undoes script conversion for one name field. */

import { useEffect, useState } from "react";

import { simplifyChineseText } from "../chineseSimplification";

const CONVERSION_DELAY_MS = 150;

type Detection =
  | { readonly draft: string; readonly simplified: string }
  | { readonly draft: string; readonly failed: true };

/** Offers a replacement for the current draft and keeps undo only until it changes again. */
export function useNameSimplification(
  draft: string,
  enabled: boolean,
  disabled: boolean,
  saveCount = 0,
) {
  const [composing, setComposing] = useState(false);
  const [detected, setDetected] = useState<Detection>();
  const [previous, setPrevious] = useState<{
    draft: string;
    simplified: string;
    saveCount: number;
  }>();
  if (!enabled && composing) setComposing(false);
  if (
    previous !== undefined &&
    (!enabled || previous.simplified !== draft || previous.saveCount !== saveCount)
  ) {
    setPrevious(undefined);
  }
  const undo =
    enabled && previous?.simplified === draft && previous.saveCount === saveCount
      ? previous
      : undefined;
  const blocked = disabled || composing;
  const detect = enabled && !blocked && undo === undefined && draft !== "";
  const current = detect && detected?.draft === draft ? detected : undefined;
  const simplified = current && "simplified" in current ? current.simplified : undefined;

  useEffect(() => {
    if (!detect) return undefined;
    let current = true;
    const timer = window.setTimeout(() => {
      void simplifyChineseText(draft).then(
        (text) => {
          if (current) setDetected(text === undefined ? undefined : { draft, simplified: text });
        },
        () => {
          if (current) setDetected({ draft, failed: true });
        },
      );
    }, CONVERSION_DELAY_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [detect, draft]);

  return {
    available: simplified !== undefined || undo !== undefined,
    undo: undo !== undefined,
    convertedFrom: undo?.draft,
    disabled: blocked,
    failed: current !== undefined && "failed" in current,
    input: {
      onCompositionStart: () => {
        if (enabled) setComposing(true);
      },
      onCompositionEnd: () => {
        if (composing) setComposing(false);
      },
      onBlur: () => {
        if (composing) setComposing(false);
      },
    },
    apply: (change: (value: string) => void) => {
      if (blocked) return;
      if (undo !== undefined) {
        setPrevious(undefined);
        change(undo.draft);
      } else if (simplified !== undefined) {
        setPrevious({ draft, simplified, saveCount });
        change(simplified);
      }
    },
  };
}
