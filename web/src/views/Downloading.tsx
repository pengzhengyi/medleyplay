/**
 * @file The songs downloading: each one's cover, title,
 * artist, and how far its Download has got.
 */

import { useId } from "react";

import type { DownloadUnderWay, Track } from "../api";
import { downloadDetailOf, downloadStateOf } from "../library/downloading";
import { useFormattingLocale, useWords } from "../locale";
import { Cover } from "./Cover";
import { KindMark } from "./KindMark";
import { DownloadMenu } from "./TrackMenu";

/** List the Tracks with an active Download that match the current filter. */
export function Downloading({
  downloads,
  tracks,
  admin,
  accountId,
  cancelDownload,
  openDetails,
  matches,
}: {
  readonly downloads: readonly DownloadUnderWay[];
  readonly tracks: ReadonlyMap<number, Track>;
  readonly admin: boolean;
  readonly accountId: number;
  readonly cancelDownload: (jobId: number) => Promise<void>;
  readonly openDetails: (job: number, opener: HTMLButtonElement | null) => void;
  readonly matches?: (track: Track) => boolean;
}) {
  const t = useWords();
  const locale = useFormattingLocale();
  const heading = useId();
  const shown = downloads.flatMap((download) => {
    const track = tracks.get(download.track_id);
    return track === undefined || (matches !== undefined && !matches(track))
      ? []
      : [{ download, track }];
  });
  if (shown.length === 0) {
    return (
      <p className="empty">
        {t(matches === undefined ? "No downloads are active." : "No downloads match this filter.")}
      </p>
    );
  }
  return (
    <section className="downloading" aria-labelledby={heading}>
      <h3 id={heading} className="found">
        {t("Downloading")}
      </h3>
      <ul>
        {shown.map(({ download, track }) => {
          // A waiting Download's bar stays still and empty; a running one moves until the
          // Job says how far it has got.
          const fraction =
            download.job.state === "running" ? (download.job.progress?.fraction ?? null) : 0;
          const status = downloadStateOf(download, t);
          const detail = downloadDetailOf(download, status, { locale, t });
          const allowed = admin || download.job.requested_by === accountId;
          return (
            <li key={download.job.id} className="downloading-row">
              <Cover size="small" cover={track.cover} className="downloading-cover" />
              <span className="downloading-names">
                <span className="downloading-title">
                  <KindMark
                    kind={track.kind}
                    reason={track.kind_reason}
                    lyrics={track}
                    besideTitle
                  />
                  {allowed ? (
                    <button
                      type="button"
                      className="text"
                      aria-label={t("Download details for {{title}}", { title: track.title })}
                      onClick={(event) => {
                        openDetails(download.job.id, event.currentTarget);
                      }}
                    >
                      {track.title}
                    </button>
                  ) : (
                    track.title
                  )}
                </span>
                <span className="downloading-artist">{track.artist}</span>
              </span>
              <span className="downloading-state" title={detail}>
                {download.job.retry_at != null && status === t("Retry scheduled") ? detail : status}
              </span>
              <DownloadMenu
                track={track}
                openDetails={(opener) => {
                  openDetails(download.job.id, opener);
                }}
                cancel={allowed ? () => cancelDownload(download.job.id) : undefined}
              />
              <progress
                aria-label={track.title}
                aria-valuetext={detail}
                max={1}
                {...(fraction === null ? {} : { value: fraction })}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
