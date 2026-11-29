'use client';
import { Archive, ArchiveRestore, Check, Pencil, Plus, ShieldCheck } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import {
  beginTotpAction,
  categoryAction,
  changePasswordAction,
  confirmTotpAction,
  disableTotpAction,
  logoutEverywhereAction,
  saveGeneralSettingsAction,
  tagAction,
} from '@/app/(app)/settings/actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import type { ActionState } from '@/server/actions';

function useAction() {
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const run = (fn: () => Promise<ActionState>, after?: () => void) =>
    start(async () => {
      setErrors({});
      const r = await fn();
      if (r.ok) {
        toast.success(r.message ?? 'Saved');
        after?.();
      } else {
        setErrors(r.fields ?? {});
        toast.error(r.error ?? 'Not saved');
      }
    });
  return { pending, errors, run };
}

export function GeneralSettingsForm({ initial }: { initial: { baseCurrency: string; timeZone: string; locale: string; ledgerStartDate: string | null } }) {
  const [v, setV] = useState({ ...initial, ledgerStartDate: initial.ledgerStartDate ?? '' });
  const { pending, errors, run } = useAction();
  return (
    <form
      className="grid gap-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveGeneralSettingsAction(v));
      }}
    >
      <Field label="Base currency" htmlFor="baseCurrency" error={errors.baseCurrency ?? null} hint="Net worth and reports are expressed in it.">
        <Input id="baseCurrency" value={v.baseCurrency} maxLength={3} onChange={(e) => setV({ ...v, baseCurrency: e.target.value.toUpperCase() })} />
      </Field>
      <Field label="Time zone" htmlFor="timeZone" error={errors.timeZone ?? null} hint="Days, months and the trading calendar use it.">
        <Input id="timeZone" value={v.timeZone} onChange={(e) => setV({ ...v, timeZone: e.target.value })} />
      </Field>
      <Field label="Number & date format" htmlFor="locale" error={errors.locale ?? null}>
        <Select id="locale" value={v.locale} onChange={(e) => setV({ ...v, locale: e.target.value })}>
          <option value="fr-FR">Français (1 234,56 €)</option>
          <option value="en-GB">English UK (€1,234.56)</option>
          <option value="en-US">English US (€1,234.56)</option>
          <option value="de-DE">Deutsch (1.234,56 €)</option>
        </Select>
      </Field>
      <Field
        label="Transaction tracking starts on"
        htmlFor="ledgerStartDate"
        error={errors.ledgerStartDate ?? null}
        hint="Before this date, budgets rely on monthly figures (e.g. the Excel import); from it, on recorded transactions."
      >
        <Input id="ledgerStartDate" type="date" value={v.ledgerStartDate} onChange={(e) => setV({ ...v, ledgerStartDate: e.target.value })} />
      </Field>
      <div className="flex justify-end sm:col-span-2">
        <Button type="submit" variant="primary" disabled={pending}>
          Save
        </Button>
      </div>
    </form>
  );
}

export function SecurityPanel({ totpEnabled }: { totpEnabled: boolean }) {
  const pw = useAction();
  const totp = useAction();
  const [passwords, setPasswords] = useState({ current: '', next: '', confirm: '' });
  const [enrol, setEnrol] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [disablePw, setDisablePw] = useState('');

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          pw.run(() => changePasswordAction(passwords), () => setPasswords({ current: '', next: '', confirm: '' }));
        }}
      >
        <h3 className="text-sm font-semibold">Password</h3>
        <Field label="Current password" htmlFor="pw-current" error={pw.errors.current ?? null}>
          <Input id="pw-current" type="password" autoComplete="current-password" value={passwords.current} onChange={(e) => setPasswords({ ...passwords, current: e.target.value })} required />
        </Field>
        <Field label="New password" htmlFor="pw-next" error={pw.errors._ ?? null} hint="At least 12 characters.">
          <Input id="pw-next" type="password" autoComplete="new-password" minLength={12} value={passwords.next} onChange={(e) => setPasswords({ ...passwords, next: e.target.value })} required />
        </Field>
        <Field label="Confirm" htmlFor="pw-confirm" error={pw.errors.confirm ?? null}>
          <Input id="pw-confirm" type="password" autoComplete="new-password" value={passwords.confirm} onChange={(e) => setPasswords({ ...passwords, confirm: e.target.value })} required />
        </Field>
        <div>
          <Button type="submit" disabled={pw.pending}>
            Change password
          </Button>
        </div>
      </form>

      <div className="flex flex-col gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          Two-factor authentication {totpEnabled ? <Badge tone="positive"><ShieldCheck /> enabled</Badge> : <Badge tone="warning">recommended</Badge>}
        </h3>
        {totpEnabled ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              totp.run(() => disableTotpAction(disablePw), () => setDisablePw(''));
            }}
          >
            <p className="text-sm text-ink-2">Sign-ins require a code from your authenticator app.</p>
            <Field label="Password to disable" htmlFor="totp-disable" error={totp.errors.password ?? null}>
              <Input id="totp-disable" type="password" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} required />
            </Field>
            <div>
              <Button type="submit" variant="danger" disabled={totp.pending}>
                Disable two-factor
              </Button>
            </div>
          </form>
        ) : enrol ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              totp.run(() => confirmTotpAction(code), () => setEnrol(null));
            }}
          >
            <p className="text-sm text-ink-2">Scan with Google Authenticator, 1Password, Authy…, then enter the 6-digit code.</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={enrol.qr} alt="Authenticator QR code" width={180} height={180} className="rounded-lg border border-line bg-white p-2" />
            <p className="break-all font-mono text-xs text-muted">Manual key: {enrol.secret}</p>
            <Field label="Code" htmlFor="totp-code" error={totp.errors.code ?? null}>
              <Input id="totp-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required />
            </Field>
            <div>
              <Button type="submit" variant="primary" disabled={totp.pending}>
                <Check /> Activate
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-ink-2">Protect your financial data with a second factor.</p>
            <Button
              variant="primary"
              disabled={totp.pending}
              onClick={() =>
                void beginTotpAction().then((r) => {
                  if (r.ok && r.secret && r.qr) setEnrol({ secret: r.secret, qr: r.qr });
                  else toast.error(r.error ?? 'Could not start');
                })
              }
            >
              Set up two-factor
            </Button>
          </div>
        )}
        <form action={logoutEverywhereAction} className="mt-4 border-t border-line pt-4">
          <Button type="submit" variant="ghost" size="sm">
            Sign out on all devices
          </Button>
        </form>
      </div>
    </div>
  );
}

interface CategoryDTO {
  id: string;
  name: string;
  nature: string;
  parentId: string | null;
  systemKey: string | null;
  archived: boolean;
}

const NATURE_LABEL: Record<string, string> = {
  INCOME: 'Income',
  EXPENSE: 'Expenses',
  TAX: 'Taxes',
  EMPLOYER_CONTRIBUTION: 'Employer contributions',
  INVESTMENT_INCOME: 'Investment income',
  INVESTMENT_COST: 'Investment costs',
};

export function CategoryManager({ categories }: { categories: CategoryDTO[] }) {
  const { pending, errors, run } = useAction();
  const [draft, setDraft] = useState({ name: '', nature: 'EXPENSE', parentId: '' });
  const [showArchived, setShowArchived] = useState(false);
  const user = categories.filter((c) => !c.systemKey && (showArchived || !c.archived));
  const topLevel = (nature: string) => user.filter((c) => c.nature === nature && !c.parentId);
  const children = (id: string) => user.filter((c) => c.parentId === id);

  const rename = (c: CategoryDTO) => {
    const name = window.prompt('New name', c.name);
    if (name && name !== c.name) run(() => categoryAction({ kind: 'rename', id: c.id, name }));
  };

  const row = (c: CategoryDTO, depth: number) => (
    <li key={c.id} className="flex items-center justify-between gap-2 py-1.5" style={{ paddingLeft: depth * 20 }}>
      <span className={c.archived ? 'text-sm text-muted line-through' : 'text-sm text-ink'}>{c.name}</span>
      <span className="flex items-center">
        <Button size="icon" variant="ghost" aria-label={`Rename ${c.name}`} onClick={() => rename(c)} disabled={pending}>
          <Pencil />
        </Button>
        <Button size="icon" variant="ghost" aria-label={c.archived ? `Restore ${c.name}` : `Archive ${c.name}`} onClick={() => run(() => categoryAction({ kind: 'archive', id: c.id, archived: !c.archived }))} disabled={pending}>
          {c.archived ? <ArchiveRestore /> : <Archive />}
        </Button>
      </span>
    </li>
  );

  return (
    <div className="flex flex-col gap-5">
      <form
        className="grid items-end gap-3 sm:grid-cols-[1fr_auto_auto_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => categoryAction({ kind: 'create', name: draft.name, nature: draft.nature, parentId: draft.parentId || null }), () => setDraft({ ...draft, name: '' }));
        }}
      >
        <Field label="New category" htmlFor="cat-name" error={errors.name ?? null}>
          <Input id="cat-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Assurance auto" required />
        </Field>
        <Field label="Kind" htmlFor="cat-nature">
          <Select id="cat-nature" value={draft.nature} onChange={(e) => setDraft({ ...draft, nature: e.target.value, parentId: '' })} disabled={!!draft.parentId}>
            {Object.entries(NATURE_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Under (optional)" htmlFor="cat-parent">
          <Select id="cat-parent" value={draft.parentId} onChange={(e) => setDraft({ ...draft, parentId: e.target.value })}>
            <option value="">Top level</option>
            {user
              .filter((c) => !c.parentId && !c.archived)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </Select>
        </Field>
        <Button type="submit" variant="primary" disabled={pending}>
          <Plus /> Add
        </Button>
      </form>
      <div className="grid gap-6 md:grid-cols-2">
        {Object.entries(NATURE_LABEL).map(([nature, label]) => {
          const tops = topLevel(nature);
          if (tops.length === 0) return null;
          return (
            <section key={nature}>
              <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">{label}</h3>
              <ul className="divide-y divide-line">{tops.flatMap((c) => [row(c, 0), ...children(c.id).map((ch) => row(ch, 1))])}</ul>
            </section>
          );
        })}
      </div>
      <label className="flex items-center gap-2 text-xs text-muted">
        <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
      </label>
    </div>
  );
}

export function TagManager({ tags }: { tags: Array<{ id: string; name: string; kind: string; color: string | null; isActive: boolean; description: string | null }> }) {
  const { pending, errors, run } = useAction();
  const [name, setName] = useState('');
  const [kind, setKind] = useState('BEHAVIOR');
  return (
    <div className="flex flex-col gap-4">
      <form
        className="grid items-end gap-3 sm:grid-cols-[1fr_auto_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => tagAction({ kind: 'create', name, tagKind: kind }), () => setName(''));
        }}
      >
        <Field label="New tag" htmlFor="tag-name" error={errors.name ?? null}>
          <Input id="tag-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Late entry" required />
        </Field>
        <Field label="Kind" htmlFor="tag-kind">
          <Select id="tag-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="BEHAVIOR">Behaviour</option>
            <option value="SETUP">Setup</option>
            <option value="GENERAL">General</option>
          </Select>
        </Field>
        <Button type="submit" variant="primary" disabled={pending}>
          <Plus /> Add
        </Button>
      </form>
      <ul className="flex flex-wrap gap-2">
        {tags.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              title={t.isActive ? 'Click to deactivate' : 'Click to reactivate'}
              onClick={() => run(() => tagAction({ kind: 'update', id: t.id, isActive: !t.isActive }))}
              className={`inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-xs ${t.isActive ? 'text-ink' : 'text-muted line-through'}`}
            >
              <span className="size-2 rounded-full" style={{ background: t.color ?? 'var(--muted)' }} />
              {t.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
