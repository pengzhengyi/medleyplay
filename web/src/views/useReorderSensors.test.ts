/** @file Checks that list updates preserve the drag sensor configuration. */

import { renderHook } from "@testing-library/react";
import { KeyboardSensor } from "@dnd-kit/core";
import { expect, it } from "vitest";

import { useReorderSensors } from "./useReorderSensors";

it("keeps configured sensors stable when a list rerenders", () => {
  const { result, rerender } = renderHook(() => useReorderSensors());
  const sensors = result.current;

  rerender();

  expect(result.current).toBe(sensors);
});

it("lets a logical keyboard adapter own keys while keeping pointer descriptors stable", () => {
  const { result, rerender } = renderHook(({ keyboard }) => useReorderSensors(keyboard), {
    initialProps: { keyboard: true },
  });
  const original = result.current;

  rerender({ keyboard: false });
  const pointerOnly = result.current;

  expect(pointerOnly).toEqual(original.filter(({ sensor }) => sensor !== KeyboardSensor));
  expect(pointerOnly[0]).toBe(original[0]);
  expect(pointerOnly[1]).toBe(original[1]);
  rerender({ keyboard: false });
  expect(result.current).toBe(pointerOnly);
  rerender({ keyboard: true });
  expect(result.current).toEqual(original);
});
