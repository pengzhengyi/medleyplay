/** @file Shared artwork sizing and reuse of playback-prefetched images. */

import {
  type ComponentProps,
  type ReactNode,
  createContext,
  memo,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

import { Cover } from "./Cover";

type ArtworkSize = "compact" | "medium";
type SizeChanged = (size: ArtworkSize) => void;
type AdaptiveCoverProps = Pick<
  ComponentProps<typeof Cover>,
  "cover" | "className" | "children" | "alt"
>;

class ArtworkMeasurement {
  private readonly frames = new Map<HTMLSpanElement, SizeChanged>();
  private sample: HTMLElement | undefined;
  private size: ArtworkSize | undefined;
  private observer: ResizeObserver | undefined;
  private density: MediaQueryList | undefined;
  private viewport: VisualViewport | undefined;

  constructor(private readonly boxSelector?: string) {}

  private box(element: HTMLSpanElement): HTMLElement {
    return this.boxSelector === undefined
      ? element
      : (element.closest<HTMLElement>(this.boxSelector) ?? element);
  }

  attach(element: HTMLSpanElement, changed: SizeChanged) {
    this.frames.set(element, changed);
    const box = this.box(element);
    if (this.frames.size === 1) {
      this.sample = box;
      this.start();
    } else if (this.sample === undefined) {
      this.sample = box;
      this.observer?.observe(box);
      this.measure();
      if (this.size !== undefined) changed(this.size);
    } else if (this.size !== undefined) {
      changed(this.size);
    }
    return () => {
      this.frames.delete(element);
      if (this.frames.size === 0) {
        this.stop();
      } else if (this.sample === box) {
        const frame = [...this.frames.keys()].find((candidate) => candidate.isConnected);
        const next = frame === undefined ? undefined : this.box(frame);
        if (next !== this.sample) {
          this.observer?.unobserve(box);
          this.sample = next;
          if (next !== undefined) this.observer?.observe(next);
        }
        this.measure();
      }
    };
  }

  private start() {
    if (
      typeof ResizeObserver !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.visualViewport != null
    ) {
      this.viewport = window.visualViewport;
      this.observer = new ResizeObserver(this.measure);
      if (this.sample !== undefined) this.observer.observe(this.sample);
      window.addEventListener("resize", this.measure);
      this.viewport.addEventListener("resize", this.measure);
      this.watchDensity();
    }
    this.measure();
  }

  private watchDensity = () => {
    this.density?.removeEventListener("change", this.watchDensity);
    this.density = window.matchMedia(`(resolution: ${String(window.devicePixelRatio)}dppx)`);
    this.density.addEventListener("change", this.watchDensity);
    this.measure();
  };

  private measure = () => {
    if (this.sample === undefined) return;
    const box = this.sample.getBoundingClientRect();
    const ratio = window.devicePixelRatio;
    const scale = this.viewport?.scale;
    const pixels = Math.ceil(Math.max(box.width, box.height) * ratio * (scale ?? 0));
    const compact =
      this.observer !== undefined &&
      box.width > 0 &&
      box.height > 0 &&
      ratio > 0 &&
      scale !== undefined &&
      scale > 0 &&
      Number.isFinite(pixels) &&
      pixels > 0 &&
      pixels <= 256;
    const next = compact ? "compact" : "medium";
    if (next === this.size) return;
    this.size = next;
    for (const changed of this.frames.values()) changed(next);
  };

  private stop() {
    this.observer?.disconnect();
    this.density?.removeEventListener("change", this.watchDensity);
    this.viewport?.removeEventListener("resize", this.measure);
    window.removeEventListener("resize", this.measure);
    this.observer = undefined;
    this.density = undefined;
    this.viewport = undefined;
    this.sample = undefined;
    this.size = undefined;
  }
}

const ArtworkContext = createContext<ArtworkMeasurement | null>(null);
const MediumContext = createContext<ReadonlySet<string>>(new Set());

/** Shares cover measurement, or measures their containing box when `boxSelector` is given. */
export function ArtworkGroup({
  children,
  boxSelector,
}: {
  readonly children: ReactNode;
  readonly boxSelector?: string;
}) {
  const measurement = useMemo(() => new ArtworkMeasurement(boxSelector), [boxSelector]);
  return <ArtworkContext value={measurement}>{children}</ArtworkContext>;
}

/** Artwork that playback has already requested at medium size. */
export function PrefetchedArtwork({
  covers,
  children,
}: {
  readonly covers: ReadonlySet<string>;
  readonly children: ReactNode;
}) {
  return <MediumContext value={covers}>{children}</MediumContext>;
}

/** Chooses a sufficient thumbnail while retaining the cover's existing stand-in. */
export function AdaptiveCover(props: AdaptiveCoverProps) {
  const prefetched = useContext(MediumContext);
  if (props.cover === null || props.cover === "") return <Cover {...props} size="medium" />;
  return <MeasuredCover key={props.cover} {...props} preferMedium={prefetched.has(props.cover)} />;
}

const MeasuredCover = memo(function MeasuredCover({
  preferMedium,
  ...props
}: AdaptiveCoverProps & { readonly preferMedium: boolean }) {
  const measurement = useContext(ArtworkContext);
  const [size, setSize] = useState<ArtworkSize>();
  const [medium, setMedium] = useState(preferMedium || measurement === null);
  if (!medium && (size === "medium" || (size === undefined && preferMedium))) setMedium(true);
  const selected = medium ? "medium" : size;
  const attach = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element !== null && measurement !== null) return measurement.attach(element, setSize);
      return undefined;
    },
    [measurement],
  );
  return (
    <Cover
      {...props}
      ref={attach}
      size={selected ?? "medium"}
      defer={selected === undefined}
      onError={() => {
        if (selected === "compact") setMedium(true);
      }}
    />
  );
});
