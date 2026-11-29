/** @file An isolated synthetic queue for testing windowed interactions without a server. */

import "@picocss/pico/css/pico.jade.min.css";
import { useReducer, useState } from "react";
import { createRoot } from "react-dom/client";

import "../index.css";
import { EMPTY, reduce, type Entry } from "../player/queue";
import type { Player } from "../player/usePlayer";
import { QueuePanel } from "../views/QueuePanel";
import { trackOf } from "./tracks";

const requestedSize = Number(new URL(location.href).searchParams.get("count") ?? 500);
const size = [500, 7000].includes(requestedSize) ? requestedSize : 500;
const songs = Array.from({ length: size }, (_, index) =>
  trackOf(index + 1, `Song ${String(index + 1).padStart(4, "0")}`, {
    artist: "Synthetic artist",
    duration_ms: 60_000,
    segment_of: index >= 20 && index < 30 ? 501 : null,
  }),
);
const tracks = new Map([
  ...songs.map((track) => [track.id, track] as const),
  [
    501,
    trackOf(501, "Group of ten", { kind: "album", kind_reason: "split", split: true }),
  ] as const,
]);
const entries: Entry[] = songs.map((track) => ({
  key: `entry:${String(track.id)}`,
  trackId: track.id,
}));
const initial = { ...EMPTY, entries };
const noop = () => undefined;
const sleep = { endsAt: null, setAt: null, start: noop, stop: noop };

globalThis.fetch = () =>
  Promise.resolve(new Response("[]", { headers: { "Content-Type": "application/json" } }));

export function Prototype() {
  const [queue, dispatch] = useReducer(reduce, initial);
  const [moves, setMoves] = useState(0);
  const [lastAction, setLastAction] = useState("");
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
            setTimeout(() => {
              dispatch({ type: "next" });
            }, 500);
          }}
        >
          Next shortly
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
      <QueuePanel player={player} tracks={tracks} sleep={sleep} showFoldAll windowed />
      <button id="after">After queue</button>
      <output data-testid="current">{queue.entries[queue.position]?.key ?? "finished"}</output>
      <output data-testid="action">{lastAction}</output>
      <output data-testid="moves">{moves}</output>
      <output hidden data-testid="queue">
        {JSON.stringify(queue)}
      </output>
    </main>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Missing prototype root.");
createRoot(root).render(<Prototype />);
