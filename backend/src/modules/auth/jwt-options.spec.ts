import { createHmac, generateKeyPairSync, KeyObject } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';

import { jwtOptions } from './jwt-options';

/**
 * #175 — the signing key is built once per options object. These cases pin
 * what that must not change: which key verifies, and which algorithms are
 * accepted.
 */
const CURRENT = 'current-signing-key-for-this-spec-000000000';
const NEXT = 'next-signing-key-for-this-spec-000000000000';
const CLAIMS = { sub: 'user', sid: 'session' };

const serviceFor = (secret: string): JwtService => new JwtService(jwtOptions(secret));
/** The configuration before #175: the raw string, imported on every call. */
const stringServiceFor = (secret: string): JwtService =>
  new JwtService({
    secret,
    signOptions: { algorithm: 'HS256' },
    verifyOptions: { algorithms: ['HS256'] },
  });

const base64url = (value: object): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

describe('jwtOptions', () => {
  it('hands the library one prebuilt secret key, not a string to import per call', () => {
    const { secretOrKeyProvider } = jwtOptions(CURRENT);
    const key = secretOrKeyProvider?.(0, '');

    expect(key).toBeInstanceOf(KeyObject);
    expect((key as KeyObject).type).toBe('secret');
    expect(secretOrKeyProvider?.(1, '')).toBe(key);
  });

  it('is interchangeable with the string configuration, in both directions', async () => {
    const before = stringServiceFor(CURRENT);
    const after = serviceFor(CURRENT);

    await expect(after.verifyAsync(await before.signAsync(CLAIMS))).resolves.toMatchObject(CLAIMS);
    await expect(before.verifyAsync(await after.signAsync(CLAIMS))).resolves.toMatchObject(CLAIMS);
  });

  describe('rotation', () => {
    it('refuses the old key’s tokens as soon as the options are built from a new one', async () => {
      const old = await serviceFor(CURRENT).signAsync(CLAIMS);
      const rotated = serviceFor(NEXT);

      await expect(rotated.verifyAsync(old)).rejects.toThrow('invalid signature');
      await expect(rotated.verifyAsync(await rotated.signAsync(CLAIMS))).resolves.toMatchObject(
        CLAIMS,
      );
    });

    it('never lets two keys in one process answer for each other, whatever the order', async () => {
      const services = [serviceFor(CURRENT), serviceFor(NEXT)] as const;
      const tokens = [
        await services[0].signAsync(CLAIMS),
        await services[1].signAsync(CLAIMS),
      ] as const;

      for (const [verifier, token] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
        [1, 0],
        [0, 0],
      ] as const) {
        const verdict = services[verifier].verifyAsync(tokens[token]);
        if (verifier === token) await expect(verdict).resolves.toMatchObject(CLAIMS);
        else await expect(verdict).rejects.toThrow('invalid signature');
      }
    });
  });

  describe('algorithms', () => {
    it.each(['HS384', 'HS512'] as const)('refuses %s under the right key', async (algorithm) => {
      const token = new JwtService({ secret: CURRENT }).sign(CLAIMS, { algorithm });
      await expect(serviceFor(CURRENT).verifyAsync(token)).rejects.toThrow('invalid algorithm');
    });

    it('refuses an unsigned token', async () => {
      const token = `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url(CLAIMS)}.`;
      await expect(serviceFor(CURRENT).verifyAsync(token)).rejects.toThrow('jwt signature');
    });

    it('refuses a token signed with a private key', async () => {
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const token = new JwtService({ privateKey }).sign(CLAIMS, { algorithm: 'RS256' });
      await expect(serviceFor(CURRENT).verifyAsync(token)).rejects.toThrow('invalid algorithm');
    });

    it('refuses an HS256 token keyed by a public key, as the string configuration does', async () => {
      const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const body = `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url(CLAIMS)}`;
      const token = `${body}.${createHmac('sha256', pem).update(body).digest('base64url')}`;

      for (const service of [stringServiceFor(pem), serviceFor(pem)]) {
        await expect(service.verifyAsync(token)).rejects.toThrow('must be a symmetric key');
      }
    });
  });

  it('refuses a tampered payload and an expired token', async () => {
    const service = serviceFor(CURRENT);
    const [header, , signature] = (await service.signAsync(CLAIMS)).split('.');
    const tampered = `${header ?? ''}.${base64url({ ...CLAIMS, sub: 'other' })}.${signature ?? ''}`;

    await expect(service.verifyAsync(tampered)).rejects.toThrow('invalid signature');
    await expect(
      service.verifyAsync(await service.signAsync(CLAIMS, { expiresIn: -1 })),
    ).rejects.toThrow('jwt expired');
  });
});
