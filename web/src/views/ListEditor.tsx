/**
 * @file A song list typed as text, one song a line, checked by the server as it is typed.
 *
 * CodeMirror labels the fields the server identifies and underlines its errors.
 * A problem below the editor moves to the text it describes.
 */

import { autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { type Diagnostic, lintGutter, setDiagnostics } from "@codemirror/lint";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, drawSelection, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { ListCheck, Song, SongListField } from "../api";
import { quoteSongField } from "../library/songList";
import { type Words, useWords } from "../locale";
import {
  editorRange,
  fieldDecorations,
  fieldName,
  showSongFields,
  songFieldMarks,
} from "./listEditorFields";

/** How long typing pauses before the list is checked. */
const CHECK_AFTER_MS = 350;
/** What an empty list shows, a line each, to say how a list is written. */
const EXAMPLE = ["0:00 Intro", "3:12 Night Drive - Blue Room"];
const PROBLEMS = new Set([
  "This line is too long for a song.",
  "This line has no time, such as 3:12.",
  "This line has no title.",
  "This line has an invalid time. Use a time such as 3:12.",
  "This line has more than one time.",
  "This line has more than one title.",
  "This line has more than one artist.",
  "Label one text field: put title: or artist: before its value.",
  "There are too many text fields. Use one title and at most one artist.",
  "Finish the quoted field before the separator.",
  "Use pipes or tabs, not both, on this line.",
  "Remove this empty field.",
  "This starts before the song above.",
  "This starts less than a second after the song above.",
]);
const EDITOR_PHRASES = [
  "Completions",
  "Diagnostics",
  "No diagnostics",
  "Control character",
  "Selection deleted",
  "close",
  "to",
];

function problemOf(message: string, t: Words): string {
  if (PROBLEMS.has(message)) return t(message);
  const end = /^This starts after the file ends, at ([\d:]+)\.$/u.exec(message)?.[1];
  if (end !== undefined) return t("This starts after the file ends, at {{end}}.", { end });
  const min = /^A song list has at least (\d+) songs\.$/u.exec(message)?.[1];
  if (min !== undefined) return t("A song list has at least {{min}} songs.", { min });
  const max = /^A song list has at most (\d+) songs\.$/u.exec(message)?.[1];
  return max === undefined ? message : t("A song list has at most {{max}} songs.", { max });
}

function editorWords(t: Words) {
  return [
    placeholder(EXAMPLE.map((line) => t(line)).join("\n")),
    EditorView.contentAttributes.of({ "aria-label": t("Song list") }),
    EditorState.phrases.of(
      Object.fromEntries(
        EDITOR_PHRASES.map((phrase) => [
          phrase,
          t(`CodeMirror: ${phrase}`, { defaultValue: phrase }),
        ]),
      ),
    ),
  ];
}

interface InspectedField {
  readonly role: SongListField["role"];
  readonly text: string;
}

export default function ListEditor({
  initial,
  check,
  artists,
  onListed,
}: {
  /** The list to start from, such as the rows the editor holds. */
  readonly initial: string;
  readonly check: (text: string) => Promise<ListCheck>;
  /** The artists to offer after a dash or an artist label. */
  readonly artists: readonly string[];
  /** Told the songs each time the list checks clean, and `undefined` while it doesn't. */
  readonly onListed: (songs: readonly Song[] | undefined) => void;
}) {
  const t = useWords();
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [language] = useState(() => new Compartment());
  const [checked, setChecked] = useState<ListCheck | undefined>(undefined);
  const [failure, setFailure] = useState("");
  const [inspected, setInspected] = useState<readonly InspectedField[]>();
  const checkLatest = useRef(check);
  useEffect(() => {
    checkLatest.current = check;
  });

  useEffect(() => {
    const element = parent.current;
    if (element === null) {
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let version = 0;
    const ask = (editor: EditorView) => {
      const text = editor.state.doc.toString();
      const sent = version;
      const current = () => view.current === editor && sent === version;
      checkLatest.current(text).then(
        (answer) => {
          if (!current()) return;
          setFailure("");
          setChecked(answer);
        },
        (error: unknown) => {
          if (current()) {
            setFailure(error instanceof Error ? error.message : String(error));
          }
        },
      );
    };
    const editor = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: initial,
        extensions: [
          // An empty list's example is numbered line by line, so it reads as the lines it shows.
          lineNumbers({
            formatNumber: (line, state) =>
              state.doc.length === 0
                ? EXAMPLE.map((_, index) => String(index + 1)).join("\n")
                : String(line),
          }),
          history(),
          // CodeMirror draws the caret, so beside the two-line example it stays one line tall.
          drawSelection(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...completionKeymap]),
          songFieldMarks,
          lintGutter(),
          autocompletion({
            override: [
              (context) => {
                const typed = context.matchBefore(
                  /(?:^|[|\t])\s*artist:\s*[^|\t\n]*|\s[-–—]\s[^\n]*/iu,
                );
                if (typed === null) {
                  return null;
                }
                const prefix = /^(?:[|\t]?\s*artist:\s*|\s[-–—]\s)/iu.exec(typed.text)?.[0];
                const labeled = prefix !== undefined && /artist:/iu.test(prefix);
                return {
                  from: typed.from + (prefix?.length ?? 0),
                  options: artists.map((artist) => ({
                    label: artist,
                    type: "text",
                    apply: labeled ? quoteSongField(artist) : artist,
                  })),
                };
              },
            ],
          }),
          language.of(editorWords(t)),
          EditorView.lineWrapping,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              version += 1;
              setChecked(undefined);
              setFailure("");
              setInspected(undefined);
              clearTimeout(timer);
              timer = setTimeout(() => {
                ask(update.view);
              }, CHECK_AFTER_MS);
            }
          }),
        ],
      }),
    });
    view.current = editor;
    ask(editor);
    editor.focus();
    return () => {
      clearTimeout(timer);
      view.current = null;
      editor.destroy();
    };
    // The editor is made once; what it starts from is read only then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: language.reconfigure(editorWords(t)) });
  }, [language, t]);
  useEffect(() => {
    const editor = view.current;
    if (editor !== null)
      editor.dispatch(
        setDiagnostics(
          editor.state,
          checked === undefined ? [] : diagnosticsOf(editor.state, checked, t),
        ),
        { effects: showSongFields.of(fieldDecorations(editor.state, checked?.fields ?? [], t)) },
      );
  }, [checked, t]);

  const toProblem = (problem: ListCheck["problems"][number]) => {
    const editor = view.current;
    if (editor === null || problem.line === null) return;
    const range = editorRange(editor.state, problem.line, problem.range);
    if (range === undefined) return;
    editor.dispatch({ selection: { anchor: range.from }, scrollIntoView: true });
    editor.focus();
  };
  const inspectLine = () => {
    const editor = view.current;
    if (editor === null) return;
    const { state } = editor;
    const line = state.doc.lineAt(state.selection.main.head).number;
    setInspected(
      (checked?.fields ?? []).flatMap((field) => {
        if (field.line !== line) return [];
        const range = editorRange(state, line, field.range);
        return range === undefined
          ? []
          : [{ role: field.role, text: state.sliceDoc(range.from, range.to) }];
      }),
    );
  };
  // The songs to use once the list checks clean.
  const usable = checked?.problems.length === 0 ? checked.songs : undefined;
  const listed = useEffectEvent(onListed);
  useEffect(() => {
    listed(usable);
  }, [usable]);
  return (
    <div className="list-editor">
      <p className="hint">
        {t(
          "Write one song per line with a start time and title. The artist is optional. For example: 3:12 Night Drive - Blue Room.",
        )}{" "}
        {t(
          "For a different field order, separate fields with pipes or tabs and label unclear fields. For example: artist: Blue Room | 3:12 | Night Drive.",
        )}
      </p>
      <div ref={parent} className="list-editor-text" />
      <div className="list-editor-status" role="status">
        {checked === undefined && failure === "" && <span className="muted">{t("Checking…")}</span>}
        {failure !== "" && (
          <span className="error">
            {t("Could not check the song list: {{detail}}", { detail: failure })}
          </span>
        )}
        {usable !== undefined && <span>{t("song_count", { count: usable.length })}</span>}
      </div>
      {checked?.fields !== undefined && checked.fields.length > 0 && (
        <div className="list-field-summary">
          <button type="button" className="link-button" onClick={inspectLine}>
            {t("Inspect line fields")}
          </button>
          <span role="status">
            {inspected !== undefined &&
              (inspected.length === 0
                ? t("No fields identified on this line.")
                : inspected
                    .map(({ role, text }) =>
                      t("{{field}}: {{value}}", { field: fieldName(role, t), value: text }),
                    )
                    .join("; "))}
          </span>
        </div>
      )}
      {checked !== undefined && checked.problems.length > 0 && (
        <ul className="list-problems" aria-label={t("Problems")}>
          {checked.problems.map((problem, index) => (
            <li key={index} className="list-problem">
              {problem.line === null ? (
                problemOf(problem.message, t)
              ) : (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    toProblem(problem);
                  }}
                >
                  {t("Line {{number}}: {{problem}}", {
                    number: problem.line,
                    problem: problemOf(problem.message, t),
                  })}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function diagnosticsOf(state: EditorState, answer: ListCheck, t: Words): Diagnostic[] {
  return answer.problems.flatMap((problem) => {
    if (problem.line === null) return [];
    const range = editorRange(state, problem.line, problem.range);
    return range === undefined
      ? []
      : [{ ...range, severity: "error", message: problemOf(problem.message, t) }];
  });
}
