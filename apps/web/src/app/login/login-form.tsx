'use client';
import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';
import { loginAction, setupAction, twoFactorAction } from './actions';

export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(loginAction, {});
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />
      <Field label="Email" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      {state.error ? <p className="text-sm text-negative" role="alert">{state.error}</p> : null}
      <Button variant="primary" type="submit" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</Button>
    </form>
  );
}

export function TwoFactorForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(twoFactorAction, {});
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />
      <Field label="Authentication code" htmlFor="code" hint="6 digits from your authenticator app">
        <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required autoFocus />
      </Field>
      {state.error ? <p className="text-sm text-negative" role="alert">{state.error}</p> : null}
      <Button variant="primary" type="submit" disabled={pending}>{pending ? 'Verifying…' : 'Verify'}</Button>
    </form>
  );
}

export function SetupForm() {
  const [state, action, pending] = useActionState(setupAction, {});
  const f = state.fields ?? {};
  return (
    <form action={action} className="flex flex-col gap-4">
      <Field label="Your name" htmlFor="name">
        <Input id="name" name="name" autoComplete="name" />
      </Field>
      <Field label="Email" htmlFor="email" error={f.email ?? null}>
        <Input id="email" name="email" type="email" autoComplete="username" required />
      </Field>
      <Field label="Password" htmlFor="password" error={f.password ?? null} hint="At least 12 characters. A passphrase is ideal.">
        <Input id="password" name="password" type="password" autoComplete="new-password" minLength={12} required />
      </Field>
      <Field label="Confirm password" htmlFor="confirm" error={f.confirm ?? null}>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
      </Field>
      <Field label="Setup token" htmlFor="setupToken" error={f.setupToken ?? null} hint="The SETUP_TOKEN value from the server environment (not needed for local development).">
        <Input id="setupToken" name="setupToken" type="password" autoComplete="off" />
      </Field>
      {state.error ? <p className="text-sm text-negative" role="alert">{state.error}</p> : null}
      <Button variant="primary" type="submit" disabled={pending}>{pending ? 'Creating…' : 'Create owner account'}</Button>
    </form>
  );
}
