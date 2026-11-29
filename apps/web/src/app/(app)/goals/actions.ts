'use server';
import { revalidatePath } from 'next/cache';
import { actionContext } from '@/server/auth/dal';
import { type ActionState, runAction } from '@/server/actions';
import { deleteGoal, saveGoal, setAllocations, setGoalStatus } from '@/server/services/goals';

const done = (message: string, id?: string): ActionState => {
  revalidatePath('/', 'layout');
  return { ok: true, message, ...(id ? { id } : {}) };
};

export async function saveGoalAction(id: string | null, input: Record<string, unknown>): Promise<ActionState> {
  return runAction(async () => {
    const saved = await saveGoal(await actionContext(), id, input);
    return done(id ? 'Goal updated' : 'Goal created', saved);
  });
}

export async function setAllocationsAction(goalId: string, list: Array<{ accountId: string; mode: string; value: string }>): Promise<ActionState> {
  return runAction(async () => {
    await setAllocations(await actionContext(), goalId, list);
    return done('Funding updated');
  });
}

export async function setGoalStatusAction(id: string, status: 'ACTIVE' | 'ACHIEVED' | 'ARCHIVED'): Promise<ActionState> {
  return runAction(async () => {
    await setGoalStatus(await actionContext(), id, status);
    return done(status === 'ARCHIVED' ? 'Archived — its funding is released' : status === 'ACHIEVED' ? 'Marked as completed' : 'Goal reopened');
  });
}

export async function deleteGoalAction(id: string): Promise<ActionState> {
  return runAction(async () => {
    await deleteGoal(await actionContext(), id);
    return done('Goal deleted');
  });
}
