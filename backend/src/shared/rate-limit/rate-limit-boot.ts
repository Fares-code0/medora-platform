import type { ConfigService } from '../../config';

/** One line the limiter says at boot: a `log` is informational, a `warn` asks an operator to act. */
export interface RateLimitBootNotice {
  readonly level: 'log' | 'warn';
  readonly message: string;
}

/**
 * What the limiter states at boot, as data so a spec can assert it (#78).
 * Nothing here is refused: the boot contract is unchanged, and no message
 * carries a secret, an address or a value of any variable beyond the numbers
 * the limit itself uses.
 *
 * With `RATE_LIMIT_ENABLED` unset the schema default is `false`. In production
 * that leaves the address-keyed credential routes (`auth`) and the AI send
 * routes (`patient_ai`, `ai_doctor`) **unlimited**; only the protected
 * buckets are still counted. That is the one state a deployment can reach
 * without ever having chosen it, so production says so as a warning.
 */
export function rateLimitBootNotices(config: ConfigService): readonly RateLimitBootNotice[] {
  const { enabled, max, windowSeconds } = config.rateLimit;
  const production = config.env.APP_ENV === 'production';

  if (!enabled) {
    if (production) {
      return [
        {
          level: 'warn',
          message:
            'event=rate_limit_general_disabled RATE_LIMIT_ENABLED is off in production: the credential routes (auth) and the AI send routes (patient_ai, ai_doctor) are NOT rate limited. Only the protected buckets (patient_booking, account_link, patient_ai_thread) are still enforced. Verify TRUST_PROXY, then set RATE_LIMIT_ENABLED=true (docs/RATE_LIMITING.md, docs/PRODUCTION_SETUP.md).',
        },
      ];
    }
    return [
      {
        level: 'log',
        message: 'RATE_LIMIT_ENABLED is off — the public credential routes are limited per account only.',
      },
    ];
  }

  const notices: RateLimitBootNotice[] = [
    {
      level: 'log',
      message: `Credential routes limited to ${String(max)} requests per ${String(windowSeconds)} s per client address.`,
    },
  ];
  // Stated at boot rather than refused: with no proxy in front, trusting
  // none is correct. Behind one it is the misconfiguration that throttles
  // everyone together, and the operator is the one who knows which.
  if (config.trustProxy === false) {
    notices.push({
      level: 'warn',
      message:
        'TRUST_PROXY is unset: the limit keys on the TCP peer. Behind a load balancer every client shares its address — set TRUST_PROXY (docs/RATE_LIMITING.md).',
    });
  }
  return notices;
}
