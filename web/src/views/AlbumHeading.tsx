/**
 * @file An album page's heading: its cover large, beside its name, who it is by, and its
 * year, laid out as {@link PictureHeading} lays out every page of an album or artist.
 */

import type { ReactNode, Ref } from "react";

import type { Route } from "../routes";
import { PictureHeading } from "./PictureHeading";
import { KindMark } from "./KindMark";
import type { LyricsSubject } from "./lyricsAvailability";

/** The heading of the album `title` and its artist credit. */
export function AlbumHeading({
  title,
  lyrics,
  artist,
  year,
  back,
  backLabel,
  cover,
  note,
  heart,
  edit,
  action,
  playPlace,
}: {
  readonly title: string;
  readonly lyrics?: LyricsSubject;
  readonly artist: ReactNode;
  /** The year it came out, if known. */
  readonly year: number | null;
  readonly back: Route;
  readonly backLabel: string;
  /** The album's cover, shown large. */
  readonly cover: ReactNode;
  /** What you said of the album, under its year. */
  readonly note?: ReactNode;
  readonly heart?: ReactNode;
  readonly edit?: ReactNode;
  readonly action?: ReactNode;
  /** The element Play and Shuffle are drawn in, first on the line of buttons. */
  readonly playPlace: Ref<HTMLDivElement>;
}) {
  return (
    <PictureHeading
      title={title}
      mark={<KindMark kind="album" reason="named" lyrics={lyrics} />}
      back={back}
      backLabel={backLabel}
      picture={cover}
      heart={heart}
      edit={edit}
      action={action}
      playPlace={playPlace}
      className="album-heading"
    >
      <p className="subtitle">{artist}</p>
      {year !== null && <p className="album-year">{String(year)}</p>}
      {note}
    </PictureHeading>
  );
}
