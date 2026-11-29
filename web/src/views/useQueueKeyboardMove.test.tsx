/** @file Keyboard sessions remain correct when React batches input and queue updates. */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { expect, it, vi } from "vitest";

import { type QueueKeyboardCommands, useQueueKeyboardMove } from "./useQueueKeyboardMove";

const keys = Array.from({ length: 50 }, (_, index) => `entry:${String(index + 1)}`);

function KeyboardQueue({
  commands,
  pointerActive = false,
}: {
  readonly commands: QueueKeyboardCommands;
  readonly pointerActive?: boolean;
}) {
  const list = useRef<HTMLOListElement>(null);
  const keyboard = useQueueKeyboardMove(keys, commands, list, pointerActive);
  return (
    <>
      <ol ref={list} onKeyDownCapture={keyboard.onKeyDown}>
        <li data-queue-row="entry:1">
          <button data-sortable-handle="">Move song</button>
          <button>Play song</button>
        </li>
      </ol>
      <output>{keyboard.announcement}</output>
    </>
  );
}

it("commits the last logical destination when all direction keys and drop share one render", () => {
  const revision = {};
  const commit = vi.fn(() => true);
  render(
    <KeyboardQueue
      commands={{
        revision,
        commit,
        titleOf: () => "Song",
        positionOf: (key) => key,
      }}
    />,
  );
  const handle = screen.getByRole("button", { name: "Move song" });
  fireEvent.keyDown(handle, { key: " " });

  act(() => {
    for (let index = 0; index < 40; index++)
      fireEvent.keyDown(handle, { key: "ArrowDown", repeat: true });
    fireEvent.keyDown(handle, { key: "Enter" });
  });

  expect(commit).toHaveBeenCalledExactlyOnceWith("entry:1", "entry:41", revision);
  expect(screen.getByRole("status")).toHaveTextContent("Song plays entry:41.");
});

it("cancels when a different control receives the next key instead of dropping the old source", () => {
  const commit = vi.fn(() => true);
  render(
    <KeyboardQueue
      commands={{
        revision: {},
        commit,
        titleOf: () => "Song",
        positionOf: (key) => key,
      }}
    />,
  );
  const handle = screen.getByRole("button", { name: "Move song" });
  fireEvent.keyDown(handle, { key: " " });
  fireEvent.keyDown(handle, { key: "ArrowDown" });

  fireEvent.keyDown(screen.getByRole("button", { name: "Play song" }), { key: "Enter" });

  expect(commit).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("Song stays where it was.");
});

it("cancels on a committed revision change and announces the captured source title", () => {
  const commit = vi.fn(() => true);
  const before = {
    revision: {},
    commit,
    titleOf: () => "Original title",
    positionOf: (key: string) => key,
  };
  const { rerender } = render(<KeyboardQueue commands={before} />);
  const handle = screen.getByRole("button", { name: "Move song" });
  fireEvent.keyDown(handle, { key: " " });
  fireEvent.keyDown(handle, { key: "ArrowDown" });

  rerender(
    <KeyboardQueue commands={{ ...before, revision: {}, titleOf: () => "Missing title" }} />,
  );
  expect(screen.getByRole("status")).toHaveTextContent("Original title stays where it was.");
  fireEvent.keyDown(handle, { key: "Enter" });

  expect(commit).not.toHaveBeenCalled();
  fireEvent.keyDown(handle, { key: "Escape" });
  expect(screen.getByRole("status")).toHaveTextContent("Missing title stays where it was.");
});

it("refuses keyboard pickup while a pointer drag is active", () => {
  const commit = vi.fn(() => true);
  render(
    <KeyboardQueue
      pointerActive
      commands={{
        revision: {},
        commit,
        titleOf: () => "Song",
        positionOf: (key) => key,
      }}
    />,
  );

  fireEvent.keyDown(screen.getByRole("button", { name: "Move song" }), { key: " " });
  fireEvent.keyDown(screen.getByRole("button", { name: "Move song" }), { key: "ArrowDown" });
  fireEvent.keyDown(screen.getByRole("button", { name: "Move song" }), { key: "Enter" });

  expect(commit).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("");
});
