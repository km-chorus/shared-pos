import { useLayoutEffect, useRef, useState } from 'react';
import { formatCalendarDate, formatGhc } from '../../../lib/format.js';
import type { DailySalesRow } from '../utils/reports.js';

const HEIGHT = 220;
const PAD = { top: 12, right: 8, bottom: 28, left: 64 };

/** A round step above the largest value, so the axis reads 0, 250, 500… rather than odd numbers. */
function niceMax(value: number): number {
  if (value <= 0) return 100;
  const raw = value / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= raw)!;
  return step * 4;
}

const shortDate = new Intl.DateTimeFormat('en-GH', { day: 'numeric', month: 'short' });
const dayLabel = (day: string) => shortDate.format(new Date(`${day}T12:00:00`));

/** Revenue per day for the selected range: one series, bars in the brand green. The daily table below holds the same figures. */
export function SalesChart({ days }: { days: DailySalesRow[] }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const element = wrap.current;
    if (!element) return undefined;
    // The drawing fills the content box: the container width less its 16px side padding.
    const update = () => setWidth(Math.max(element.clientWidth - 32, 320));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const max = niceMax(Math.max(...days.map((day) => day.revenue), 0));
  const plotWidth = width - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const slot = plotWidth / Math.max(days.length, 1);
  // Thin bars with a visible gap between neighbours.
  const barWidth = Math.max(Math.min(slot - 2, 28, slot * 0.7), 1.5);
  const y = (value: number) => PAD.top + plotHeight - (value / max) * plotHeight;
  const labelEvery = Math.max(1, Math.ceil(days.length / Math.floor(plotWidth / 72)));
  const active = hover === null ? null : days[hover] ?? null;

  /** A bar with 4px rounded top corners, sitting square on the baseline. */
  const bar = (x: number, top: number) => {
    const bottom = PAD.top + plotHeight;
    const height = bottom - top;
    if (height <= 0) return '';
    const radius = Math.min(4, barWidth / 2, height);
    return `M${x},${bottom} V${top + radius} Q${x},${top} ${x + radius},${top} H${x + barWidth - radius} Q${x + barWidth},${top} ${x + barWidth},${top + radius} V${bottom} Z`;
  };

  return (
    <div className="sales-chart" ref={wrap} onMouseLeave={() => setHover(null)}>
      <svg width={width} height={HEIGHT} role="img" aria-label={`Sales revenue per day, ${days.length} days. The daily sales table lists the same figures.`}>
        {[0, 1, 2, 3, 4].map((step) => {
          const value = (max / 4) * step;
          return (
            <g key={step}>
              <line className={step === 0 ? 'chart-baseline' : 'chart-grid'} x1={PAD.left} x2={width - PAD.right} y1={y(value)} y2={y(value)} />
              <text className="chart-axis" x={PAD.left - 8} y={y(value)} dy="0.32em" textAnchor="end">{formatGhc(value, 0)}</text>
            </g>
          );
        })}
        {days.map((day, index) => {
          const x = PAD.left + index * slot + (slot - barWidth) / 2;
          return (
            <g key={day.day}>
              {day.revenue > 0 && <path className={`chart-bar${hover !== null && hover !== index ? ' is-dimmed' : ''}`} d={bar(x, y(day.revenue))} />}
              {/* Regular labels, plus the last day; a regular label too close to the last one is skipped. */}
              {(index === days.length - 1 || (index % labelEvery === 0 && days.length - 1 - index >= labelEvery)) && (
                <text className="chart-axis" x={index === days.length - 1 ? Math.min(x + barWidth / 2, width - PAD.right) : x + barWidth / 2} y={HEIGHT - 8} textAnchor={index === days.length - 1 && days.length > 1 ? 'end' : 'middle'}>{dayLabel(day.day)}</text>
              )}
              {/* The whole column is the hover target, so thin bars are easy to point at. */}
              <rect className="chart-hit" x={PAD.left + index * slot} y={PAD.top} width={slot} height={plotHeight} onMouseEnter={() => setHover(index)} />
            </g>
          );
        })}
      </svg>
      {active && (
        <div
          className="chart-tooltip"
          style={{ left: Math.min(Math.max(PAD.left + hover! * slot + slot / 2, 90), width - 90), top: Math.max(y(active.revenue) - 8, 0) }}
          role="status"
        >
          <strong>{formatCalendarDate(active.day)}</strong>
          <span className="num">{formatGhc(active.revenue)}</span>
          <span className="chart-tooltip-sub">{active.transactions} {active.transactions === 1 ? 'sale' : 'sales'} · {active.units} units</span>
        </div>
      )}
    </div>
  );
}
