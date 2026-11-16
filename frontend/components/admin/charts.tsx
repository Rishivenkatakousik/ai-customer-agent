"use client";

import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Every chart here shows ONE measure, so all of them use the single validated
 * series colour (--viz-series-1, light and dark steps). Values and labels use text
 * colours, grids recede, and each chart has a hover tooltip plus a table view.
 */
const SERIES = "var(--viz-series-1)";
const AXIS = { fontSize: 12, fill: "var(--muted-foreground)" };
const GRID = "var(--border)";

export type Datum = { label: string; value: number };

function ChartTooltip({
  active,
  payload,
  label,
  format,
  unit,
}: {
  active?: boolean;
  payload?: { value?: number | string }[];
  label?: string | number;
  format: (v: number) => string;
  unit: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="font-medium text-popover-foreground">{label}</p>
      <p className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
        <span aria-hidden className="size-2 rounded-full" style={{ background: SERIES }} />
        <span className="font-medium text-popover-foreground tabular-nums">{format(Number(payload[0]?.value ?? 0))}</span> {unit}
      </p>
    </div>
  );
}

function TableView({ data, format, header }: { data: Datum[]; format: (v: number) => string; header: [string, string] }) {
  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer text-xs text-muted-foreground select-none hover:text-foreground">View as table</summary>
      <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-muted">
            <tr>
              <th className="px-3 py-1.5 text-left font-medium">{header[0]}</th>
              <th className="px-3 py-1.5 text-right font-medium">{header[1]}</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.label} className="border-t">
                <td className="px-3 py-1">{d.label}</td>
                <td className="px-3 py-1 text-right tabular-nums">{format(d.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

type ChartProps = {
  title: string;
  description?: string;
  data: Datum[];
  /** Noun for the value in tooltips, e.g. "runs". */
  unit: string;
  format?: (v: number) => string;
  /** Column headers for the table view. */
  header: [string, string];
};

const plain = (v: number) => v.toLocaleString("en-US");

function Frame({ title, description, children, empty }: { title: string; description?: string; children: React.ReactNode; empty: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{empty ? <p className="py-12 text-center text-sm text-muted-foreground">No data for this period.</p> : children}</CardContent>
    </Card>
  );
}

/** Change over time as columns (counts per day). */
export function DailyBarChart({ title, description, data, unit, format = plain, header }: ChartProps) {
  return (
    <Frame title={title} description={description} empty={data.every((d) => d.value === 0)}>
      <div className="h-56" role="img" aria-label={`${title}, bar chart`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 4, left: -8, bottom: 0 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="3 3" />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={24} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={44} tickFormatter={(v: number) => format(v)} allowDecimals={false} />
            <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={<ChartTooltip format={format} unit={unit} />} />
            <Bar dataKey="value" fill={SERIES} radius={[4, 4, 0, 0]} maxBarSize={28} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <TableView data={data} format={format} header={header} />
    </Frame>
  );
}

/** A continuous measure over time (e.g. latency) as a 2px line. */
export function DailyLineChart({ title, description, data, unit, format = plain, header }: ChartProps) {
  const points = data.filter((d) => d.value > 0);
  return (
    <Frame title={title} description={description} empty={points.length === 0}>
      <div className="h-56" role="img" aria-label={`${title}, line chart`}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="3 3" />
            <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={24} />
            <YAxis tick={AXIS} tickLine={false} axisLine={false} width={44} tickFormatter={(v: number) => format(v)} />
            <Tooltip cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }} content={<ChartTooltip format={format} unit={unit} />} />
            <Line
              type="linear"
              dataKey="value"
              stroke={SERIES}
              strokeWidth={2}
              dot={points.length <= 14 ? { r: 4, fill: SERIES, stroke: "var(--card)", strokeWidth: 2 } : false}
              activeDot={{ r: 5, fill: SERIES, stroke: "var(--card)", strokeWidth: 2 }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <TableView data={points} format={format} header={header} />
    </Frame>
  );
}

/** Magnitude across named categories, largest first, as horizontal bars with direct value labels. */
export function CategoryBarChart({ title, description, data, unit, format = plain, header }: ChartProps) {
  const sorted = [...data].sort((a, b) => b.value - a.value);
  return (
    <Frame title={title} description={description} empty={sorted.length === 0 || sorted.every((d) => d.value === 0)}>
      <div style={{ height: Math.max(120, sorted.length * 36) }} role="img" aria-label={`${title}, bar chart`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={sorted} layout="vertical" margin={{ top: 0, right: 40, left: 0, bottom: 0 }} barCategoryGap={8}>
            <XAxis type="number" hide />
            <YAxis type="category" dataKey="label" tick={AXIS} tickLine={false} axisLine={false} width={150} />
            <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={<ChartTooltip format={format} unit={unit} />} />
            <Bar
              dataKey="value"
              fill={SERIES}
              radius={[0, 4, 4, 0]}
              maxBarSize={20}
              label={{ position: "right", fill: "var(--foreground)", fontSize: 12, formatter: (v: unknown) => format(Number(v)) }}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <TableView data={sorted} format={format} header={header} />
    </Frame>
  );
}
