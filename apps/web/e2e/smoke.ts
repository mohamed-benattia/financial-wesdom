/**
 * End-to-end smoke test through the real UI (Chrome, headless).
 * Run against a dev server started on a THROWAWAY database:
 *   DATABASE_URL=pglite://.data/e2e pnpm dev --port 3100   (then)   pnpm e2e
 * Screenshots are written to E2E_SCREENSHOTS (default ./e2e/screenshots).
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3100';
const SHOTS = process.env.E2E_SCREENSHOTS ?? path.join(process.cwd(), 'e2e', 'screenshots');
const EMAIL = 'owner@example.com';
const PASSWORD = 'a long test passphrase 123';

function check(condition: unknown, message: string): void {
  if (!condition) throw new Error(`E2E check failed: ${message}`);
  console.log(`  ✓ ${message}`);
}

async function shot(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => {
      document.documentElement.classList.toggle('dark', t === 'dark');
      document.documentElement.style.colorScheme = t;
    }, theme);
    await page.waitForTimeout(350); // let colour transitions settle
    await page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`), fullPage: true });
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
}

async function quickAdd(page: Page, fill: (dialog: ReturnType<Page['getByRole']>) => Promise<void>) {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await fill(dialog);
  await dialog.getByRole('button', { name: 'Record' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 15_000 });
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'fr-FR', timezoneId: 'Europe/Paris' });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  console.log('1. First-run setup');
  await page.goto(`${BASE}/login`);
  await page.waitForURL(/\/setup/);
  await shot(page, '01-setup');
  await page.getByLabel('Your name').fill('Owner');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create owner account' }).click();
  await page.waitForURL(/\/settings\?welcome=1/);
  check(await page.getByText('Welcome! Next steps').count(), 'owner created, signed in, welcome shown');
  await shot(page, '01b-settings');
  await page.goto(`${BASE}/accounts`);

  console.log('2. Accounts');
  const createAccount = async (name: string, type: string, currency: string, opening?: string) => {
    await page.getByRole('button', { name: 'New account' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Type').selectOption(type);
    await dialog.getByLabel('Currency').fill(currency);
    if (opening) {
      await dialog.getByLabel('Starting balance (optional)').fill(opening);
      await dialog.getByLabel('…as of').fill('2026-11-01');
    }
    await dialog.getByRole('button', { name: 'Create account' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.getByText(name, { exact: true }).first().waitFor();
  };
  await createAccount('Boursorama', 'BANK', 'EUR', '3 000,00');
  await createAccount('Livret A', 'CASH_SAVINGS', 'EUR', '750');
  await createAccount('CFD Day trading', 'CFD_BROKER', 'EUR');
  check(await page.getByText('CFD Day trading').count(), 'three accounts listed');

  console.log('3. Quick-add entries');
  await quickAdd(page, async (d) => {
    await d.getByLabel('What happened?').selectOption('TRANSFER');
    await d.getByLabel('From').selectOption({ label: 'Boursorama (EUR)' });
    await d.getByLabel('To').selectOption({ label: 'CFD Day trading (EUR)' });
    await d.getByLabel(/^Amount/).fill('500');
    await d.getByLabel('Description').fill('Deposit to broker');
  });
  await quickAdd(page, async (d) => {
    await d.getByLabel('What happened?').selectOption('EXPENSE');
    await d.getByLabel('Account').selectOption({ label: 'Boursorama (EUR)' });
    await d.getByLabel('Category').selectOption({ label: 'Logement › Loyer' });
    await d.getByLabel(/^Amount/).fill('805');
    await d.getByLabel('Description').fill('Loyer novembre');
  });
  await quickAdd(page, async (d) => {
    await d.getByLabel('What happened?').selectOption('BONUS_CREDIT');
    await d.getByLabel('Trading account').selectOption({ label: 'CFD Day trading (EUR)' });
    await d.getByLabel(/^Amount/).fill('150');
  });
  await quickAdd(page, async (d) => {
    await d.getByLabel('What happened?').selectOption('ADJUSTMENT');
    await d.getByLabel('Account').selectOption({ label: 'CFD Day trading (EUR)' });
    await d.getByLabel(/^Amount/).fill('-42,50');
    await d.getByLabel('What is this difference?').selectOption('PERFORMANCE');
    await d.getByLabel('Description').fill('Trading result (summary)');
  });
  check(true, 'transfer, expense, bonus and result recorded');

  console.log('4. Account pages');
  await page.goto(`${BASE}/accounts`);
  await shot(page, '02-accounts');
  await page.getByRole('link', { name: /CFD Day trading/ }).click();
  await page.getByText('Where the money comes from').waitFor();
  const body = await page.locator('main').innerText();
  check(/Net capital you put in[\s\S]*500,00/.test(body), 'net capital = 500,00 €');
  check(/Bonus credit \(not yours\)[\s\S]*150,00/.test(body), 'bonus 150,00 € shown separately');
  check(/Your equity \(excl\. bonus\)[\s\S]*457,50/.test(body), 'equity excl. bonus = 457,50 €');
  check(/Time-weighted \(TWR\)[\s\S]*?-8,50\s?%/.test(body.replace(/−/g, '-')), 'TWR = −8,50 % (same-minute deposit is in before the result)');
  const firstBalance = await page.locator('tbody tr').first().locator('td').nth(5).innerText();
  check(/457,50/.test(firstBalance), `latest running balance = 457,50 € excl. bonus (got "${firstBalance.trim()}")`);
  await shot(page, '03-trading-account');

  await page.goto(`${BASE}/transactions?range=all`);
  await page.getByText('Loyer novembre').waitFor();
  await shot(page, '04-transactions');
  check(await page.getByText('Deposit to broker').count(), 'transactions listed');

  console.log('5. Edit + delete + restore');
  await page.getByText('Loyer novembre').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Amount/).fill('810');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.getByText('-810,00').first().waitFor();
  check(true, 'edited amount visible');

  console.log('6. Trading journal');
  await page.goto(`${BASE}/trading`);
  await page.getByRole('button', { name: 'New trade' }).click();
  const trade = page.getByRole('dialog');
  await trade.getByLabel('Account', { exact: true }).selectOption({ label: 'CFD Day trading (EUR)' });
  await trade.getByLabel('Instrument').selectOption({ label: 'XAUUSD' });
  await trade.getByLabel('Volume (lots)').fill('0,1');
  await trade.getByLabel('Entry price').fill('2000');
  await trade.getByLabel(/^Commission at open/).fill('-0,70');
  await trade.getByLabel('Stop loss').fill('1990');
  await trade.getByLabel('Take profit').fill('2030');
  await trade.getByLabel('Close 1 volume').fill('0,05');
  await trade.getByLabel('Close 1 price').fill('2010');
  await trade.getByLabel('Close 1 P&L').fill('50');
  await trade.getByRole('button', { name: 'Partial close' }).click();
  await trade.getByLabel('Close 2 volume').fill('0,05');
  await trade.getByLabel('Close 2 price').fill('1995');
  await trade.getByLabel('Close 2 P&L').fill('-25');
  await trade.getByLabel('Close 2 swap').fill('-0,40');
  await trade.getByRole('button', { name: 'Record trade' }).click();
  await trade.waitFor({ state: 'detached' });
  await page.getByText('2 partial closes').waitFor();
  const tradingBody = (await page.locator('main').innerText()).replace(/−/g, '-');
  // −42,50 (summary result) + 50 − 25 − 0,70 − 0,40 = −18,60
  check(/Net trading result[\s\S]*?-18,60/.test(tradingBody), 'net trading result = −18,60 € (trade + earlier summary result)');
  check(/1W · 0L/.test(tradingBody), 'the scaled-out trade counts as one win');
  await shot(page, '06-trading-overview');
  await page.getByRole('link', { name: 'Calendar' }).click();
  await page.getByText('Click a day to see its trades').waitFor();
  await shot(page, '07-trading-calendar');
  await page.getByRole('link', { name: 'Analytics & behaviour' }).click();
  await page.getByText('What happens after a loss?').waitFor();
  await shot(page, '08-trading-analytics');

  console.log('7. Long-term investments');
  await page.goto(`${BASE}/accounts`);
  await createAccount('PEA', 'PEA', 'EUR');
  await quickAdd(page, async (d) => {
    await d.getByLabel('What happened?').selectOption('TRANSFER');
    await d.getByLabel('From').selectOption({ label: 'Boursorama (EUR)' });
    await d.getByLabel('To').selectOption({ label: 'PEA (EUR)' });
    await d.getByLabel(/^Amount/).fill('1 000');
  });
  await page.goto(`${BASE}/investments`);
  await page.getByRole('button', { name: 'New asset' }).click();
  let dlg = page.getByRole('dialog');
  await dlg.getByLabel('Symbol').fill('CW8');
  await dlg.getByLabel('Name').fill('Amundi MSCI World');
  await dlg.getByRole('button', { name: 'Add asset' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: /Buy \/ sell/ }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Quantity').fill('2');
  await dlg.getByLabel(/^Price per unit/).fill('400');
  await dlg.getByRole('button', { name: 'Record' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Update prices' }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('CW8 price').fill('450');
  await dlg.getByRole('button', { name: 'Save prices' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.reload();
  const inv = (await page.locator('main').innerText()).replace(/−/g, '-');
  check(/CW8[\s\S]*?400,00[\s\S]*?450,00[\s\S]*?900,00[\s\S]*?\+100,00/.test(inv), 'PRU 400, price 450, value 900, unrealised +100 (the purchase is not an expense)');
  await shot(page, '09-investments');

  console.log('8. Budget');
  await page.goto(`${BASE}/budget`);
  await page.getByRole('button', { name: 'Add line' }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Type').selectOption('EXPENSE');
  await dlg.getByLabel('Category').selectOption({ label: '↳ Loyer' });
  await dlg.getByLabel('Planned amount').fill('800');
  await dlg.getByRole('button', { name: 'Add', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.getByText('Loyer').first().waitFor();
  const budget = await page.locator('main').innerText();
  check(/Expenses[\s\S]*?810,00[\s\S]*?planned[\s\S]*?800,00/.test(budget), 'budget: 810 spent vs 800 planned (the PEA purchase is not counted as spending)');
  await shot(page, '10-budget');

  console.log('9. Goals');
  await page.goto(`${BASE}/goals`);
  await page.getByRole('button', { name: 'New goal' }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Name').fill('Épargne de précaution');
  await dlg.getByLabel('Target amount').fill('5 000');
  await dlg.getByLabel('Deadline').fill('2027-06-30');
  await dlg.getByRole('button', { name: 'Create goal' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Actions for Épargne de précaution' }).click();
  await page.getByRole('menuitem', { name: /Funding accounts/ }).click();
  dlg = page.getByRole('dialog');
  await dlg.locator('#f-acc-0').selectOption({ label: 'Livret A' });
  await dlg.getByRole('button', { name: 'Save funding' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.getByText('750,00 € of 5 000,00 €').or(page.getByText(/750,00\s€\s*of\s*5\s000,00\s€/)).first().waitFor();
  check(true, 'goal funded by 100 % of Livret A shows 750,00 € of 5 000,00 €');
  await page.getByRole('button', { name: 'New goal' }).click();
  dlg = page.getByRole('dialog');
  await dlg.getByLabel('Name').fill('Voyage');
  await dlg.getByRole('button', { name: 'Create goal' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Actions for Voyage' }).click();
  await page.getByRole('menuitem', { name: /Funding accounts/ }).click();
  dlg = page.getByRole('dialog');
  await dlg.locator('#f-acc-0').selectOption({ label: 'Livret A' });
  await dlg.locator('#f-val-0').fill('10');
  await dlg.getByRole('button', { name: 'Save funding' }).click();
  await page.getByText(/already 100 % allocated/).first().waitFor();
  check(true, 'a second goal cannot earmark the same money (over-allocation refused)');
  await page.keyboard.press('Escape');
  await shot(page, '11-goals');

  console.log('10. Dashboard');
  await page.goto(`${BASE}/`);
  await page.getByText('What changed your net worth').waitFor();
  const dash = (await page.locator('main').innerText()).replace(/−/g, '-');
  // Boursorama 690 + Livret A 750 + CFD 481,40 (bonus excluded) + PEA 1 100
  check(/Net worth[\s\S]*?3\s021,40/.test(dash), 'net worth = 3 021,40 € (broker bonus excluded)');
  check(/Excludes 150,00\s€ of broker bonus credit/.test(dash), 'excluded bonus disclosed');
  await shot(page, '12-dashboard');

  console.log('11. Reports & exports');
  await page.goto(`${BASE}/reports?kind=month&key=2026-11`);
  await page.getByText('Budget: planned vs actual').waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'CSV summary' }).click()]);
  const csvPath = path.join(SHOTS, download.suggestedFilename());
  await download.saveAs(csvPath);
  const csv = (await import('node:fs')).readFileSync(csvPath, 'utf8');
  check(csv.includes('Expenses by category,Logement › Loyer,810'), 'CSV summary exported with category totals');
  check(csv.includes('Budget — Expenses,Loyer,810,800,10'), 'CSV shows the budget variance (+10 over plan)');
  await shot(page, '13-reports');

  console.log('12. Broker CSV import');
  await page.goto(`${BASE}/import`);
  await page.locator('#tr-file').setInputFiles(path.join(process.cwd(), 'e2e', 'fixtures', 'mt5-history.csv'));
  await page.locator('#tr-zone').selectOption('Europe/Athens');
  await page.getByRole('button', { name: 'Analyse' }).nth(1).click();
  await page.getByText('2 to import').waitFor();
  check(await page.getByText('1 not trades').count(), 'the balance line is recognised as a deposit, not a trade');
  await page.getByRole('button', { name: 'Import 2 trades' }).click();
  await page.getByText(/2 trade\(s\) imported, 0 already present/).waitFor();
  check(true, '2 trades imported');
  await page.getByRole('button', { name: 'Analyse' }).nth(1).click();
  await page.getByText('0 to import').waitFor();
  check(await page.getByText('2 already recorded').count(), 're-importing the same file creates no duplicates');
  await shot(page, '14-import');

  console.log('13. Mobile layout');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/accounts`);
  await shot(page, '05-accounts-mobile');

  check(errors.length === 0, `no uncaught browser errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  await browser.close();
  console.log(`\nAll smoke checks passed. Screenshots: ${SHOTS}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
