import { PageHeader } from '@/components/page';
import { CategoryManager, GeneralSettingsForm, SecurityPanel, TagManager } from '@/components/settings/settings-forms';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { requireUser } from '@/server/auth/dal';
import { getDb } from '@/server/db';
import { listCategories, listTags } from '@/server/services/categories';
import { getSettings } from '@/server/services/reference';

export const metadata = { title: 'Settings' };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const user = await requireUser();
  const db = await getDb();
  const [settings, categories, tags] = await Promise.all([getSettings(db), listCategories(db), listTags(db)]);
  const welcome = (await searchParams).welcome === '1';
  return (
    <>
      <PageHeader title="Settings" description="Preferences, security, categories and trading tags." />
      {welcome ? (
        <div className="mb-6 rounded-xl border border-accent/30 bg-accent-soft px-5 py-4 text-sm text-ink">
          Welcome! Next steps: set the date your transaction tracking starts, enable two-factor authentication, then create your accounts.
        </div>
      ) : null}
      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader title="General" />
          <CardBody>
            <GeneralSettingsForm initial={{ baseCurrency: settings.baseCurrency, timeZone: settings.timeZone, locale: settings.locale, ledgerStartDate: settings.ledgerStartDate }} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Security" description="Single-owner account. Sessions are stored server-side and can be revoked." />
          <CardBody>
            <SecurityPanel totpEnabled={user.totpEnabled} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Categories" description="Unlimited, nested one level. A category's kind (income, expense…) decides how money is interpreted; it is locked once used." />
          <CardBody>
            <CategoryManager categories={categories.map((c) => ({ id: c.id, name: c.name, nature: c.nature, parentId: c.parentId, systemKey: c.systemKey, archived: !!c.archivedAt }))} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Trading tags" description="Label trades with behaviours and setups; analytics break results down by tag. Click a tag to (de)activate it." />
          <CardBody>
            <TagManager tags={tags} />
          </CardBody>
        </Card>
      </div>
    </>
  );
}
