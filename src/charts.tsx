// Small hand-built SVG charts: responsive, theme-aware (CSS variables), with hover tooltips.
import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';

export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth || 600);
    const ro = new ResizeObserver(() => setW(el.clientWidth || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function niceTicks(min: number, max: number, n = 4): number[] {
  const span = max - min || 1;
  const step0 = span / n;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0) || step0;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

export interface LSeries { name: string; color: string; values: (number | null)[]; dashed?: boolean; dots?: boolean; width?: number }

export function LineChart(props: {
  labels: string[]; series: LSeries[]; yMin?: number; yMax?: number; height?: number; yFmt?: (v: number) => string;
  xFmt?: (l: string) => string; tipFmt?: (i: number) => React.ReactNode; refLine?: { y: number; label: string }; invert?: boolean; ticks?: number[]; ariaLabel: string; onPick?: (i: number) => void;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = props.height || 220;
  const m = { l: 44, r: 14, t: 14, b: 26 };
  const vals = props.series.flatMap(s => s.values.filter((v): v is number => v != null));
  let yMin = props.yMin ?? Math.min(...vals);
  let yMax = props.yMax ?? Math.max(...vals);
  if (!vals.length) { yMin = 0; yMax = 1; }
  if (yMax === yMin) yMax = yMin + 1;
  const n = props.labels.length;
  const iw = Math.max(10, w - m.l - m.r), ih = H - m.t - m.b;
  const x = (i: number) => m.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => (props.invert ? m.t + ((v - yMin) / (yMax - yMin)) * ih : m.t + ih - ((v - yMin) / (yMax - yMin)) * ih);
  const ticks = props.ticks ? props.ticks.filter(t => t >= yMin && t <= yMax) : niceTicks(yMin, yMax, 4);
  const yFmt = props.yFmt || ((v: number) => String(v));
  const xFmt = props.xFmt || ((l: string) => l);
  const xEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 70))));
  const path = (vs: (number | null)[]) => {
    let d = '', pen = false;
    vs.forEach((v, i) => { if (v == null) { pen = false; return; } d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(v).toFixed(1); pen = true; });
    return d;
  };
  const onMove = (ev: React.MouseEvent | React.TouchEvent) => {
    const rect = (ev.currentTarget as SVGElement).getBoundingClientRect();
    const cx = 'touches' in ev ? ev.touches[0].clientX : (ev as React.MouseEvent).clientX;
    const px = cx - rect.left;
    const i = Math.round(((px - m.l) / iw) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const tipLeft = hover != null ? Math.min(Math.max(x(hover) - 80, 0), w - 170) : 0;
  return (
    <div className="chart" ref={ref}>
      <svg width={w} height={H} role="img" aria-label={props.ariaLabel} onMouseMove={onMove} onTouchStart={onMove} onTouchMove={onMove} onMouseLeave={() => setHover(null)}
        onClick={() => hover != null && props.onPick?.(hover)} style={{ cursor: props.onPick ? 'pointer' : 'default' }}>
        {ticks.map(t => (
          <g key={t}>
            <line x1={m.l} x2={w - m.r} y1={y(t)} y2={y(t)} className="grid" />
            <text x={m.l - 8} y={y(t) + 4} textAnchor="end" className="axis">{yFmt(t)}</text>
          </g>
        ))}
        {props.refLine && (
          <g>
            <line x1={m.l} x2={w - m.r} y1={y(props.refLine.y)} y2={y(props.refLine.y)} className="refline" />
            <text x={w - m.r} y={y(props.refLine.y) - 5} textAnchor="end" className="axis">{props.refLine.label}</text>
          </g>
        )}
        {props.labels.map((l, i) => (i % xEvery === 0 ? <text key={i} x={x(i)} y={H - 6} textAnchor="middle" className="axis">{xFmt(l)}</text> : null))}
        {props.series.map(s => (
          <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={s.width || 2} strokeDasharray={s.dashed ? '5 4' : undefined} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {props.series.filter(s => s.dots).map(s => s.values.map((v, i) => v == null ? null : (
          <circle key={s.name + i} cx={x(i)} cy={y(v)} r={n > 60 ? 2.2 : 3.2} fill={s.color} stroke="var(--surface)" strokeWidth={1} />
        )))}
        {hover != null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={m.t + ih} className="crosshair" />
            {props.series.map(s => s.values[hover] == null ? null : <circle key={s.name} cx={x(hover)} cy={y(s.values[hover]!)} r={4.5} fill={s.color} stroke="var(--surface)" strokeWidth={2} />)}
          </g>
        )}
      </svg>
      {hover != null && (
        <div className="tip" style={{ left: tipLeft }}>
          {props.tipFmt ? props.tipFmt(hover) : (
            <>
              <div className="tip-h">{xFmt(props.labels[hover])}</div>
              {props.series.map(s => <div key={s.name} className="tip-r"><i style={{ background: s.color }} />{s.name}<b>{s.values[hover] == null ? 'Not submitted' : yFmt(s.values[hover]!)}</b></div>)}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export interface BSeries { name: string; color: string }
export function BarChart(props: {
  labels: string[]; series: BSeries[]; values: number[][]; height?: number; yMax?: number; yFmt?: (v: number) => string; xFmt?: (l: string) => string;
  ariaLabel: string; tipTitle?: (i: number) => string; empty?: boolean[];
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = props.height || 200;
  const m = { l: 40, r: 10, t: 12, b: 26 };
  const n = props.labels.length;
  const totals = props.values.map(v => v.reduce((a, b) => a + b, 0));
  const yMax = props.yMax ?? Math.max(1, ...totals) * 1.05;
  const iw = Math.max(10, w - m.l - m.r), ih = H - m.t - m.b;
  const slot = iw / Math.max(1, n);
  const bw = Math.max(2, Math.min(36, slot * 0.68));
  const y = (v: number) => (v / yMax) * ih;
  const ticks = niceTicks(0, yMax, 4);
  const yFmt = props.yFmt || ((v: number) => String(Math.round(v)));
  const xFmt = props.xFmt || ((l: string) => l);
  const xEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 56))));
  return (
    <div className="chart" ref={ref}>
      <svg width={w} height={H} role="img" aria-label={props.ariaLabel} onMouseLeave={() => setHover(null)}>
        {ticks.map(t => (
          <g key={t}>
            <line x1={m.l} x2={w - m.r} y1={m.t + ih - y(t)} y2={m.t + ih - y(t)} className="grid" />
            <text x={m.l - 8} y={m.t + ih - y(t) + 4} textAnchor="end" className="axis">{yFmt(t)}</text>
          </g>
        ))}
        {props.values.map((vals, i) => {
          const cx = m.l + slot * i + slot / 2;
          let acc = 0;
          const segs = vals.map((v, k) => {
            const h = y(v);
            const top = m.t + ih - y(acc) - h;
            acc += v;
            if (v <= 0) return null;
            const isTop = vals.slice(k + 1).every(z => z <= 0);
            const r = isTop ? Math.min(3, bw / 3, h) : 0;
            const hh = Math.max(0, h - (k > 0 ? 1 : 0));
            return isTop
              ? <path key={k} d={`M${cx - bw / 2},${top + hh} V${top + r} Q${cx - bw / 2},${top} ${cx - bw / 2 + r},${top} H${cx + bw / 2 - r} Q${cx + bw / 2},${top} ${cx + bw / 2},${top + r} V${top + hh} Z`} fill={props.series[k].color} />
              : <rect key={k} x={cx - bw / 2} y={top} width={bw} height={hh} fill={props.series[k].color} />;
          });
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)}>
              <rect x={m.l + slot * i} y={m.t} width={slot} height={ih} fill="transparent" />
              {hover === i && <rect x={m.l + slot * i} y={m.t} width={slot} height={ih} className="hoverband" />}
              {props.empty?.[i] && <text x={cx} y={m.t + ih - 4} textAnchor="middle" className="axis faint">·</text>}
              {segs}
            </g>
          );
        })}
        <line x1={m.l} x2={w - m.r} y1={m.t + ih} y2={m.t + ih} className="baseline" />
        {props.labels.map((l, i) => (i % xEvery === 0 ? <text key={i} x={m.l + slot * i + slot / 2} y={H - 6} textAnchor="middle" className="axis">{xFmt(l)}</text> : null))}
      </svg>
      {hover != null && (
        <div className="tip" style={{ left: Math.min(Math.max(m.l + slot * hover + slot / 2 - 80, 0), w - 170) }}>
          <div className="tip-h">{props.tipTitle ? props.tipTitle(hover) : xFmt(props.labels[hover])}</div>
          {props.empty?.[hover] ? <div className="tip-r">Not submitted</div> : props.series.map((s, k) => (
            <div key={s.name} className="tip-r"><i style={{ background: s.color }} />{s.name}<b>{yFmt(props.values[hover][k])}</b></div>
          ))}
          {props.series.length > 1 && !props.empty?.[hover] && <div className="tip-r tot">Total<b>{yFmt(totals[hover])}</b></div>}
        </div>
      )}
    </div>
  );
}

export function Legend({ items }: { items: { name: string; color: string; dashed?: boolean }[] }) {
  return (
    <div className="legend">
      {items.map(i => <span key={i.name}><i className={i.dashed ? 'dash' : ''} style={{ background: i.dashed ? 'transparent' : i.color, borderColor: i.color }} />{i.name}</span>)}
    </div>
  );
}

/** Horizontal meter rows: value against a maximum. */
export function Meters({ rows }: { rows: { label: string; value: number; max: number; display: string; sub?: string; tone?: string }[] }) {
  return (
    <div className="meters">
      {rows.map(r => {
        const p = isFinite(r.value) ? Math.max(0, Math.min(100, (r.value / r.max) * 100)) : 0;
        return (
          <div className="meter" key={r.label}>
            <div className="meter-top"><span>{r.label}</span><b>{r.display}</b></div>
            <div className="meter-track" role="meter" aria-valuenow={Math.round(p)} aria-valuemin={0} aria-valuemax={100} aria-label={r.label}>
              <div className="meter-fill" style={{ width: p + '%', background: r.tone || 'var(--saffron)' }} />
            </div>
            {r.sub && <div className="meter-sub">{r.sub}</div>}
          </div>
        );
      })}
    </div>
  );
}

/** Paired bars for this month vs last month. */
export function Compare({ rows, aName, bName }: { rows: { label: string; a: number; b: number; max: number; fmt: (v: number) => string }[]; aName: string; bName: string }) {
  return (
    <div className="compare">
      <Legend items={[{ name: aName, color: 'var(--saffron)' }, { name: bName, color: 'var(--muted-bar)' }]} />
      {rows.map(r => (
        <div className="cmp-row" key={r.label}>
          <div className="cmp-label">{r.label}</div>
          <div className="cmp-bars">
            <div className="cmp-bar"><div style={{ width: (isFinite(r.a) ? Math.min(100, (r.a / r.max) * 100) : 0) + '%', background: 'var(--saffron)' }} /><span>{isFinite(r.a) ? r.fmt(r.a) : '—'}</span></div>
            <div className="cmp-bar"><div style={{ width: (isFinite(r.b) ? Math.min(100, (r.b / r.max) * 100) : 0) + '%', background: 'var(--muted-bar)' }} /><span>{isFinite(r.b) ? r.fmt(r.b) : '—'}</span></div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Tiny sparkline (no axes) for table rows and KPI cards. */
export function Spark({ values, width = 90, height = 24, color = 'var(--saffron)' }: { values: (number | null)[]; width?: number; height?: number; color?: string }) {
  const vs = values.filter((v): v is number => v != null);
  if (vs.length < 2) return <span className="faint">—</span>;
  const min = Math.min(...vs), max = Math.max(...vs) || 1;
  const n = values.length;
  let d = '', pen = false, last: [number, number] | null = null;
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    const x = (i / (n - 1)) * (width - 4) + 2, y = height - 3 - ((v - min) / (max - min || 1)) * (height - 6);
    d += (pen ? 'L' : 'M') + x.toFixed(1) + ',' + y.toFixed(1); pen = true; last = [x, y];
  });
  return (
    <svg width={width} height={height} aria-hidden="true" className="spark">
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} />
      {last && <circle cx={last[0]} cy={last[1]} r={2.5} fill={color} />}
    </svg>
  );
}

export function Ring({ value, max = 100, size = 64, label }: { value: number; max?: number; size?: number; label?: string }) {
  const r = size / 2 - 5, c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, value / max));
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label || `${value} of ${max}`} className="ring">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--track)" strokeWidth={6} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--saffron)" strokeWidth={6} strokeDasharray={`${c * p} ${c}`} strokeLinecap="round" transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="50%" textAnchor="middle" dominantBaseline="central" className="ring-t" style={{ fontSize: size * 0.3 }}>{Math.round(value)}</text>
    </svg>
  );
}

