'use client';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useFormat } from '@/components/format-context';
import { Table, Td, Th } from '@/components/ui/table';
import { formatDate, formatMoney, toChartNumber } from '@/lib/format';
import { AXIS, ChartFrame, timeDomain, timeTicks } from '@/components/charts/chart-frame';

interface Point {
  at: string;
  netWorth: string | null;
  savingsOnly: string | null;
  results: string | null;
}

/**
 * Net worth over time against what it would be from savings & transfers alone: the gap between
 * the two lines is what investments, trading and market moves added (or removed).
 */
export function NetWorthChart({ points, currency, periodLabel }: { points: Point[]; currency: string; periodLabel: string }) {
  const { locale, timeZone } = useFormat();
  const data = points.map((p) => ({ t: new Date(p.at).getTime(), nw: toChartNumber(p.netWorth), base: toChartNumber(p.savingsOnly), raw: p }));
  const money = (x: number) => formatMoney(String(x), { locale, currency, compact: Math.abs(x) >= 10_000 });
  const date = (t: number) => formatDate(new Date(t), { locale, timeZone, short: true });
  const domain = timeDomain(data.map((p) => p.t));

  const tooltip = ({ active, payload }: { active?: boolean; payload?: Array<{ payload: (typeof data)[number] }> }) => {
    if (!active || !payload?.length) return null;
    const p = payload[0]!.payload;
    const g = p.raw.results;
    return (
      <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg">
        <p className="mb-1 text-muted">{formatDate(p.raw.at, { locale, timeZone })}</p>
        <Row color="var(--series-1)" label="Net worth" value={p.raw.netWorth !== null ? formatMoney(p.raw.netWorth, { locale, currency }) : 'missing data'} />
        <Row color="var(--deemphasis)" dashed label="From savings & transfers only" value={p.raw.savingsOnly !== null ? formatMoney(p.raw.savingsOnly, { locale, currency }) : '—'} />
        {g !== null ? <p className="mt-1 border-t border-line pt-1 font-semibold text-ink">Investment & trading results: {formatMoney(g, { locale, currency, signed: true })}</p> : null}
      </div>
    );
  };

  return (
    <ChartFrame
      title="Net worth"
      description={`${periodLabel}. The dashed line is where you would be from savings and transfers alone — the gap is what investments, trading and market moves added.`}
      legend={[
        { label: 'Net worth', color: 'var(--series-1)' },
        { label: 'Savings & transfers only', color: 'var(--deemphasis)', dashed: true },
      ]}
      table={
        <Table>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th numeric>Net worth</Th>
              <Th numeric>Savings & transfers only</Th>
              <Th numeric>Results</Th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.at}>
                <Td>{formatDate(p.at, { locale, timeZone })}</Td>
                <Td numeric>{formatMoney(p.netWorth, { locale, currency })}</Td>
                <Td numeric>{formatMoney(p.savingsOnly, { locale, currency })}</Td>
                <Td numeric>{formatMoney(p.results, { locale, currency, signed: true })}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      }
    >
      {data.length < 2 ? (
        <p className="py-8 text-center text-sm text-muted">Not enough history yet.</p>
      ) : (
        <div className="h-72 w-full">
          <ResponsiveContainer>
            <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--grid)" vertical={false} />
              <XAxis dataKey="t" type="number" scale="time" domain={domain} ticks={timeTicks(domain)} tickFormatter={date} {...AXIS} minTickGap={40} />
              <YAxis tickFormatter={money} width={76} {...AXIS} axisLine={false} domain={['auto', 'auto']} />
              <Tooltip content={tooltip as never} cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }} />
              <Line type="linear" dataKey="base" stroke="var(--deemphasis)" strokeWidth={2} strokeDasharray="4 4" dot={false} isAnimationActive={false} name="Savings & transfers only" connectNulls={false} />
              <Line type="linear" dataKey="nw" stroke="var(--series-1)" strokeWidth={2} dot={{ r: 3, strokeWidth: 0, fill: 'var(--series-1)' }} activeDot={{ r: 5, stroke: 'var(--surface)', strokeWidth: 2 }} isAnimationActive={false} name="Net worth" connectNulls={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartFrame>
  );
}

function Row({ color, label, value, dashed }: { color: string; label: string; value: string; dashed?: boolean }) {
  return (
    <p className="flex items-center justify-between gap-4">
      <span className="inline-flex items-center gap-1.5 text-ink-2">
        <svg width="12" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="12" y2="3" stroke={color} strokeWidth="2" strokeDasharray={dashed ? '3 2' : undefined} />
        </svg>
        {label}
      </span>
      <span className="font-semibold text-ink">{value}</span>
    </p>
  );
}
