/** @file Checks that list updates preserve the drag sensor configuration. */

import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";

import { useReorderSensors } from "./useReorderSensors";

it("keeps configured sensors stable when a list rerenders", () => {
  const { result, rerender } = renderHook(() => useReorderSensors());
  const sensors = result.current;

  rerender();

  expect(result.current).toBe(sensors);
});
