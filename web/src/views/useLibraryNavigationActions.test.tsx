import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { memo, startTransition, Suspense, use, useState } from "react";
import { expect, it, vi } from "vitest";

import type { Mode } from "../api";
import { modeOf } from "../testing/server";
import { navigationActionsOf } from "../testing/views";
import {
  type LibraryNavigationActions,
  useLibraryNavigationActions,
} from "./useLibraryNavigationActions";

const Controls = memo(function Controls({
  actions,
  mode,
  rendered,
}: {
  readonly actions: LibraryNavigationActions;
  readonly mode: Mode;
  readonly rendered: () => void;
}) {
  rendered();
  return (
    <>
      <button
        onClick={() => {
          actions.onLookUp("a video link");
        }}
      >
        Look up
      </button>
      <button
        onClick={() => {
          actions.onModeChecked(mode);
        }}
      >
        Mode checked
      </button>
      <button onClick={actions.onOpenDevices}>Devices</button>
      <button onClick={actions.onOpenShortcuts}>Shortcuts</button>
      <button onClick={actions.onSignOut}>Sign out</button>
      <button onClick={actions.onToggleRail}>Toggle rail</button>
      <button onClick={actions.onMinimizeRail}>Minimize rail</button>
    </>
  );
});

function Navigation({
  actions,
  mode,
  rendered,
  wait,
}: {
  readonly actions: LibraryNavigationActions;
  readonly mode: Mode;
  readonly rendered: () => void;
  readonly wait?: Promise<never>;
}) {
  const stable = useLibraryNavigationActions(actions);
  if (wait !== undefined) use(wait);
  return <Controls actions={stable} mode={mode} rendered={rendered} />;
}

it("keeps navigation rendered while every command switches to its latest callback", async () => {
  const original = navigationActionsOf();
  const latest = navigationActionsOf();
  const mode = modeOf();
  const rendered = vi.fn();
  const view = render(<Navigation actions={original} mode={mode} rendered={rendered} />);
  rendered.mockClear();

  view.rerender(<Navigation actions={latest} mode={mode} rendered={rendered} />);
  for (const button of screen.getAllByRole("button")) await userEvent.click(button);

  expect(rendered).not.toHaveBeenCalled();
  expect(latest.onLookUp).toHaveBeenCalledExactlyOnceWith("a video link");
  expect(latest.onModeChecked).toHaveBeenCalledExactlyOnceWith(mode);
  for (const name of [
    "onOpenDevices",
    "onOpenShortcuts",
    "onSignOut",
    "onToggleRail",
    "onMinimizeRail",
  ] as const) {
    expect(latest[name]).toHaveBeenCalledExactlyOnceWith();
  }
  for (const command of Object.values(original)) expect(command).not.toHaveBeenCalled();
});

it("keeps visible commands on the committed callbacks while a new render waits", async () => {
  const original = navigationActionsOf();
  const pending = navigationActionsOf();
  const mode = modeOf();
  const rendered = vi.fn();
  const wait = new Promise<never>(() => undefined);
  function UpdatingNavigation() {
    const [updating, setUpdating] = useState(false);
    return (
      <>
        <button
          onClick={() => {
            startTransition(() => {
              setUpdating(true);
            });
          }}
        >
          Update
        </button>
        <Suspense fallback={<p>Waiting</p>}>
          <Navigation
            actions={updating ? pending : original}
            mode={mode}
            rendered={rendered}
            {...(updating ? { wait } : {})}
          />
        </Suspense>
      </>
    );
  }
  render(<UpdatingNavigation />);

  await userEvent.click(screen.getByRole("button", { name: "Update" }));
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }));

  expect(screen.queryByText("Waiting")).not.toBeInTheDocument();
  expect(original.onSignOut).toHaveBeenCalledExactlyOnceWith();
  expect(pending.onSignOut).not.toHaveBeenCalled();
});
