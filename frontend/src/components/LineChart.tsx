import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { axisWidth, displayRate, moneyAxis } from "../format";
import { useGlide } from "../motion";

/* The app's line chart. Move along it (mouse, finger, or arrow keys) and a
   crosshair follows; the parent holds the place, so its headline can show that
   day's number. When the data changes, the lines bend from the old shape to the
   new one while the axis rescales with them.

   To bend between any two shapes, every line is redrawn as the same number of
   points: SAMPLES heights, evenly spaced, on the same smooth curve. */

const SAMPLES = 300;
const TOP = 12;
const RIGHT = 12;
const BOTTOM = 24;

export interface LineSeries {
  key: string;
  color: string;
  width?: number;
  values: number[]; // cents, from the left edge; may stop early (this month so far)
}

export function LineChart({ name, series, count, height, at, onMove, tickAt, tickLabel, describe, fromZero = false, baseline, area = false, when }: {
  name: string; // what a screen reader calls it
  series: LineSeries[]; // the last one is drawn on top
  count: number; // places along the bottom
  height: number;
  at: number | null; // where the crosshair is
  onMove: (at: number | null) => void;
  tickAt: number[];
  tickLabel: (at: number) => string;
  describe: (at: number) => string; // "Nov 20: $1,234.00"
  when?: (at: number) => string; // the label riding on the crosshair
  fromZero?: boolean;
  baseline?: number; // a dashed line at this amount, e.g. where the period started
  area?: boolean; // a soft tint under the last line
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const gradient = useId();
  useEffect(() => {
    const el = box.current!;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Everything that glides, as one list: the axis's ends, then per line how far
  // right it reaches and its heights. Rebuilt only when the data really changes.
  const data = JSON.stringify([series.map((s) => s.values), count, fromZero, displayRate()]);
  const { target, ticks, decimals } = useMemo(() => {
    const all = series.flatMap((s) => s.values);
    const axis = niceAxis(fromZero ? 0 : Math.min(...all), Math.max(...all, fromZero ? 1 : -Infinity));
    return {
      ticks: axis.ticks,
      decimals: axis.decimals,
      target: [
        axis.low, axis.high,
        ...series.flatMap((s) => [count > 1 ? Math.max(0, s.values.length - 1) / (count - 1) : 0, ...resample(s.values)]),
      ],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const now = useGlide(target);

  const left = axisWidth();
  const w = Math.max(0, width - left - RIGHT);
  const h = height - TOP - BOTTOM;
  const [low, high] = now;
  const x = (i: number) => left + (count > 1 ? (i / (count - 1)) * w : 0);
  const y = (cents: number) => TOP + h - ((cents - low) / (high - low || 1)) * h;

  const lines = series.map((s, n) => {
    const from = 2 + n * (SAMPLES + 1);
    const reach = now[from] * w;
    let path = "";
    for (let j = 0; j < SAMPLES; j++) {
      path += `${j ? "L" : "M"}${(left + (j / (SAMPLES - 1)) * reach).toFixed(1)} ${y(now[from + 1 + j]).toFixed(1)}`;
    }
    return { ...s, path, end: left + reach };
  });
  const top = lines[lines.length - 1];

  const place = at !== null && at < count ? at : null;
  function follow(e: PointerEvent<HTMLDivElement>) {
    if (!w) return;
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left - left;
    const next = Math.max(0, Math.min(count - 1, Math.round((px / w) * (count - 1))));
    if (next !== at) onMove(next);
  }
  function onKey(e: KeyboardEvent) {
    const from = place ?? count - 1;
    const step = e.shiftKey ? 7 : 1;
    const next = { ArrowLeft: from - step, ArrowDown: from - step, ArrowRight: from + step, ArrowUp: from + step, Home: 0, End: count - 1 }[e.key];
    if (e.key === "Escape" && place !== null) {
      e.preventDefault();
      onMove(null);
    } else if (next !== undefined) {
      e.preventDefault();
      onMove(Math.max(0, Math.min(count - 1, next)));
    }
  }

  const px = place !== null ? x(place) : 0;
  const move = (tx: number, ty: number): CSSProperties => ({ transform: `translate(${tx}px, ${ty}px)` });
  return (
    <div
      ref={box}
      className="line-chart"
      style={{ height }}
      role="slider"
      tabIndex={0}
      aria-label={name}
      aria-valuemin={0}
      aria-valuemax={count - 1}
      aria-valuenow={place ?? count - 1}
      aria-valuetext={describe(place ?? count - 1)}
      onKeyDown={onKey}
      onBlur={() => onMove(null)}
      onPointerDown={(e) => {
        if (e.pointerType !== "mouse") e.currentTarget.setPointerCapture(e.pointerId); // keep following a finger that strays
        follow(e);
      }}
      onPointerMove={follow}
      onPointerUp={(e) => e.pointerType !== "mouse" && onMove(null)}
      onPointerCancel={() => onMove(null)} // the finger turned out to be scrolling
      onPointerLeave={() => onMove(null)}
    >
      {width > 0 && (
        <>
          <svg width={width} height={height} aria-hidden="true">
            {ticks.map((t) => {
              const ty = y(t);
              if (ty < TOP - 1 || ty > TOP + h + 1) return null; // not in view yet: the axis is still gliding
              return (
                <g key={t} className="axis-label">
                  <line x1={left} x2={left + w} y1={ty} y2={ty} stroke="var(--grid)" />
                  <text x={left - 8} y={ty} dy="0.35em" textAnchor="end">{moneyAxis(t, decimals)}</text>
                </g>
              );
            })}
            {tickAt.map((i) => (
              <text key={`${i}/${count}`} className="axis-label" x={x(i)} y={height - 6}
                textAnchor={i === 0 ? "start" : i === count - 1 ? "end" : "middle"}>
                {tickLabel(i)}
              </text>
            ))}
          </svg>
          <svg className="lines" width={width} height={height} aria-hidden="true" style={{ position: "absolute", left: 0, top: 0 }}>
            {area && (
              <>
                <defs>
                  <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0" stopColor={top.color} stopOpacity={0.14} />
                    <stop offset="1" stopColor={top.color} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <path d={`${top.path}L${top.end} ${TOP + h}L${left} ${TOP + h}Z`} fill={`url(#${gradient})`} />
              </>
            )}
            {baseline !== undefined && (
              <line x1={left} x2={left + w} y1={y(baseline)} y2={y(baseline)} stroke="var(--text-muted)" strokeDasharray="1 5"
                strokeLinecap="round" />
            )}
            {lines.map((s) => s.values.length > 0 && (
              <path key={s.key} d={s.path} fill="none" stroke={s.color} strokeWidth={s.width ?? 2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {/* Where things stand now. */}
            {top.values.length > 0 && (
              <circle cx={top.end} cy={y(now[now.length - 1])} r={4} fill={top.color} stroke="var(--surface-1)" strokeWidth={2} />
            )}
          </svg>
          {place !== null && (
            <>
              <span className="scrub-shade" style={{ left: 0, top: 0, width: width - px, height: TOP + h, ...move(px, 0) }} />
              <span className="scrub-line" style={{ height: h, ...move(px - 0.5, TOP) }} />
              {series.map((s) => s.values[place] !== undefined && (
                <span key={s.key} className="scrub-dot" style={{ background: s.color, ...move(px, y(s.values[place])) }} />
              ))}
              {when && (
                <span className="scrub-when" style={{ transform: `translate(clamp(${left}px, ${px}px - 50%, ${width}px - 100%), -8px)` }}>
                  {when(place)}
                </span>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Round amounts for the axis (in the currency shown, not US cents), the ends that
    hold them, and how many decimals "$12.45K" needs so no two of them look the same. */
function niceAxis(min: number, max: number): { low: number; high: number; ticks: number[]; decimals: number } {
  const unit = displayRate() / 100;
  let [a, b] = [min * unit, max * unit];
  if (a === b) [a, b] = [a - Math.max(1, Math.abs(a) * 0.05), b + Math.max(1, Math.abs(b) * 0.05)]; // a flat line sits in the middle
  const rough = (b - a) / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough)!;
  const first = Math.floor(a / step + 1e-9);
  const last = Math.ceil(b / step - 1e-9);
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => ((first + i) * step) / unit);
  const most = Math.max(Math.abs(first * step), Math.abs(last * step));
  const shown = step / (most >= 1e6 ? 1e6 : most >= 1e3 ? 1e3 : 1); // the step in K or M
  const decimals = [0, 1, 2].find((d) => Math.abs(shown * 10 ** d - Math.round(shown * 10 ** d)) < 1e-6) ?? 3;
  return { low: ticks[0], high: ticks[ticks.length - 1], ticks, decimals };
}

/** ``values`` as SAMPLES evenly spaced heights, on a smooth curve through every
    one of them that never overshoots (a monotone cubic, Fritsch–Carlson). */
function resample(values: number[]): number[] {
  const n = values.length;
  if (n < 2) return new Array(SAMPLES).fill(values[0] ?? 0);
  const slope = values.slice(1).map((v, i) => v - values[i]);
  const tangent = values.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === n - 1) return slope[n - 2];
    const [p, q] = [slope[i - 1], slope[i]];
    return p * q <= 0 ? 0 : (2 * p * q) / (p + q); // flat at a peak; else the harmonic mean
  });
  return Array.from({ length: SAMPLES }, (_, j) => {
    const at = (j / (SAMPLES - 1)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(at));
    const t = at - i;
    const u = 1 - t;
    return values[i] * (1 + 2 * t) * u * u + tangent[i] * t * u * u
      + values[i + 1] * t * t * (3 - 2 * t) - tangent[i + 1] * t * t * u;
  });
}
