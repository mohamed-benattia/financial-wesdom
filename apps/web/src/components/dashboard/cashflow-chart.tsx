'use client';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useFormat } from '@/components/format-context';
import { Table, Td, Th } from '@/components/ui/table';
import { formatMoney, formatMonth, formatPercent, toChartNumber } from '@/lib/format';
import { AXIS, ChartFrame } from '@/components/charts/chart-frame';

interface Month {
  month: string;
  income: string | null;
  expenses: string | null;
  saved: string | null;
  source: 'LEDGER' | 'MONTHLY_FIGURES' | 'NONE';
  savingsRate: string | null;
}

/** Income vs expenses per month. Months before transaction tracking use your monthly figures (lighter bars). */
export function CashflowChart({ months, currency }: { months: Month[]; currency: string }) {
  const { locale } = useFormat();
  const data = months.map((m) => ({ ...m, inc: toChartNumber(m.income), exp: toChartNumber(m.expenses) }));
  const money = (x: number) => formatMoney(String(x), { locale, currency, compact: Math.abs(x) >= 10_000 });
  const short = (m: string) => new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(new Date(`${m}-15T00:00:00Z`));
  const anyFigures = months.some((m) => m.source === 'MONTHLY_FIGURES');

  const tooltip = ({ active, payload }: { active?: boolean; payload?: Array<{ payload: (typeof data)[number] }> }) => {
    if (!active || !payload?.length) return null;
    const p = payload[0]!.payload;
    return (
      <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg">
        <p className="mb-1 capitalize text-muted">
          {formatMonth(p.month, locale)}
          {p.source === 'MONTHLY_FIGURES' ? ' · monthly figures' : p.source === 'NONE' ? ' · no data' : ''}
        </p>
        <p className="flex justify-between gap-4"><span className="text-ink-2">Income</span><span className="font-semibold text-ink">{formatMoney(p.income, { locale, currency })}</span></p>
        <p className="flex justify-between gap-4"><span className="text-ink-2">Expenses</span><span className="font-semibold text-ink">{formatMoney(p.expenses, { locale, currency })}</span></p>
        {p.saved !== null ? (
          <p className="mt-1 flex justify-between gap-4 border-t border-line pt-1">
            <span className="text-ink-2">Saved</span>
            <span className="font-semibold text-ink">
              {formatMoney(p.saved, { locale, currency, signed: true })} {p.savingsRate !== null ? `(${formatPercent(p.savingsRate, { locale, decimals: 0 })})` : ''}
            </span>
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <ChartFrame
      title="Income & expenses"
      description={anyFigures ? 'Lighter bars: months before transaction tracking started (your monthly figures).' : 'From your recorded transactions. Transfers between your accounts are neither.'}
      legend={[
        { label: 'Income', color: 'var(--series-1)' },
        { label: 'Expenses', color: 'var(--series-2)' },
      ]}
      table={
        <Table>
          <thead>
            <tr>
              <Th>Month</Th>
              <Th numeric>Income</Th>
              <Th numeric>Expenses</Th>
              <Th numeric>Saved</Th>
              <Th numeric>Rate</Th>
              <Th>Source</Th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <Td className="capitalize">{formatMonth(m.month, locale)}</Td>
                <Td numeric>{formatMoney(m.income, { locale, currency })}</Td>
                <Td numeric>{formatMoney(m.expenses, { locale, currency })}</Td>
                <Td numeric>{formatMoney(m.saved, { locale, currency, signed: true })}</Td>
                <Td numeric>{formatPercent(m.savingsRate, { locale, decimals: 0 })}</Td>
                <Td className="text-ink-2">{m.source === 'MONTHLY_FIGURES' ? 'monthly figures' : m.source === 'NONE' ? 'no data' : 'transactions'}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      }
    >
      <div className="h-64 w-full">
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="24%">
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis dataKey="month" tickFormatter={short} {...AXIS} interval="preserveStartEnd" />
            <YAxis tickFormatter={money} width={72} {...AXIS} axisLine={false} />
            <Tooltip content={tooltip as never} cursor={{ fill: 'var(--surface-2)' }} />
            <Bar dataKey="inc" name="Income" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false}>
              {data.map((d) => (
                <Cell key={d.month} fillOpacity={d.source === 'MONTHLY_FIGURES' ? 0.45 : 1} />
              ))}
            </Bar>
            <Bar dataKey="exp" name="Expenses" fill="var(--series-2)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false}>
              {data.map((d) => (
                <Cell key={d.month} fillOpacity={d.source === 'MONTHLY_FIGURES' ? 0.45 : 1} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}
