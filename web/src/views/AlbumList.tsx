/** @file Album links shared by complete and windowed galleries. */

import { memo } from "react";

import { initialOf, lengthFormatter } from "../format";
import { type FavoriteGroups, isFavoriteAlbum } from "../library/favoriteGroups";
import type { Album } from "../library/views";
import { type Words, useWords } from "../locale";
import { hrefOf } from "../routes";
import { albumIdentity } from "./albumWindow";
import { AdaptiveCover } from "./AdaptiveArtwork";
import { Cover } from "./Cover";
import { FavoriteBadge } from "./FavoriteBadge";
import { KindMarkWithWords } from "./KindMark";

/** The complete album list, including offscreen links. */
export const AlbumList = memo(function AlbumList({
  albums,
  favorites,
  deferOffscreen = false,
  adaptive = false,
}: {
  readonly albums: readonly Album[];
  readonly favorites: FavoriteGroups;
  readonly deferOffscreen?: boolean;
  readonly adaptive?: boolean;
}) {
  const t = useWords();
  const lengthOf = lengthFormatter(t);
  return (
    <ul className={deferOffscreen ? "groups deferred-gallery" : "groups"} aria-label={t("Albums")}>
      {albums.map((album) => {
        const favorite = isFavoriteAlbum(favorites, album.artist, album.name);
        return (
          <li
            key={albumIdentity(album)}
            data-album-key={albumIdentity(album)}
            className={favorite ? "favorite" : ""}
          >
            <AlbumLink
              album={album}
              favorite={favorite}
              t={t}
              lengthOf={lengthOf}
              adaptive={adaptive}
            />
          </li>
        );
      })}
    </ul>
  );
});

/** Keeps the contents and destination identical in both gallery renderers. */
export function AlbumLink({
  album,
  favorite,
  t,
  lengthOf,
  adaptive = false,
}: {
  readonly album: Album;
  readonly favorite: boolean;
  readonly t: Words;
  readonly lengthOf: ReturnType<typeof lengthFormatter>;
  readonly adaptive?: boolean;
}) {
  return (
    <a href={hrefOf({ view: "album", artist: album.artist, name: album.name })}>
      <span className="tile-frame">
        {adaptive ? (
          <AdaptiveCover cover={album.cover} className="cover-tile">
            {initialOf(album.name)}
          </AdaptiveCover>
        ) : (
          <Cover size="medium" cover={album.cover} className="cover-tile">
            {initialOf(album.name)}
          </Cover>
        )}
        {favorite && <FavoriteBadge />}
      </span>
      <span className="group-name">
        <KindMarkWithWords
          t={t}
          kind="album"
          reason="named"
          lyrics={{ artist: album.artist, album: album.name }}
          besideTitle
        />
        {album.name || t("Unknown album")}
      </span>
      <span className="group-meta">
        {t("{{artist}}, {{length}}", {
          artist: album.artist || t("Unknown artist"),
          length: lengthOf(album.count, album.durationMs),
        })}
      </span>
    </a>
  );
}
