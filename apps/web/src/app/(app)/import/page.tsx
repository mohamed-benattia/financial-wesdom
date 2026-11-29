import { HoldingsImporter } from '@/components/import/holdings-importer';
import { ImportHistory } from '@/components/import/import-history';
import { TradesImporter } from '@/components/import/trades-importer';
import { WorkbookImporter } from '@/components/import/workbook-importer';
import { PageHeader } from '@/components/page';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { readContext } from '@/server/auth/dal';
import { listImports } from '@/server/importers/workbook-commit';
import { loadEntryOptions } from '@/server/queries/options';
import { HOLDING_ACCOUNT_TYPES } from '@/server/services/investments';
import { getSettings } from '@/server/services/reference';

export const metadata = { title: 'Import' };

export default async function ImportPage() {
  const ctx = await readContext();
  const [options, settings, batches] = await Promise.all([loadEntryOptions(ctx.db), getSettings(ctx.db), listImports(ctx.db)]);
  return (
    <>
      <PageHeader title="Import" description="Bring historical data in safely: everything is previewed first, inconsistencies are reported, nothing is duplicated, and each import can be rolled back." />
      <Card className="mb-6">
        <CardHeader title="Budget workbook (Excel)" description="Monthly plans and actuals, goals and recurring costs from your Budget_Objectifs workbook. Formulas are never imported as data." />
        <CardBody>
          <WorkbookImporter
            categories={options.categories.filter((c) => !c.systemKey).map((c) => ({ id: c.id, name: c.name, nature: c.nature, parentId: c.parentId }))}
            accounts={options.accounts.map((a) => ({ id: a.id, name: a.name }))}
            ledgerStartDate={settings.ledgerStartDate}
          />
        </CardBody>
      </Card>
      <Card className="mb-6">
        <CardHeader title="Broker trade history (CSV)" description="MetaTrader 4/5, cTrader or any broker export: one row per trade. Previewed first; already-recorded trades (same ticket) are skipped; balance/credit lines are never treated as profits." />
        <CardBody>
          <TradesImporter accounts={options.accounts.filter((a) => a.isTrading).map((a) => ({ id: a.id, name: a.name }))} defaultTimeZone={settings.timeZone} />
        </CardBody>
      </Card>
      <Card className="mb-6">
        <CardHeader title="Broker buys & sells (CSV)" description="Spot, stock or crypto exchange history: one row per buy or sell, e.g. BingX spot. Each row is booked as an independent purchase or sale; sells are matched to earlier buys automatically (FIFO / average cost), so buys and sells never need pairing." />
        <CardBody>
          <HoldingsImporter
            accounts={options.accounts.filter((a) => (HOLDING_ACCOUNT_TYPES as readonly string[]).includes(a.type)).map((a) => ({ id: a.id, name: a.name, currency: a.currency }))}
            defaultTimeZone={settings.timeZone}
          />
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Import history" />
        <CardBody>
          <ImportHistory batches={batches.map((b) => ({ id: b.id, kind: b.kind, filename: b.filename, status: b.status, createdAt: b.createdAt.toISOString(), summary: b.summary }))} />
        </CardBody>
      </Card>
    </>
  );
}
