import React, { useEffect, useMemo, useState } from 'react';
import { Bar, Line } from 'react-chartjs-2';
import '../charts/register';
import { EmptyState } from '../ui/EmptyState';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { SegmentedControl } from '../ui/SegmentedControl';
import { ChartBar } from '../icons';
import { COUNT_KEY, Candidate, countBy, findVisualizableData } from './visualizable';

export { findVisualizableData };


interface VisualizationPanelProps {
  data: any;
}

const MAX_POINTS = 200;

const readVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Re-read theme colors whenever the <html> class (light/dark) changes. */
const useThemeColors = () => {
  const read = () => ({
    primary: `hsl(${readVar('--info')})`,
    primaryHover: `hsl(${readVar('--info')} / 0.8)`,
    primaryFill: `hsl(${readVar('--info')} / 0.12)`,
    text: `hsl(${readVar('--muted-foreground')})`,
    grid: `hsl(${readVar('--border')})`,
    surface: `hsl(${readVar('--card')})`,
    popover: `hsl(${readVar('--popover')})`,
    popoverText: `hsl(${readVar('--popover-foreground')})`,
  });
  const [colors, setColors] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setColors(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    return () => obs.disconnect();
  }, []);
  return colors;
};

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex min-w-[9rem] flex-1 flex-col gap-1 sm:max-w-[14rem]">
    <span className="text-meta font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
    {children}
  </label>
);

const KIND_LABEL: Record<Candidate['kind'], string> = { rows: 'items', numbers: 'numbers', values: 'values', fields: 'fields' };

const fmt = (n: number) => (Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 }));

const Stat: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="min-w-0">
    <div className="text-meta font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
    <div className="truncate font-mono text-body font-semibold tabular-nums text-foreground">{value}</div>
  </div>
);

export const VisualizationPanel: React.FC<VisualizationPanelProps> = ({ data }) => {
  const candidates = useMemo(() => findVisualizableData(data), [data]);
  const [path, setPath] = useState('');
  const [chartType, setChartType] = useState<'bar' | 'line'>('bar');
  const [labelKey, setLabelKey] = useState('');
  const [valueKey, setValueKey] = useState('');
  const colors = useThemeColors();

  const current = candidates.find((c) => c.path === path) ?? candidates[0];
  const counting = valueKey === COUNT_KEY;
  const labelOptions = current ? (counting ? current.groupKeys : current.labelKeys) : [];

  // Pick sensible defaults whenever the data set changes.
  useEffect(() => {
    if (!current) return;
    const nextValue = current.valueKeys.includes(valueKey) || (valueKey === COUNT_KEY && current.groupKeys.length)
      ? valueKey
      : current.valueKeys.find((k) => /total|amount|price|revenue|cost|count|value|score|duration|latency|size|quantity/i.test(k)) ??
        current.valueKeys.find((k) => !/^id$|_id$|Id$/.test(k)) ??
        current.valueKeys[0] ??
        COUNT_KEY;
    if (nextValue !== valueKey) setValueKey(nextValue);
    const options = nextValue === COUNT_KEY ? current.groupKeys : current.labelKeys;
    if (!options.includes(labelKey)) {
      const preferred =
        nextValue === COUNT_KEY
          ? options.find((k) => /status|state|type|kind|category|role|level|active|enabled/i.test(k)) ?? options[0]
          : options.find((k) => /name|title|label|date|time|key|field/i.test(k)) ?? options.find((k) => k !== nextValue && !/^id$/i.test(k)) ?? options[0];
      setLabelKey(preferred ?? '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, valueKey]);

  if (!current) {
    return (
      <EmptyState
        icon={<ChartBar />}
        title="Nothing to chart in this response"
        message="Visualize looks for lists of objects (plotted by a numeric field or counted by a field like status), lists of numbers, repeating values, and objects with several numeric fields, up to four levels deep."
      />
    );
  }

  let labels: string[];
  let values: (number | null)[];
  let total = current.array.length;
  if (counting) {
    const groups = countBy(current.array, labelKey);
    total = groups.length;
    const shown = groups.slice(0, MAX_POINTS);
    labels = shown.map((g) => g.label);
    values = shown.map((g) => g.count);
  } else {
    const rows = current.array.slice(0, MAX_POINTS);
    labels = rows.map((r, i) => (labelKey ? String(r[labelKey] ?? `#${i}`) : `#${i}`));
    values = rows.map((r) => (typeof r[valueKey] === 'number' ? r[valueKey] : null));
  }
  const valueName = counting ? 'count' : current.kind === 'fields' || current.kind === 'numbers' ? 'value' : valueKey;
  const present = values.filter((v): v is number => v !== null);
  const sum = present.reduce((a, b) => a + b, 0);
  const nullCount = values.length - present.length;

  const chartData = {
    labels,
    datasets: [
      {
        label: valueName,
        data: values,
        backgroundColor: chartType === 'bar' ? colors.primary : colors.primaryFill,
        hoverBackgroundColor: colors.primaryHover,
        borderColor: colors.primary,
        borderWidth: chartType === 'line' ? 2 : 0,
        borderRadius: 4,
        maxBarThickness: 28,
        pointRadius: values.length > 40 ? 0 : 3,
        pointHoverRadius: 5,
        pointBackgroundColor: colors.primary,
        pointBorderColor: colors.surface,
        pointBorderWidth: 2,
        fill: chartType === 'line',
        tension: 0.25,
        spanGaps: true,
      },
    ],
  };

  const options: any = {
    maintainAspectRatio: false,
    animation: { duration: 200 },
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: colors.popover,
        titleColor: colors.popoverText,
        bodyColor: colors.popoverText,
        borderColor: colors.grid,
        borderWidth: 1,
        padding: 8,
        displayColors: false,
        callbacks: { label: (ctx: any) => `${valueName}: ${ctx.raw ?? 'empty'}` },
      },
    },
    scales: {
      x: { grid: { display: false }, border: { color: colors.grid }, ticks: { color: colors.text, maxRotation: 0, autoSkipPadding: 12, font: { size: 11 } } },
      y: { beginAtZero: true, grid: { color: colors.grid }, border: { display: false }, ticks: { color: colors.text, font: { size: 11 }, precision: counting ? 0 : undefined } },
    },
  };

  const title = counting
    ? <>Count <span className="text-muted-foreground">by {labelKey || 'value'}</span></>
    : current.kind === 'fields'
      ? <>Numeric fields <span className="text-muted-foreground">of {current.path}</span></>
      : current.kind === 'numbers'
        ? <>Values <span className="text-muted-foreground">by position</span></>
        : <>{valueKey} <span className="text-muted-foreground">by {labelKey || 'index'}</span></>;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto p-3 sm:p-4">
      <div className="flex flex-wrap items-end gap-3">
        {candidates.length > 1 && (
          <Field label="Data">
            <Select value={current.path} onValueChange={setPath}>
              <SelectTrigger aria-label="Data set">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((c) => (
                  <SelectItem key={c.path} value={c.path}>
                    {c.path} <span className="text-muted-foreground">· {c.array.length} {KIND_LABEL[c.kind]}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        {current.kind === 'rows' && (
          <>
            <Field label="Value">
              <Select value={valueKey} onValueChange={setValueKey}>
                <SelectTrigger aria-label="Value field">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {current.valueKeys.map((k) => (
                    <SelectItem key={k} value={k}>
                      {k}
                    </SelectItem>
                  ))}
                  {current.groupKeys.length > 0 && <SelectItem value={COUNT_KEY}>Count of items</SelectItem>}
                </SelectContent>
              </Select>
            </Field>
            <Field label={counting ? 'Group by' : 'Label'}>
              <Select value={labelKey} onValueChange={setLabelKey}>
                <SelectTrigger aria-label={counting ? 'Group by field' : 'Label field'}>
                  <SelectValue placeholder="Index" />
                </SelectTrigger>
                <SelectContent>
                  {labelOptions.map((k) => (
                    <SelectItem key={k} value={k}>
                      {k}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </>
        )}
        <SegmentedControl
          aria-label="Chart type"
          className="ml-auto"
          value={chartType}
          onChange={(v) => setChartType(v as 'bar' | 'line')}
          options={[
            { value: 'bar', label: 'Bar' },
            { value: 'line', label: 'Line' },
          ]}
        />
      </div>

      {present.length > 0 && (
        <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg border border-border px-3 py-2.5 sm:grid-cols-4">
          {counting ? (
            <>
              <Stat label="Items" value={fmt(sum)} />
              <Stat label="Groups" value={fmt(total)} />
              <Stat label="Largest" value={`${labels[0]} (${fmt(present[0])})`} />
              <Stat label="Share" value={`${Math.round((present[0] / Math.max(sum, 1)) * 100)}%`} />
            </>
          ) : (
            <>
              <Stat label="Min" value={fmt(Math.min(...present))} />
              <Stat label="Average" value={fmt(sum / present.length)} />
              <Stat label="Max" value={fmt(Math.max(...present))} />
              <Stat label="Sum" value={fmt(sum)} />
            </>
          )}
        </div>
      )}

      <div className="mt-4 flex items-baseline justify-between gap-2">
        <h3 className="text-body font-medium text-foreground">{title}</h3>
        <span className="text-meta tabular-nums text-muted-foreground">
          {total > MAX_POINTS ? `First ${MAX_POINTS} of ${total}` : `${values.length} ${counting ? 'groups' : 'points'}`}
          {nullCount > 0 ? ` · ${nullCount} empty` : ''}
        </span>
      </div>
      <div className="relative mt-2 min-h-[240px] flex-1">
        {chartType === 'bar' ? <Bar data={chartData} options={options} /> : <Line data={chartData} options={options} />}
      </div>
    </div>
  );
};
