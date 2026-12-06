/** @file The Account's open video lookups, beside its downloads. */

import { useState } from "react";
import { ApiError, type SavedVideoLookup } from "../api";
import type { VideoLookupsStatus } from "../library/useLibrary";
import { useWords } from "../locale";

interface Actions {
  readonly choose: (id: number) => void;
  readonly dismiss: (id: number) => Promise<void>;
  readonly offline: boolean;
}

/** Show only unresolved choices, without reading their parts until opened. */
export function VideoLookups({
  rows,
  status,
  reload,
  ...actions
}: Actions & {
  readonly rows: readonly SavedVideoLookup[];
  readonly status: VideoLookupsStatus;
  readonly reload: () => void;
}) {
  const t = useWords();
  return (
    <>
      {status === "loading" && (
        <p className="hint" aria-busy="true">
          {t("Reading video lookups…")}
        </p>
      )}
      {status === "unavailable" && (
        <p role="alert">
          {t("Could not read video lookups.")}{" "}
          <button type="button" className="text" onClick={reload}>
            {t("Retry")}
          </button>
        </p>
      )}
      {rows.length > 0 ? (
        <ul className="video-lookups">
          {rows.map((row) => (
            <LookupRow key={row.id} row={row} {...actions} />
          ))}
        </ul>
      ) : (
        status === "ready" && <p className="empty">{t("No unfinished video lookups.")}</p>
      )}
    </>
  );
}

function LookupRow({
  row,
  choose,
  dismiss,
  offline,
}: Actions & { readonly row: SavedVideoLookup }) {
  const t = useWords();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ readonly cause: unknown }>();
  const active = row.state === "running" || row.state === "waiting" || row.state === "queued";
  const cause = failure?.cause;
  const detail =
    failure === undefined ? "" : cause instanceof Error ? cause.message : String(cause);
  const error =
    cause instanceof ApiError && cause.status === 404 && detail === "There is no such video lookup."
      ? t(detail)
      : detail;
  return (
    <li>
      <div className="video-lookup-label">
        <strong>{row.label}</strong>
        <span role="status">{t(statusOf(row, offline), { context: "lookup" })}</span>
        {row.state === "failed" && row.message && <span>{row.message}</span>}
      </div>
      {row.state === "succeeded" && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            choose(row.id);
          }}
        >
          {t("Review", { context: "lookup" })}
        </button>
      )}
      <button
        className="secondary outline"
        type="button"
        aria-busy={busy}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setFailure(undefined);
          dismiss(row.id).catch((cause: unknown) => {
            setFailure({ cause });
            setBusy(false);
          });
        }}
      >
        {active ? t("Cancel lookup") : t("Dismiss")}
      </button>
      {error && <span role="alert">{error}</span>}
    </li>
  );
}

function statusOf(row: SavedVideoLookup, offline: boolean): string {
  switch (row.state) {
    case "succeeded":
      return "Ready to review";
    case "failed":
      return "Lookup failed";
    case "cancelled":
      return "Cancelled";
    default:
      if (offline) return "Waiting for Online";
      return row.state === "running" ? "Looking up…" : "Waiting";
  }
}
