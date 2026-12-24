import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, stubApi } from '@/test/api-stub';

import {
  demoInsuranceService,
  EMPTY_PROVIDER_FORM,
  httpInsuranceService,
  providerCreateBody,
  providerToForm,
  providerUpdateBody,
  toProvider,
  validateProviderForm,
} from './insurance';

/** The platform's insurance adapter (#129): paths, parameters, bodies, strict reading. */

afterEach(() => vi.unstubAllGlobals());

const NILE = {
  id: 'ins-1',
  code: 'NILE',
  name: 'Nile Insurance',
  phone: null,
  website: 'https://nile.example',
  active: true,
};
const page = (items: readonly unknown[]) =>
  envelope({ items, page: 1, pageSize: 20, totalItems: items.length, totalPages: 1 });

describe('httpInsuranceService', () => {
  it('sends the search and status only when set', async () => {
    const api = stubApi({ 'GET /insurance-providers': () => page([NILE]) });
    const result = await httpInsuranceService.listProviders({ page: 1, q: '  ' });
    expect(result.items).toEqual([NILE]);
    await httpInsuranceService.listProviders({ page: 3, q: ' nile ', active: false });
    expect(api.requests.map((request) => Object.fromEntries(request.query))).toEqual([
      { page: '1', pageSize: '20' },
      { page: '3', pageSize: '20', q: 'nile', active: 'false' },
    ]);
  });

  it('creates and patches an insurer', async () => {
    const api = stubApi({
      'POST /insurance-providers': () => envelope(NILE),
      'PATCH /insurance-providers/ins-1': () => envelope({ ...NILE, active: false }),
    });
    await httpInsuranceService.createProvider({ name: 'Nile Insurance' });
    await httpInsuranceService.updateProvider('ins-1', { active: false });
    expect(api.requests.map((request) => request.body)).toEqual([
      { name: 'Nile Insurance' },
      { active: false },
    ]);
  });

  it('reads one hospital’s coverage and refuses a malformed row', async () => {
    stubApi({ 'GET /hospitals/h1/insurance-coverage': () => page([{ id: 'c1' }]) });
    await expect(httpInsuranceService.listCoverage('h1', 1)).rejects.toMatchObject({
      code: 'malformed_response',
    });
    expect(() => toProvider({ ...NILE, active: 1 })).toThrow();
  });

  it('answers "not connected" in the demo build, with no write offered', async () => {
    expect(demoInsuranceService.writable).toBe(false);
    await expect(demoInsuranceService.listProviders({ page: 1 })).rejects.toMatchObject({
      code: 'not_connected',
    });
  });
});

describe('provider form', () => {
  it('checks the name and the website', () => {
    expect(validateProviderForm({ ...EMPTY_PROVIDER_FORM, name: 'x', website: 'nile' })).toEqual({
      name: 'admin.insurance.form.error.nameShort',
      website: 'admin.insurance.form.error.website',
    });
    expect(validateProviderForm(providerToForm(NILE))).toEqual({});
  });

  it('leaves blanks out of a create, and sends only changes on an edit', () => {
    expect(providerCreateBody({ ...EMPTY_PROVIDER_FORM, name: ' Nile ' })).toEqual({
      name: 'Nile',
    });
    const form = providerToForm(NILE);
    expect(providerUpdateBody(NILE, form)).toEqual({});
    expect(providerUpdateBody(NILE, { ...form, code: '', phone: '+20 2' })).toEqual({
      code: null,
      phone: '+20 2',
    });
  });
});
