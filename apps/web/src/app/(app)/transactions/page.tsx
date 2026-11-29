import { PageHeader } from '@/components/page';
import { FilterBar, RANGE_LABEL } from '@/components/transactions/filter-bar';
import { TransactionTable } from '@/components/transactions/transaction-table';
import { Card, CardBody } from '@/components/ui/card';
import { readContext } from '@/server/auth/dal';
import { loadEntryOptions } from '@/server/queries/options';
import { resolveRange } from '@/server/queries/ranges';
import { listTransactions } from '@/server/queries/transactions';
import { getSettings } from '@/server/services/reference';

export const metadata = { title: 'Transactions' };

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await readContext();
  const sp = await searchParams;
  const settings = await getSettings(ctx.db);
  const range = resolveRange(sp.range, ctx.now, settings.timeZone);
  const [options, result] = await Promise.all([
    loadEntryOptions(ctx.db),
    listTransactions(ctx.db, {
      ...range,
      ...(sp.account ? { accountId: sp.account } : {}),
      ...(sp.category ? { categoryId: sp.category } : {}),
      ...(sp.type ? { type: sp.type } : {}),
      ...(sp.q ? { q: sp.q } : {}),
      includeDeleted: sp.deleted === '1',
    }),
  ]);
  return (
    <>
      <PageHeader title="Transactions" description="Every money movement, double-entry. Click a row to edit it; deletions can be undone and everything is audited.">
        <FilterBar options={options} />
      </PageHeader>
      <Card>
        <CardBody className="px-0 sm:px-2">
          <p className="px-3 pb-2 text-xs text-muted">
            {result.total} entr{result.total === 1 ? 'y' : 'ies'} · {RANGE_LABEL[sp.range ?? 'month']}
            {result.truncated ? ' · showing the 300 most recent — narrow the filters to see older ones' : ''}
          </p>
          <TransactionTable rows={result.rows} options={options} emptyText={sp.deleted === '1' ? 'No deleted entries in this period.' : 'Nothing recorded in this period.'} />
        </CardBody>
      </Card>
    </>
  );
}
