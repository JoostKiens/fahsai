import { beforeEach, describe, expect, it, vi } from 'vitest';

const { error } = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('rollbar', () => ({
  default: class {
    error = error;
  },
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('ROLLBAR_TOKEN', 'token');
  vi.stubEnv('NODE_ENV', 'production');
  error.mockReset();
});

describe('reportError', () => {
  it("sends an error's diagnostics as custom data and keeps the error itself", async () => {
    const { reportError } = await import('./rollbar.js');
    const err = Object.assign(new Error('boom'), { diagnostics: { processed: 3 } });

    reportError(err);

    expect(error).toHaveBeenCalledWith(err, { diagnostics: { processed: 3 } });
  });

  it('passes an error without diagnostics through unchanged', async () => {
    const { reportError } = await import('./rollbar.js');
    const err = new Error('boom');

    reportError(err);

    expect(error).toHaveBeenCalledWith(err, undefined);
  });
});
