/**
 * @file Editing what the household chooses for an artist: the name it is shown by, a
 * note about it, and its photo. Renaming a written credit is a separate, confirmed action.
 *
 * The name and the note are saved together; a photo is set or removed at once, as a
 * song's cover is. An empty name shows the artist as most of its songs write it, and
 * removing the household's photo shows Wikidata's again. An AI model may be asked to
 * suggest a name and a note; each suggestion shows beside its field, to use or not.
 * *Replace the photo* opens the picture editor, to upload one, choose one of the pictures
 * Deezer has, or ask an AI model for pictures of the artist on the web, one of which,
 * approved, becomes its photo.
 */

import { PencilSimpleIcon, SparkleIcon, SpinnerGapIcon } from "@phosphor-icons/react";
import { type SubmitEvent, useEffect, useId, useRef, useState } from "react";

import {
  type AnsweredBy,
  type ArtistSuggestionState,
  type ArtistProfile,
  type KnownArtist,
  api,
  coverUrl,
} from "../api";
import { initialOf } from "../format";
import { aiNameOf, answeredOf } from "../library/aiAnswer";
import { useWords } from "../locale";
import { AiSetUpHint } from "./AiSetUpHint";
import { useAiSetUp } from "./aiSetUp";
import { Hint } from "./Hint";
import { Modal } from "./Modal";
import { ArtistPhotoEditor } from "./ArtistPhotoEditor";
import { PictureFrame } from "./PictureFrame";
import { RenameArtistCredits } from "./RenameArtistCredits";

/** The longest name an artist may be shown by, and the longest note about it. */
const MAX_SHOWN_AS = 512;
const MAX_ABOUT = 1000;

/** How often what the AI suggests is read again while it is asked. */
const ASKING_EVERY_MS = 2000;

type EditableArtist =
  | KnownArtist
  | (Pick<ArtistProfile, "shown_as" | "about" | "photo"> & {
      readonly libraryId: string;
      readonly known: KnownArtist | undefined;
    });

/** Say why a change failed, in the server's words when it gave some. */
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * What an AI model last suggested for the artist `artistId`, whether it is asked now,
 * why the last asking failed, and a way to ask it; read again while it is asked.
 */
function useArtistSuggestion(artistId: string | undefined) {
  const [state, setState] = useState<ArtistSuggestionState>();
  // Counts the reads asked for, so each asks the server again.
  const [reads, setReads] = useState(0);
  // Counts the reads that failed, so reading goes on after one while the AI is asked.
  const [misses, setMisses] = useState(0);
  const [sending, setSending] = useState(false);
  const [askError, setAskError] = useState("");
  const readAgain = () => {
    setReads((count) => count + 1);
  };
  useEffect(() => {
    if (artistId === undefined) return undefined;
    let current = true;
    api.artistSuggestion(artistId).then(
      (found) => {
        if (current) {
          setState(found);
        }
      },
      () => {
        // Without it, nothing new is suggested; the artist is edited all the same.
        if (current) {
          setMisses((count) => count + 1);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [artistId, reads]);
  useEffect(() => {
    if (state?.asking !== true) {
      return;
    }
    const timer = setTimeout(readAgain, ASKING_EVERY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [state, misses]);
  const ask = async () => {
    if (artistId === undefined) return;
    setSending(true);
    setAskError("");
    try {
      await api.suggestForArtist(artistId);
      setState((was) => ({
        asking: true,
        waiting: false,
        suggestion: was?.suggestion ?? null,
        failure: null,
      }));
    } catch (failure) {
      setAskError(messageOf(failure));
    } finally {
      setSending(false);
      // A read begun before asking may answer that nothing is asked; this one replaces it,
      // and shows an asking another began.
      readAgain();
    }
  };
  return {
    asking: sending || state?.asking === true,
    waiting: state?.waiting === true,
    suggestion: state?.suggestion ?? null,
    failure: askError || (state?.failure ?? ""),
    ask,
  };
}

/** What `by` suggests for `field`, unless it is what `typed` says already, with *Use*. */
function Suggested({
  field,
  value,
  typed,
  why,
  by,
  onUse,
  disabled,
}: {
  readonly field: string;
  readonly value: string;
  readonly typed: string;
  readonly why: string;
  readonly by: AnsweredBy;
  readonly onUse: () => void;
  readonly disabled: boolean;
}) {
  const t = useWords();
  if (value === "" || value === typed.trim()) {
    return null;
  }
  return (
    <div
      className="detail-suggestion"
      role="group"
      aria-label={t("{{model}}'s suggestion for {{field}}", {
        model: aiNameOf(by, true),
        field: t(field),
      })}
    >
      <small
        className="detail-origin"
        title={[why, answeredOf(by, t)]
          .filter((line) => line !== undefined && line !== "")
          .join("\n")}
      >
        {t("{{model}} suggests “{{value}}”", { model: aiNameOf(by, true), value })}
      </small>
      <button
        type="button"
        className="detail-alternative"
        disabled={disabled}
        aria-label={t(
          why === ""
            ? "Use “{{value}}”, suggested by {{model}}"
            : "Use “{{value}}”, suggested by {{model}}: {{reason}}",
          { value, model: aiNameOf(by), reason: why },
        )}
        onClick={onUse}
      >
        {t("Use")}
      </button>
    </div>
  );
}

/**
 * Edit the artist `artist`, which most of its songs write as `written`; `onChanged`
 * reads the artists again after each change.
 */
export function EditArtist({
  artist,
  written,
  onChanged,
  onClose,
  onRenameCredits,
}: {
  readonly artist: EditableArtist;
  readonly written: string;
  readonly onChanged: () => void;
  readonly onClose: () => void;
  readonly onRenameCredits?: (() => void) | undefined;
}) {
  const t = useWords();
  const dialog = useRef<HTMLDialogElement>(null);
  const namesId = useId();
  const [shownAs, setShownAs] = useState(artist.shown_as ?? "");
  const [about, setAbout] = useState(artist.about ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [picturing, setPicturing] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const [replacingPhoto, setReplacingPhoto] = useState(false);
  const [renamingCredits, setRenamingCredits] = useState(false);
  const known = "libraryId" in artist ? artist.known : artist;
  const artistId = "libraryId" in artist ? artist.libraryId : artist.id;
  const photo = artist.photo ?? known?.photo ?? null;
  const ownPhoto = known?.own_photo ?? artist.photo !== null;
  const ai = useArtistSuggestion(known?.id);
  const noAi = useAiSetUp();
  const suggested = ai.suggestion;

  const names = [
    ...new Set([written, known?.name ?? "", ...(known?.aliases.map((alias) => alias.name) ?? [])]),
  ].filter((name) => name.trim() !== "");
  const changed =
    shownAs.trim() !== (artist.shown_as ?? "") || about.trim() !== (artist.about ?? "");

  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!changed || saving || picturing) return;
    setSaving(true);
    setError("");
    try {
      await api.setArtistDetails(artistId, shownAs.trim() || null, about.trim() || null);
      onChanged();
      dialog.current?.close();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setSaving(false);
    }
  };
  /** Make the photo change `change` makes at once, and read the artists again. */
  const changePhoto = async (change: () => Promise<undefined>) => {
    setPicturing(true);
    setPhotoError("");
    try {
      await change();
      onChanged();
    } catch (failure) {
      setPhotoError(messageOf(failure));
    } finally {
      setPicturing(false);
    }
  };

  const busy = saving || picturing;
  const name = artist.shown_as ?? written;
  return (
    <Modal
      ref={dialog}
      className="edit-artist"
      labelledBy="edit-artist-title"
      describedBy="edit-artist-name"
      locked={busy}
      onClose={onClose}
    >
      <form className="card dialog-layout" onSubmit={(event) => void save(event)}>
        <div className="dialog-body">
          <h2 id="edit-artist-title">{t("Edit artist")}</h2>
          <p id="edit-artist-name" className="edit-details-song">
            {artist.shown_as ?? written}
          </p>
          <div className="edit-artist-body">
            <div className="edit-artist-photo">
              <PictureFrame
                className="edit-artist-frame"
                replaceLabel={photo === null ? "Add a photo" : "Replace the photo"}
                save={photo === null ? undefined : { href: coverUrl(photo, "original"), name }}
                removeLabel="Remove your photo"
                busy={busy}
                saving={picturing ? "Saving the photo…" : undefined}
                onReplace={() => {
                  setReplacingPhoto(true);
                }}
                onRemove={
                  ownPhoto
                    ? () => void changePhoto(() => api.removeArtistPhoto(artistId))
                    : undefined
                }
              >
                <span className="edit-artist-image">
                  {photo === null ? (
                    <span className="artist-initial">{initialOf(name)}</span>
                  ) : (
                    <img
                      className="edit-artist-picture"
                      src={coverUrl(photo, "original")}
                      alt={t("Photo of {{name}}", { name })}
                    />
                  )}
                </span>
              </PictureFrame>
              <small className={ownPhoto ? "detail-origin yours" : "detail-origin"}>
                {t(photo === null ? "No photo" : ownPhoto ? "Yours" : "From Wikidata")}
              </small>
              {photoError !== "" && (
                <p className="error" role="alert">
                  {t("Could not change the artist photo: {{detail}}", { detail: photoError })}
                </p>
              )}
            </div>
            <div className="edit-artist-fields">
              {"libraryId" in artist && (
                <button
                  type="button"
                  className="secondary outline dialog-button edit-artist-ask-button"
                  disabled={busy}
                  onClick={() => {
                    onRenameCredits?.();
                    setRenamingCredits(true);
                  }}
                >
                  {t("Rename credits…")}
                </button>
              )}
              {known !== undefined && (
                <div className="edit-artist-ask">
                  {ai.failure !== "" && (
                    <p className="error" role="alert">
                      {t("Could not get artist suggestions: {{detail}}", { detail: ai.failure })}
                    </p>
                  )}
                  <button
                    type="button"
                    className="secondary outline edit-artist-ask-button"
                    disabled={ai.asking || busy}
                    aria-busy={ai.asking}
                    aria-disabled={noAi.missing}
                    title={
                      noAi.missing
                        ? noAi.why
                        : t(
                            "Ask the AI to suggest a name and a note; nothing changes until you save",
                          )
                    }
                    onClick={() => {
                      noAi.whenSetUp(() => void ai.ask());
                    }}
                  >
                    {ai.asking ? (
                      <SpinnerGapIcon className="spin" aria-hidden />
                    ) : (
                      <SparkleIcon aria-hidden />
                    )}
                    {t(
                      ai.waiting
                        ? "Asking the AI once medleyplay is Online"
                        : ai.asking
                          ? "Asking the AI…"
                          : "Ask AI",
                    )}
                  </button>
                  <AiSetUpHint newTab />
                </div>
              )}
              <label className="edit-album-field">
                {t("Shown as")}
                <input
                  className="edit-album-box"
                  type="text"
                  list={namesId}
                  maxLength={MAX_SHOWN_AS}
                  value={shownAs}
                  disabled={busy}
                  placeholder={written}
                  onChange={(event) => {
                    setShownAs(event.currentTarget.value);
                  }}
                />
                <datalist id={namesId}>
                  {names.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                <small className="edit-artist-hint">
                  {t("Its songs keep their names as written.")}
                </small>
              </label>
              {suggested !== null && (
                <Suggested
                  field="Shown as"
                  value={suggested.shown_as ?? ""}
                  typed={shownAs}
                  why={suggested.why}
                  by={suggested}
                  disabled={busy}
                  onUse={() => {
                    setShownAs(suggested.shown_as ?? "");
                  }}
                />
              )}
              <label className="edit-album-field">
                {t("About")}
                <textarea
                  className="edit-artist-about"
                  rows={4}
                  maxLength={MAX_ABOUT}
                  value={about}
                  disabled={busy}
                  onChange={(event) => {
                    setAbout(event.currentTarget.value);
                  }}
                />
              </label>
              {suggested !== null && (
                <Suggested
                  field="About"
                  value={suggested.about}
                  typed={about}
                  why=""
                  by={suggested}
                  disabled={busy}
                  onUse={() => {
                    setAbout(suggested.about);
                  }}
                />
              )}
            </div>
          </div>
          {replacingPhoto && (
            <ArtistPhotoEditor
              artistId={artistId}
              providerArtistId={known?.id ?? null}
              name={name}
              shown={photo}
              onChanged={onChanged}
              onClose={() => {
                setReplacingPhoto(false);
              }}
            />
          )}
        </div>
        <div className="dialog-actions">
          {error !== "" && (
            <p className="error" role="alert">
              {t("Could not save the artist details: {{detail}}", { detail: error })}
            </p>
          )}
          <footer className="dialog-buttons">
            <button
              type="submit"
              className="dialog-button"
              disabled={!changed || busy}
              aria-busy={saving}
            >
              {t("Save")}
            </button>
          </footer>
        </div>
      </form>
      {renamingCredits && (
        <RenameArtistCredits
          artistId={artistId}
          written={written}
          onClose={() => {
            setRenamingCredits(false);
          }}
          onRenamed={() => {
            setRenamingCredits(false);
            onChanged();
            if (!changed) dialog.current?.close();
          }}
        />
      )}
    </Modal>
  );
}

/** *Edit details* beside an artist's name, opening its editor. */
export function EditArtistButton({
  artist,
  written,
  onChanged,
  onRenameCredits,
}: {
  readonly artist: EditableArtist;
  readonly written: string;
  readonly onChanged: () => void;
  readonly onRenameCredits?: (() => void) | undefined;
}) {
  const t = useWords();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Hint name={t("Edit details")} keys={[]}>
        <button
          type="button"
          className="secondary outline edit-heading"
          aria-label={t("Edit details")}
          onClick={() => {
            setOpen(true);
          }}
        >
          <PencilSimpleIcon aria-hidden />
        </button>
      </Hint>
      {open && (
        <EditArtist
          artist={artist}
          written={written}
          onChanged={onChanged}
          onRenameCredits={onRenameCredits}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
