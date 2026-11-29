import { readContext } from '@/server/auth/dal';
import { reportXlsx, summaryCsv, transactionsCsv } from '@/server/exports/report-export';
import { loadPortfolio } from '@/server/queries/portfolio';
import { buildReport, reportPeriod } from '@/server/queries/report';
import { listTransactions } from '@/server/queries/transactions';

/** Authenticated downloads: ?format=csv|xlsx&dataset=summary|transactions&kind=&key= */
export async function GET(request: Request): Promise<Response> {
  const ctx = await readContext();
  const url = new URL(request.url);
  const format = url.searchParams.get('format') === 'xlsx' ? 'xlsx' : 'csv';
  const dataset = url.searchParams.get('dataset') === 'transactions' ? 'transactions' : 'summary';
  const pc = await loadPortfolio(ctx.db);
  const { timeZone, locale, baseCurrency } = pc.settings;
  const period = reportPeriod(url.searchParams.get('kind') ?? undefined, url.searchParams.get('key') ?? undefined, ctx.now, timeZone, locale);
  const name = `report-${period.kind}-${period.key}`;
  const headers = (type: string, filename: string) => ({
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  const txs = async () => (await listTransactions(ctx.db, { from: new Date(period.start.getTime() + 1), to: period.end, limit: 1_000_000 })).rows.reverse();

  if (format === 'csv' && dataset === 'transactions') {
    return new Response(transactionsCsv(await txs(), timeZone), { headers: headers('text/csv; charset=utf-8', `transactions-${period.key}.csv`) });
  }
  const report = await buildReport(ctx.db, pc, period, ctx.now);
  if (format === 'csv') return new Response(summaryCsv(report), { headers: headers('text/csv; charset=utf-8', `${name}.csv`) });
  const xlsx = await reportXlsx(report, await txs(), { tz: timeZone, currency: baseCurrency, generatedAt: ctx.now });
  return new Response(new Uint8Array(xlsx), { headers: headers('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${name}.xlsx`) });
}
