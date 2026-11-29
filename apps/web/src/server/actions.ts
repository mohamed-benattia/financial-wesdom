import 'server-only';
import { UnauthorizedError } from './auth/dal';
import { ServiceError } from './services/context';

export interface ActionState {
  ok?: boolean;
  error?: string;
  fields?: Record<string, string>;
  message?: string;
  id?: string;
}

/** Map any error to a form-friendly state; internal details are logged, never shown. */
export function toActionState(error: unknown): ActionState {
  if (error instanceof ServiceError) return { ok: false, error: error.message, ...(error.fields ? { fields: error.fields } : {}) };
  if (error instanceof UnauthorizedError) return { ok: false, error: 'Your session expired. Please sign in again.' };
  const msg = error instanceof Error ? error.message : String(error);
  if (/does not balance|check_violation/i.test(msg)) {
    console.error('[action] ledger integrity violation', error);
    return { ok: false, error: 'This entry would unbalance the ledger and was rejected.' };
  }
  if (/NEXT_REDIRECT|NEXT_NOT_FOUND/.test(msg)) throw error; // let Next handle redirects
  console.error('[action] unexpected error', error);
  return { ok: false, error: 'Something went wrong. Nothing was saved.' };
}

export async function runAction(fn: () => Promise<ActionState | void>): Promise<ActionState> {
  try {
    return (await fn()) ?? { ok: true };
  } catch (error) {
    return toActionState(error);
  }
}
