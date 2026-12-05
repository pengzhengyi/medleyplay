/** @file CodeMirror marks for the fields the server found in a song list. */

import { type EditorState, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";

import type { SongListField, SongListRange } from "../api";
import type { Words } from "../locale";

export const showSongFields = StateEffect.define<DecorationSet>();

export const songFieldMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    if (transaction.docChanged) return Decoration.none;
    return transaction.effects.find((effect) => effect.is(showSongFields))?.value ?? marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

class FieldHint extends WidgetType {
  constructor(private readonly label: string) {
    super();
  }

  override eq(other: FieldHint): boolean {
    return this.label === other.label;
  }

  toDOM(view: EditorView): HTMLElement {
    const hint = view.dom.ownerDocument.createElement("span");
    hint.className = "list-field-hint";
    hint.textContent = this.label;
    hint.setAttribute("aria-hidden", "true");
    return hint;
  }
}

/** Match a server range to the currently displayed document. */
export function editorRange(
  state: EditorState,
  lineNumber: number,
  range?: SongListRange | null,
): { from: number; to: number } | undefined {
  if (lineNumber < 1 || lineNumber > state.doc.lines) return undefined;
  const line = state.doc.line(lineNumber);
  if (range == null) return { from: line.from, to: line.to };
  if (range.start < 0 || range.end < range.start || range.end > line.length) return undefined;
  return { from: line.from + range.start, to: line.from + range.end };
}

export function fieldName(role: SongListField["role"], t: Words): string {
  if (role === "time") return t("Song field: Time", { defaultValue: "Time" });
  return role === "title" ? t("Title") : t("Artist");
}

export function fieldDecorations(
  state: EditorState,
  fields: readonly SongListField[],
  t: Words,
): DecorationSet {
  const marks: Range<Decoration>[] = [];
  for (const field of fields) {
    const range = editorRange(state, field.line, field.range);
    if (range === undefined || range.from === range.to) continue;
    if (field.role !== "title") {
      marks.push(Decoration.mark({ class: `list-${field.role}` }).range(range.from, range.to));
    }
    if (!field.explicit) {
      marks.push(
        Decoration.widget({ widget: new FieldHint(fieldName(field.role, t)), side: 1 }).range(
          range.to,
        ),
      );
    }
  }
  return Decoration.set(marks, true);
}
