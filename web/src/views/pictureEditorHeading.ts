/** @file The heading of the picture editor, kept apart so its frame can say it before the editor loads. */

import type { PictureSources } from "./PictureEditor";

/** Return the picture editor's heading for the picture `sources` describe. */
export function pictureHeading({ kind, shown, album }: PictureSources): string {
  if (kind === "photo") {
    return shown ? "Replace the photo" : "Add a photo";
  }
  if (album !== undefined) {
    return shown ? "Replace album cover" : "Add album cover";
  }
  return shown ? "Replace the cover" : "Add a cover";
}
