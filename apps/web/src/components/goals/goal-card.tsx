import { AlertTriangle, CircleCheck, CircleDashed, HelpCircle, OctagonAlert, TrendingUp } from 'lucide-react';
import { Money, Pct } from '@/components/money';
import { QualityBadge } from '@/components/quality';
import { Badge } from '@/components/ui/badge';
import { formatDate, formatMonth } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { GoalDTO, GoalFormValues } from '@/server/queries/goals';
import { type FundingAccount, GoalActions } from './goal-dialogs';

const STATUS = {
  ACHIEVED: { label: 'Target reached', tone: 'positive', icon: CircleCheck },
  ON_TRACK: { label: 'On track', tone: 'positive', icon: TrendingUp },
  BEHIND: { label: 'Behind', tone: 'warning', icon: AlertTriangle },
  OVERDUE: { label: 'Deadline passed', tone: 'negative', icon: OctagonAlert },
  NO_PROGRESS: { label: 'No contributions', tone: 'warning', icon: AlertTriangle },
  NO_TARGET: { label: 'No target yet', tone: 'neutral', icon: CircleDashed },
  NO_DEADLINE: { label: 'No deadline', tone: 'neutral', icon: CircleDashed },
  UNKNOWN: { label: 'Value missing', tone: 'negative', icon: HelpCircle },
} as const;

export interface GoalCardContext {
  locale: string;
  forms: Record<string, GoalFormValues>;
  usedElsewhere: Record<string, Record<string, string>>;
  parents: Array<{ id: string; name: string }>;
  accounts: FundingAccount[];
}

export function GoalStatusBadge({ status }: { status: string }) {
  const m = STATUS[status as keyof typeof STATUS] ?? STATUS.UNKNOWN;
  const Icon = m.icon;
  return (
    <Badge tone={m.tone}>
      <Icon /> {m.label}
    </Badge>
  );
}

/** Progress meter: share of the target held today (capped at 100 %). */
export function GoalMeter({ progress, label, small }: { progress: string | null; label: string; small?: boolean }) {
  const pct = progress === null ? 0 : Math.min(100, Math.max(0, Number(progress) * 100));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={progress === null ? undefined : Math.round(pct)}
      aria-valuetext={progress === null ? 'no target' : `${pct.toFixed(0)} %`}
      className={cn('w-full overflow-hidden rounded-full bg-surface-2', small ? 'h-1.5' : 'h-2.5')}
    >
      {progress === null ? null : <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-muted">{label}</dt>
      <dd className="truncate text-sm text-ink">{children}</dd>
    </div>
  );
}

function paceLabel(g: GoalDTO) {
  if (g.pace.source === 'HISTORY') return 'avg. net contributions, last 6 months';
  if (g.pace.source === 'PLANNED') return 'planned (no history yet)';
  return '';
}

function projection(g: GoalDTO, locale: string) {
  if (g.goalStatus === 'ACHIEVED') return 'reached';
  if (g.projectedCompletion) return <span className="capitalize">{formatMonth(g.projectedCompletion.slice(0, 7), locale)}</span>;
  if (g.remaining === null) return '—';
  return <span className="text-warning">not at this pace</span>;
}

function deadline(g: GoalDTO, locale: string) {
  if (!g.targetDate) return 'none';
  const months = g.monthsLeft ?? 0;
  const rel = g.goalStatus === 'OVERDUE' ? 'passed' : months === 0 ? 'this month' : `${months} month${months > 1 ? 's' : ''} left`;
  return (
    <>
      {formatDate(g.targetDate, { locale })} <span className="text-muted">· {rel}</span>
    </>
  );
}

export function GoalCard({ goal: g, ctx }: { goal: GoalDTO; ctx: GoalCardContext }) {
  const form = ctx.forms[g.id]!;
  return (
    <article className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5" aria-labelledby={`goal-${g.id}`}>
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={`goal-${g.id}`} className="truncate text-base font-semibold text-ink">
            {g.name}
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <GoalStatusBadge status={g.goalStatus} />
            {g.status === 'ACHIEVED' ? <Badge tone="accent">completed</Badge> : null}
            <Badge>priority {g.priority}</Badge>
            <QualityBadge quality={g.quality} />
          </div>
        </div>
        <GoalActions goal={form} parents={ctx.parents} accounts={ctx.accounts} usedElsewhere={ctx.usedElsewhere[g.id] ?? {}} />
      </header>

      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm text-ink-2">
            <span className="text-lg font-semibold text-ink">
              <Money value={g.current.value} />
            </span>{' '}
            {g.target !== null ? (
              <>
                of <Money value={g.target} />
              </>
            ) : (
              <span className="text-muted">— no target set</span>
            )}
          </p>
          {g.progress !== null ? <Pct value={g.progress} decimals={0} className="text-sm font-medium text-ink" /> : null}
        </div>
        <GoalMeter progress={g.progress} label={`${g.name}: progress towards the target`} />
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Fact label="Still to save">{g.remaining === null ? '—' : <Money value={g.remaining} />}</Fact>
        <Fact label="Deadline">{deadline(g, ctx.locale)}</Fact>
        <Fact label="Needed per month">{g.requiredMonthly === null ? '—' : <Money value={g.requiredMonthly} />}</Fact>
        <div className="min-w-0">
          <dt className="text-[11px] text-muted">Your pace per month</dt>
          <dd className="text-sm text-ink">
            {g.pace.monthly === null ? '—' : <Money value={g.pace.monthly} />}
            {paceLabel(g) ? <span className="block text-[11px] leading-tight text-muted">{paceLabel(g)}</span> : null}
          </dd>
        </div>
        <Fact label="Projected completion">{projection(g, ctx.locale)}</Fact>
      </dl>

      <div>
        <p className="mb-1.5 text-[11px] text-muted">Funded by</p>
        {g.allocations.length === 0 && g.children.length > 0 && !form.manualAmount ? (
          <p className="text-xs text-ink-2">Through its sub-goals below.</p>
        ) : g.allocations.length === 0 && !form.manualAmount ? (
          <p className="text-xs text-warning">No account linked yet — use “Funding accounts…” to link the accounts that hold this money.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {g.allocations.map((a) => (
              <li key={a.accountId} className="inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-2 py-1 text-xs text-ink-2">
                <span className="font-medium text-ink">{a.accountName}</span>
                <span>{a.mode === 'PERCENT' ? `${a.value} %` : 'fixed'}</span>
                <Money value={a.amount.value} />
                <QualityBadge quality={a.amount.quality} compact />
              </li>
            ))}
            {form.manualAmount ? (
              <li className="inline-flex items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1 text-xs text-warning">
                outside tracked accounts <Money value={form.manualAmount} />
              </li>
            ) : null}
          </ul>
        )}
      </div>

      {g.children.length ? (
        <div className="border-t border-line pt-3">
          <p className="mb-2 text-[11px] text-muted">Sub-goals (included above)</p>
          <ul className="flex flex-col gap-3">
            {g.children.map((c) => (
              <li key={c.id} className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-medium text-ink">{c.name}</span>
                    <GoalStatusBadge status={c.goalStatus} />
                  </div>
                  <div className="flex items-center gap-2 text-xs text-ink-2">
                    <span>
                      <Money value={c.current.value} />
                      {c.target !== null ? (
                        <>
                          {' '}
                          / <Money value={c.target} />
                        </>
                      ) : null}
                    </span>
                    <GoalActions goal={ctx.forms[c.id]!} parents={ctx.parents} accounts={ctx.accounts} usedElsewhere={ctx.usedElsewhere[c.id] ?? {}} />
                  </div>
                </div>
                <GoalMeter progress={c.progress} label={`${c.name}: progress`} small />
                <p className="text-[11px] text-muted">
                  {c.targetDate ? `by ${formatDate(c.targetDate, { locale: ctx.locale })}` : 'no deadline'}
                  {c.requiredMonthly !== null && c.goalStatus !== 'ACHIEVED' ? (
                    <>
                      {' '}
                      · needs <Money value={c.requiredMonthly} />/month
                    </>
                  ) : null}
                  {c.allocations.length ? ` · ${c.allocations.map((a) => `${a.accountName} ${a.mode === 'PERCENT' ? `${a.value} %` : 'fixed'}`).join(', ')}` : ' · no account linked'}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {g.notes ? <p className="line-clamp-3 whitespace-pre-line text-xs text-muted">{g.notes}</p> : null}
    </article>
  );
}
