import { GoalCard, type GoalCardContext } from '@/components/goals/goal-card';
import { GoalActions, NewGoalButton } from '@/components/goals/goal-dialogs';
import { Money } from '@/components/money';
import { EmptyState, PageHeader } from '@/components/page';
import { QualityBadge } from '@/components/quality';
import { StatTile } from '@/components/stat-tile';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { formatDate } from '@/lib/format';
import { readContext } from '@/server/auth/dal';
import { goalsOverview } from '@/server/queries/goals';
import { loadPortfolio, valuePortfolio } from '@/server/queries/portfolio';

export const metadata = { title: 'Goals' };

export default async function GoalsPage() {
  const ctx = await readContext();
  const pc = await loadPortfolio(ctx.db);
  const pv = valuePortfolio(pc, ctx.now);
  const o = await goalsOverview(ctx.db, pc, pv, ctx.now);
  const { locale } = pc.settings;
  const cardCtx: GoalCardContext = { locale, forms: o.forms, usedElsewhere: o.usedElsewhere, parents: o.parents, accounts: o.fundingAccounts };

  const active = o.goals.filter((g) => g.status !== 'ACHIEVED');
  const completed = o.goals.filter((g) => g.status === 'ACHIEVED');
  const t = o.totals;

  return (
    <>
      <PageHeader
        title="Goals"
        description="Progress comes from the accounts that hold the money. An account can't be earmarked beyond 100 % across goals, so the same euro never counts twice."
        actions={<NewGoalButton parents={o.parents} />}
      />

      {o.goals.length === 0 && o.archived.length === 0 ? (
        <EmptyState title="No goal yet">Create a goal (wedding, emergency fund, house deposit…), then link the accounts that hold the money. The Excel import can create your workbook's goals for you.</EmptyState>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="Earmarked for goals" value={t.earmarked.value} quality={t.earmarked.quality} info="Current value of the account shares linked to your active goals." />
            <StatTile label="Still to save" value={t.toSave.value} quality={t.toSave.quality} info="Sum of what remains for active goals that have a target." />
            <StatTile label="Needed per month" value={t.needed.value} quality={t.needed.quality} footer={`${t.neededCount} goal${t.neededCount === 1 ? '' : 's'} with a deadline`} info="What the remaining amounts require until each deadline. Goals without a target or deadline, reached, or past their deadline are not included." />
            <StatTile label="Not earmarked" value={t.free.value} quality={t.free.quality} info="Value of open accounts that no goal uses — available for new or under-funded goals." />
          </div>

          {o.quality.issues.length ? (
            <div className="mb-4 flex flex-col gap-1">
              {o.quality.issues.map((i) => (
                <p key={i.message} className="rounded-lg bg-warning-soft px-4 py-2 text-xs text-warning">
                  {i.message}
                </p>
              ))}
            </div>
          ) : null}

          <section aria-label="Active goals" className="mb-8 grid gap-4 xl:grid-cols-2">
            {active.map((g) => (
              <GoalCard key={g.id} goal={g} ctx={cardCtx} />
            ))}
          </section>

          <div className="grid gap-4 xl:grid-cols-2">
            <Card>
              <CardHeader title="Not earmarked" description="Money in open accounts that no goal is using yet." />
              <CardBody>
                {o.unallocated.length === 0 ? (
                  <p className="text-sm text-muted">Every account is fully earmarked.</p>
                ) : (
                  <ul className="divide-y divide-line text-sm">
                    {o.unallocated.map((u) => (
                      <li key={u.accountId} className="flex items-center justify-between gap-2 py-1.5">
                        <span>{u.name}</span>
                        <span className="inline-flex items-center gap-1">
                          <QualityBadge quality={u.value.quality} compact />
                          <Money value={u.value.value} />
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardBody>
            </Card>

            {completed.length || o.archived.length ? (
              <Card>
                <CardHeader title="Completed & archived" description="Completed goals keep their funding; archiving releases it." />
                <CardBody>
                  <ul className="divide-y divide-line text-sm">
                    {completed.map((g) => (
                      <li key={g.id} className="flex items-center justify-between gap-2 py-1.5">
                        <span>
                          {g.name} <span className="text-xs text-muted">· completed · <Money value={g.current.value} /></span>
                        </span>
                        <GoalActions goal={o.forms[g.id]!} parents={o.parents} accounts={o.fundingAccounts} usedElsewhere={o.usedElsewhere[g.id] ?? {}} />
                      </li>
                    ))}
                    {o.archived.map((g) => (
                      <li key={g.id} className="flex items-center justify-between gap-2 py-1.5 text-ink-2">
                        <span>
                          {g.name}{' '}
                          <span className="text-xs text-muted">
                            · archived{g.target ? <> · target <Money value={g.target} /></> : null}
                            {g.targetDate ? ` · ${formatDate(g.targetDate, { locale })}` : ''}
                          </span>
                        </span>
                        <GoalActions goal={o.forms[g.id]!} parents={o.parents} accounts={o.fundingAccounts} usedElsewhere={o.usedElsewhere[g.id] ?? {}} />
                      </li>
                    ))}
                  </ul>
                </CardBody>
              </Card>
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
