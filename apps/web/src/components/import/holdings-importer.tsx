'use client';
import { CircleCheck, Upload } from 'lucide-react';
import Link from 'next/link';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { analyzeHoldingsAction, commitHoldingsAction } from '@/app/(app)/import/actions';
import { useFormat } from '@/components/format-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { Table, Td, Th, Tr } from '@/components/ui/table';
import { formatDate, formatNumber } from '@/lib/format';
import type { HoldingField, HoldingsAnalysis, HoldingsMapping } from '@/server/importers/holdings-csv';

const FIELDS: Array<{ key: HoldingField; label: string; required?: boolean }> = [
  { key: 'orderNo', label: 'Order no.' },
  { key: 'time', label: 'Time', required: true },
  { key: 'pair', label: 'Pair (ETH/USDT)', required: true },
  { key: 'side', label: 'Type (buy/sell)', required: true },
  { key: 'price', label: 'Price', required: true },
  { key: 'amount', label: 'Amount (coins)', required: true },
  { key: 'orderValue', label: 'Order value (quote coin)' },
  { key: 'fee', label: 'Fee' },
  { key: 'feeCoin', label: 'Fee coin' },
];

const STATUS_TONE = { NEW: 'positive', DUPLICATE: 'neutral', SKIPPED: 'neutral', ERROR: 'negative' } as const;

export function HoldingsImporter({ accounts, defaultTimeZone }: { accounts: Array<{ id: string; name: string; currency: string }>; defaultTimeZone: string }) {
  const { locale, timeZone: displayZone } = useFormat();
  const [file, setFile] = useState<File | null>(null);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [zone, setZone] = useState(defaultTimeZone);
  const [mapping, setMapping] = useState<HoldingsMapping | null>(null);
  const [decimal, setDecimal] = useState<'.' | ','>('.');
  const [dateOrder, setDateOrder] = useState<'YMD' | 'DMY' | 'MDY'>('YMD');
  const [analysis, setAnalysis] = useState<HoldingsAnalysis | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const zones = [...new Set([defaultTimeZone, 'UTC', 'Europe/Athens', 'Europe/London', 'Europe/Paris', 'Asia/Shanghai', 'America/New_York'])];

  const form = (withOptions: boolean) => {
    const f = new FormData();
    f.set('file', file!);
    f.set('options', JSON.stringify({ accountId, timeZone: zone, ...(withOptions && mapping ? { mapping, decimalSeparator: decimal, dateOrder } : {}) }));
    return f;
  };
  const analyze = (withOptions: boolean) =>
    start(async () => {
      if (!file) return;
      const r = await analyzeHoldingsAction(form(withOptions));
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
      const r = await commitHoldingsAction(form(true));
      if (!r.ok) {
        toast.error(r.error ?? 'Import failed');
        return;
      }
      toast.success(r.message ?? 'Imported');
      if (r.fxWarning) toast.warning(r.fxWarning);
      setDone(
        `${r.created} buy/sell(s) imported, ${r.duplicates} already present.${r.assetsCreated?.length ? ` New assets: ${r.assetsCreated.join(', ')} — check their settings.` : ''}${r.fxFetched?.length ? ` Exchange rates fetched from the ECB: ${r.fxFetched.join(', ')}.` : ''}${r.fxWarning ? ` ${r.fxWarning}` : ''}`,
      );
      setAnalysis(null);
    });

  if (accounts.length === 0) return <p className="text-sm text-muted">Create an exchange, broker or crypto account first (Accounts → type “Crypto exchange” or “Stock broker”).</p>;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid items-end gap-3 md:grid-cols-[1fr_1fr_1fr_auto]">
        <Field label="Account" htmlFor="ho-account" hint="Any currency: each buy or sell is booked in the coin it was priced in (USDT, USDC…).">
          <Select id="ho-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.currency})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Order history (.csv)" htmlFor="ho-file">
          <Input id="ho-file" type="file" accept=".csv,.txt,.tsv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <Field label="Time zone of the times in the file" htmlFor="ho-zone" hint="BingX exports Asia/Shanghai time.">
          <Select id="ho-zone" value={zone} onChange={(e) => setZone(e.target.value)}>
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
            <p className="mb-3 text-xs text-muted">
              Detected automatically — check them. Each row is one buy or sell; sells are matched to earlier buys by the investments ledger, never by this import.
            </p>
            <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
              {FIELDS.map((f) => (
                <Field key={f.key} label={`${f.label}${f.required ? ' *' : ''}`} htmlFor={`hmap-${f.key}`}>
                  <Select id={`hmap-${f.key}`} value={mapping[f.key] ?? ''} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value === '' ? null : Number(e.target.value) })}>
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
              <Field label="Decimal separator" htmlFor="hmap-decimal">
                <Select id="hmap-decimal" value={decimal} onChange={(e) => setDecimal(e.target.value as '.' | ',')}>
                  <option value=".">Dot (1234.56)</option>
                  <option value=",">Comma (1234,56)</option>
                </Select>
              </Field>
              <Field label="Date order" htmlFor="hmap-dates">
                <Select id="hmap-dates" value={dateOrder} onChange={(e) => setDateOrder(e.target.value as 'YMD')}>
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
              <Badge>{analysis.counts.SKIPPED} not buys or sells</Badge>
              {analysis.counts.ERROR ? <Badge tone="negative">{analysis.counts.ERROR} with errors (not imported)</Badge> : null}
              {analysis.newAssets.length ? <span className="text-warning">New assets will be created: {analysis.newAssets.join(', ')}</span> : null}
              {analysis.fxMissing ? <span className="text-warning">{analysis.fxMissing} without a {analysis.baseCurrency} rate yet: the ECB rates are fetched when you import.</span> : null}
            </div>
            <div className="max-h-96 overflow-auto rounded-xl border border-line">
              <Table>
                <thead>
                  <tr>
                    <Th>Row</Th>
                    <Th>Status</Th>
                    <Th>Order</Th>
                    <Th>Pair</Th>
                    <Th>Side</Th>
                    <Th numeric>Amount (file)</Th>
                    <Th numeric>Price</Th>
                    <Th numeric>Value ({analysis.baseCurrency})</Th>
                    <Th numeric>Fee (file)</Th>
                    <Th numeric>Units booked</Th>
                    <Th numeric>Fee booked</Th>
                    <Th>Time</Th>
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
                      <Td>{t.orderNo ?? '—'}</Td>
                      <Td>{t.pair ?? '—'}</Td>
                      <Td>{t.side ?? '—'}</Td>
                      <Td numeric>{t.amount ? formatNumber(t.amount, { locale, maxDecimals: 8 }) : '—'}</Td>
                      <Td numeric>{t.price ? formatNumber(t.price, { locale, maxDecimals: 8 }) : '—'}</Td>
                      <Td numeric>{t.baseValue ? formatNumber(t.baseValue, { locale, decimals: 2 }) : '—'}</Td>
                      <Td numeric>{t.fee && t.feeCoin ? `${formatNumber(t.fee, { locale, maxDecimals: 8, signed: true })} ${t.feeCoin}` : '—'}</Td>
                      <Td numeric>{t.quantity ? formatNumber(t.quantity, { locale, maxDecimals: 8 }) : '—'}</Td>
                      <Td numeric>{t.feesQuote && t.quote ? `${formatNumber(t.feesQuote, { locale, maxDecimals: 4 })} ${t.quote}` : '—'}</Td>
                      <Td>{t.at ? formatDate(t.at, { locale, timeZone: displayZone, withTime: true }) : '—'}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            </div>
            {analysis.trades.length > 200 ? <p className="mt-1 text-xs text-muted">Showing the first 200 of {analysis.trades.length} rows.</p> : null}
            <p className="mt-2 text-xs text-muted">
              Each trade stays in the coin it was priced in; its {analysis.baseCurrency} value uses the ECB rate of that day (USDT and USDC count as USD). A buy&apos;s fee taken in the coin you
              bought reduces the units you receive. Times are shown in your time zone ({displayZone}).
            </p>
          </section>
          <div className="flex justify-end">
            <Button variant="primary" size="lg" disabled={pending || analysis.counts.NEW === 0} onClick={commit}>
              {pending ? 'Importing…' : `Import ${analysis.counts.NEW} buy/sell${analysis.counts.NEW === 1 ? '' : 's'}`}
            </Button>
          </div>
        </>
      ) : null}

      {done ? (
        <p className="flex items-center gap-2 rounded-xl border border-positive/30 bg-positive-soft p-4 text-sm text-positive">
          <CircleCheck className="size-4" /> {done}{' '}
          <Link href="/investments" className="text-accent underline">
            Open investments
          </Link>
        </p>
      ) : null}
    </div>
  );
}
