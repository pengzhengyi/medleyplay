/**
 * @file The dialogs whose code loads apart from the page's, large or rarely opened, used
 * as the dialogs themselves are. Until its code is in, each shows its frame, titled as
 * the dialog is, so a press is seen to be heard; the code normally loads while the
 * browser is idle, long before anyone opens it.
 */

import type { ComponentProps, ReactNode } from "react";
import { createPortal } from "react-dom";

import { DialogOpening } from "./DialogOpening";
import type { DownloadDetails as DownloadDetailsDialog } from "./DownloadDetails";
import { LazyPart } from "./LazyPart";
import type { PictureEditor as PictureEditorDialog } from "./PictureEditor";
import * as parts from "./parts";
import { pictureHeading } from "./pictureEditorHeading";

/** The frame of the dialog of the look `className` titled `title`, until its code is in. */
function frameOf(
  className: string,
  title: string,
  onClose: () => void,
): (shown: ReactNode) => ReactNode {
  return (shown) => (
    <DialogOpening className={className} title={title} onClose={onClose}>
      {shown}
    </DialogOpening>
  );
}

export function PictureEditor(props: ComponentProps<typeof PictureEditorDialog>) {
  return (
    <LazyPart
      doing="Loading…"
      frame={frameOf("picture-editor", pictureHeading(props.sources), props.onClose)}
    >
      <parts.PictureEditor.Component {...props} />
    </LazyPart>
  );
}

/**
 * Download details, on the page's body as the dialog itself is: it opens from a song's
 * menu, which hides the rest of the page from the moment it starts to close.
 */
export function DownloadDetails(props: ComponentProps<typeof DownloadDetailsDialog>) {
  return createPortal(
    <LazyPart doing="Loading…" frame={frameOf("download-details", "Download details", props.close)}>
      <parts.DownloadDetails.Component {...props} />
    </LazyPart>,
    document.body,
  );
}
