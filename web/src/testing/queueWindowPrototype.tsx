/** @file An isolated synthetic queue for testing windowed interactions without a server. */

import "@picocss/pico/css/pico.jade.min.css";
import { useEffect, useReducer, useState } from "react";
import { createRoot } from "react-dom/client";

import "../index.css";
import { EMPTY, reduce, type Entry } from "../player/queue";
import { NO_FAVORITES } from "../library/favoriteGroups";
import type { Player } from "../player/usePlayer";
import { QueuePanel } from "../views/QueuePanel";
import { NowPlaying } from "../views/NowPlaying";
import type { TrackMenuActions } from "../views/TrackMenu";
import { trackOf } from "./tracks";

const requestedSize = Number(new URL(location.href).searchParams.get("count") ?? 500);
const size = [500, 7000].includes(requestedSize) ? requestedSize : 500;
const fileId = size + 1;
const songs = Array.from({ length: size }, (_, index) =>
  trackOf(index + 1, `Song ${String(index + 1).padStart(4, "0")}`, {
    artist: "Synthetic artist",
    duration_ms: 60_000,
    segment_of: index >= 20 && index < 30 ? fileId : null,
  }),
);
const tracks = new Map([
  ...songs.map((track) => [track.id, track] as const),
  [
    fileId,
    trackOf(fileId, "Group of ten", { kind: "album", kind_reason: "split", split: true }),
  ] as const,
]);
const entries: Entry[] = songs.map((track) => ({
  key: `entry:${String(track.id)}`,
  trackId: track.id,
}));
const initial = { ...EMPTY, entries };
const noop = () => undefined;
const sleep = { endsAt: null, setAt: null, start: noop, stop: noop };
const menuActions: TrackMenuActions = {
  onPlayNext: noop,
  onAdd: noop,
  onAddToPlaylist: noop,
  onEditDetails: noop,
  onMatchLyrics: noop,
  canFind: () => false,
  onFind: noop,
  onEditSongs: noop,
  onAddFile: noop,
  onSetKind: noop,
  onRate: noop,
};

globalThis.fetch = () =>
  Promise.resolve(new Response("[]", { headers: { "Content-Type": "application/json" } }));

export function Prototype() {
  const [queue, dispatch] = useReducer(reduce, initial);
  const [moves, setMoves] = useState(0);
  const [lastAction, setLastAction] = useState("");
  const [nowPlaying, setNowPlaying] = useState(false);
  const [modalQueue, setModalQueue] = useState(true);
  const [minimized, setMinimized] = useState(false);
  useEffect(() => {
    const advance = () => {
      dispatch({ type: "next" });
    };
    window.addEventListener("queue-prototype-next", advance);
    return () => {
      window.removeEventListener("queue-prototype-next", advance);
    };
  }, []);
  const player: Player = {
    queue,
    status: { kind: "paused" },
    shuffled: false,
    repeat: "off",
    position: 0,
    duration: 60,
    volume: 0,
    muted: true,
    playList: noop,
    playAll: noop,
    playNow: noop,
    playNext: noop,
    add: noop,
    toggle: noop,
    pause: noop,
    previous: noop,
    seek: noop,
    next: () => {
      dispatch({ type: "next" });
    },
    playAt: (key) => {
      setLastAction(`play:${key}`);
      dispatch({ type: "jump", key });
    },
    move: (key, to) => {
      setMoves((count) => count + 1);
      setLastAction(`move:${key}:${String(to)}`);
      dispatch({ type: "move", key, to });
    },
    remove: (key) => {
      dispatch({ type: "remove", key });
    },
    clear: () => {
      dispatch({ type: "clear" });
    },
    shuffle: noop,
    setRepeat: noop,
    setVolume: noop,
    setMuted: noop,
    handoff: () => undefined,
    take: noop,
  };
  const current = tracks.get(queue.entries[queue.position]?.trackId ?? 1);
  return (
    <main className="prototype">
      <h1>Queue windowing prototype</h1>
      <p>Synthetic queue only. No audio or household access.</p>
      <nav aria-label="Prototype controls">
        <button
          onClick={() => {
            dispatch({ type: "restore", queue: initial });
            setMoves(0);
          }}
        >
          Reset queue
        </button>
        <button onClick={player.next}>Next</button>
        <button
          onClick={() => {
            dispatch({ type: "remove", key: "entry:50" });
          }}
        >
          Remove song 50
        </button>
        <button
          disabled={queue.entries.some((entry) => entry.key === "duplicate:50")}
          onClick={() => {
            dispatch({ type: "add", entry: { key: "duplicate:50", trackId: 50 } });
          }}
        >
          Duplicate song 50
        </button>
        <button
          onClick={() => {
            setModalQueue(true);
            setNowPlaying(true);
          }}
        >
          Open Now Playing
        </button>
        <button
          onClick={() => {
            document.documentElement.style.fontSize = document.documentElement.style.fontSize
              ? ""
              : "24px";
          }}
        >
          Change text size
        </button>
      </nav>
      <button id="before">Before queue</button>
      <QueuePanel
        player={player}
        tracks={tracks}
        sleep={sleep}
        showFoldAll
        windowed
        minimized={minimized}
        {...(new URL(location.href).searchParams.has("resize")
          ? {
              onResize: () => {
                setMinimized((was) => !was);
              },
            }
          : {})}
      />
      <button id="after">After queue</button>
      <output data-testid="current">{queue.entries[queue.position]?.key ?? "finished"}</output>
      <output data-testid="action">{lastAction}</output>
      <output data-testid="moves">{moves}</output>
      <output hidden data-testid="queue">
        {JSON.stringify(queue)}
      </output>
      {nowPlaying && current && (
        <NowPlaying
          player={player}
          sleep={sleep}
          track={current}
          tracks={tracks}
          onFavorite={noop}
          favorites={NO_FAVORITES}
          onFavoriteArtist={noop}
          onFavoriteAlbum={noop}
          menuActions={menuActions}
          lyrics={null}
          queueOpen={modalQueue}
          onToggleQueue={() => {
            setModalQueue((was) => !was);
          }}
          onClose={() => {
            setNowPlaying(false);
          }}
          windowedQueue
        />
      )}
    </main>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Missing prototype root.");
createRoot(root).render(<Prototype />);
