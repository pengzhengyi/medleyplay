import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { useRef, useState } from "react";

import { VoiceSearch } from "./VoiceSearch";
import { VoiceInputProvider } from "./VoiceInputProvider";
import { VoiceInputSettings } from "./VoiceInputSettings";

class Recognition {
  static instances: Recognition[] = [];
  static available = vi.fn<() => Promise<string>>().mockResolvedValue("available");
  static install = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
  private local = false;
  get processLocally() {
    return this.local;
  }
  set processLocally(value: boolean) {
    this.local = value;
  }
  lang = "";
  continuous = true;
  interimResults = true;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onresult:
    ((event: { results: { isFinal: boolean; 0: { transcript: string } }[] }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  start = vi.fn(() => {
    this.onstart?.();
  });
  stop = vi.fn();
  abort = vi.fn();

  constructor() {
    Recognition.instances.push(this);
  }

  result(transcript: string, isFinal = true) {
    this.onresult?.({ results: [{ isFinal, 0: { transcript } }] });
  }
}

function field(name: string, original = "") {
  return (
    <VoiceInputProvider key={name}>
      <Field name={name} original={original} />
    </VoiceInputProvider>
  );
}

function Field({ name, original }: { readonly name: string; readonly original: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(original);
  return (
    <>
      <input
        aria-label={name}
        ref={input}
        value={value}
        onChange={(event) => {
          setValue(event.currentTarget.value);
        }}
      />
      <VoiceSearch input={input} label={name} onText={setValue} />
    </>
  );
}

function support(secure = true) {
  localStorage.setItem("medleyplay.voice-input-enabled", "yes");
  vi.stubGlobal("isSecureContext", secure);
  vi.stubGlobal("SpeechRecognition", Recognition);
}

afterEach(() => {
  cleanup();
  localStorage.removeItem("medleyplay.voice-input-enabled");
  vi.unstubAllGlobals();
  Recognition.instances = [];
  Recognition.available.mockReset().mockResolvedValue("available");
  Recognition.install.mockReset().mockResolvedValue(true);
});

it("does not offer app recognition on HTTP LAN but still accepts dictated text as input", async () => {
  support(false);
  render(field("Query"));

  await userEvent.type(screen.getByRole("textbox"), "Harbor");

  expect(screen.getByRole("textbox")).toHaveValue("Harbor");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(Recognition.available).not.toHaveBeenCalled();
});

it("requires a device opt-in even when a local language pack is already available", async () => {
  support();
  localStorage.removeItem("medleyplay.voice-input-enabled");
  render(
    <VoiceInputProvider>
      <VoiceInputSettings />
      <Field name="Query" original="" />
    </VoiceInputProvider>,
  );
  const setting = screen.getByRole("switch", { name: "Try on-device voice input" });
  expect(setting).not.toBeChecked();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(Recognition.available).not.toHaveBeenCalled();

  await userEvent.click(setting);

  expect(await screen.findByRole("button", { name: "Dictate Query" })).toBeVisible();
  expect(Recognition.instances).toEqual([]);
});

it("inserts only final speech at the selection without submitting the form", async () => {
  support();
  const submit = vi.fn((event: { preventDefault: () => void }) => {
    event.preventDefault();
  });
  render(<form onSubmit={submit}>{field("Query", "Harbor demo live")}</form>);
  const query = screen.getByRole<HTMLInputElement>("textbox");
  query.setSelectionRange(7, 11);
  await userEvent.click(await screen.findByRole("button", { name: "Dictate Query" }));
  const [recognition] = Recognition.instances;
  if (!recognition) throw new Error("Expected recognition to start.");
  expect(recognition.processLocally).toBe(true);
  expect(recognition.interimResults).toBe(false);
  act(() => {
    recognition.result("ignored", false);
  });
  expect(query).toHaveValue("Harbor demo live");

  act(() => {
    recognition.result("Lights");
    recognition.onend?.();
  });

  expect(query).toHaveValue("Harbor Lights live");
  expect(query).toHaveFocus();
  expect(submit).not.toHaveBeenCalled();
});

it("installs a language pack on request without opening the microphone", async () => {
  support();
  Recognition.available.mockResolvedValueOnce("downloadable");
  render(field("Query"));

  await userEvent.click(await screen.findByRole("button", { name: "Set up voice input" }));

  expect(await screen.findByRole("button", { name: "Dictate Query" })).toBeVisible();
  expect(Recognition.install).toHaveBeenCalledTimes(1);
  expect(Recognition.instances).toEqual([]);
});

it("cancels a replaced recognition and ignores its late result", async () => {
  support();
  render(
    <>
      {field("Title")}
      {field("Artist")}
    </>,
  );
  await userEvent.click(await screen.findByRole("button", { name: "Dictate Title" }));
  const [first] = Recognition.instances;
  if (!first) throw new Error("Expected the first recognition.");
  const late = first.onresult;
  await userEvent.click(screen.getByRole("button", { name: "Dictate Artist" }));
  const second = Recognition.instances[1];
  if (!second) throw new Error("Expected the second recognition.");
  expect(first.abort).toHaveBeenCalledOnce();

  act(() => {
    late?.({ results: [{ isFinal: true, 0: { transcript: "Old title" } }] });
    second.result("The Band");
    second.onend?.();
  });

  expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("");
  expect(screen.getByRole("textbox", { name: "Artist" })).toHaveValue("The Band");
});

it("consumes Escape while listening and keeps the original query", async () => {
  support();
  const escape = vi.fn();
  render(<div onKeyDown={escape}>{field("Query", "Keep me")}</div>);
  const button = await screen.findByRole("button", { name: "Dictate Query" });
  await userEvent.click(button);

  await userEvent.keyboard("{Escape}");

  await waitFor(() => {
    expect(button).toHaveAccessibleName("Dictate Query");
  });
  expect(Recognition.instances[0]?.abort).toHaveBeenCalledOnce();
  expect(screen.getByRole("textbox")).toHaveValue("Keep me");
  expect(escape).not.toHaveBeenCalled();
});

it("aborts on typing and does not apply a result from the old query", async () => {
  support();
  render(field("Query", "Harbor"));
  const input = screen.getByRole("textbox");
  await userEvent.click(await screen.findByRole("button", { name: "Dictate Query" }));
  const [recognition] = Recognition.instances;
  if (!recognition) throw new Error("Expected recognition to start.");
  const oldResult = recognition.onresult;
  await userEvent.type(input, " Lights");

  act(() => {
    oldResult?.({ results: [{ isFinal: true, 0: { transcript: "Old result" } }] });
  });

  expect(recognition.abort).toHaveBeenCalledOnce();
  expect(input).toHaveValue("Harbor Lights");
});

it.each([
  ["not-allowed", "Microphone access was denied. You can still type."],
  ["no-speech", "No speech was heard. Try again or type."],
])("keeps the query editable after recognition reports %s", async (error, message) => {
  support();
  render(field("Query", "Harbor"));
  await userEvent.click(await screen.findByRole("button", { name: "Dictate Query" }));

  act(() => {
    Recognition.instances[0]?.onerror?.({ error });
  });

  expect(screen.getByRole("status")).toHaveTextContent(message);
  expect(screen.getByRole("textbox")).toHaveValue("Harbor");
  expect(screen.getByRole("button", { name: "Dictate Query" })).toBeEnabled();
});
