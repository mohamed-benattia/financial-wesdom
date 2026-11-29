'use client';
import { CloudDownload, Plus, Tags } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { createAssetAction, fetchCryptoPricesAction, fetchFxRatesAction, saveInvestmentOperationAction, setPriceAction } from '@/app/(app)/investments/actions';
import { useFormat } from '@/components/format-context';
import { toLocalInput } from '@/components/operations/operation-form';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { formatDate } from '@/lib/format';
import { parseTyped } from '@/lib/parse';

export interface AssetOption {
  id: string;
  symbol: string;
  name: string;
  currency: string;
  assetClass: string;
  coingeckoId: string | null;
  lastPriceDate: string | null;
}
export interface AccountOption {
  id: string;
  name: string;
  currency: string;
}

type Kind = 'BUY' | 'SELL' | 'OPENING_POSITION' | 'TRANSFER_UNITS' | 'REWARD' | 'SPLIT';
const KIND_LABEL: Record<Kind, string> = {
  BUY: 'Buy',
  SELL: 'Sell',
  OPENING_POSITION: 'Existing position (when tracking starts)',
  TRANSFER_UNITS: 'Move units between my accounts',
  REWARD: 'Staking reward / airdrop',
  SPLIT: 'Split / reverse split',
};

export function InvestmentDialog({ accounts, assets }: { accounts: AccountOption[]; assets: AssetOption[] }) {
  const { timeZone } = useFormat();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>('BUY');
  const [v, setV] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (k: string, value: string) => setV((x) => ({ ...x, [k]: value }));
  const account = accounts.find((a) => a.id === (v.accountId ?? accounts[0]?.id));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const accountId = v.accountId ?? accounts[0]?.id;
    const assetId = v.assetId ?? assets[0]?.id;
    const occurredAt = v.occurredAt ?? toLocalInput(new Date().toISOString(), timeZone);
    let input: Record<string, unknown>;
    switch (kind) {
      case 'BUY':
      case 'SELL':
        input = { kind, accountId, assetId, quantity: v.quantity, price: v.price, fees: v.fees, occurredAt };
        break;
      case 'OPENING_POSITION': {
        let costBasis = v.costBasis;
        if (!costBasis && v.pru) {
          // PRU × quantity = cost basis. An unreadable PRU is reported, never silently dropped.
          const pru = parseTyped(v.pru);
          const quantity = parseTyped(v.quantity);
          if (pru === null || quantity === null) {
            setError('The PRU and the quantity must both be valid numbers to compute the cost basis.');
            return;
          }
          costBasis = pru.times(quantity).toFixed();
        }
        input = { kind, accountId, assetId, quantity: v.quantity, openingValue: v.openingValue, costBasis, occurredAt };
        break;
      }
      case 'TRANSFER_UNITS':
        input = { kind, fromAccountId: accountId, toAccountId: v.toAccountId, assetId, quantitySent: v.quantity, quantityReceived: v.quantityReceived, marketValue: v.marketValue, occurredAt };
        break;
      case 'REWARD':
        input = { kind, accountId, assetId, quantity: v.quantity, fairValue: v.fairValue, occurredAt };
        break;
      case 'SPLIT':
        input = { kind, accountId, assetId, quantityDelta: v.quantityDelta, occurredAt };
        break;
    }
    start(async () => {
      const r = await saveInvestmentOperationAction(input as never);
      if (!r.ok) {
        setError(r.error ?? 'Not saved');
        return;
      }
      toast.success(r.message ?? 'Saved');
      setOpen(false);
      setV({});
    });
  }

  const field = (k: string, label: string, hint?: string) => (
    <Field label={label} htmlFor={`inv-${k}`} {...(hint ? { hint } : {})}>
      <Input id={`inv-${k}`} inputMode="decimal" value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)} />
    </Field>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="primary" onClick={() => setOpen(true)} disabled={accounts.length === 0 || assets.length === 0} title={assets.length === 0 ? 'Add an asset first' : undefined}>
        <Plus /> Buy / sell…
      </Button>
      <DialogContent title="Investment operation" description="Purchases move cash into an asset — they are never expenses. Sales are never income: only the realised gain is performance." wide>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          <Field label="Operation" htmlFor="inv-kind" className="sm:col-span-2">
            <Select id="inv-kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              {Object.entries(KIND_LABEL).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={kind === 'TRANSFER_UNITS' ? 'From account' : 'Account'} htmlFor="inv-account">
            <Select id="inv-account" value={v.accountId ?? accounts[0]?.id ?? ''} onChange={(e) => set('accountId', e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currency})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Asset" htmlFor="inv-asset">
            <Select id="inv-asset" value={v.assetId ?? assets[0]?.id ?? ''} onChange={(e) => set('assetId', e.target.value)}>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.symbol} — {a.name}
                </option>
              ))}
            </Select>
          </Field>
          {kind === 'TRANSFER_UNITS' ? (
            <Field label="To account" htmlFor="inv-to">
              <Select id="inv-to" value={v.toAccountId ?? ''} onChange={(e) => set('toAccountId', e.target.value)} required>
                <option value="" disabled>
                  Choose…
                </option>
                {accounts
                  .filter((a) => a.id !== (v.accountId ?? accounts[0]?.id))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </Select>
            </Field>
          ) : null}
          {kind !== 'SPLIT' ? field('quantity', kind === 'TRANSFER_UNITS' ? 'Units sent' : 'Quantity') : field('quantityDelta', 'Change in units (e.g. +10 for 2-for-1 on 10 units, −20 for 1-for-3 on 30)')}
          {kind === 'BUY' || kind === 'SELL' ? (
            <>
              {field('price', `Price per unit (${account?.currency ?? ''})`)}
              {field('fees', `Fees (${account?.currency ?? ''})`, kind === 'BUY' ? 'Added to the cost basis (PMP)' : 'Deducted from proceeds')}
            </>
          ) : null}
          {kind === 'OPENING_POSITION' ? (
            <>
              {field('openingValue', `Value when tracking starts (${account?.currency ?? ''})`, 'Market value — your starting capital')}
              {field('pru', 'Average purchase price (PRU), optional', 'Used for unrealised P&L since purchase')}
            </>
          ) : null}
          {kind === 'TRANSFER_UNITS' ? (
            <>
              {field('quantityReceived', 'Units received (if a network fee was taken)')}
              {field('marketValue', `Market value moved (${account?.currency ?? ''})`)}
            </>
          ) : null}
          {kind === 'REWARD' ? field('fairValue', `Fair value received (${account?.currency ?? ''})`, 'Income now, cost basis later') : null}
          <Field label="Date & time" htmlFor="inv-at">
            <Input id="inv-at" type="datetime-local" value={v.occurredAt ?? toLocalInput(new Date().toISOString(), timeZone)} onChange={(e) => set('occurredAt', e.target.value)} />
          </Field>
          {error ? <p className="rounded-lg bg-negative-soft px-3 py-2 text-sm text-negative sm:col-span-2" role="alert">{error}</p> : null}
          <div className="flex justify-end sm:col-span-2">
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? 'Saving…' : 'Record'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AssetDialog() {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<Record<string, string>>({ assetClass: 'ETF', currency: 'EUR' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const set = (k: string, value: string) => setV((x) => ({ ...x, [k]: value }));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button onClick={() => setOpen(true)}>
        <Tags /> New asset
      </Button>
      <DialogContent title="New asset" description="A stock, ETF, fund (e.g. Amundi Actions Internationales ESR-F), crypto…">
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await createAssetAction(v);
              if (!r.ok) {
                setErrors(r.fields ?? {});
                toast.error(r.error ?? 'Not saved');
                return;
              }
              toast.success(r.message ?? 'Saved');
              setOpen(false);
            });
          }}
        >
          <Field label="Symbol" htmlFor="as-symbol" error={errors.symbol ?? null}>
            <Input id="as-symbol" value={v.symbol ?? ''} onChange={(e) => set('symbol', e.target.value)} placeholder="BTC, GEHC, CW8…" required />
          </Field>
          <Field label="Name" htmlFor="as-name">
            <Input id="as-name" value={v.name ?? ''} onChange={(e) => set('name', e.target.value)} required />
          </Field>
          <Field label="Class" htmlFor="as-class">
            <Select id="as-class" value={v.assetClass} onChange={(e) => set('assetClass', e.target.value)}>
              {['STOCK', 'ETF', 'FUND', 'CRYPTO', 'BOND', 'CASH_EQUIVALENT', 'COMMODITY', 'REAL_ESTATE', 'OTHER'].map((c) => (
                <option key={c} value={c}>
                  {c.replace('_', ' ').toLowerCase()}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Price currency" htmlFor="as-ccy" hint="The currency its price is quoted in">
            <Input id="as-ccy" value={v.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} required />
          </Field>
          <Field label="ISIN (optional)" htmlFor="as-isin">
            <Input id="as-isin" value={v.isin ?? ''} onChange={(e) => set('isin', e.target.value)} />
          </Field>
          <Field label="CoinGecko id (crypto, optional)" htmlFor="as-cg" hint="e.g. bitcoin, ethereum, solana — enables one-click price updates">
            <Input id="as-cg" value={v.coingeckoId ?? ''} onChange={(e) => set('coingeckoId', e.target.value)} />
          </Field>
          <div className="flex justify-end sm:col-span-2">
            <Button type="submit" variant="primary" disabled={pending}>
              Add asset
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function PricesDialog({ assets }: { assets: AssetOption[] }) {
  const { locale, timeZone } = useFormat();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [date, setDate] = useState(() => toLocalInput(new Date().toISOString(), timeZone).slice(0, 10));
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      let saved = 0;
      for (const [assetId, price] of Object.entries(values)) {
        if (!price.trim()) continue;
        const r = await setPriceAction({ assetId, date, price });
        if (!r.ok) {
          toast.error(r.error ?? 'Not saved');
          return;
        }
        saved++;
      }
      toast.success(`${saved} price(s) saved`);
      setValues({});
      setOpen(false);
    });
  const fetchOnline = (fn: () => Promise<{ ok?: boolean; message?: string; error?: string }>) =>
    start(async () => {
      const r = await fn();
      if (r.ok) toast.success(r.message ?? 'Done');
      else toast.error(r.error ?? 'Failed');
    });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button onClick={() => setOpen(true)}>
        <CloudDownload /> Update prices
      </Button>
      <DialogContent title="Update prices" description="Manual prices always work. Online sources are optional and only used when you click them." wide>
        <div className="mb-4 flex flex-wrap gap-2">
          <Button size="sm" disabled={pending} onClick={() => fetchOnline(fetchCryptoPricesAction)}>
            Fetch crypto prices (CoinGecko)
          </Button>
          <Button size="sm" disabled={pending} onClick={() => fetchOnline(fetchFxRatesAction)}>
            Fetch exchange rates (ECB, 90 days)
          </Button>
        </div>
        <Field label="Price date" htmlFor="pr-date">
          <Input id="pr-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-44" />
        </Field>
        <ul className="mt-3 divide-y divide-line">
          {assets.map((a) => (
            <li key={a.id} className="grid grid-cols-[1fr_auto_10rem] items-center gap-3 py-2 text-sm">
              <span>
                <span className="font-medium">{a.symbol}</span> <span className="text-xs text-muted">{a.name}</span>
              </span>
              <span className="text-xs text-muted">last: {a.lastPriceDate ? formatDate(a.lastPriceDate, { locale }) : 'never'}</span>
              <Input aria-label={`${a.symbol} price`} inputMode="decimal" placeholder={a.currency} value={values[a.id] ?? ''} onChange={(e) => setValues((x) => ({ ...x, [a.id]: e.target.value }))} />
            </li>
          ))}
        </ul>
        <div className="mt-4 flex justify-end">
          <Button variant="primary" onClick={save} disabled={pending}>
            Save prices
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
