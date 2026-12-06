/** @file The identifying information and controls for one active or failed download. */

import type { ReactNode } from "react";

import type { Track } from "../api";
import { Cover } from "./Cover";

export function DownloadRow({
  track,
  title = track.title,
  status,
  detail,
  action,
  progress,
}: {
  readonly track: Track;
  readonly title?: ReactNode;
  readonly status: string;
  readonly detail?: string | undefined;
  readonly action?: ReactNode;
  readonly progress?: ReactNode;
}) {
  return (
    <li className="download-row">
      <Cover size="small" cover={track.cover} className="download-row-cover" />
      <div className="download-row-names">
        <div className="download-row-title" title={track.title}>
          {title}
        </div>
        <span className="download-row-artist" title={track.artist}>
          {track.artist}
        </span>
      </div>
      <span className="download-row-status" title={detail}>
        {status}
      </span>
      {action !== undefined && <div className="download-row-action">{action}</div>}
      {progress}
    </li>
  );
}
