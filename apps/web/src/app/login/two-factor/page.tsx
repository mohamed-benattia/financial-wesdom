import { redirect } from 'next/navigation';
import { getSession } from '@/server/auth/dal';
import { AuthCard } from '../auth-card';
import { TwoFactorForm } from '../login-form';

export const metadata = { title: 'Two-factor authentication' };

export default async function TwoFactorPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const session = await getSession();
  if (!session) redirect('/login');
  if (!session.pendingTotp) redirect('/');
  const { next } = await searchParams;
  return (
    <AuthCard title="Two-factor authentication" subtitle="Enter the code from your authenticator app.">
      <TwoFactorForm next={next ?? '/'} />
    </AuthCard>
  );
}
