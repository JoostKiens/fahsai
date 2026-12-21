import type { PostgrestError } from '@supabase/supabase-js';
import { AbortError } from 'p-retry';

/**
 * The error to throw from inside a pRetry'd Supabase upsert. Definitive Postgres errors
 * (data exception, integrity constraint, syntax/schema) abort; everything else -- a network
 * "fetch failed" carries no Postgres code -- is retried.
 */
export function upsertError(error: PostgrestError, message: string): Error {
  const isClientError = ['22', '23', '42'].some((cls) => error.code?.startsWith(cls));
  // Wrap an Error, not a string: AbortError(string) gives the thrown error an empty-message stack.
  return isClientError ? new AbortError(new Error(message)) : new Error(message);
}
