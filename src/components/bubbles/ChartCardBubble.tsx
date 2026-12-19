import { For, Match, Show, Switch, createMemo, createSignal } from 'solid-js';
import type { CardData } from '../../agui/types';

type Props = {
  card: CardData;
  /** The assistant's short reply for this chart, shown at the top of the card (above the title) instead of as a separate bubble. */
  caption?: string;
  /** Sends a follow-up question as the user's next message (drill-down into the selected category). */
  onDrill?: (question: string) => void;
  backgroundColor?: string;
  textColor?: string;
  fontSize?: number;
};

type ChartConfig = {
  categoryProperty?: string | null;
  valueProperty?: string | null;
  seriesProperty?: string | null;
  /** Wide data: one numeric column per series (used instead of seriesProperty). */
  valueProperties?: string[] | null;
  /** Column / Bar charts with several series: stack them instead of placing them side by side. */
  stacked?: boolean | null;
};
/** `idx` is the series' position in the full chart, so its colour stays the same when other series are hidden. */
type Series = { name: string; idx: number; values: (number | null)[] };
type Model = { categories: string[]; series: Series[] };
type Row = Record<string, any>;

const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#84cc16'];
const W = 320;
const PLOT_H = 160;
const M = { l: 44, r: 12, t: 12, b: 28 };
const TABLE_ROW_LIMIT = 100;
const PIE_MAX_SLICES = 7;
const OTHER_COLOR = '#9ca3af';
const AXIS_TITLE_SPACE = 14; // room the axis titles take next to the plot
const AXIS_TITLE_MAX = 32;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const toNumber = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const text = (v: unknown): string => (v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const compact = (n: number): string => Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const full = (n: number): string => n.toLocaleString('en', { maximumFractionDigits: 2 });
const ARABIC = /[\u0600-\u06FF]/;

/** Label of the grey remainder slice: Arabic when the card's title is Arabic (it follows the user's question), else the page language. */
export const otherLabel = (title: string): string => {
  const pageIsArabic = typeof document !== 'undefined' && (document.documentElement?.lang ?? '').toLowerCase().startsWith('ar');
  return ARABIC.test(title) || pageIsArabic ? 'أخرى' : 'Other';
};

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * Group rows into categories x series, summing duplicate (category, series) pairs.
 * Series come from `seriesProperty` (long data) or from several `valueProperties` columns (wide data).
 */
export const buildModel = (rows: Row[], cfg: ChartConfig): Model | null => {
  const { categoryProperty: cat, valueProperty: val, seriesProperty: ser } = cfg;
  const wide = !ser && Array.isArray(cfg.valueProperties) && cfg.valueProperties.length >= 2 ? cfg.valueProperties : null;
  const measures = wide ?? (val ? [val] : []);
  if (!cat || !measures.length) return null;
  const categories: string[] = [];
  const seen = new Set<string>();
  const bySeries = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const c = text(row[cat]);
    for (const measure of measures) {
      const v = toNumber(row[measure]);
      if (v === null) continue;
      const s = ser ? text(row[ser]) : measure;
      if (!seen.has(c)) {
        seen.add(c);
        categories.push(c);
      }
      const bucket = bySeries.get(s) ?? new Map<string, number>();
      bucket.set(c, (bucket.get(c) ?? 0) + v);
      bySeries.set(s, bucket);
    }
  }
  if (!categories.length) return null;
  const series = [...bySeries].map(([name, bucket], idx) => ({ name, idx, values: categories.map((c) => bucket.get(c) ?? null) }));
  return { categories, series };
};

/** [from, to] of every stacked segment (series x category): positives stack upward, negatives downward. */
export const stackRanges = (model: Model): [number, number][][] => {
  const up = model.categories.map(() => 0);
  const down = model.categories.map(() => 0);
  return model.series.map((s) =>
    s.values.map((v, i): [number, number] => {
      if (v === null) return [0, 0];
      if (v >= 0) {
        const range: [number, number] = [up[i], up[i] + v];
        up[i] += v;
        return range;
      }
      const range: [number, number] = [down[i] + v, down[i]];
      down[i] += v;
      return range;
    }),
  );
};

/** "Nice" axis ticks covering [min, max] (always includes 0). */
export const niceTicks = (min: number, max: number, count = 4): number[] => {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  const raw = (hi - lo || 1) / count;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let t = start; t <= end + step / 2; t += step) ticks.push(Math.round(t / step) * step);
  return ticks;
};

const arcPath = (cx: number, cy: number, r: number, a0: number, a1: number): string => {
  const x0 = cx + r * Math.cos(a0);
  const y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(a1);
  const y1 = cy + r * Math.sin(a1);
  return `M${cx},${cy} L${x0},${y0} A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1},${y1} Z`;
};

// ---------------------------------------------------------------------------
// Chart parts
// ---------------------------------------------------------------------------

const dimmed = (selected: string | null | undefined, category: string): boolean => selected != null && selected !== category;

/** Series legend; clicking an item hides / shows that series. */
const Legend = (props: { series: Series[]; hidden: string[]; onToggle: (name: string) => void }) => (
  <div class="flex flex-wrap gap-x-3 gap-y-1 px-3 pb-2 text-xs" dir="auto">
    <For each={props.series}>
      {(s) => (
        <button
          type="button"
          class="flex items-center gap-1 cursor-pointer"
          style={{ opacity: props.hidden.includes(s.name) ? 0.4 : 1 }}
          aria-pressed={!props.hidden.includes(s.name)}
          onClick={() => props.onToggle(s.name)}
        >
          <span class="inline-block w-2.5 h-2.5 rounded-sm" style={{ 'background-color': COLORS[s.idx % COLORS.length] }} />
          <span style={{ 'text-decoration': props.hidden.includes(s.name) ? 'line-through' : 'none' }}>{clip(s.name, 24)}</span>
        </button>
      )}
    </For>
  </div>
);

type Pick = { selected?: string | null; onSelect?: (category: string) => void };

/** Column / line / area / scatter: categories along x, values along y. */
const CartesianChart = (
  props: Pick & { model: Model; kind: 'column' | 'line' | 'area' | 'scatter'; xLabel?: string; yLabel?: string; stacked?: boolean },
) => {
  const ml = M.l + (props.yLabel ? AXIS_TITLE_SPACE : 0);
  const h = PLOT_H + M.t + M.b + (props.xLabel ? AXIS_TITLE_SPACE : 0);
  const pw = W - ml - M.r;
  const ranges = createMemo(() => (props.stacked && props.kind === 'column' ? stackRanges(props.model) : null));
  const values = () => props.model.series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const extent = () => ranges()?.flat(2) ?? values();
  const ticks = () => niceTicks(Math.min(...extent()), Math.max(...extent()));
  const lo = () => ticks()[0];
  const hi = () => ticks()[ticks().length - 1];
  const y = (v: number) => M.t + PLOT_H - ((v - lo()) / (hi() - lo() || 1)) * PLOT_H;
  const band = () => pw / props.model.categories.length;
  const x = (i: number) => ml + (i + 0.5) * band();
  const labelEvery = () => Math.ceil(props.model.categories.length / 8);

  const linePath = (s: Series) => {
    let d = '';
    s.values.forEach((v, i) => {
      if (v === null) return;
      d += `${d && s.values[i - 1] !== null ? 'L' : 'M'}${x(i)},${y(v)}`;
    });
    return d;
  };
  const areaPath = (s: Series) => {
    const pts = s.values.map((v, i) => (v === null ? null : [x(i), y(v)])).filter((p): p is number[] => p !== null);
    if (!pts.length) return '';
    return `M${pts[0][0]},${y(0)} ${pts.map((p) => `L${p[0]},${p[1]}`).join(' ')} L${pts[pts.length - 1][0]},${y(0)} Z`;
  };

  return (
    <svg viewBox={`0 0 ${W} ${h}`} class="w-full" role="img">
      <For each={ticks()}>
        {(t) => (
          <>
            <line x1={ml} x2={W - M.r} y1={y(t)} y2={y(t)} stroke="currentColor" stroke-opacity="0.12" />
            <text x={ml - 4} y={y(t) + 3} font-size="9" text-anchor="end" fill="currentColor" fill-opacity="0.65">
              {compact(t)}
            </text>
          </>
        )}
      </For>
      <For each={props.model.categories}>
        {(c, i) => (
          <Show when={i() % labelEvery() === 0}>
            <text x={x(i())} y={M.t + PLOT_H + 18} font-size="9" text-anchor="middle" fill="currentColor" fill-opacity="0.65">
              {clip(c, 10)}
            </text>
          </Show>
        )}
      </For>
      <Show when={props.xLabel}>
        <text x={ml + pw / 2} y={h - 3} font-size="10" font-weight="600" text-anchor="middle" fill="currentColor" fill-opacity="0.8">
          {clip(props.xLabel as string, AXIS_TITLE_MAX)}
        </text>
      </Show>
      <Show when={props.yLabel}>
        <text
          transform={`rotate(-90 9 ${M.t + PLOT_H / 2})`}
          x={9}
          y={M.t + PLOT_H / 2}
          font-size="10"
          font-weight="600"
          text-anchor="middle"
          fill="currentColor"
          fill-opacity="0.8"
        >
          {clip(props.yLabel as string, AXIS_TITLE_MAX)}
        </text>
      </Show>
      {/* A full-height hit band per category, under the marks, so a line / area / scatter point is easy to click. */}
      <Show when={props.kind !== 'column' && props.onSelect}>
        <For each={props.model.categories}>
          {(c, i) => (
            <rect
              x={x(i()) - band() / 2}
              y={M.t}
              width={band()}
              height={PLOT_H}
              fill="currentColor"
              fill-opacity={props.selected === c ? 0.1 : 0}
              class="cursor-pointer"
              onClick={() => props.onSelect?.(c)}
            />
          )}
        </For>
      </Show>
      <For each={props.model.series}>
        {(s, si) => {
          const color = COLORS[s.idx % COLORS.length];
          const n = () => props.model.series.length;
          const groupW = () => band() * 0.8;
          const bar = (v: number, i: number) => {
            const stack = ranges();
            if (stack) {
              const [from, to] = stack[si()][i];
              return { x: x(i) - groupW() / 2, width: Math.max(1, groupW() - 1), y: y(to), height: Math.abs(y(from) - y(to)) };
            }
            return {
              x: x(i) - groupW() / 2 + (si() * groupW()) / n(),
              width: Math.max(1, groupW() / n() - 1),
              y: Math.min(y(v), y(0)),
              height: Math.abs(y(v) - y(0)),
            };
          };
          const tip = (i: number, v: number) => `${props.model.categories[i]}${n() > 1 ? ` · ${s.name}` : ''}: ${full(v)}`;
          return (
            <>
              <Show when={props.kind === 'area'}>
                <path d={areaPath(s)} fill={color} fill-opacity="0.25" pointer-events="none" />
              </Show>
              <Show when={props.kind === 'line' || props.kind === 'area'}>
                <path d={linePath(s)} fill="none" stroke={color} stroke-width="2" stroke-linejoin="round" pointer-events="none" />
              </Show>
              <For each={s.values}>
                {(v, i) => (
                  <Show when={v !== null}>
                    <Switch>
                      <Match when={props.kind === 'column'}>
                        <rect
                          {...bar(v as number, i())}
                          fill={color}
                          rx="1.5"
                          opacity={dimmed(props.selected, props.model.categories[i()]) ? 0.3 : 1}
                          class="cursor-pointer"
                          onClick={() => props.onSelect?.(props.model.categories[i()])}
                        >
                          <title>{tip(i(), v as number)}</title>
                        </rect>
                      </Match>
                      <Match when={props.kind !== 'column'}>
                        <circle
                          cx={x(i())}
                          cy={y(v as number)}
                          r={props.kind === 'scatter' ? 4 : 2.5}
                          fill={color}
                          opacity={dimmed(props.selected, props.model.categories[i()]) ? 0.3 : 1}
                          class="cursor-pointer"
                          onClick={() => props.onSelect?.(props.model.categories[i()])}
                        >
                          <title>{tip(i(), v as number)}</title>
                        </circle>
                      </Match>
                    </Switch>
                  </Show>
                )}
              </For>
            </>
          );
        }}
      </For>
    </svg>
  );
};

/** Horizontal bars: categories down the left, values to the right. */
const BarChart = (props: Pick & { model: Model; categoryLabel?: string; valueLabel?: string; stacked?: boolean }) => {
  const left = 92 + (props.categoryLabel ? AXIS_TITLE_SPACE : 0);
  const below = props.valueLabel ? AXIS_TITLE_SPACE : 0;
  const n = () => props.model.series.length;
  const slots = () => (props.stacked ? 1 : n()); // stacked series share one bar
  const bandH = () => Math.max(18, slots() * 10 + 6);
  const h = () => M.t + props.model.categories.length * bandH() + 22 + below;
  const pw = W - left - M.r - 28;
  const ranges = createMemo(() => (props.stacked ? stackRanges(props.model) : null));
  const values = () => props.model.series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const extent = () => ranges()?.flat(2) ?? values();
  const ticks = () => niceTicks(Math.min(...extent()), Math.max(...extent()), 3);
  const lo = () => ticks()[0];
  const hi = () => ticks()[ticks().length - 1];
  const x = (v: number) => left + ((v - lo()) / (hi() - lo() || 1)) * pw;

  return (
    <svg viewBox={`0 0 ${W} ${h()}`} class="w-full" role="img">
      <For each={ticks()}>
        {(t) => (
          <>
            <line x1={x(t)} x2={x(t)} y1={M.t} y2={h() - 22 - below} stroke="currentColor" stroke-opacity="0.12" />
            <text x={x(t)} y={h() - 8 - below} font-size="9" text-anchor="middle" fill="currentColor" fill-opacity="0.65">
              {compact(t)}
            </text>
          </>
        )}
      </For>
      <For each={props.model.categories}>
        {(c, ci) => (
          <>
            <text
              x={left - 5}
              y={M.t + ci() * bandH() + bandH() / 2 + 3}
              font-size="9"
              text-anchor="end"
              fill="currentColor"
              fill-opacity="0.75"
              opacity={dimmed(props.selected, c) ? 0.4 : 1}
              class="cursor-pointer"
              onClick={() => props.onSelect?.(c)}
            >
              {clip(c, 16)}
            </text>
            <For each={props.model.series}>
              {(s, si) => {
                const span = () => {
                  const stack = ranges();
                  if (stack) {
                    const [from, to] = stack[si()][ci()];
                    return { from: Math.min(from, to), to: Math.max(from, to) };
                  }
                  const v = s.values[ci()] as number;
                  return { from: Math.min(v, 0), to: Math.max(v, 0) };
                };
                return (
                  <Show when={s.values[ci()] !== null}>
                    <rect
                      x={x(span().from)}
                      y={M.t + ci() * bandH() + 2 + (props.stacked ? 0 : si() * ((bandH() - 4) / slots()))}
                      width={Math.max(1, x(span().to) - x(span().from))}
                      height={Math.max(2, (bandH() - 4) / slots() - 1)}
                      fill={COLORS[s.idx % COLORS.length]}
                      rx="1.5"
                      opacity={dimmed(props.selected, c) ? 0.3 : 1}
                      class="cursor-pointer"
                      onClick={() => props.onSelect?.(c)}
                    >
                      <title>{`${c}${n() > 1 ? ` · ${s.name}` : ''}: ${full(s.values[ci()] as number)}`}</title>
                    </rect>
                  </Show>
                );
              }}
            </For>
          </>
        )}
      </For>
      <Show when={props.valueLabel}>
        <text x={left + pw / 2} y={h() - 3} font-size="10" font-weight="600" text-anchor="middle" fill="currentColor" fill-opacity="0.8">
          {clip(props.valueLabel as string, AXIS_TITLE_MAX)}
        </text>
      </Show>
      <Show when={props.categoryLabel}>
        <text
          transform={`rotate(-90 9 ${(h() - 22 - below) / 2})`}
          x={9}
          y={(h() - 22 - below) / 2}
          font-size="10"
          font-weight="600"
          text-anchor="middle"
          fill="currentColor"
          fill-opacity="0.8"
        >
          {clip(props.categoryLabel as string, AXIS_TITLE_MAX)}
        </text>
      </Show>
    </svg>
  );
};

/**
 * `total` is the whole the slices belong to (sent by the gateway for a top-N). Without it the slices would be
 * stretched to the full circle, so the part of the whole that is not drawn becomes one grey "Other" slice.
 */
export const pieSlices = (model: Model, total: number | null, other: string) => {
  const first = model.series[0];
  const all = model.categories
    .map((name, i) => ({ name, value: first.values[i] ?? 0, other: false }))
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value);
  const head = all.slice(0, PIE_MAX_SLICES);
  const folded = all.slice(PIE_MAX_SLICES).reduce((sum, s) => sum + s.value, 0);
  const drawn = all.reduce((sum, s) => sum + s.value, 0);
  const remainder = total !== null && total > drawn ? total - drawn : 0;
  const rest = folded + remainder;
  return rest > 0 ? [...head, { name: other, value: rest, other: true }] : head;
};

const PieChart = (props: Pick & { model: Model; total: number | null; otherLabel: string }) => {
  // The grey "Other" slice stands for many categories, so it cannot filter anything.
  const pick = (p: { name: string; other: boolean }) => {
    if (!p.other) props.onSelect?.(p.name);
  };
  const fade = (p: { name: string; other: boolean }) => (!p.other && dimmed(props.selected, p.name)) || (p.other && props.selected != null);
  const slices = createMemo(() => pieSlices(props.model, props.total, props.otherLabel));
  const total = () => slices().reduce((sum, s) => sum + s.value, 0);
  const paths = createMemo(() => {
    let angle = -Math.PI / 2;
    return slices().map((s) => {
      const sweep = (s.value / total()) * Math.PI * 2;
      const start = angle;
      angle += sweep;
      return { ...s, start, end: angle, whole: sweep >= Math.PI * 2 - 1e-6 };
    });
  });

  return (
    <div class="flex flex-col items-center">
      <svg viewBox="0 0 160 160" class="w-40 h-40" role="img">
        <For each={paths()}>
          {(p, i) => (
            <Show
              when={!p.whole}
              fallback={
                <circle
                  cx="80"
                  cy="80"
                  r="70"
                  fill={p.other ? OTHER_COLOR : COLORS[i() % COLORS.length]}
                  opacity={fade(p) ? 0.3 : 1}
                  class="cursor-pointer"
                  onClick={() => pick(p)}
                />
              }
            >
              <path
                d={arcPath(80, 80, 70, p.start, p.end)}
                fill={p.other ? OTHER_COLOR : COLORS[i() % COLORS.length]}
                stroke="#fff"
                stroke-width="1"
                opacity={fade(p) ? 0.3 : 1}
                class={p.other ? '' : 'cursor-pointer'}
                onClick={() => pick(p)}
              >
                <title>{`${p.name}: ${full(p.value)} (${((p.value / total()) * 100).toFixed(1)}%)`}</title>
              </path>
            </Show>
          )}
        </For>
      </svg>
      <div class="flex flex-col gap-0.5 px-3 pb-2 pt-1 text-xs w-full" dir="auto">
        <For each={paths()}>
          {(p, i) => (
            <span
              class={`flex items-center gap-1.5 ${p.other ? '' : 'cursor-pointer'}`}
              style={{ opacity: fade(p) ? 0.5 : 1 }}
              onClick={() => pick(p)}
            >
              <span
                class="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
                style={{ 'background-color': p.other ? OTHER_COLOR : COLORS[i() % COLORS.length] }}
              />
              <span class="truncate">{clip(p.name, 28)}</span>
              <span class="ml-auto opacity-70">{((p.value / total()) * 100).toFixed(1)}%</span>
            </span>
          )}
        </For>
      </div>
    </div>
  );
};

const KpiCard = (props: { value: number | null; label: string }) => (
  <div class="flex flex-col items-center justify-center py-6 px-4">
    <div class="text-4xl font-bold leading-none">{props.value === null ? '—' : full(props.value)}</div>
    <div class="text-xs opacity-70 mt-2 text-center" dir="auto">
      {props.label}
    </div>
  </div>
);

const DataTable = (props: { columns: string[]; rows: Row[] }) => (
  <div class="max-h-[260px] overflow-auto px-2 pb-2">
    <table class="w-full text-xs border-collapse">
      <thead class="sticky top-0" style={{ 'background-color': 'inherit' }}>
        <tr>
          <For each={props.columns}>{(c) => <th class="text-left font-semibold px-2 py-1 border-b border-gray-300 whitespace-nowrap">{c}</th>}</For>
        </tr>
      </thead>
      <tbody>
        <For each={props.rows.slice(0, TABLE_ROW_LIMIT)}>
          {(row) => (
            <tr>
              <For each={props.columns}>
                {(c) => (
                  <td class="px-2 py-1 border-b border-gray-200 whitespace-nowrap" dir="auto">
                    {typeof row[c] === 'number' ? full(row[c]) : text(row[c])}
                  </td>
                )}
              </For>
            </tr>
          )}
        </For>
      </tbody>
    </table>
    <Show when={props.rows.length > TABLE_ROW_LIMIT}>
      <div class="text-xs opacity-60 px-2 pt-1">{`Showing ${TABLE_ROW_LIMIT} of ${props.rows.length} rows`}</div>
    </Show>
  </div>
);

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

/** The suggester's follow-up question with the clicked category filled in; null when the card has none. */
export const drillText = (template: unknown, category: string): string | null =>
  typeof template === 'string' && template.includes('{category}') ? template.replace('{category}', () => category) : null;

export const ChartCardBubble = (props: Props) => {
  const data = () => props.card.data;
  const rows = (): Row[] => (Array.isArray(data().rows) ? data().rows : []);
  const columns = (): string[] => (Array.isArray(data().columns) ? data().columns : Object.keys(rows()[0] ?? {}));
  const config = (): ChartConfig => data().configuration ?? {};
  const chartType = (): string => data().chartType ?? 'Table';
  const model = createMemo(() => buildModel(rows(), config()));
  const total = (): number | null => toNumber(data().total);
  const axisLabel = (key: 'xAxisLabel' | 'yAxisLabel'): string | undefined => {
    const label = data()[key];
    return typeof label === 'string' && label.trim() ? label.trim() : undefined;
  };
  const kpiValue = () => (config().valueProperty ? toNumber(rows()[0]?.[config().valueProperty as string]) : null);

  // A chart that cannot be drawn from its data degrades to the table instead of an empty frame.
  const drawable = () => (chartType() === 'KPI Card Chart' ? kpiValue() !== null : chartType() !== 'Table' && model() !== null);
  const [showTable, setShowTable] = createSignal(false);
  const asTable = () => showTable() || !drawable();

  // Interaction: the legend hides series; clicking a bar / slice / point filters the table to that category.
  const [hidden, setHidden] = createSignal<string[]>([]);
  const [selected, setSelected] = createSignal<string | null>(null);
  const toggleSeries = (name: string) => {
    const all = model()?.series ?? [];
    const next = hidden().includes(name) ? hidden().filter((n) => n !== name) : [...hidden(), name];
    if (all.some((s) => !next.includes(s.name))) setHidden(next); // never hide the last visible series
  };
  const select = (category: string) => setSelected(selected() === category ? null : category);
  const shown = createMemo(() => {
    const m = model();
    if (!m || chartType() === 'Pie Chart') return m; // a pie draws one series; the legend is not offered for it
    const series = m.series.filter((s) => !hidden().includes(s.name));
    return series.length ? { ...m, series } : m;
  });
  const stacked = () => config().stacked === true && (chartType() === 'Column Chart' || chartType() === 'Bar Chart');
  const drill = () => (props.onDrill && selected() !== null ? drillText(data().drillQuestion, selected() as string) : null);
  const tableRows = () => {
    const cat = config().categoryProperty;
    return selected() !== null && cat ? rows().filter((row) => text(row[cat]) === selected()) : rows();
  };

  return (
    <div
      class="rounded-lg border border-gray-200 overflow-hidden w-full max-w-[460px]"
      style={{
        'background-color': props.backgroundColor ?? '#f7f8ff',
        color: props.textColor ?? '#303235',
        'font-size': `${props.fontSize ?? 14}px`,
      }}
    >
      <Show when={props.caption?.trim()}>
        <div class="px-4 py-2 text-sm whitespace-pre-wrap border-b border-gray-200" dir="auto">
          {props.caption}
        </div>
      </Show>
      <div class="px-4 py-2 border-b border-gray-200 flex items-center gap-2">
        <span class="font-semibold text-sm flex-1" dir="auto">
          {data().title ?? 'Chart'}
        </span>
        <Show when={drawable() && chartType() !== 'KPI Card Chart'}>
          <button
            class="text-xs px-2 py-0.5 rounded border border-gray-300 hover:bg-gray-100 transition-colors"
            onClick={() => setShowTable(!showTable())}
          >
            {showTable() ? 'Chart' : 'Table'}
          </button>
        </Show>
      </div>
      <Show when={selected() !== null && !(chartType() === 'KPI Card Chart')}>
        <div class="px-4 pt-2 flex items-center gap-2 text-xs">
          <span class="inline-flex items-center gap-1 rounded-full border border-gray-300 px-2 py-0.5" dir="auto">
            {clip(selected() as string, 28)}
            <button type="button" class="cursor-pointer opacity-70 hover:opacity-100" aria-label="Clear filter" onClick={() => setSelected(null)}>
              ✕
            </button>
          </span>
          <Show when={asTable()}>
            <span class="opacity-60">{`${tableRows().length} / ${rows().length}`}</span>
          </Show>
          <Show when={drill()}>
            <button
              type="button"
              class="cursor-pointer rounded-full border border-gray-300 px-2 py-0.5 hover:bg-gray-100 transition-colors text-left"
              dir="auto"
              onClick={() => props.onDrill?.(drill() as string)}
            >
              {`↘ ${clip(drill() as string, 60)}`}
            </button>
          </Show>
        </div>
      </Show>
      <Show when={!asTable()} fallback={<DataTable columns={columns()} rows={tableRows()} />}>
        <div class="px-2 pt-2">
          <Switch>
            <Match when={chartType() === 'KPI Card Chart'}>
              <KpiCard value={kpiValue()} label={config().valueProperty ?? ''} />
            </Match>
            <Match when={chartType() === 'Bar Chart'}>
              <BarChart
                model={shown()!}
                stacked={stacked()}
                selected={selected()}
                onSelect={select}
                categoryLabel={axisLabel('xAxisLabel')}
                valueLabel={axisLabel('yAxisLabel')}
              />
            </Match>
            <Match when={chartType() === 'Pie Chart'}>
              <PieChart
                model={shown()!}
                selected={selected()}
                onSelect={select}
                total={total()}
                otherLabel={otherLabel(String(data().title ?? ''))}
              />
            </Match>
            <Match when={chartType() === 'Line Chart'}>
              <CartesianChart
                model={shown()!}
                kind="line"
                selected={selected()}
                onSelect={select}
                xLabel={axisLabel('xAxisLabel')}
                yLabel={axisLabel('yAxisLabel')}
              />
            </Match>
            <Match when={chartType() === 'Area Chart'}>
              <CartesianChart
                model={shown()!}
                kind="area"
                selected={selected()}
                onSelect={select}
                xLabel={axisLabel('xAxisLabel')}
                yLabel={axisLabel('yAxisLabel')}
              />
            </Match>
            <Match when={chartType() === 'Scatter Plot'}>
              <CartesianChart
                model={shown()!}
                kind="scatter"
                selected={selected()}
                onSelect={select}
                xLabel={axisLabel('xAxisLabel')}
                yLabel={axisLabel('yAxisLabel')}
              />
            </Match>
            <Match when={true}>
              <CartesianChart
                model={shown()!}
                kind="column"
                stacked={stacked()}
                selected={selected()}
                onSelect={select}
                xLabel={axisLabel('xAxisLabel')}
                yLabel={axisLabel('yAxisLabel')}
              />
            </Match>
          </Switch>
        </div>
        <Show when={(model()?.series.length ?? 0) > 1 && chartType() !== 'Pie Chart'}>
          <Legend series={model()!.series} hidden={hidden()} onToggle={toggleSeries} />
        </Show>
      </Show>
    </div>
  );
};
