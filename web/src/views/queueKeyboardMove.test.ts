/** @file Logical keyboard destinations do not depend on scroll or render timing. */

import { describe, expect, it } from "vitest";

import { QueueKeyboardMove } from "./queueKeyboardMove";

const entries = Array.from({ length: 60 }, (_, index) => `entry:${String(index + 1)}`);

describe("a logical queue keyboard move", () => {
  it("counts every rapid direction before an immediate drop", () => {
    const move = new QueueKeyboardMove(entries, "entry:1");

    for (let step = 0; step < 40; step++) move.step(1);

    expect(move.finish()).toEqual({ source: "entry:1", target: "entry:41" });
  });

  it("reverses from the logical destination rather than the last rendered row", () => {
    const move = new QueueKeyboardMove(entries, "entry:10");

    for (let step = 0; step < 30; step++) move.step(1);
    for (let step = 0; step < 17; step++) move.step(-1);

    expect(move.finish()).toEqual({ source: "entry:10", target: "entry:23" });
  });

  it("clamps at either end without retaining excess movement", () => {
    const move = new QueueKeyboardMove(["first", "middle", "last"], "middle");

    for (let step = 0; step < 10; step++) move.step(1);
    move.step(-1);

    expect(move.finish()).toEqual({ source: "middle", target: "middle" });
    const reverse = new QueueKeyboardMove(["first", "middle", "last"], "middle");
    for (let step = 0; step < 10; step++) reverse.step(-1);
    reverse.step(1);
    expect(reverse.finish()).toEqual({ source: "middle", target: "middle" });
  });

  it("commits only once and cannot move after completion", () => {
    const move = new QueueKeyboardMove(["a", "b", "c"], "a");
    move.step(1);

    const dropped = move.finish();
    move.step(1);

    expect(dropped).toEqual({ source: "a", target: "b" });
    expect(move.finish()).toBeUndefined();
  });

  it("discards a canceled destination even if later keys or a drop arrive", () => {
    const move = new QueueKeyboardMove(["a", "b", "c"], "a");
    move.step(1);

    move.cancel();
    move.step(1);

    expect(move.finish()).toBeUndefined();
  });

  it("uses distinct entry identities even when the same Track appears twice", () => {
    const move = new QueueKeyboardMove(["song:7:first", "song:8", "song:7:second"], "song:7:first");

    move.step(1);
    move.step(1);

    expect(move.finish()).toEqual({ source: "song:7:first", target: "song:7:second" });
  });

  it("rejects a source that is not in the captured sequence", () => {
    expect(() => new QueueKeyboardMove([], "a")).toThrow("The source entry is not shown.");
    expect(() => new QueueKeyboardMove(["b"], "a")).toThrow("The source entry is not shown.");
  });
});
