/** @file The Library's download activity, source lookups, saved audio, and storage. */

import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { DownloadUnderWay, Track } from "../api";
import { downloadedOf, fold } from "../library/views";
import { useWords } from "../locale";
import { type DownloadSection, hrefOf } from "../routes";
import { Downloading } from "./Downloading";
import { LazyPart } from "./LazyPart";
import { DownloadDetailsBody } from "./parts";
import { ServerStorage } from "./ServerStorage";
import { StorageFolderLocation } from "./StorageFolderLocation";
import { DownloadFailed } from "./TrackMenu";
import { type TrackActions, TrackTable } from "./TrackTable";

const SECTIONS = [
  [undefined, "Activity"],
  ["find", "Find"],
  ["saved", "Saved"],
  ["storage", "Storage"],
] as const;

export function DownloadsWorkspace({
  section,
  tracks,
  catalog,
  playingId,
  actions,
  downloads,
  accountId,
  admin,
  cancelDownload,
  retryDownload,
  dismissFailedDownloads,
  videoLookups,
  onFindVideo,
}: {
  readonly section: DownloadSection | undefined;
  readonly tracks: readonly Track[];
  readonly catalog: readonly Track[];
  readonly playingId: number | undefined;
  readonly actions: TrackActions;
  readonly downloads: readonly DownloadUnderWay[];
  readonly accountId: number;
  readonly admin: boolean;
  readonly cancelDownload: (id: number) => Promise<void>;
  readonly retryDownload: ((id: number) => Promise<void>) | undefined;
  readonly dismissFailedDownloads: ((ids: readonly number[]) => Promise<void>) | undefined;
  readonly videoLookups: ReactNode;
  readonly onFindVideo: ((link: string) => void) | undefined;
}) {
  const t = useWords();
  return (
    <div className="downloads-workspace">
      <h2>{t("Downloads")}</h2>
      <nav className="download-sections" aria-label={t("Downloads views")}>
        {SECTIONS.map(([name, label]) => (
          <a
            key={label}
            href={hrefOf(
              name === undefined ? { view: "downloads" } : { view: "downloads", section: name },
            )}
            aria-current={section === name ? "page" : undefined}
          >
            {t(label)}
          </a>
        ))}
      </nav>
      {section === undefined && (
        <Activity
          tracks={tracks}
          catalog={catalog}
          playingId={playingId}
          actions={actions}
          downloads={downloads}
          accountId={accountId}
          admin={admin}
          cancelDownload={cancelDownload}
          retryDownload={retryDownload}
          dismiss={dismissFailedDownloads}
        />
      )}
      {section === "find" && (
        <FindDownloads onFindVideo={onFindVideo}>{videoLookups}</FindDownloads>
      )}
      {section === "saved" && (
        <TrackTable
          tracks={downloadedOf(tracks)}
          playingId={playingId}
          actions={actions}
          empty={<p className="empty">{t("Nothing is downloaded yet.")}</p>}
        />
      )}
      {section === "storage" && (
        <section aria-label={t("Storage")}>
          <StorageFolderLocation />
          {admin && <ServerStorage />}
          <a href={hrefOf({ view: "settings", section: "storage" })}>{t("Storage settings")}</a>
        </section>
      )}
    </div>
  );
}

function FindDownloads({
  onFindVideo,
  children,
}: {
  readonly onFindVideo: ((link: string) => void) | undefined;
  readonly children: ReactNode;
}) {
  const t = useWords();
  const [link, setLink] = useState("");
  return (
    <section aria-label={t("Find downloads")}>
      {onFindVideo === undefined ? (
        <p className="empty">{t("Bilibili is not enabled on this server.")}</p>
      ) : (
        <form
          className="find-downloads"
          onSubmit={(event) => {
            event.preventDefault();
            if (link.trim() === "") return;
            onFindVideo(link.trim());
            setLink("");
          }}
        >
          <label className="find-download-field">
            {t("Paste a {{site}} link or a BV or av code", { site: "Bilibili" })}
            <input
              value={link}
              onChange={(event) => {
                setLink(event.currentTarget.value);
              }}
            />
          </label>
          <button type="submit" disabled={link.trim() === ""}>
            {t("Look up video")}
          </button>
        </form>
      )}
      {children}
    </section>
  );
}

function Activity({
  tracks,
  catalog,
  playingId,
  actions,
  downloads,
  accountId,
  admin,
  cancelDownload,
  retryDownload,
  dismiss,
}: {
  readonly tracks: readonly Track[];
  readonly catalog: readonly Track[];
  readonly playingId: number | undefined;
  readonly actions: TrackActions;
  readonly downloads: readonly DownloadUnderWay[];
  readonly accountId: number;
  readonly admin: boolean;
  readonly cancelDownload: (id: number) => Promise<void>;
  readonly retryDownload: ((id: number) => Promise<void>) | undefined;
  readonly dismiss: ((ids: readonly number[]) => Promise<void>) | undefined;
}) {
  const t = useWords();
  const [activity, setActivity] = useState<"active" | "attention">("active");
  const [query, setQuery] = useState("");
  const [details, setDetails] = useState<number>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const returning = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const filter = fold(query.trim());
  const catalogById = useMemo(() => new Map(catalog.map((track) => [track.id, track])), [catalog]);
  const matches = (track: Track) => fold(`${track.title}\n${track.artist}`).includes(filter);
  const activeSources = new Set(downloads.map(({ track_id }) => track_id));
  const failures = tracks.filter(
    (track) =>
      track.download_failure_job_id !== null &&
      !activeSources.has(track.segment_of ?? track.id) &&
      matches(track),
  );
  const openDetails = (job: number, from: HTMLButtonElement | null) => {
    opener.current = from;
    setDetails(job);
  };
  const closeDetails = () => {
    returning.current = true;
    setDetails(undefined);
  };
  useLayoutEffect(() => {
    if (details !== undefined) {
      detailsHeading.current?.focus();
    } else if (returning.current) {
      returning.current = false;
      const target = opener.current;
      (target?.isConnected ? target : heading.current)?.focus();
      opener.current = null;
    }
  }, [details]);

  return (
    <div className="download-activity" data-inspecting={details !== undefined || undefined}>
      <div className="download-activity-list">
        <h3 ref={heading} tabIndex={-1}>
          {t("Activity")}
        </h3>
        <div className="download-activity-tools">
          <div role="group" aria-label={t("Download status")}>
            <button
              type="button"
              className="secondary outline"
              aria-pressed={activity === "active"}
              onClick={() => {
                setActivity("active");
              }}
            >
              {t("Active")}
            </button>
            <button
              type="button"
              className="secondary outline"
              aria-pressed={activity === "attention"}
              onClick={() => {
                setActivity("attention");
              }}
            >
              {t("Needs attention")}
            </button>
          </div>
          <label className="download-filter">
            {t("Filter downloads")}
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
              }}
            />
          </label>
        </div>
        {activity === "active" ? (
          <Downloading
            downloads={downloads}
            tracks={catalogById}
            admin={admin}
            accountId={accountId}
            cancelDownload={cancelDownload}
            openDetails={openDetails}
            {...(filter === "" ? {} : { matches })}
          />
        ) : (
          <>
            {dismiss !== undefined && failures.length > 0 && (
              <DismissFailures tracks={failures} dismiss={dismiss} filtering={filter !== ""} />
            )}
            <TrackTable
              tracks={failures}
              playingId={playingId}
              actions={actions}
              filtering={false}
              downloadFailure={(track) => (
                <DownloadFailed
                  track={track}
                  onAddFile={actions.onAddFile}
                  dismiss={dismiss}
                  workspace={{
                    source: catalogById.get(track.segment_of ?? track.id),
                    admin,
                    accountId,
                    openDetails,
                    retry: retryDownload,
                  }}
                />
              )}
              empty={
                <p className="empty">
                  {t(
                    filter === ""
                      ? "No downloads need attention."
                      : "No downloads match this filter.",
                  )}
                </p>
              }
            />
          </>
        )}
      </div>
      {details !== undefined && (
        <section className="card download-inspector" aria-label={t("Download details")}>
          <header>
            <h3 ref={detailsHeading} tabIndex={-1}>
              {t("Download details")}
            </h3>
            <button type="button" className="text" onClick={closeDetails}>
              {t("Back to activity")}
            </button>
          </header>
          <LazyPart doing="Loading download details…">
            <DownloadDetailsBody.Component target={{ job: details }} />
          </LazyPart>
        </section>
      )}
    </div>
  );
}

function DismissFailures({
  tracks,
  dismiss,
  filtering,
}: {
  readonly tracks: readonly Track[];
  readonly dismiss: (ids: readonly number[]) => Promise<void>;
  readonly filtering: boolean;
}) {
  const t = useWords();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const jobs = [
    ...new Set(tracks.flatMap(({ download_failure_job_id: id }) => (id === null ? [] : [id]))),
  ];
  return (
    <div className="failed-download-actions">
      <p>
        {t(
          "Dismissing a failure hides unsaved songs that share it from the Library and removes them from Up next, even outside this filter. It does not delete files or diagnostics.",
        )}
      </p>
      {error !== "" && <span role="alert">{error}</span>}
      <button
        type="button"
        className="text"
        aria-busy={busy}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError("");
          void dismiss(jobs)
            .catch((failure: unknown) => {
              setError(failure instanceof Error ? failure.message : String(failure));
            })
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        {t(filtering ? "Dismiss matching failed downloads" : "Dismiss all failed downloads")}
      </button>
    </div>
  );
}
