import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('report initial period', () => {
  it('shows current business month from the first day in server mode', async () => {
    vi.stubEnv('VITE_API_MODE', 'server');
    vi.resetModules();
    const { defaultPeriod, rangeOf } = await import('./period');
    const period = defaultPeriod('2026-12-01');
    expect(rangeOf(period, '2026-12-01')).toEqual({ kind: 'month', from: '2026-12-01', to: '2026-12-01' });
  });
  it('preserves the demo full previous month comparison', async () => {
    vi.stubEnv('VITE_API_MODE', 'demo');
    vi.resetModules();
    const { defaultPeriod, rangeOf } = await import('./period');
    expect(rangeOf(defaultPeriod('2026-12-01'), '2026-12-01')).toEqual({ kind: 'month', from: '2026-11-01', to: '2026-11-30' });
  });
});
