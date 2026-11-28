/** @file The shared dialog card and heading for working with an album's songs. */

import type { ReactNode } from "react";

export function SongsCard({ children }: { readonly children: ReactNode }) {
  return <div className="card songs-card">{children}</div>;
}

export function SongsHeading({
  id,
  title,
  album,
  back,
}: {
  readonly id: string | undefined;
  readonly title: string;
  readonly album: string;
  readonly back?: ReactNode;
}) {
  return (
    <header className="songs-heading">
      {back}
      <h2 id={id} className="songs-title" tabIndex={-1}>
        {title}
      </h2>
      <p className="edit-details-song">{album}</p>
    </header>
  );
}
