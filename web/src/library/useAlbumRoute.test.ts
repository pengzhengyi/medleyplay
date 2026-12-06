import { renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { hrefOf, routeOf } from "../routes";
import { trackOf } from "../testing/server";
import { useAlbumRoute } from "./useAlbumRoute";

afterEach(() => {
  history.replaceState(null, "", "/");
});

it("follows a second rename when its catalog arrives with the first address change", () => {
  const initial = hrefOf({ view: "album", artist: "ryo", name: "Rough cuts" });
  const songs = (album: string) => [
    trackOf(1, "Melt", { artist: "ryo", album }),
    trackOf(2, "Shiver", { artist: "ryo", album }),
  ];
  history.replaceState(null, "", initial);
  const { result, rerender } = renderHook(({ route, catalog }) => useAlbumRoute(route, catalog), {
    initialProps: { route: routeOf(initial), catalog: songs("Rough cuts") },
  });

  rerender({ route: routeOf(initial), catalog: songs("Studio cuts") });
  expect(location.hash).toBe(hrefOf({ view: "album", artist: "ryo", name: "Studio cuts" }));
  rerender({ route: routeOf(location.hash), catalog: songs("Studio album") });

  expect(result.current).toEqual({ view: "album", artist: "ryo", name: "Studio album" });
  expect(location.hash).toBe(hrefOf({ view: "album", artist: "ryo", name: "Studio album" }));
});
