/** @file Review and confirm what a spelling change rewrites on the artist's songs. */

import { type SubmitEvent, useEffect, useId, useRef, useState } from "react";

import { type ArtistCreditRenamePreview, api } from "../api";
import { useWords } from "../locale";
import { Modal } from "./Modal";

export function RenameArtistCredits({
  artistId,
  written,
  onClose,
  onRenamed,
}: {
  readonly artistId: string;
  readonly written: string;
  readonly onClose: () => void;
  readonly onRenamed: () => void;
}) {
  const t = useWords();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const summary = useRef<HTMLParagraphElement>(null);
  const [credits, setCredits] = useState<readonly string[]>();
  const [previous, setPrevious] = useState("");
  const [replacement, setReplacement] = useState("");
  const [preview, setPreview] = useState<ArtistCreditRenamePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trimmed = replacement.trim();

  useEffect(() => {
    let active = true;
    api.artistCredits(artistId).then(
      (found) => {
        if (active) {
          setCredits(found);
          setPrevious(found.includes(written) ? written : (found[0] ?? ""));
        }
      },
      (failure: unknown) => {
        if (active) {
          setError(failure instanceof Error ? failure.message : String(failure));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [artistId, written]);

  useEffect(() => {
    if (preview !== undefined) summary.current?.focus();
  }, [preview]);

  const review = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      preview !== undefined ||
      busy ||
      previous === "" ||
      trimmed === "" ||
      trimmed === previous
    ) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      setPreview(await api.previewArtistCreditRename(artistId, previous, trimmed));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (preview === undefined || busy) return;
    setBusy(true);
    try {
      await api.renameArtistCredit(artistId, previous, trimmed, preview.revision);
      onRenamed();
    } catch (failure) {
      setPreview(undefined);
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      ref={dialog}
      className="edit-artist"
      labelledBy={titleId}
      locked={busy}
      onClose={onClose}
    >
      <form className="card dialog-layout" onSubmit={(event) => void review(event)}>
        <div className="dialog-body">
          <h2 id={titleId}>{t("Rename artist credits")}</h2>
          {preview === undefined ? (
            <>
              {credits !== undefined && credits.length > 1 ? (
                <label>
                  {t("Written credit")}
                  <select
                    value={previous}
                    disabled={busy}
                    onChange={(event) => {
                      setPrevious(event.currentTarget.value);
                    }}
                  >
                    {credits.map((credit) => (
                      <option key={credit}>{credit}</option>
                    ))}
                  </select>
                </label>
              ) : (
                previous !== "" && <p className="edit-details-song">{previous}</p>
              )}
              {previous !== "" ? (
                <label>
                  {t("New spelling")}
                  <input
                    required
                    maxLength={512}
                    value={replacement}
                    disabled={busy}
                    onChange={(event) => {
                      setReplacement(event.currentTarget.value);
                    }}
                  />
                </label>
              ) : (
                error === "" && (
                  <p role="status">
                    {t(credits === undefined ? "Reading credits…" : "No songs use this credit.")}
                  </p>
                )
              )}
            </>
          ) : (
            <>
              <p ref={summary} tabIndex={-1}>
                {t("Rename “{{previous}}” to “{{replacement}}” on {{songs}}?", {
                  previous,
                  replacement: trimmed,
                  songs: t("song_count", { count: preview.songs }),
                })}
              </p>
              <p>
                <strong>
                  {t(
                    preview.as_artist && preview.as_album_artist
                      ? "Artist and Album artist"
                      : preview.as_artist
                        ? "Artist"
                        : "Album artist",
                  )}
                </strong>
              </p>
              <p>{t("This rewrites credits in the Library. Your files stay unchanged.")}</p>
            </>
          )}
        </div>
        <div className="dialog-actions">
          {error !== "" && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <footer className="dialog-buttons">
            {preview === undefined ? (
              <button
                type="submit"
                className="dialog-button"
                disabled={busy || previous === "" || trimmed === "" || trimmed === previous}
                aria-busy={busy}
              >
                {t("Review changes")}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="secondary outline dialog-button"
                  disabled={busy}
                  onClick={() => {
                    setPreview(undefined);
                  }}
                >
                  {t("Back")}
                </button>
                <button
                  type="button"
                  className="dialog-button"
                  disabled={busy}
                  aria-busy={busy}
                  onClick={() => void confirm()}
                >
                  {t("Rename credits")}
                </button>
              </>
            )}
          </footer>
        </div>
      </form>
    </Modal>
  );
}
