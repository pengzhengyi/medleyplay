/** @file Input sensors for dragging rows in a scrollable list. */

import { KeyboardSensor, PointerSensor, TouchSensor, useSensor, useSensors } from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";

const POINTER_OPTIONS = { activationConstraint: { distance: 4 } } as const;
const TOUCH_OPTIONS = { activationConstraint: { delay: 300, tolerance: 8 } } as const;
const KEYBOARD_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates } as const;
const INSTANT_KEYBOARD_OPTIONS = {
  coordinateGetter: sortableKeyboardCoordinates,
  scrollBehavior: "auto",
} as const;

class NonTouchPointerSensor extends PointerSensor {
  static override activators: typeof PointerSensor.activators = PointerSensor.activators.map(
    ({ eventName, handler }) => ({
      eventName,
      handler: (event, options) =>
        event.nativeEvent.pointerType !== "touch" && handler(event, options),
    }),
  );
}

/** A finger can scroll from the handle or hold it for 300 ms to start dragging. */
export function useReorderSensors(instantKeyboardScroll = false) {
  return useSensors(
    useSensor(NonTouchPointerSensor, POINTER_OPTIONS),
    useSensor(TouchSensor, TOUCH_OPTIONS),
    useSensor(KeyboardSensor, instantKeyboardScroll ? INSTANT_KEYBOARD_OPTIONS : KEYBOARD_OPTIONS),
  );
}
