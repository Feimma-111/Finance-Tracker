import {
  useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject,
} from "react";
import { money } from "./format";

/* Movement that CSS can't do alone: numbers that roll to their new value, a
   pill that slides between tabs, list rows that glide to their new place, and
   an accordion. It uses the Web Animations API (built into the browser) and
   only ever moves transform, opacity and clip-path, so nothing is laid out
   again while it runs. The lengths and the curve match --fast, --base, --slow
   and --ease in styles.css. */

export const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
export const FAST = 180;
export const BASE = 240;
export const SLOW = 350;
/** The same curve as a function, for things drawn frame by frame (it's "ease-out quint"). */
export const ease = (t: number) => 1 - (1 - t) ** 5;

const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
/** Reduce Motion is on, or the tab is in the background (where frames don't run): jump to the end. */
export const still = () => reduce.matches || document.hidden;

/* ------------------------------------------------------------------ numbers */

/**
 * An amount that rolls to its new value when it changes. Every digit is the
 * same width, so nothing beside it moves. It shows the value as is when it
 * first appears, and jumps instead of rolling while ``instant`` (following a
 * finger along a chart, say). The text is written straight to the page, so a
 * roll doesn't re-render anything.
 */
export function AnimatedNumber({ value, format = money, instant = false, className = "" }: {
  value: number;
  format?: (value: number) => string;
  instant?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(value); // what's on screen, maybe partway through a roll
  const text = useRef(format);
  text.current = format;

  useLayoutEffect(() => {
    const el = ref.current;
    const from = shown.current;
    if (!el || from === value) return;
    const show = (v: number) => {
      shown.current = v;
      el.textContent = text.current(v);
    };
    if (instant || still()) return show(value);
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / SLOW));
      const v = from + (value - from) * ease(t);
      show(t === 1 ? value : Number.isInteger(value) ? Math.round(v) : v);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    step(start);
    return () => cancelAnimationFrame(frame);
  }, [value, instant]);

  return <span ref={ref} className={`num ${className}`}>{format(value)}</span>;
}

/**
 * A list of numbers (a chart's points and its axis) gliding to new ones. Give
 * it the same array while nothing changed. A list of another length can't be
 * matched up, so it's shown at once.
 */
export function useGlide(target: number[]): number[] {
  const [shown, setShown] = useState(target);
  const current = useRef(target);
  useLayoutEffect(() => {
    const from = current.current;
    if (from === target) return;
    const show = (next: number[]) => {
      current.current = next;
      setShown(next);
    };
    if (from.length !== target.length || still()) return show(target);
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / SLOW));
      const k = ease(t);
      show(t === 1 ? target : target.map((v, i) => from[i] + (v - from[i]) * k));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown.length === target.length ? shown : target;
}

/* ------------------------------------------------------------------ sliding pill
   ``layer`` is a copy of a row of tabs in its "chosen" look, laid exactly over
   the real ones and clipped to one of them. Moving the clip is the slide. */

export function useSlidingClip<Box extends HTMLElement>(index: number, radius: number) {
  const box = useRef<Box>(null);
  const layer = useRef<HTMLSpanElement>(null);

  const place = useCallback((slide: boolean) => {
    const item = box.current?.children[index] as HTMLElement | undefined;
    const el = layer.current;
    if (!box.current || !item || !el) return;
    const { offsetWidth: w, offsetHeight: h } = box.current;
    if (!w) return; // not on screen yet (a closed sheet): placed when it's shown
    const right = w - item.offsetLeft - item.offsetWidth;
    const bottom = h - item.offsetTop - item.offsetHeight;
    if (!slide) el.style.transition = "none";
    el.style.clipPath = `inset(${item.offsetTop}px ${right}px ${bottom}px ${item.offsetLeft}px round ${radius}px)`;
    if (!slide) {
      void el.offsetWidth; // apply it before transitions are back on
      el.style.transition = "";
    }
  }, [index, radius]);

  const latest = useRef(place);
  const placed = useRef(false);
  useLayoutEffect(() => {
    latest.current = place;
    place(placed.current);
    placed.current = true;
  }, [place]);
  // One observer for good: a new one reports right away, which would cut a slide short.
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(() => latest.current(false));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  return { box, layer };
}

/** Pick one of a few: a segmented control whose raised segment slides to your choice. */
export function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const { box, layer } = useSlidingClip<HTMLDivElement>(options.findIndex((o) => o.value === value), 7);
  return (
    <div className="segmented" role="group" aria-label={label} ref={box}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
      <span className="segmented-lift" aria-hidden="true">
        <span className="segmented-on" ref={layer}>
          {options.map((o) => <span key={o.value}>{o.label}</span>)}
        </span>
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ lists
   Mark each row with data-flip="its key", give the list the class "flip-list",
   and put an empty <div className="flip-ghosts"> in it (plus any class its
   rows need for their styles). After a change, rows that stayed slide from
   their old place to the new one, new ones fade in, and ones that left are
   copied there to fade out where they were. */

interface Place { top: number; left: number; width: number; height: number; node: HTMLElement }

/** Where each row sits in the list, leaving out any slide it's in the middle of. */
function placesIn(list: HTMLElement): Map<string, Place> {
  const places = new Map<string, Place>();
  for (const node of list.querySelectorAll<HTMLElement>("[data-flip]")) {
    let top = 0;
    let left = 0;
    for (let n: Element | null = node; n instanceof HTMLElement && n !== list; n = n.offsetParent) {
      top += n.offsetTop;
      left += n.offsetLeft;
    }
    const { width, height } = node.getBoundingClientRect(); // exact, so a copy's text doesn't get cut short
    places.set(node.dataset.flip!, { top, left, width, height, node });
  }
  return places;
}

/** ``view`` says what the list is showing (its filters). When rows appear without it changing, they're
    really new, so they get a highlight that fades. */
export function useFlipList(list: RefObject<HTMLElement | null>, view = "") {
  const before = useRef<{ places: Map<string, Place>; view: string } | null>(null);
  const running = useRef(new Map<HTMLElement, Animation>());
  const clip = useRef(0); // which change the list is clipped for
  const watched = useRef<{ el: HTMLElement; observer: ResizeObserver } | null>(null);
  useEffect(() => () => {
    watched.current?.observer.disconnect();
    watched.current = null;
  }, []);

  // After every render of the list, so ``before`` is never out of date.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    // Interrupted partway: carry on from where each row is now.
    const drift = new Map<HTMLElement, number>();
    for (const [node, animation] of running.current) {
      if (animation.playState === "running") drift.set(node, new DOMMatrix(getComputedStyle(node).transform).m42);
    }

    const origin = el.getBoundingClientRect();
    const old = before.current;
    const places = placesIn(el);
    before.current = { places, view };
    // Opening something inside a row, or resizing the window, moves rows without a render.
    if (watched.current?.el !== el) {
      watched.current?.observer.disconnect();
      const observer = new ResizeObserver(() => {
        if (before.current) before.current.places = placesIn(el);
      });
      observer.observe(el);
      watched.current = { el, observer };
    }
    if (!old || still()) return;

    const onScreen = (p: Place) => p.top + origin.top < window.innerHeight + 100 && p.top + p.height + origin.top > -100;
    const added = [...places].filter(([key]) => !old.places.has(key));
    const isNew = old.view === view && added.length <= 3 && old.places.size > 0;
    const started: Animation[] = [];
    const track = (node: HTMLElement, frames: Keyframe[], duration: number) => {
      const animation = node.animate(frames, { duration, easing: EASE });
      started.push(animation);
      running.current.set(node, animation);
      animation.onfinish = () => running.current.delete(node);
    };

    for (const [key, place] of places) {
      const was = old.places.get(key);
      const { node } = place;
      if (!was) {
        if (!onScreen(place)) continue;
        track(node, [{ opacity: 0, transform: `translateY(${isNew ? -10 : 4}px)` }, { opacity: 1, transform: "none" }],
          isNew ? SLOW : FAST);
        if (isNew) {
          node.dataset.fresh = "";
          window.setTimeout(() => delete node.dataset.fresh, 1600);
        }
        continue;
      }
      if (drift.has(node) && Math.abs(was.top - place.top) <= 1) continue; // already on its way there
      const dy = was.top + (drift.get(node) ?? 0) - place.top;
      if (Math.abs(dy) <= 1 || (!onScreen(place) && !onScreen(was))) continue;
      running.current.get(node)?.cancel();
      // From far away, it fades in close by instead of flying across the screen.
      const far = Math.abs(dy) > window.innerHeight * 0.6;
      track(node, far
        ? [{ opacity: 0, transform: `translateY(${Math.sign(dy) * 12}px)` }, { opacity: 1, transform: "none" }]
        : [{ transform: `translateY(${dy}px)` }, { transform: "none" }], BASE + 40);
    }

    const ghosts = el.querySelector(".flip-ghosts");
    const gone = [...old.places].filter(([key, p]) => !places.has(key) && onScreen(p));
    for (const [, was] of ghosts ? gone.slice(0, 30) : []) {
      const ghost = was.node.cloneNode(true) as HTMLElement;
      ghost.inert = true;
      delete ghost.dataset.flip; // it isn't a row any more
      Object.assign(ghost.style, {
        position: "absolute", margin: "0", top: `${was.top}px`, left: `${was.left}px`, width: `${was.width}px`,
        height: `${was.height}px`, transformOrigin: "50% 0",
      });
      ghosts!.append(ghost);
      const leaving = ghost.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scaleY(0.7)" }],
        { duration: FAST, easing: EASE, fill: "forwards" });
      leaving.onfinish = () => ghost.remove();
      started.push(leaving);
    }

    // The list is already its new height, so rows on their way up would show below its edge for a moment.
    if (started.length) {
      const change = ++clip.current;
      el.style.overflow = "clip";
      Promise.allSettled(started.map((animation) => animation.finished)).then(() => {
        if (clip.current === change) el.style.overflow = "";
      });
    }
  });
}

/* ------------------------------------------------------------------ accordion */

/** Everything drawn below ``el`` on its page. */
function below(el: HTMLElement): HTMLElement[] {
  const edge = el.getBoundingClientRect().bottom - 1;
  const found: HTMLElement[] = [];
  for (let node: HTMLElement | null = el; node && !node.classList.contains("page"); node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (next instanceof HTMLElement && next.getBoundingClientRect().top >= edge) found.push(next);
    }
  }
  return found;
}

/**
 * Shows its children while ``open``. Opening uncovers them from the top while
 * everything below slides down, and closing is the reverse. The page itself
 * changes height once, not on every frame.
 */
export function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const kept = useRef<ReactNode>(children); // still shown while it closes
  if (open) kept.current = children;
  const ref = useRef<HTMLDivElement>(null);
  const running = useRef<Animation[]>([]);
  const first = useRef(true);
  if (open && !mounted) setMounted(true);

  useLayoutEffect(() => {
    const el = ref.current;
    const starting = first.current;
    first.current = false;
    // Whatever was still running ends here: this either starts over or removes the panel.
    running.current.forEach((a) => a.cancel());
    running.current = [];
    if (!el || starting) return;
    if (still()) {
      if (!open) setMounted(false);
      return;
    }
    const h = el.offsetHeight;
    const card = el.closest<HTMLElement>(".card");
    const run = (node: HTMLElement, closed: Keyframe, opened: Keyframe) =>
      running.current.push(node.animate(open ? [closed, opened] : [opened, closed],
        { duration: open ? BASE + 40 : BASE, easing: EASE, fill: open ? "none" : "forwards" }));
    run(el, { opacity: 0, clipPath: `inset(0 0 ${h}px 0)` }, { opacity: 1, clipPath: "inset(0)" });
    for (const node of below(el)) run(node, { transform: `translateY(${-h}px)` }, { transform: "translateY(0)" });
    if (card) run(card, { clipPath: `inset(0 0 ${h}px 0 round 16px)` }, { clipPath: "inset(0 round 16px)" });
    if (!open) running.current[0].onfinish = () => setMounted(false);
  }, [open, mounted]);

  return mounted ? <div ref={ref}>{open ? children : kept.current}</div> : null;
}

/* ------------------------------------------------------------------ bars and placeholders */

/** A bar's filled part (put it in a clipped track). ``share`` is 0 to 1; it slides when that changes. */
export function BarFill({ share, className = "", children }: { share: number; className?: string; children?: ReactNode }) {
  const [ready, setReady] = useState(still); // starts empty, then fills
  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const value = Math.max(0, Math.min(1, share));
  return (
    <span className={`bar-fill ${className} ${ready && value > 0 ? "some" : ""}`} style={{ "--share": value } as CSSProperties}>
      {children}
    </span>
  );
}

/** A gray shape where something is still loading. */
export function Skeleton({ height, width = "100%", style }: { height: number; width?: number | string; style?: CSSProperties }) {
  return <span className="skeleton" aria-hidden="true" style={{ height, width, maxWidth: "100%", ...style }} />;
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton-rows" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i}>
          <Skeleton height={36} style={{ borderRadius: "50%" }} />
          <span className="skeleton-lines" style={{ gap: 6 }}>
            <Skeleton height={13} width={`${62 - (i % 3) * 12}%`} />
            <Skeleton height={11} width={`${34 - (i % 2) * 8}%`} />
          </span>
          <Skeleton height={14} />
        </div>
      ))}
    </div>
  );
}

/** A paragraph on its way, e.g. while the AI writes. */
export function SkeletonLines({ lines = 4 }: { lines?: number }) {
  return (
    <div className="skeleton-lines" role="status" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => <Skeleton key={i} height={13} width={`${[96, 88, 92, 60][i % 4]}%`} />)}
    </div>
  );
}
