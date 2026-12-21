import type { PostgrestError } from '@supabase/supabase-js';
import pRetry, { AbortError } from 'p-retry';
import { describe, expect, it } from 'vitest';
import { upsertError } from './upsertError';

const pgError = (code: string): PostgrestError =>
  ({ code, message: 'boom', details: '', hint: '' }) as PostgrestError;

describe('upsertError', () => {
  it.each(['22001', '23505', '42P01'])('aborts on Postgres code %s', (code) => {
    expect(upsertError(pgError(code), 'Upsert failed')).toBeInstanceOf(AbortError);
  });

  it('retries a network error with no Postgres code', () => {
    const err = upsertError(pgError(''), 'Upsert failed: TypeError: fetch failed');
    expect(err).not.toBeInstanceOf(AbortError);
  });

  it('keeps the message in the stack pRetry rethrows on abort', async () => {
    const run = pRetry(() => Promise.reject(upsertError(pgError('23505'), 'Upsert failed: dup')), {
      retries: 3,
    });
    const err = await run.catch((e: unknown) => e);
    expect((err as Error).stack).toContain('Upsert failed: dup');
  });
});
