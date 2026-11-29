'use client';
import { useFormat } from '@/components/format-context';
import { Money } from '@/components/money';
import { EmptyState } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatDate, formatNumber } from '@/lib/format';
import type { UnitDTO } from '@/server/queries/trading';
import type { TradingOptions } from '@/server/queries/trading-options';
import { TradeDialog } from './trade-form';

const OUTCOME_TONE = { WIN: 'positive', LOSS: 'negative', BREAKEVEN: 'neutral', OPEN: 'accent' } as const;

export function TradeList({ units, options, limit }: { units: UnitDTO[]; options: TradingOptions; limit?: number }) {
  const { locale, timeZone } = useFormat();
  const rows = limit ? units.slice(0, limit) : units;
  if (rows.length === 0) return <EmptyState title="No trades recorded yet">Record trades one by one (“New trade”) or import a broker statement. Each position can have partial closes; several positions can form one idea.</EmptyState>;
  return (
    <Table>
      <thead>
        <tr>
          <Th>Opened</Th>
          <Th>Trade</Th>
          <Th className="hidden md:table-cell">Setup</Th>
          <Th numeric className="hidden sm:table-cell">R</Th>
          <Th numeric>Net P&L</Th>
          <Th className="w-10" aria-label="Edit" />
        </tr>
      </thead>
      <tbody>
        {rows.map((u) => (
          <Tr key={u.key}>
            <Td className="tabular whitespace-nowrap text-ink-2">{formatDate(u.openedAt, { locale, timeZone, withTime: true })}</Td>
            <Td>
              <div className="flex flex-col">
                <span className="flex items-center gap-1.5 font-medium text-ink">
                  {u.instrument}
                  <Badge tone={u.direction === 'BUY' ? 'positive' : u.direction === 'SELL' ? 'negative' : 'neutral'}>{u.direction}</Badge>
                  <Badge tone={OUTCOME_TONE[u.outcome as keyof typeof OUTCOME_TONE] ?? 'neutral'}>{u.outcome.toLowerCase()}</Badge>
                </span>
                <span className="text-[11px] text-muted">
                  {formatNumber(u.volume, { locale, maxDecimals: 4 })} lots
                  {u.positionIds.length > 1 ? ` · ${u.positionIds.length} positions` : ''}
                  {u.closeFills > 1 ? ` · ${u.closeFills} partial closes` : ''}
                  {u.tags.length ? ` · ${u.tags.join(', ')}` : ''}
                </span>
              </div>
            </Td>
            <Td className="hidden text-ink-2 md:table-cell">{[u.strategy, u.session, u.signalSource === 'SIGNAL' ? `signal${u.signalProvider ? `: ${u.signalProvider}` : ''}` : null].filter(Boolean).join(' · ') || '—'}</Td>
            <Td numeric className="hidden sm:table-cell">{u.rMultiple ? `${formatNumber(u.rMultiple, { locale, decimals: 2, signed: true })} R` : '—'}</Td>
            <Td numeric>{u.status === 'OPEN' && u.closeFills === 0 ? <span className="text-muted">open</span> : <Money value={u.netPnl} currency={u.currency} tone="pnl" />}</Td>
            <Td>{u.positionIds.length === 1 ? <TradeDialog options={options} editId={u.positionIds[0]} trigger="icon" /> : null}</Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}
