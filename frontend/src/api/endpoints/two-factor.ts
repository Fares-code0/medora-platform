import type { SignInEnrolment, SignInEnrolmentService } from '@/types/auth';

import { apiClient } from '../client';
import { asRecord, malformedResponse, readArray, readData, readString } from '../http';

import { toAuthError } from './auth';

/**
 * Two-factor over HTTP outside the settings screens: enrolment during a
 * refused sign-in (#404), and the account's own status, `GET /me/2fa`.
 */

async function mapErrors<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toAuthError(error);
  }
}

export const httpSignInEnrolmentService: SignInEnrolmentService = {
  setup(email, password): Promise<SignInEnrolment> {
    return mapErrors(async () => {
      const what = 'two-factor enrolment';
      const dto = asRecord(
        readData(await apiClient.post('/auth/2fa/setup', { email, password }), what),
        what,
      );
      return {
        secret: readString(dto, 'secret', what),
        otpauthUrl: readString(dto, 'otpauthUrl', what),
        recoveryCodes: readArray(dto, 'recoveryCodes', what).map((code) => {
          if (typeof code !== 'string') throw malformedResponse(what);
          return code;
        }),
        enrolmentToken: readString(dto, 'enrolmentToken', what),
      };
    });
  },

  enable(enrolmentToken, code): Promise<void> {
    return mapErrors(async () => {
      await apiClient.post<unknown>('/auth/2fa/enable', { enrolmentToken, code });
    });
  },
};

/** How long a staff account has left to set up two-factor. */
export interface TwoFactorDeadline {
  /** ISO instant from which sign-in is refused until the account enrols. */
  readonly deadline: string;
  /** Rounded up by the server: 1 on the last day, 0 once it has passed. */
  readonly daysRemaining: number;
}

export interface TwoFactorStatus {
  /** `null` when the server does not say. */
  readonly recoveryCodesRemaining: number | null;
  /** `null` for an account with no deadline: enrolled, or not asked to be. */
  readonly enrolment: TwoFactorDeadline | null;
}

/** Not under `session`: `AuthProvider` reads a change there as a change of hospital. */
export const twoFactorKeys = {
  all: ['account', 'two-factor'] as const,
  forUser: (userId: string) => ['account', 'two-factor', userId] as const,
};

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** `GET /me/2fa`. A part the server does not send, or sends unreadable, is `null`. */
export async function readTwoFactorStatus(): Promise<TwoFactorStatus> {
  const dto = asRecord(readData(await apiClient.get('/me/2fa'), 'two-factor'), 'two-factor');
  const window = (dto.enrolment ?? {}) as { deadline?: unknown; daysRemaining?: unknown };
  const { deadline, daysRemaining } = window;
  return {
    recoveryCodesRemaining: isCount(dto.recoveryCodesRemaining) ? dto.recoveryCodesRemaining : null,
    enrolment:
      typeof deadline === 'string' && !Number.isNaN(Date.parse(deadline)) && isCount(daysRemaining)
        ? { deadline, daysRemaining }
        : null,
  };
}
