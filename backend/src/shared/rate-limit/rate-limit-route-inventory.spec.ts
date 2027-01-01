import 'reflect-metadata';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { beforeAll, describe, expect, it } from 'vitest';

import { RATE_LIMIT_BUCKET, RATE_LIMIT_REFUSAL_DEFERRED } from './rate-limit.decorator';
import type { RateLimitBucket } from './rate-limit.types';

/**
 * Pins WHICH routes carry `@RateLimited`, and which sensitive routes
 * deliberately carry none, so `docs/RATE_LIMITING_RUNBOOK.md` (the operator
 * endpoint matrix) cannot drift from the code unnoticed. Reads decorator
 * metadata only: no application is booted, no database or Redis is used.
 *
 * Adding, removing or moving a `@RateLimited` decorator fails this spec. That
 * is intended: update the matrix in the runbook in the same change.
 */

const MODULES_DIR = resolve(__dirname, '../../modules');

function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return controllerFiles(path);
    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

const METHOD_NAMES: Record<number, string> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.DELETE]: 'DELETE',
  [RequestMethod.PATCH]: 'PATCH',
};

const join2 = (...parts: string[]): string =>
  '/' +
  parts
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter((part) => part !== '')
    .join('/');

/** Routes whose handler raises the limiter's refusal itself (`@DeferRateLimitRefusal`), filled by `inventory`. */
const deferring: string[] = [];

async function inventory(): Promise<Map<string, readonly RateLimitBucket[]>> {
  const routes = new Map<string, readonly RateLimitBucket[]>();
  for (const file of controllerFiles(MODULES_DIR)) {
    const loaded = (await import(file)) as Record<string, unknown>;
    for (const exported of Object.values(loaded)) {
      if (typeof exported !== 'function') continue;
      const controllerPath: unknown = Reflect.getMetadata(PATH_METADATA, exported);
      if (typeof controllerPath !== 'string') continue;
      const classBuckets = Reflect.getMetadata(RATE_LIMIT_BUCKET, exported) as
        RateLimitBucket[] | undefined;
      const prototype = exported.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[name];
        if (typeof handler !== 'function') continue;
        const method: unknown = Reflect.getMetadata(METHOD_METADATA, handler);
        const routePath: unknown = Reflect.getMetadata(PATH_METADATA, handler);
        if (typeof method !== 'number' || typeof routePath !== 'string') continue;
        const buckets =
          (Reflect.getMetadata(RATE_LIMIT_BUCKET, handler) as RateLimitBucket[] | undefined) ??
          classBuckets;
        const route = `${METHOD_NAMES[method] ?? String(method)} ${join2(controllerPath, routePath)}`;
        routes.set(route, buckets ?? []);
        if (Reflect.getMetadata(RATE_LIMIT_REFUSAL_DEFERRED, handler) === true) deferring.push(route);
      }
    }
  }
  return routes;
}

/** Every route that carries a bucket today, with its buckets in declaration order. */
const EXPECTED_LIMITED: Readonly<Record<string, readonly RateLimitBucket[]>> = {
  'POST /auth/register': ['auth'],
  'POST /auth/login': ['auth'],
  'POST /auth/otp/verify': ['auth'],
  'POST /auth/otp/recovery': ['auth'],
  'POST /auth/otp/resend': ['auth'],
  'POST /auth/2fa/setup': ['auth'],
  'POST /auth/2fa/enable': ['auth'],
  'POST /auth/forgot-password': ['auth'],
  'POST /auth/reset-password': ['auth'],
  'POST /auth/verify-email': ['auth'],
  'POST /auth/verification/resend': ['auth'],
  'POST /auth/admin-invitations/accept': ['auth'],
  'POST /auth/admin-invitations/activate': ['auth'],
  'POST /me/patient-link/code': ['auth'],
  'POST /me/2fa/reenroll': ['two_factor_reenroll'],
  'POST /patients/:patientId/account-link': ['auth', 'account_link'],
  'GET /patients': ['patient_directory_search'],
  'GET /patients/export': ['patient_directory_search'],
  'POST /me/appointments': ['patient_booking_create'],
  'POST /me/appointments/:appointmentId/cancel': ['patient_booking_cancel'],
  'POST /me/appointments/:appointmentId/reschedule-requests': ['patient_reschedule_request'],
  'POST /me/reschedule-requests/:requestId/withdraw': ['patient_reschedule_withdraw'],
  'POST /me/conversations': ['patient_message'],
  'POST /me/conversations/:conversationId/messages': ['patient_message'],
  'POST /me/ai/conversations': ['patient_ai_thread'],
  'DELETE /me/ai/conversations/:conversationId': ['patient_ai_thread'],
  'POST /me/ai/conversations/:conversationId/messages': ['patient_ai'],
  'POST /ai/conversations/:conversationId/messages': ['ai_doctor'],
  'POST /ai/conversations': ['ai_doctor_thread'],
  'DELETE /ai/conversations/:conversationId': ['ai_doctor_thread'],
};

/**
 * Sensitive routes that carry NO `@RateLimited` today. Listed so the
 * runbook's "no limiter" rows are a tested statement, not a reading of the
 * code. Removing a route from this list is the act of deciding it needs one.
 */
const EXPECTED_UNLIMITED: readonly string[] = [
  'POST /auth/refresh',
  'POST /auth/logout',
  'POST /auth/admin-invitations',
  'POST /me/password',
  'POST /me/password/verify',
  'POST /me/2fa/setup',
  'POST /me/2fa/enable',
  'POST /me/2fa/disable',
  'POST /me/2fa/reenroll/confirm',
  'POST /me/data-export',
  'POST /files',
  'PUT /me/profile/photo',
  'POST /me/verification-documents',
  'POST /patients/:patientId/documents',
  'GET /medical-records/export',
  'GET /medical-records/:recordId/export',
  'GET /prescriptions/export',
  'GET /lab-orders/export',
  'POST /reports/export',
  'POST /audit-events/export',
  'POST /conversations',
  'POST /conversations/:conversationId/messages',
  'GET /search',
  'GET /messages/search',
  'GET /patient/discovery/search',
];

describe('rate-limit route inventory (operator matrix)', () => {
  let routes = new Map<string, readonly RateLimitBucket[]>();

  beforeAll(async () => {
    routes = await inventory();
  }, 60_000);

  it('finds the controllers it is meant to inspect', () => {
    expect(routes.size).toBeGreaterThan(150);
  });

  it('exactly the documented routes carry a bucket, with the documented buckets', () => {
    const limited = Object.fromEntries([...routes].filter(([, buckets]) => buckets.length > 0));
    expect(limited).toEqual(EXPECTED_LIMITED);
  });

  it('only the patient assistant\u2019s send raises its refusal itself, after the emergency check (#269)', () => {
    expect(deferring).toEqual(['POST /me/ai/conversations/:conversationId/messages']);
  });

  it.each(EXPECTED_UNLIMITED)('%s exists and carries no bucket', (route) => {
    expect(routes.has(route)).toBe(true);
    expect(routes.get(route)).toEqual([]);
  });
});
