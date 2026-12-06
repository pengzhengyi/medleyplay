/** @file Downloads tabs for active transfers, recovery, and saved audio. */

import { ArrowSquareOutIcon, HardDriveIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Activity, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { DownloadUnderWay, Track } from "../api";
import { downloadedOf, fold } from "../library/views";
import { useWords } from "../locale";
import { type DownloadSection, type Route, hrefOf, navigate } from "../routes";
import { DownloadRow } from "./DownloadRow";
import { Downloading } from "./Downloading";
import { LazyPart } from "./LazyPart";
import { DownloadDetailsBody } from "./parts";
import { DownloadFailed } from "./TrackMenu";
import { type TrackActions, TrackTable } from "./TrackTable";
import { VoiceQuery } from "./VoiceQuery";

const TABS = [
  ["downloading", "Downloading"],
  ["attention", "Action needed"],
  ["downloaded", "Downloaded"],
] as const;
type DownloadTab = (typeof TABS)[number][0];

function tabOf(section: DownloadSection | undefined): DownloadTab {
  return section === "lookups" ? "attention" : (section ?? "downloading");
}

function tabId(tab: DownloadTab): string {
  return `downloads-${tab}-tab`;
}

function selectTab(tab: DownloadTab): void {
  const route = { view: "downloads", section: tab } as const;
  if (location.hash !== hrefOf(route)) navigate(route);
}

function DownloadTabs({
  current,
  onSearchBilibili,
}: {
  readonly current: DownloadTab;
  readonly onSearchBilibili: (() => void) | undefined;
}) {
  const t = useWords();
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
      <div className="download-tabs" role="tablist" aria-label={t("Downloads")}>
        {TABS.map(([tab, label], index) => (
          <button
            key={tab}
            id={tabId(tab)}
            type="button"
            role="tab"
            aria-selected={current === tab}
            aria-controls={`downloads-${tab}-panel`}
            tabIndex={current === tab ? 0 : -1}
            onFocus={(event) => {
              event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
            }}
            onClick={() => {
              if (current !== tab) selectTab(tab);
            }}
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              const count = TABS.length;
              const next = {
                ArrowLeft: (index + count - 1) % count,
                ArrowRight: (index + 1) % count,
                Home: 0,
                End: count - 1,
              }[event.key];
              const target = next === undefined ? undefined : TABS[next]?.[0];
              if (target === undefined) return;
              event.preventDefault();
              if (target !== current) selectTab(target);
            }}
          >
            {t(label)}
          </button>
        ))}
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

function DownloadPanel({
  tab,
  selected,
  children,
}: {
  readonly tab: DownloadTab;
  readonly selected: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      id={`downloads-${tab}-panel`}
      className="download-panel"
      role="tabpanel"
      aria-labelledby={tabId(tab)}
      hidden={!selected}
      tabIndex={selected ? 0 : undefined}
    >
      {children}
    </div>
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
  const current = tabOf(route.section);
  const [visit, setVisit] = useState(route);
  if (visit !== route) {
    setVisit(route);
    setDetails(undefined);
  }
  const opener = useRef<HTMLButtonElement | null>(null);
  const returningTo = useRef<HTMLButtonElement | string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const lookups = useRef<HTMLHeadingElement>(null);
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
  const openDetails = (job: number, from: HTMLButtonElement | null) => {
    opener.current = from;
    setDetails(job);
  };
  const closeDetails = () => {
    returningTo.current = opener.current?.isConnected ? opener.current : tabId(current);
    setDetails(undefined);
  };
  useLayoutEffect(() => {
    if (details !== undefined) {
      detailsHeading.current?.focus();
    } else if (returningTo.current !== null) {
      const target = returningTo.current;
      returningTo.current = null;
      (typeof target === "string" ? document.getElementById(target) : target)?.focus();
    }
  }, [details]);
  useLayoutEffect(() => {
    opener.current = null;
    if (route.section === "lookups") {
      lookups.current?.focus({ preventScroll: true });
      lookups.current?.scrollIntoView({ block: "start" });
    } else {
      title.current?.scrollIntoView({ block: "start" });
      document.getElementById(tabId(tabOf(route.section)))?.focus({ preventScroll: true });
    }
  }, [route]);

  const activity = (tab: DownloadTab, children: ReactNode) => (
    <div
      className="download-activity"
      data-inspecting={(tab === current && details !== undefined) || undefined}
    >
      <div className="download-activity-list">
        <div className="download-filter">
          <label htmlFor={`download-filter-${tab}`}>{t("Filter activity")}</label>
          <VoiceQuery
            id={`download-filter-${tab}`}
            type="search"
            placeholder={t("Title or artist")}
            aria-describedby={`download-filter-help-${tab}`}
            value={query}
            voiceLabel={t("Filter activity")}
            voiceVisible={tab === current && details === undefined}
            voiceScope={route.section}
            onText={setQuery}
          />
          <p className="hint" id={`download-filter-help-${tab}`}>
            {t("Ongoing and failed downloads only")}
          </p>
        </div>
        {children}
      </div>
      {tab === current && details !== undefined && (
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

  return (
    <div className="downloads-workspace">
      <h2 ref={title} className="download-title">
        {t("Downloads")}
      </h2>
      <DownloadTabs current={current} onSearchBilibili={onSearchBilibili} />
      <DownloadPanel tab="downloading" selected={current === "downloading"}>
        <Activity mode={current === "downloading" ? "visible" : "hidden"}>
          {activity(
            "downloading",
            <Downloading
              visible={current === "downloading"}
              downloads={downloads}
              tracks={catalogById}
              admin={admin}
              accountId={accountId}
              cancelDownload={cancelDownload}
              openDetails={openDetails}
              {...(filter === "" ? {} : { matches })}
            />,
          )}
        </Activity>
      </DownloadPanel>
      <DownloadPanel tab="attention" selected={current === "attention"}>
        <Activity mode={current === "attention" ? "visible" : "hidden"}>
          {activity(
            "attention",
            <>
              {dismiss !== undefined && failures.length > 0 && (
                <DismissFailures tracks={failures} dismiss={dismiss} filtering={filter !== ""} />
              )}
              {failures.length > 0 ? (
                <ul className="download-rows">
                  {failures.map((track) => (
                    <DownloadRow
                      key={track.id}
                      track={track}
                      status={t("Download failed")}
                      action={
                        <DownloadFailed
                          key={track.download_failure_job_id}
                          track={track}
                          onAddFile={actions.onAddFile}
                          dismiss={dismiss}
                          workspace={{
                            visible: current === "attention",
                            source: catalogById.get(track.segment_of ?? track.id),
                            admin,
                            accountId,
                            openDetails,
                            retry: retryDownload,
                          }}
                        />
                      }
                    />
                  ))}
                </ul>
              ) : (
                <p className="empty">
                  {t(
                    filter === ""
                      ? "No downloads need attention."
                      : "No downloads match this filter.",
                  )}
                </p>
              )}
              <section aria-labelledby="downloads-lookups">
                <h3
                  ref={lookups}
                  id="downloads-lookups"
                  className="download-destination"
                  tabIndex={-1}
                >
                  {t("Awaiting your choice")}
                </h3>
                {videoLookups}
              </section>
            </>,
          )}
        </Activity>
      </DownloadPanel>
      <DownloadPanel tab="downloaded" selected={current === "downloaded"}>
        <Activity mode={current === "downloaded" ? "visible" : "hidden"}>
          <TrackTable
            tracks={saved}
            playingId={playingId}
            actions={actions}
            empty={<p className="empty">{t("Nothing is downloaded yet.")}</p>}
          />
        </Activity>
      </DownloadPanel>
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
