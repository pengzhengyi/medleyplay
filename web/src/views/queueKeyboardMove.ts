/** @file A keyboard move counts logical entries independently of rendering and scrolling. */

export interface QueueKeyboardDestination {
  readonly source: string;
  readonly target: string;
}

/** A captured sequence of shown entries, changed only by direction keys until completed. */
export class QueueKeyboardMove {
  readonly source: string;
  private readonly entries: readonly string[];
  private position: number;
  private closed = false;

  constructor(entries: readonly string[], source: string) {
    const position = entries.indexOf(source);
    if (position < 0) throw new Error("The source entry is not shown.");
    this.entries = [...entries];
    this.source = source;
    this.position = position;
  }

  get destination(): QueueKeyboardDestination {
    return { source: this.source, target: this.entries[this.position] ?? this.source };
  }

  step(direction: -1 | 1): void {
    if (this.closed) return;
    this.position = Math.max(0, Math.min(this.entries.length - 1, this.position + direction));
  }

  finish(): QueueKeyboardDestination | undefined {
    if (this.closed) return undefined;
    this.closed = true;
    return this.destination;
  }

  cancel(): void {
    this.closed = true;
  }
}
