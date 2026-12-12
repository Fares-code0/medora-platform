import { describe, expect, it } from 'vitest';

import { ConfigService } from '../../config';
import type { Env } from '../../config/env.schema';

import { rateLimitBootNotices } from './rate-limit-boot';

/** The boot notices (#78): what the limiter says, never what it refuses. */
function configFor(options: { appEnv: Env['APP_ENV']; enabled: boolean; trustProxy?: string }): ConfigService {
  return new ConfigService({
    APP_ENV: options.appEnv,
    RATE_LIMIT_ENABLED: options.enabled,
    RATE_LIMIT_AUTH_MAX: 20,
    RATE_LIMIT_AUTH_WINDOW_SECONDS: 60,
    TRUST_PROXY: options.trustProxy ?? '',
  } as Env);
}

describe('rateLimitBootNotices (#78)', () => {
  it('production with the general limiter off: one warning naming what is unlimited and the doc', () => {
    const notices = rateLimitBootNotices(configFor({ appEnv: 'production', enabled: false }));
    expect(notices).toHaveLength(1);
    const [notice] = notices;
    expect(notice?.level).toBe('warn');
    expect(notice?.message).toContain('event=rate_limit_general_disabled');
    expect(notice?.message).toContain('RATE_LIMIT_ENABLED=true');
    expect(notice?.message).toContain('patient_ai');
    expect(notice?.message).toContain('docs/RATE_LIMITING.md');
  });

  it.each(['development', 'test', 'staging'] as const)('%s with the limiter off is informational only', (appEnv) => {
    const notices = rateLimitBootNotices(configFor({ appEnv, enabled: false }));
    expect(notices.map((notice) => notice.level)).toEqual(['log']);
  });

  it('production with the limiter on and a trusted proxy says nothing that needs action', () => {
    const notices = rateLimitBootNotices(configFor({ appEnv: 'production', enabled: true, trustProxy: '1' }));
    expect(notices.map((notice) => notice.level)).toEqual(['log']);
    expect(notices[0]?.message).toContain('20 requests per 60 s');
  });

  it('on with TRUST_PROXY unset still warns about the proxy, as before', () => {
    const notices = rateLimitBootNotices(configFor({ appEnv: 'production', enabled: true }));
    expect(notices.map((notice) => notice.level)).toEqual(['log', 'warn']);
    expect(notices[1]?.message).toContain('TRUST_PROXY is unset');
  });

  it('never carries a secret: no URL, address or credential variable is named', () => {
    const text = rateLimitBootNotices(configFor({ appEnv: 'production', enabled: false }))
      .map((notice) => notice.message)
      .join('\n');
    expect(text).not.toMatch(/REDIS_URL|redis:\/\/|JWT_SECRET|password|token/i);
  });
});
