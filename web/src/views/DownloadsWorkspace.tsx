/** @file Downloading, recovery, and saved audio in one view. */

import { ArrowSquareOutIcon, HardDriveIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { DownloadUnderWay, Track } from "../api";
import { downloadedOf, fold } from "../library/views";
import { useWords } from "../locale";
import { type DownloadSection, type Route, hrefOf, navigate } from "../routes";
import { Downloading } from "./Downloading";
import { LazyPart } from "./LazyPart";
import { DownloadDetailsBody } from "./parts";
import { DownloadFailed } from "./TrackMenu";
import { type TrackActions, TrackTable } from "./TrackTable";

const SECTIONS = [
  ["downloading", "Downloading"],
  ["attention", "Action needed"],
  ["downloaded", "Downloaded"],
] as const;

function sectionHeading(section?: DownloadSection): string {
  return `downloads-${section ?? "title"}`;
}

function focusSection(section?: DownloadSection): void {
  const heading = document.getElementById(sectionHeading(section));
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: "start" });
}

function DownloadShortcuts({
  section,
  onSearchBilibili,
}: {
  readonly section: DownloadSection | undefined;
  readonly onSearchBilibili: (() => void) | undefined;
}) {
  const t = useWords();
  const current = section === "lookups" ? "attention" : (section ?? "downloading");
  return (
    <nav className="download-shortcuts" aria-label={t("Downloads shortcuts")}>
      {onSearchBilibili !== undefined && (
        <button
          type="button"
          className="download-utility"
          aria-label={t("Search")}
          title={t("Search Bilibili")}
          onClick={onSearchBilibili}
        >
          <MagnifyingGlassIcon aria-hidden />
          <span className="download-utility-label">{t("Search")}</span>
        </button>
      )}
      <div className="download-sections">
        {SECTIONS.map(([name, label]) => {
          const to = { view: "downloads", section: name } as const;
          const href = hrefOf(to);
          return (
            <a
              key={name}
              href={href}
              aria-current={current === name ? "location" : undefined}
              onFocus={(event) => {
                event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
              }}
              onClick={(event) => {
                if (
                  location.hash === href &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.altKey &&
                  !event.shiftKey
                ) {
                  event.preventDefault();
                  navigate(to, { replace: true });
                }
              }}
            >
              {t(label)}
            </a>
          );
        })}
      </div>
      <a
        className="download-utility"
        href={hrefOf({ view: "settings", section: "storage" })}
        title={t("Inspect storage")}
        aria-label={t("Inspect storage")}
      >
        <HardDriveIcon aria-hidden />
        <span className="download-utility-label">
          {t("Inspect storage")}
          <ArrowSquareOutIcon aria-hidden />
        </span>
      </a>
    </nav>
  );
}

export function DownloadsWorkspace({
  route,
  tracks,
  catalog,
  playingId,
  actions,
  downloads,
  accountId,
  admin,
  cancelDownload,
  retryDownload,
  dismissFailedDownloads: dismiss,
  videoLookups,
  onSearchBilibili,
}: {
  readonly route: Extract<Route, { view: "downloads" }>;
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
  readonly onSearchBilibili: (() => void) | undefined;
}) {
  const t = useWords();
  const [query, setQuery] = useState("");
  const [details, setDetails] = useState<number>();
  const [visit, setVisit] = useState(route);
  if (visit !== route) {
    setVisit(route);
    setDetails(undefined);
  }
  const opener = useRef<HTMLButtonElement | null>(null);
  const fallback = useRef<DownloadSection>("downloading");
  const returning = useRef(false);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const filter = fold(query.trim());
  const catalogById = useMemo(() => new Map(catalog.map((track) => [track.id, track])), [catalog]);
  const saved = useMemo(() => downloadedOf(tracks), [tracks]);
  const matches = (track: Track) => fold(`${track.title}\n${track.artist}`).includes(filter);
  const activeSources = new Set(downloads.map(({ track_id }) => track_id));
  const failures = tracks.filter(
    (track) =>
      track.download_failure_job_id !== null &&
      !activeSources.has(track.segment_of ?? track.id) &&
      matches(track),
  );
  const openDetails = (
    job: number,
    from: HTMLButtonElement | null,
    section: DownloadSection = "downloading",
  ) => {
    opener.current = from;
    fallback.current = section;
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
      if (target?.isConnected) target.focus();
      else focusSection(fallback.current);
      opener.current = null;
    }
  }, [details]);
  useLayoutEffect(() => {
    focusSection(route.section);
  }, [route]);

  return (
    <div className="downloads-workspace">
      <h2 id={sectionHeading()} className="download-title" tabIndex={-1}>
        {t("Downloads")}
      </h2>
      <DownloadShortcuts section={route.section} onSearchBilibili={onSearchBilibili} />
      <div className="download-activity" data-inspecting={details !== undefined || undefined}>
        <div className="download-activity-list">
          <div className="download-filter">
            <label htmlFor="download-activity-filter">{t("Filter activity")}</label>
            <input
              id="download-activity-filter"
              type="search"
              placeholder={t("Title or artist")}
              aria-describedby="download-activity-filter-description"
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
              }}
            />
            <p className="hint" id="download-activity-filter-description">
              {t("Ongoing and failed downloads only")}
            </p>
          </div>
          <section
            className="download-section downloading"
            aria-labelledby={sectionHeading("downloading")}
          >
            <h3 id={sectionHeading("downloading")} className="download-destination" tabIndex={-1}>
              {t("Downloading")}
            </h3>
            <Downloading
              downloads={downloads}
              tracks={catalogById}
              admin={admin}
              accountId={accountId}
              cancelDownload={cancelDownload}
              openDetails={openDetails}
              {...(filter === "" ? {} : { matches })}
            />
          </section>
          <section className="download-section" aria-labelledby={sectionHeading("attention")}>
            <h3 id={sectionHeading("attention")} className="download-destination" tabIndex={-1}>
              {t("Action needed")}
            </h3>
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
                    openDetails: (job, from) => {
                      openDetails(job, from, "attention");
                    },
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
            <section aria-labelledby={sectionHeading("lookups")}>
              <h4 id={sectionHeading("lookups")} className="download-destination" tabIndex={-1}>
                {t("Awaiting your choice")}
              </h4>
              {videoLookups}
            </section>
          </section>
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
      <section className="download-section" aria-labelledby={sectionHeading("downloaded")}>
        <h3 id={sectionHeading("downloaded")} className="download-destination" tabIndex={-1}>
          {t("Downloaded")}
        </h3>
        <TrackTable
          tracks={saved}
          playingId={playingId}
          actions={actions}
          empty={<p className="empty">{t("Nothing is downloaded yet.")}</p>}
        />
      </section>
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
