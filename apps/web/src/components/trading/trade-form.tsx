'use client';
import { cfdPnl, dec } from '@fcc/engine';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { deletePositionAction, loadPositionAction, savePositionAction } from '@/app/(app)/trading/actions';
import { useFormat } from '@/components/format-context';
import { toLocalInput } from '@/components/operations/operation-form';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { parseTyped } from '@/lib/parse';
import { cn } from '@/lib/utils';
import type { TradingOptions } from '@/server/queries/trading-options';

interface CloseRow {
  at: string;
  volume: string;
  price: string;
  pnl: string;
  commission: string;
  swap: string;
}

interface TradeDraft {
  accountId: string;
  instrumentId: string;
  direction: 'BUY' | 'SELL';
  openAt: string;
  volume: string;
  entryPrice: string;
  openCommission: string;
  stopLoss: string;
  takeProfit: string;
  closes: CloseRow[];
  closeReason: string;
  brokerTicket: string;
  notes: string;
  existingIdeaId: string;
  // plan & review
  strategyName: string;
  session: string;
  signalSource: string;
  signalProvider: string;
  bias: string;
  plannedEntry: string;
  plannedStop: string;
  plannedTarget: string;
  plannedRisk: string;
  tagIds: string[];
  followedPlan: string;
  executionRating: string;
  thesis: string;
  review: string;
  emotions: string;
}

const SESSIONS = ['Asia', 'London', 'New York', 'London/NY overlap', 'Other'];

function emptyClose(at: string): CloseRow {
  return { at, volume: '', price: '', pnl: '', commission: '', swap: '' };
}

export function TradeDialog({ options, editId, trigger }: { options: TradingOptions; editId?: string; trigger?: 'button' | 'icon' }) {
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState<TradeDraft | null>(null);
  const { timeZone } = useFormat();

  async function openDialog() {
    if (editId) {
      const r = await loadPositionAction(editId);
      if (!r) {
        toast.error('Trade not found');
        return;
      }
      const opens = r.fills.filter((f) => f.side === 'OPEN');
      const closes = r.fills.filter((f) => f.side === 'CLOSE');
      const idea = r.idea;
      setInitial({
        accountId: r.position.accountId,
        instrumentId: r.position.instrumentId,
        direction: r.position.direction as 'BUY' | 'SELL',
        openAt: toLocalInput(opens[0]!.at, timeZone),
        volume: opens.reduce((a, f) => a.plus(f.volume), dec(0)).toFixed(),
        entryPrice: opens[0]!.price,
        openCommission: opens.reduce((a, f) => a.plus(f.commission ?? '0'), dec(0)).toFixed(),
        stopLoss: r.position.stopLoss ?? '',
        takeProfit: r.position.takeProfit ?? '',
        closes: closes.map((f) => ({ at: toLocalInput(f.at, timeZone), volume: f.volume, price: f.price, pnl: f.pnl ?? '', commission: f.commission ?? '', swap: f.swap ?? '' })),
        closeReason: r.position.closeReason ?? '',
        brokerTicket: r.position.brokerTicket ?? '',
        notes: r.position.notes ?? '',
        existingIdeaId: '',
        strategyName: '',
        session: idea?.session ?? '',
        signalSource: idea?.signalSource ?? '',
        signalProvider: idea?.signalProvider ?? '',
        bias: idea?.bias ?? '',
        plannedEntry: idea?.plannedEntry ?? '',
        plannedStop: idea?.plannedStop ?? '',
        plannedTarget: idea?.plannedTarget ?? '',
        plannedRisk: idea?.plannedRisk ?? '',
        tagIds: r.ideaTags,
        followedPlan: idea?.followedPlan === true ? 'yes' : idea?.followedPlan === false ? 'no' : '',
        executionRating: idea?.executionRating ? String(idea.executionRating) : '',
        thesis: idea?.thesis ?? '',
        review: idea?.review ?? '',
        emotions: idea?.emotions ?? '',
      });
    } else {
      const now = toLocalInput(new Date().toISOString(), timeZone);
      setInitial({
        accountId: options.accounts[0]?.id ?? '',
        instrumentId: options.instruments.find((i) => i.symbol === 'XAUUSD')?.id ?? options.instruments[0]?.id ?? '',
        direction: 'BUY',
        openAt: now,
        volume: '',
        entryPrice: '',
        openCommission: '',
        stopLoss: '',
        takeProfit: '',
        closes: [emptyClose(now)],
        closeReason: '',
        brokerTicket: '',
        notes: '',
        existingIdeaId: '',
        strategyName: '',
        session: '',
        signalSource: '',
        signalProvider: '',
        bias: '',
        plannedEntry: '',
        plannedStop: '',
        plannedTarget: '',
        plannedRisk: '',
        tagIds: [],
        followedPlan: '',
        executionRating: '',
        thesis: '',
        review: '',
        emotions: '',
      });
    }
    setOpen(true);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger === 'icon' ? (
        <Button size="icon" variant="ghost" aria-label="Edit trade" onClick={() => void openDialog()}>
          <Pencil />
        </Button>
      ) : (
        <Button variant="primary" onClick={() => void openDialog()} disabled={options.accounts.length === 0} title={options.accounts.length === 0 ? 'Create a trading account first' : undefined}>
          <Plus /> New trade
        </Button>
      )}
      <DialogContent title={editId ? 'Edit trade' : 'New trade'} description="One position (ticket). Several positions can share one trade idea." wide>
        {open && initial ? <TradeForm options={options} initial={initial} editId={editId} onDone={() => setOpen(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function TradeForm({ options, initial, editId, onDone }: { options: TradingOptions; initial: TradeDraft; editId?: string; onDone: () => void }) {
  const [d, setD] = useState<TradeDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (patch: Partial<TradeDraft>) => setD((x) => ({ ...x, ...patch }));
  const setClose = (i: number, patch: Partial<CloseRow>) => setD((x) => ({ ...x, closes: x.closes.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));
  const instrument = options.instruments.find((i) => i.id === d.instrumentId);
  const account = options.accounts.find((a) => a.id === d.accountId);

  /** Price-implied P&L in the instrument's quote currency (a hint only; the broker's figure is authoritative). */
  const implied = (c: CloseRow): string | null => {
    try {
      const [volume, entry, exit] = [parseTyped(c.volume), parseTyped(d.entryPrice), parseTyped(c.price)];
      if (!instrument?.contractSize || volume === null || entry === null || exit === null) return null;
      return cfdPnl(d.direction, volume, entry, exit, { contractSize: dec(instrument.contractSize), quoteCurrency: instrument.quoteCurrency }).toFixed(2);
    } catch {
      return null;
    }
  };

  /** null when a typed volume is unreadable (shown as "?", never counted as 0). */
  const closedVolume = useMemo(() => {
    let total = dec(0);
    for (const c of d.closes) {
      if (!c.volume.trim()) continue;
      const v = parseTyped(c.volume);
      if (v === null) return null;
      total = total.plus(v);
    }
    return total;
  }, [d.closes]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const fills = [
      { side: 'OPEN' as const, at: d.openAt, volume: d.volume, price: d.entryPrice, commission: d.openCommission || null },
      ...d.closes
        .filter((c) => c.volume.trim() !== '' || c.price.trim() !== '' || c.pnl.trim() !== '')
        .map((c) => ({ side: 'CLOSE' as const, at: c.at, volume: c.volume, price: c.price, pnl: c.pnl, commission: c.commission || null, swap: c.swap || null })),
    ];
    const hasIdea = [d.strategyName, d.session, d.signalSource, d.bias, d.plannedEntry, d.plannedStop, d.plannedTarget, d.plannedRisk, d.followedPlan, d.executionRating, d.thesis, d.review, d.emotions].some((x) => x) || d.tagIds.length > 0;
    const input = {
      accountId: d.accountId,
      instrumentId: d.instrumentId,
      direction: d.direction,
      ...(d.existingIdeaId ? { ideaId: d.existingIdeaId } : {}),
      ...(hasIdea && !d.existingIdeaId
        ? {
            idea: {
              strategyName: d.strategyName || null,
              session: d.session || null,
              signalSource: (d.signalSource || null) as 'SIGNAL' | 'SELF' | null,
              signalProvider: d.signalProvider || null,
              bias: (d.bias || null) as 'LONG' | 'SHORT' | 'NEUTRAL' | null,
              plannedEntry: d.plannedEntry || null,
              plannedStop: d.plannedStop || null,
              plannedTarget: d.plannedTarget || null,
              plannedRisk: d.plannedRisk || null,
              tagIds: d.tagIds,
              followedPlan: d.followedPlan === 'yes' ? true : d.followedPlan === 'no' ? false : null,
              executionRating: d.executionRating ? Number(d.executionRating) : null,
              thesis: d.thesis || null,
              review: d.review || null,
              emotions: d.emotions || null,
            },
          }
        : {}),
      brokerTicket: d.brokerTicket || null,
      stopLoss: d.stopLoss || null,
      takeProfit: d.takeProfit || null,
      closeReason: (d.closeReason || null) as 'TP' | 'SL' | 'MANUAL' | 'STOP_OUT' | 'OTHER' | null,
      notes: d.notes || null,
      fills,
    };
    start(async () => {
      const res = await savePositionAction({ ...(editId ? { id: editId } : {}), input: input as never });
      if (!res.ok) {
        setError(res.error ?? 'Not saved');
        return;
      }
      toast.success(res.message ?? 'Saved');
      onDone();
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Account" htmlFor="t-account" className="sm:col-span-2">
          <Select id="t-account" value={d.accountId} onChange={(e) => set({ accountId: e.target.value })} required>
            {options.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.currency})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Instrument" htmlFor="t-instrument">
          <Select id="t-instrument" value={d.instrumentId} onChange={(e) => set({ instrumentId: e.target.value })} required>
            {options.instruments.map((i) => (
              <option key={i.id} value={i.id}>
                {i.symbol}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Direction" htmlFor="t-direction">
          <div id="t-direction" className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-surface-2 p-0.5" role="radiogroup">
            {(['BUY', 'SELL'] as const).map((dir) => (
              <button
                key={dir}
                type="button"
                role="radio"
                aria-checked={d.direction === dir}
                onClick={() => set({ direction: dir })}
                className={cn('rounded-md py-1.5 text-xs font-semibold', d.direction === dir ? (dir === 'BUY' ? 'bg-positive text-white' : 'bg-negative text-white') : 'text-ink-2')}
              >
                {dir}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Opened" htmlFor="t-openAt">
          <Input id="t-openAt" type="datetime-local" value={d.openAt} onChange={(e) => set({ openAt: e.target.value })} required />
        </Field>
        <Field label="Volume (lots)" htmlFor="t-volume">
          <Input id="t-volume" inputMode="decimal" value={d.volume} onChange={(e) => set({ volume: e.target.value })} placeholder="0,10" required />
        </Field>
        <Field label="Entry price" htmlFor="t-entry">
          <Input id="t-entry" inputMode="decimal" value={d.entryPrice} onChange={(e) => set({ entryPrice: e.target.value })} required />
        </Field>
        <Field label={`Commission at open (${account?.currency ?? ''})`} htmlFor="t-opencom" hint="Signed, e.g. -3,50">
          <Input id="t-opencom" inputMode="decimal" value={d.openCommission} onChange={(e) => set({ openCommission: e.target.value })} />
        </Field>
        <Field label="Stop loss" htmlFor="t-sl">
          <Input id="t-sl" inputMode="decimal" value={d.stopLoss} onChange={(e) => set({ stopLoss: e.target.value })} />
        </Field>
        <Field label="Take profit" htmlFor="t-tp">
          <Input id="t-tp" inputMode="decimal" value={d.takeProfit} onChange={(e) => set({ takeProfit: e.target.value })} />
        </Field>
        <Field label="Broker ticket" htmlFor="t-ticket">
          <Input id="t-ticket" value={d.brokerTicket} onChange={(e) => set({ brokerTicket: e.target.value })} />
        </Field>
        <Field label="Close reason" htmlFor="t-reason">
          <Select id="t-reason" value={d.closeReason} onChange={(e) => set({ closeReason: e.target.value })}>
            <option value="">—</option>
            <option value="TP">Take profit hit</option>
            <option value="SL">Stop loss hit</option>
            <option value="MANUAL">Closed manually</option>
            <option value="STOP_OUT">Margin stop-out</option>
            <option value="OTHER">Other</option>
          </Select>
        </Field>
      </div>

      <section className="rounded-xl border border-line p-3">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Closes (leave empty while the position is open)</h3>
          <Button type="button" size="sm" variant="ghost" onClick={() => set({ closes: [...d.closes, emptyClose(d.closes.at(-1)?.at ?? d.openAt)] })}>
            <Plus /> Partial close
          </Button>
        </div>
        <div className="flex flex-col gap-3">
          {d.closes.map((c, i) => {
            const hint = implied(c);
            return (
              <div key={i} className="grid gap-2 sm:grid-cols-[1.4fr_0.8fr_1fr_1fr_0.9fr_0.9fr_auto]">
                <Input aria-label={`Close ${i + 1} time`} type="datetime-local" value={c.at} onChange={(e) => setClose(i, { at: e.target.value })} />
                <Input aria-label={`Close ${i + 1} volume`} inputMode="decimal" placeholder="Volume" value={c.volume} onChange={(e) => setClose(i, { volume: e.target.value })} />
                <Input aria-label={`Close ${i + 1} price`} inputMode="decimal" placeholder="Exit price" value={c.price} onChange={(e) => setClose(i, { price: e.target.value })} />
                <div className="flex flex-col">
                  <Input aria-label={`Close ${i + 1} P&L`} inputMode="decimal" placeholder={`P&L (${account?.currency ?? ''})`} value={c.pnl} onChange={(e) => setClose(i, { pnl: e.target.value })} />
                  {hint ? (
                    <button type="button" className="mt-0.5 text-left text-[11px] text-muted hover:text-ink" onClick={() => setClose(i, { pnl: hint })} title="Price-implied P&L in the quote currency — click to use; your broker statement is authoritative">
                      ≈ {hint} {instrument?.quoteCurrency}
                    </button>
                  ) : null}
                </div>
                <Input aria-label={`Close ${i + 1} commission`} inputMode="decimal" placeholder="Commission" value={c.commission} onChange={(e) => setClose(i, { commission: e.target.value })} />
                <Input aria-label={`Close ${i + 1} swap`} inputMode="decimal" placeholder="Swap" value={c.swap} onChange={(e) => setClose(i, { swap: e.target.value })} />
                <Button type="button" size="icon" variant="ghost" aria-label={`Remove close ${i + 1}`} onClick={() => set({ closes: d.closes.filter((_, j) => j !== i) })}>
                  <Trash2 />
                </Button>
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-[11px] text-muted">
          Closed {closedVolume === null ? '?' : closedVolume.toFixed()} of {d.volume || '0'} lots. P&L is the broker-reported realised result (gross, before commission and swap).
        </p>
      </section>

      <details className="rounded-xl border border-line p-3" open={!!editId}>
        <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-muted">Plan & review (the decision behind the trade)</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-4">
          {options.recentIdeas.length && !editId ? (
            <Field label="Part of an existing idea (scaling in)" htmlFor="t-idea" className="sm:col-span-4">
              <Select id="t-idea" value={d.existingIdeaId} onChange={(e) => set({ existingIdeaId: e.target.value })}>
                <option value="">No — this is a new decision</option>
                {options.recentIdeas.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Field label="Strategy / setup" htmlFor="t-strategy">
            <Input id="t-strategy" list="t-strategies" value={d.strategyName} onChange={(e) => set({ strategyName: e.target.value })} />
            <datalist id="t-strategies">
              {options.strategies.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </Field>
          <Field label="Session" htmlFor="t-session">
            <Select id="t-session" value={d.session} onChange={(e) => set({ session: e.target.value })}>
              <option value="">—</option>
              {SESSIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Source" htmlFor="t-source">
            <Select id="t-source" value={d.signalSource} onChange={(e) => set({ signalSource: e.target.value })}>
              <option value="">—</option>
              <option value="SELF">My own analysis</option>
              <option value="SIGNAL">Signal</option>
            </Select>
          </Field>
          <Field label="Signal provider" htmlFor="t-provider">
            <Input id="t-provider" value={d.signalProvider} onChange={(e) => set({ signalProvider: e.target.value })} disabled={d.signalSource !== 'SIGNAL'} />
          </Field>
          <Field label="Initial bias" htmlFor="t-bias" hint="Your directional view before entering">
            <Select id="t-bias" value={d.bias} onChange={(e) => set({ bias: e.target.value })}>
              <option value="">—</option>
              <option value="LONG">Long</option>
              <option value="SHORT">Short</option>
              <option value="NEUTRAL">Neutral</option>
            </Select>
          </Field>
          <Field label="Planned entry" htmlFor="t-pentry">
            <Input id="t-pentry" inputMode="decimal" value={d.plannedEntry} onChange={(e) => set({ plannedEntry: e.target.value })} />
          </Field>
          <Field label="Planned stop" htmlFor="t-pstop">
            <Input id="t-pstop" inputMode="decimal" value={d.plannedStop} onChange={(e) => set({ plannedStop: e.target.value })} />
          </Field>
          <Field label="Planned target" htmlFor="t-ptarget">
            <Input id="t-ptarget" inputMode="decimal" value={d.plannedTarget} onChange={(e) => set({ plannedTarget: e.target.value })} />
          </Field>
          <Field label={`Planned risk (${account?.currency ?? ''})`} htmlFor="t-prisk" hint="Money lost if the stop is hit — enables R multiples">
            <Input id="t-prisk" inputMode="decimal" value={d.plannedRisk} onChange={(e) => set({ plannedRisk: e.target.value })} />
          </Field>
          <Field label="Followed the plan?" htmlFor="t-followed">
            <Select id="t-followed" value={d.followedPlan} onChange={(e) => set({ followedPlan: e.target.value })}>
              <option value="">—</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </Select>
          </Field>
          <Field label="Execution (1–5)" htmlFor="t-rating">
            <Select id="t-rating" value={d.executionRating} onChange={(e) => set({ executionRating: e.target.value })}>
              <option value="">—</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Emotions" htmlFor="t-emotions">
            <Input id="t-emotions" value={d.emotions} onChange={(e) => set({ emotions: e.target.value })} placeholder="calm, impatient, angry after loss…" />
          </Field>
          <div className="sm:col-span-4">
            <p className="mb-1.5 text-xs font-medium text-ink-2">Tags</p>
            <div className="flex flex-wrap gap-1.5">
              {options.tags.map((t) => {
                const on = d.tagIds.includes(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set({ tagIds: on ? d.tagIds.filter((x) => x !== t.id) : [...d.tagIds, t.id] })}
                    className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs', on ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-2')}
                  >
                    <span className="size-2 rounded-full" style={{ background: t.color ?? 'var(--muted)' }} />
                    {t.name}
                  </button>
                );
              })}
            </div>
          </div>
          <Field label="Thesis (why this trade?)" htmlFor="t-thesis" className="sm:col-span-2">
            <Textarea id="t-thesis" value={d.thesis} onChange={(e) => set({ thesis: e.target.value })} />
          </Field>
          <Field label="Review (what happened, what to keep/change)" htmlFor="t-review" className="sm:col-span-2">
            <Textarea id="t-review" value={d.review} onChange={(e) => set({ review: e.target.value })} />
          </Field>
        </div>
      </details>

      <Field label="Notes" htmlFor="t-notes">
        <Textarea id="t-notes" value={d.notes} onChange={(e) => set({ notes: e.target.value })} />
      </Field>

      {error ? <p className="rounded-lg bg-negative-soft px-3 py-2 text-sm text-negative" role="alert">{error}</p> : null}
      <div className="flex items-center justify-between gap-2">
        {editId ? <DeleteTradeButton id={editId} onDone={onDone} /> : <span />}
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : editId ? 'Save trade' : 'Record trade'}
        </Button>
      </div>
    </form>
  );
}

function DeleteTradeButton({ id, onDone }: { id: string; onDone: () => void }) {
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={pending}
      onClick={() => {
        if (!window.confirm('Delete this trade? Its ledger entries are voided (kept in history).')) return;
        start(async () => {
          const r = await deletePositionAction(id);
          if (r.ok) {
            toast.success(r.message ?? 'Deleted');
            onDone();
          } else toast.error(r.error ?? 'Not deleted');
        });
      }}
    >
      <Trash2 /> Delete trade
    </Button>
  );
}
