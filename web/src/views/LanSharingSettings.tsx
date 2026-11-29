/** @file Remembered networks and the Mac's current LAN listener. */

import { useEffect, useState } from "react";

import { ApiError, type LanProfile, type LanSharing, type SharingMode, api } from "../api";
import { useWords } from "../locale";

const MODES = { off: "Sharing Off", manual: "Manual", auto: "Auto" } as const;
const ISSUES = {
  helper_unavailable: "The signed Share helper is unavailable.",
  restart_required: "Restart medleyplay before sharing on this address.",
  start_failed: "The Share helper could not start.",
  network_changed: "Sharing stopped because the network changed.",
  already_sharing: "Stop the existing share before starting another.",
} as const satisfies Record<NonNullable<LanSharing["issue"]>, string>;
const LISTENER = "listener";
const REFRESH = "refresh";

interface Report {
  readonly target: string;
  readonly message: string;
  readonly error?: true;
}

export function LanSharingSettings() {
  const t = useWords();
  const [settings, setSettings] = useState<LanSharing | null>();
  const [pending, setPending] = useState<string>();
  const [report, setReport] = useState<Report>();
  const [unverified, setUnverified] = useState(false);

  useEffect(() => {
    let open = true;
    api.lanSharing().then(
      (read) => {
        if (open) setSettings(read);
      },
      (failure: unknown) => {
        if (!open) return;
        if (failure instanceof ApiError && (failure.status === 404 || failure.status === 403)) {
          setSettings(null);
        } else {
          setReport({
            target: REFRESH,
            message: "Could not read LAN sharing settings.",
            error: true,
          });
        }
      },
    );
    return () => {
      open = false;
    };
  }, []);

  useEffect(() => {
    if (
      settings == null ||
      (!settings.starting && settings.url === null) ||
      pending !== undefined
    ) {
      return undefined;
    }
    let open = true;
    const delay = settings.starting ? 750 : 5000;
    const poll = () => {
      api
        .lanSharingStatus()
        .then((status) =>
          status.url !== settings.url || status.starting !== settings.starting
            ? api.lanSharing()
            : undefined,
        )
        .then(
          (read) => {
            if (!open) return;
            setUnverified(false);
            if (read !== undefined) setSettings(read);
            else timer = setTimeout(poll, delay);
          },
          () => {
            if (open) {
              setUnverified(true);
              timer = setTimeout(poll, delay);
            }
          },
        );
    };
    let timer = setTimeout(poll, delay);
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [settings, pending]);

  const act = async (target: string, apply: () => Promise<LanSharing>, saved = false) => {
    if (pending !== undefined) return;
    setPending(target);
    setReport(undefined);
    try {
      setSettings(await apply());
      setUnverified(false);
      if (saved) setReport({ target, message: "Saved." });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        const fresh = await api.lanSharing().catch(() => undefined);
        if (fresh !== undefined) {
          setSettings(fresh);
          setUnverified(false);
        }
      }
      setReport({
        target,
        message: failure instanceof Error ? failure.message : String(failure),
        error: true,
      });
    } finally {
      setPending(undefined);
    }
  };
  const notice = (target: string) =>
    report?.target === target && (
      <p className={report.error ? "error" : "hint"} role={report.error ? "alert" : "status"}>
        {t(report.message)}
      </p>
    );
  if (
    settings === null ||
    (settings === undefined && report === undefined && pending === undefined)
  ) {
    return null;
  }

  const current = settings?.current ?? null;
  const profiles = settings?.profiles ?? [];
  const url = settings?.url ?? null;
  const starting = settings?.starting === true;
  const canStop = url !== null || starting || unverified;
  const issue = settings?.issue ?? null;
  const currentProfile = profiles.find(({ id }) => id === current?.id);
  const remembered = profiles.filter(({ id }) => id !== current?.id);
  const canStart =
    current !== null &&
    currentProfile !== undefined &&
    currentProfile.mode !== "off" &&
    issue !== "helper_unavailable" &&
    issue !== "restart_required";
  const form = (id: string, label: string, profile?: LanProfile) => (
    <ProfileForm
      key={id}
      label={label}
      profile={profile}
      busy={pending === id}
      waiting={pending !== undefined}
      onSave={(nickname, mode) => {
        void act(
          id,
          () =>
            api.saveLanProfile(id, {
              nickname,
              mode,
              revision: profile?.revision ?? 0,
              observed: current?.stamp ?? null,
            }),
          true,
        );
      }}
      notice={notice(id)}
    />
  );
  return (
    <section className="lan-sharing" aria-labelledby="lan-sharing-heading">
      <h4 id="lan-sharing-heading">{t("LAN sharing")}</h4>
      <p className="hint">
        {t(
          "Manual waits for you to start sharing. Auto starts at server startup on that network. Choosing Auto for the current network also starts sharing now. Use sharing only on a trusted network.",
        )}
      </p>
      <p role="status">
        {unverified ? (
          t("LAN sharing status is unknown.")
        ) : url !== null ? (
          <a href={url}>{url}</a>
        ) : (
          t(starting ? "Checking whether to start sharing…" : "LAN sharing is off.")
        )}
      </p>
      {issue !== null && <p className="hint">{t(ISSUES[issue])}</p>}
      <div className="lan-sharing-actions">
        {(canStop || canStart) && (
          <button
            type="button"
            className="secondary outline"
            disabled={pending !== undefined}
            aria-busy={pending === LISTENER}
            onClick={() => {
              if (canStop) void act(LISTENER, api.stopLanSharing);
              else if (current !== null)
                void act(LISTENER, () => api.startLanSharing(current.stamp));
            }}
          >
            {t(canStop ? "Stop sharing" : "Start sharing")}
          </button>
        )}
        <button
          type="button"
          className="secondary outline"
          disabled={pending !== undefined}
          aria-busy={pending === REFRESH}
          onClick={() => void act(REFRESH, api.lanSharing)}
        >
          {t("Refresh network")}
        </button>
      </div>
      {notice(LISTENER)}
      {notice(REFRESH)}
      {settings !== undefined &&
        (current === null ? (
          <p className="hint">{t("The current network could not be identified.")}</p>
        ) : (
          <>
            <p className="hint">
              {t("Current address: {{address}}", { address: current.address })}
            </p>
            {form(current.id, t("Current network"), currentProfile)}
          </>
        ))}
      {remembered.length > 0 && (
        <>
          <h5>{t("Other remembered networks")}</h5>
          {remembered.map((profile) => form(profile.id, profile.nickname, profile))}
        </>
      )}
    </section>
  );
}

function ProfileForm({
  label,
  profile,
  busy,
  waiting,
  notice,
  onSave,
}: {
  readonly label: string;
  readonly profile: LanProfile | undefined;
  readonly busy: boolean;
  readonly waiting: boolean;
  readonly notice: React.ReactNode;
  readonly onSave: (nickname: string, mode: SharingMode) => void;
}) {
  const t = useWords();
  const [revision, setRevision] = useState(profile?.revision);
  const [nickname, setNickname] = useState(profile?.nickname ?? "");
  const [mode, setMode] = useState<SharingMode>(profile?.mode ?? "off");
  if (revision !== profile?.revision) {
    setRevision(profile?.revision);
    setNickname(profile?.nickname ?? "");
    setMode(profile?.mode ?? "off");
  }
  const name = nickname.trim();
  const changed = name !== profile?.nickname || mode !== profile.mode;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && name !== "" && !waiting) onSave(name, mode);
      }}
    >
      <fieldset className="lan-sharing-profile" disabled={waiting}>
        <legend>{label}</legend>
        <div className="mark-metered">
          <label className="mark-name">
            {t("Nickname")}
            <input
              maxLength={64}
              required
              value={nickname}
              onChange={(event) => {
                setNickname(event.target.value);
              }}
            />
          </label>
          <label className="mark-name">
            {t("Sharing mode")}
            <select
              value={mode}
              onChange={(event) => {
                const next = event.target.value;
                if (next === "off" || next === "manual" || next === "auto") setMode(next);
              }}
            >
              <option value="off">{t(MODES.off)}</option>
              <option value="manual">{t(MODES.manual)}</option>
              <option value="auto">{t(MODES.auto)}</option>
            </select>
          </label>
          <button type="submit" disabled={!changed || name === ""} aria-busy={busy}>
            {t(profile === undefined ? "Remember network" : "Save")}
          </button>
        </div>
        {notice}
      </fieldset>
    </form>
  );
}
