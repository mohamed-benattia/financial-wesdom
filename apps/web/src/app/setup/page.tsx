import { redirect } from 'next/navigation';
import { needsSetup } from '@/server/auth/service';
import { getDb } from '@/server/db';
import { AuthCard } from '../login/auth-card';
import { SetupForm } from '../login/login-form';

export const metadata = { title: 'Set up' };

export default async function SetupPage() {
  if (!(await needsSetup(await getDb()))) redirect('/login');
  return (
    <AuthCard title="Create the owner account" subtitle="This is a single-owner application. Only one account can be created here.">
      <SetupForm />
    </AuthCard>
  );
}
