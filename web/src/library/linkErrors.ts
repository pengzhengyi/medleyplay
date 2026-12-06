/** @file Localized failures from submitting a video link or choosing its parts. */

import { ApiError } from "../api";
import type { Words } from "../locale";
import { downloadFailureOf } from "./downloading";

const LINK_REFUSALS = new Map<number, ReadonlySet<string>>([
  [404, new Set(["There is no such video lookup."])],
  [
    409,
    new Set([
      "medleyplay is Offline, so links wait until it is Online.",
      "No downloader is available. Enable one before downloading.",
      "All parts are already in the Library.",
      "This download can no longer be retried from this lookup.",
    ]),
  ],
  [
    422,
    new Set([
      "The link doesn't name a video.",
      "An album needs a name and a video with several parts.",
      "An album needs a name.",
      "This video has no readable part list. Enter the parts yourself.",
      "A part number is 1 to 9999.",
      "A video that can't be read is added at the quality best.",
      "Choose one or more different parts.",
      "A title is 1 to 512 characters, and an artist at most 512.",
    ]),
  ],
]);

export function linkError(cause: unknown, t: Words): string {
  const detail = cause instanceof Error ? cause.message : String(cause);
  if (cause instanceof ApiError) {
    if (LINK_REFUSALS.get(cause.status)?.has(detail)) return t(detail);
    if (cause.status === 422) {
      const source = /^medleyplay can't add music from (.+)\.$/u.exec(detail)?.[1];
      if (source !== undefined) return t("medleyplay can't add music from {{source}}.", { source });
      const part = /^The video has no part (\d+)\.$/u.exec(detail)?.[1];
      if (part !== undefined) return t("The video has no part {{number}}.", { number: part });
      const quality = /^The video can't be added at the quality (.+)\.$/u.exec(detail)?.[1];
      if (quality !== undefined)
        return t("The video can't be added at the quality {{quality}}.", { quality });
    }
    if (cause.status === 409) {
      const part = /^Part (\d+) is already in the Library\. Deselect it\.$/u.exec(detail)?.[1];
      if (part !== undefined)
        return t("Part {{number}} is already in the Library. Deselect it.", { number: part });
    }
  }
  return downloadFailureOf(detail, t);
}

export function videoLookupError(cause: unknown, t: Words): string {
  return t("Could not open the video lookup: {{detail}}", { detail: linkError(cause, t) });
}
