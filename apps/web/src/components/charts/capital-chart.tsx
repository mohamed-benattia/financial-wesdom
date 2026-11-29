'use client';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useFormat } from '@/components/format-context';
import { Table, Td, Th } from '@/components/ui/table';
import { formatDate, formatMoney, toChartNumber } from '@/lib/format';
import { AXIS, ChartFrame, timeDomain, timeTicks } from './chart-frame';

interface Point {
  at: string;
  balance: string;
  netCapital: string;
  cumulativeRealized: string;
  kind: string;
}

export function CapitalChart({ series, currency }: { series: Point[]; currency: string }) {
  const { locale, timeZone } = useFormat();
  const data = series.map((p) => ({ t: new Date(p.at).getTime(), balance: toChartNumber(p.balance), capital: toChartNumber(p.netCapital), pnl: toChartNumber(p.cumulativeRealized) }));
  const money = (v: number) => formatMoney(String(v), { locale, currency, compact: Math.abs(v) >= 10_000 });
  const date = (t: number) => formatDate(new Date(t), { locale, timeZone, short: true });
  if (data.length < 2) return <p className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">The capital chart appears after a few entries.</p>;

  const tooltip = ({ active, payload, label }: { active?: boolean; payload?: Array<{ payload: (typeof data)[number] }>; label?: number }) => {
    if (!active || !payload?.length) return null;
    const p = payload[0]!.payload;
    const result = p.balance !== null && p.capital !== null ? p.balance - p.capital : null;
    return (
      <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg">
        <p className="mb-1 text-muted">{date(label ?? p.t)}</p>
        <Row color="var(--series-1)" label="Balance" value={p.balance !== null ? money(p.balance) : '—'} />
        <Row color="var(--deemphasis)" label="Net capital in" value={p.capital !== null ? money(p.capital) : '—'} />
        {result !== null ? <p className="mt-1 border-t border-line pt-1 font-semibold text-ink">Trading result: {formatMoney(String(result.toFixed(2)), { locale, currency, signed: true })}</p> : null}
      </div>
    );
  };

  return (
    <ChartFrame
      title="Capital evolution"
      description="The gap between your balance and the capital you put in is what trading earned or lost. Bonus excluded."
      legend={[
        { label: 'Balance (your money)', color: 'var(--series-1)' },
        { label: 'Net capital you put in', color: 'var(--deemphasis)' },
      ]}
      table={
        <Table>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>Event</Th>
              <Th numeric>Net capital in</Th>
              <Th numeric>Balance</Th>
              <Th numeric>Trading result</Th>
            </tr>
          </thead>
          <tbody>
            {series.map((p, i) => (
              <tr key={i}>
                <Td>{formatDate(p.at, { locale, timeZone, withTime: true })}</Td>
                <Td className="text-ink-2">{p.kind.toLowerCase()}</Td>
                <Td numeric>{formatMoney(p.netCapital, { locale, currency })}</Td>
                <Td numeric>{formatMoney(p.balance, { locale, currency })}</Td>
                <Td numeric>{formatMoney(p.cumulativeRealized, { locale, currency, signed: true })}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      }
    >
      <div className="h-64 w-full">
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis dataKey="t" type="number" scale="time" domain={timeDomain(data.map((p) => p.t))} ticks={timeTicks(timeDomain(data.map((p) => p.t)))} tickFormatter={date} {...AXIS} minTickGap={40} />
            <YAxis tickFormatter={money} width={72} {...AXIS} axisLine={false} />
            <Tooltip content={tooltip as never} cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }} />
            <Line type="stepAfter" dataKey="capital" stroke="var(--deemphasis)" strokeWidth={2} dot={false} isAnimationActive={false} name="Net capital in" />
            <Line type="linear" dataKey="balance" stroke="var(--series-1)" strokeWidth={2} dot={false} isAnimationActive={false} name="Balance" />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}

export function CumulativePnlChart({ series, currency }: { series: Point[]; currency: string }) {
  const { locale, timeZone } = useFormat();
  const data = series.map((p) => ({ t: new Date(p.at).getTime(), pnl: toChartNumber(p.cumulativeRealized) }));
  const money = (v: number) => formatMoney(String(v), { locale, currency, compact: Math.abs(v) >= 10_000 });
  const date = (t: number) => formatDate(new Date(t), { locale, timeZone, short: true });
  if (data.length < 2) return null;
  const last = data[data.length - 1]!.pnl ?? 0;
  return (
    <ChartFrame
      title="Cumulative trading result"
      description="Realised result only (P&L + commissions + swaps). Deposits, withdrawals and bonuses never move this line."
      table={
        <Table>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th numeric>Cumulative result</Th>
            </tr>
          </thead>
          <tbody>
            {series.map((p, i) => (
              <tr key={i}>
                <Td>{formatDate(p.at, { locale, timeZone, withTime: true })}</Td>
                <Td numeric>{formatMoney(p.cumulativeRealized, { locale, currency, signed: true })}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      }
    >
      <div className="h-48 w-full">
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 8, right: 56, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis dataKey="t" type="number" scale="time" domain={timeDomain(data.map((p) => p.t))} ticks={timeTicks(timeDomain(data.map((p) => p.t)))} tickFormatter={date} {...AXIS} minTickGap={40} />
            <YAxis tickFormatter={money} width={72} {...AXIS} axisLine={false} />
            <ReferenceLine y={0} stroke="var(--axis)" />
            <Tooltip
              cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }}
              content={({ active, payload, label }) =>
                active && payload?.length ? (
                  <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg">
                    <p className="text-muted">{date(Number(label))}</p>
                    <p className="font-semibold text-ink">{formatMoney(String(payload[0]!.value), { locale, currency, signed: true })}</p>
                  </div>
                ) : null
              }
            />
            <Line
              type="linear"
              dataKey="pnl"
              stroke="var(--series-1)"
              strokeWidth={2}
              isAnimationActive={false}
              dot={false}
              label={({ index, x, y }: { index?: number; x?: number | string; y?: number | string }) =>
                index === data.length - 1 ? (
                  <text x={Number(x ?? 0) + 6} y={Number(y ?? 0) + 4} fontSize={11} fill="var(--ink-2)">
                    {formatMoney(String(last), { locale, currency, signed: true })}
                  </text>
                ) : (
                  <g />
                )
              }
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}

function Row({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <p className="flex items-center justify-between gap-4">
      <span className="inline-flex items-center gap-1.5 text-ink-2">
        <svg width="12" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="12" y2="3" stroke={color} strokeWidth="2" />
        </svg>
        {label}
      </span>
      <span className="font-semibold text-ink">{value}</span>
    </p>
  );
}
