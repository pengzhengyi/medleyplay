/** @file Devices waiting for permission to use the Library. */

import type { WaitingDevice } from "../api";

/** Safari on an iPhone, waiting with code 4821. */
export function waitingDeviceOf(change: Partial<WaitingDevice> = {}): WaitingDevice {
  return {
    id: "0123456789abcdef",
    label: "Safari on iPhone",
    address: "192.168.1.23",
    code: "4821",
    since: "2026-11-07T18:00:00Z",
    ...change,
  };
}
