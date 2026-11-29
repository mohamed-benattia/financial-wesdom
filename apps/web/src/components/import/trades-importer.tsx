'use client';
import { CircleCheck, Upload } from 'lucide-react';
import Link from 'next/link';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { analyzeTradesAction, commitTradesAction } from '@/app/(app)/import/actions';
import { useFormat } from '@/components/format-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatDate, formatNumber } from '@/lib/format';
import type { ColumnMapping, TradeField, TradesAnalysis } from '@/server/importers/trades-csv';

const FIELDS: Array<{ key: TradeField; label: string; required?: boolean }> = [
  { key: 'ticket', label: 'Ticket / position id' },
  { key: 'symbol', label: 'Symbol', required: true },
  { key: 'direction', label: 'Type (buy/sell)', required: true },
  { key: 'volume', label: 'Volume (lots)', required: true },
  { key: 'openTime', label: 'Open time', required: true },
  { key: 'openPrice', label: 'Open price', required: true },
  { key: 'closeTime', label: 'Close time' },
  { key: 'closePrice', label: 'Close price' },
  { key: 'profit', label: 'Profit (gross)' },
  { key: 'commission', label: 'Commission' },
  { key: 'swap', label: 'Swap' },
  { key: 'stopLoss', label: 'Stop loss' },
  { key: 'takeProfit', label: 'Take profit' },
  { key: 'comment', label: 'Comment' },
];

const STATUS_TONE = { NEW: 'positive', DUPLICATE: 'neutral', SKIPPED: 'neutral', ERROR: 'negative' } as const;

export function TradesImporter({ accounts, defaultTimeZone }: { accounts: Array<{ id: string; name: string }>; defaultTimeZone: string }) {
  const { locale, timeZone: displayZone } = useFormat();
  const [file, setFile] = useState<File | null>(null);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [zone, setZone] = useState(defaultTimeZone);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [decimal, setDecimal] = useState<'.' | ','>('.');
  const [dateOrder, setDateOrder] = useState<'YMD' | 'DMY' | 'MDY'>('YMD');
  const [analysis, setAnalysis] = useState<TradesAnalysis | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const zones = [...new Set([defaultTimeZone, 'UTC', 'Europe/Athens', 'Europe/London', 'Europe/Paris', 'America/New_York'])];

  const form = (withOptions: boolean) => {
    const f = new FormData();
    f.set('file', file!);
    f.set('options', JSON.stringify({ accountId, timeZone: zone, ...(withOptions && mapping ? { mapping, decimalSeparator: decimal, dateOrder } : {}) }));
    return f;
  };
  const analyze = (withOptions: boolean) =>
    start(async () => {
      if (!file) return;
      const r = await analyzeTradesAction(form(withOptions));
      if (!r.ok || !r.analysis) {
        toast.error(r.error ?? 'Could not read the file');
        return;
      }
      setAnalysis(r.analysis);
      setMapping(r.analysis.mapping);
      if (!withOptions) {
        setDecimal(r.analysis.detected.decimalSeparator);
        setDateOrder(r.analysis.detected.dateOrder);
      }
      setDone(null);
    });
  const commit = () =>
    start(async () => {
      const r = await commitTradesAction(form(true));
      if (!r.ok) {
        toast.error(r.error ?? 'Import failed');
        return;
      }
      toast.success(r.message ?? 'Imported');
      setDone(`${r.created} trade(s) imported, ${r.duplicates} already present.${r.instrumentsCreated?.length ? ` New instruments: ${r.instrumentsCreated.join(', ')} — check their settings.` : ''}`);
      setAnalysis(null);
    });

  if (accounts.length === 0) return <p className="text-sm text-muted">Create a trading account first (Accounts → type “CFD / trading broker”).</p>;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid items-end gap-3 md:grid-cols-[1fr_1fr_1fr_auto]">
        <Field label="Trading account" htmlFor="tr-account">
          <Select id="tr-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Trade history (.csv)" htmlFor="tr-file">
          <Input id="tr-file" type="file" accept=".csv,.txt,.tsv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <Field label="Time zone of the times in the file" htmlFor="tr-zone" hint="MetaTrader servers usually run on UTC+2/+3 (Europe/Athens).">
          <Select id="tr-zone" value={zone} onChange={(e) => setZone(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </Select>
        </Field>
        <Button variant="primary" disabled={!file || !accountId || pending} onClick={() => analyze(false)}>
          <Upload /> Analyse
        </Button>
      </div>

      {analysis && mapping ? (
        <>
          <section className="rounded-xl border border-line bg-surface p-4">
            <h3 className="mb-1 text-sm font-semibold text-ink">Columns</h3>
            <p className="mb-3 text-xs text-muted">Detected automatically — check them. Profit is the broker&apos;s gross result; commission and swap are recorded separately.</p>
            <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
              {FIELDS.map((f) => (
                <Field key={f.key} label={`${f.label}${f.required ? ' *' : ''}`} htmlFor={`map-${f.key}`}>
                  <Select id={`map-${f.key}`} value={mapping[f.key] ?? ''} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value === '' ? null : Number(e.target.value) })}>
                    <option value="">— none —</option>
                    {analysis.headers.map((h, i) => {
                      const example = analysis.sample.map((row) => row[i]).find((x) => x);
                      return (
                        <option key={i} value={i}>
                          {h || `column ${i + 1}`} {example ? `(${example.slice(0, 18)})` : ''}
                        </option>
                      );
                    })}
                  </Select>
                </Field>
              ))}
              <Field label="Decimal separator" htmlFor="map-decimal">
                <Select id="map-decimal" value={decimal} onChange={(e) => setDecimal(e.target.value as '.' | ',')}>
                  <option value=".">Dot (1234.56)</option>
                  <option value=",">Comma (1234,56)</option>
                </Select>
              </Field>
              <Field label="Date order" htmlFor="map-dates">
                <Select id="map-dates" value={dateOrder} onChange={(e) => setDateOrder(e.target.value as 'YMD')}>
                  <option value="YMD">Year-month-day</option>
                  <option value="DMY">Day/month/year</option>
                  <option value="MDY">Month/day/year</option>
                </Select>
              </Field>
            </div>
            <div className="mt-3 flex justify-end">
              <Button size="sm" disabled={pending} onClick={() => analyze(true)}>
                Refresh preview
              </Button>
            </div>
          </section>

          <section>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
              <Badge tone="positive">{analysis.counts.NEW} to import</Badge>
              <Badge>{analysis.counts.DUPLICATE} already recorded</Badge>
              <Badge>{analysis.counts.SKIPPED} not trades</Badge>
              {analysis.counts.ERROR ? <Badge tone="negative">{analysis.counts.ERROR} with errors (not imported)</Badge> : null}
              {analysis.unknownSymbols.length ? <span className="text-warning">New instruments will be created: {analysis.unknownSymbols.join(', ')}</span> : null}
            </div>
            <div className="max-h-96 overflow-auto rounded-xl border border-line">
              <Table>
                <thead>
                  <tr>
                    <Th>Row</Th>
                    <Th>Status</Th>
                    <Th>Ticket</Th>
                    <Th>Symbol</Th>
                    <Th>Side</Th>
                    <Th numeric>Volume</Th>
                    <Th>Opened</Th>
                    <Th>Closed</Th>
                    <Th numeric>Profit</Th>
                    <Th numeric>Comm. + swap</Th>
                  </tr>
                </thead>
                <tbody>
                  {analysis.trades.slice(0, 200).map((t) => (
                    <Tr key={t.row}>
                      <Td className="text-muted">{t.row}</Td>
                      <Td>
                        <Badge tone={STATUS_TONE[t.status]}>{t.status.toLowerCase()}</Badge>
                        {t.message ? <p className="mt-0.5 max-w-64 text-[11px] text-muted">{t.message}</p> : null}
                      </Td>
                      <Td>{t.ticket ?? '—'}</Td>
                      <Td>{t.symbol ?? '—'}</Td>
                      <Td>{t.direction ?? '—'}</Td>
                      <Td numeric>{t.volume ? formatNumber(t.volume, { locale, maxDecimals: 4 }) : '—'}</Td>
                      <Td>{t.openAt ? formatDate(t.openAt, { locale, timeZone: displayZone, withTime: true }) : '—'}</Td>
                      <Td>{t.closeAt ? formatDate(t.closeAt, { locale, timeZone: displayZone, withTime: true }) : t.status === 'NEW' || t.status === 'DUPLICATE' ? 'still open' : '—'}</Td>
                      <Td numeric>{t.profit ? formatNumber(t.profit, { locale, decimals: 2, signed: true }) : '—'}</Td>
                      <Td numeric>{t.costs ? formatNumber(t.costs, { locale, decimals: 2, signed: true }) : '—'}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </div>
            {analysis.trades.length > 200 ? <p className="mt-1 text-xs text-muted">Showing the first 200 of {analysis.trades.length} rows.</p> : null}
            <p className="mt-2 text-xs text-muted">Times are shown in your time zone ({displayZone}). Deposits, withdrawals and bonuses in the file are never imported as trades.</p>
          </section>
          <div className="flex justify-end">
            <Button variant="primary" size="lg" disabled={pending || analysis.counts.NEW === 0} onClick={commit}>
              {pending ? 'Importing…' : `Import ${analysis.counts.NEW} trade${analysis.counts.NEW === 1 ? '' : 's'}`}
            </Button>
          </div>
        </>
      ) : null}

      {done ? (
        <p className="flex items-center gap-2 rounded-xl border border-positive/30 bg-positive-soft p-4 text-sm text-positive">
          <CircleCheck className="size-4" /> {done}{' '}
          <Link href="/trading" className="text-accent underline">
            Open the journal
          </Link>
        </p>
      ) : null}
    </div>
  );
}
