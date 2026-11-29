import { redirect } from 'next/navigation';
import { getSession } from '@/server/auth/dal';
import { needsSetup } from '@/server/auth/service';
import { getDb } from '@/server/db';
import { AuthCard } from './auth-card';
import { LoginForm } from './login-form';

export const metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (await needsSetup(await getDb())) redirect('/setup');
  const session = await getSession();
  if (session && !session.pendingTotp) redirect('/');
  const { next } = await searchParams;
  return (
    <AuthCard title="Sign in" subtitle="Your financial data is private to this account.">
      <LoginForm next={next ?? '/'} />
    </AuthCard>
  );
}
