import { describe, expect, it } from 'vitest';

import {
  type AiAdapterScenario,
  EXPECTED_FAILURES,
  EXPECTED_INCOMPLETE,
  checkAbort,
  checkDescription,
  checkFailure,
  checkIncomplete,
  checkTextStream,
  checkUnconfigured,
  describeAiGatewayAdapterContract,
  describeUnconfiguredAiGatewayContract,
} from '../../../test/support/ai-gateway.contract';

import { AiGatewayError } from './ai-gateway.errors';
import type { AiDelta, AiGatewayPort, AiGenerationRequest, AiModelDescription } from './ai-gateway.types';
import { ResilientAiGateway } from './resilient-ai-gateway';
import { UnconfiguredAiGateway } from './unconfigured-ai-gateway';

/**
 * The adapter conformance kit (`test/support/ai-gateway.contract.ts`),
 * proven three ways:
 *
 * 1. today's production binding — `UnconfiguredAiGateway`, alone and inside
 *    `ResilientAiGateway` as `AiKernelModule` composes it — passes the
 *    unconfigured contract;
 * 2. a scripted adapter that does everything right passes the full adapter
 *    contract, so the suite is satisfiable;
 * 3. adapters that each break one rule are caught, so the suite is not
 *    vacuous.
 *
 * Every adapter below is a **test double defined in this file**. None is
 * bound anywhere, none produces medical content, and none is evidence about
 * a real provider.
 */

const SECRET_KEY = 'contract-test-key-0000';
const RAW_BODY = 'raw-upstream-error-body';

const RESILIENCE = {
  deadlineMs: 10_000,
  firstTokenTimeoutMs: 5_000,
  maxRetries: 0,
  retryBaseDelayMs: 1,
  retryMaxDelayMs: 1,
  breakerFailureThreshold: 5,
  breakerCooldownMs: 1_000,
};

/** A conforming scripted adapter. Neutral placeholder text only. */
class ScriptedAdapter implements AiGatewayPort {
  constructor(private readonly scenario: AiAdapterScenario) {}

  async *generate(_request: AiGenerationRequest, signal?: AbortSignal): AsyncGenerator<AiDelta> {
    switch (this.scenario.kind) {
      case 'text':
        for (const text of this.scenario.chunks) yield { text };
        return;
      case 'rate_limited':
        throw new AiGatewayError('rate_limited_upstream');
      case 'server_error':
        throw new AiGatewayError('unavailable');
      case 'malformed':
        throw new AiGatewayError('invalid_response');
      case 'timeout':
        throw new AiGatewayError('timeout');
      case 'cut_off':
        yield { text: 'Contract ' };
        throw new AiGatewayError('invalid_response', { detail: 'the output limit was reached' });
      case 'refused':
      case 'empty':
        throw new AiGatewayError('invalid_response');
      case 'broken_stream':
        yield { text: 'Contract ' };
        throw new AiGatewayError('unavailable');
      case 'hang_midway':
      case 'hang':
        if (this.scenario.kind === 'hang_midway') yield { text: 'Contract ' };
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
    }
  }

  describe(): AiModelDescription {
    return { name: 'Scripted contract adapter', version: 'contract-1', configured: true };
  }
}

describeUnconfiguredAiGatewayContract('UnconfiguredAiGateway', () => new UnconfiguredAiGateway());
describeUnconfiguredAiGatewayContract(
  'ResilientAiGateway(UnconfiguredAiGateway) — the production AI_GATEWAY binding',
  () => new ResilientAiGateway(new UnconfiguredAiGateway(), RESILIENCE),
);

describeAiGatewayAdapterContract('scripted conforming adapter', {
  create: (scenario) => new ScriptedAdapter(scenario),
  secrets: [SECRET_KEY, RAW_BODY],
});

describe('AI_GATEWAY adapter contract — catches non-conforming adapters', () => {
  /** Overrides one behaviour of the conforming adapter. */
  function adapter(
    generate: (request: AiGenerationRequest, signal?: AbortSignal) => AsyncIterable<AiDelta>,
    description: AiModelDescription = { name: 'Broken', version: '1', configured: true },
  ): AiGatewayPort {
    return { generate, describe: () => description };
  }

  /** Yields `deltas` asynchronously, then throws `failure` when one is given. */
  async function* play(deltas: readonly AiDelta[], failure?: Error): AsyncGenerator<AiDelta> {
    for (const delta of deltas) {
      await Promise.resolve();
      yield delta;
    }
    await Promise.resolve();
    if (failure !== undefined) throw failure;
  }

  it('flags cumulative deltas', async () => {
    const cumulative = adapter(() => play([{ text: 'a' }, { text: 'ab' }]));
    expect(await checkTextStream(cumulative, ['a', 'b'])).toContain(
      'the concatenated deltas differ from the provider text (deltas must be increments, never cumulative)',
    );
  });

  it('flags deltas carrying fields beyond text', async () => {
    const extra = adapter(() => play([{ text: 'a', raw: RAW_BODY } as unknown as AiDelta]));
    expect(await checkTextStream(extra, ['a'])).toContain('delta 0 is not exactly { text: string }');
  });

  it('flags an adapter that mutates the request', async () => {
    const mutating = adapter((request) => {
      (request as { temperature: number }).temperature = 1;
      return play([{ text: 'a' }]);
    });
    expect(await checkTextStream(mutating, ['a'])).toEqual(['generate() failed on a normal answer: TypeError']);
  });

  it('flags a raw (unclassified) provider error', async () => {
    const raw = adapter(() => play([], new Error(RAW_BODY)));
    expect(await checkFailure(raw, 'rate_limited', [RAW_BODY])).toEqual([
      'generate() threw Error, not an AiGatewayError',
    ]);
  });

  it('flags the wrong kind and the wrong retryability', async () => {
    const wrong = adapter(() => play([], new AiGatewayError('unavailable', { retryable: false })));
    expect(await checkFailure(wrong, 'rate_limited', [])).toEqual([
      "error kind is 'unavailable', expected 'rate_limited_upstream'",
      'error retryable is false, expected true',
    ]);
  });

  it('flags a secret in the error detail', async () => {
    const leaky = adapter(() =>
      play([], new AiGatewayError('unavailable', { detail: `upstream said ${RAW_BODY}` })),
    );
    expect(await checkFailure(leaky, 'server_error', [SECRET_KEY, RAW_BODY])).toEqual([
      'an error message or detail contains a harness secret',
    ]);
  });

  it('flags a failure after output has started', async () => {
    const late = adapter(() => play([{ text: 'partial' }], new AiGatewayError('unavailable')));
    expect(await checkFailure(late, 'server_error', [])).toEqual([
      'generate() yielded 1 delta(s) before failing (must reject before the first)',
    ]);
  });

  it('flags a failure scenario that completes instead', async () => {
    const silent = adapter(() => play([]));
    expect(await checkFailure(silent, 'malformed', [])).toEqual([
      "generate() completed instead of failing 'invalid_response'",
    ]);
  });

  it.each(Object.keys(EXPECTED_INCOMPLETE) as (keyof typeof EXPECTED_INCOMPLETE)[])(
    'flags a %s answer that ends as if it were complete',
    async (scenario) => {
      const silent = adapter(() => play(scenario === 'empty' ? [] : [{ text: 'half an ans' }]));
      expect(await checkIncomplete(silent, scenario, [])).toEqual([
        `generate() completed instead of failing '${EXPECTED_INCOMPLETE[scenario].kind}'`,
      ]);
    },
  );

  it('flags a dropped connection that surfaces as a raw error', async () => {
    const raw = adapter(() => play([{ text: 'half' }], new Error(RAW_BODY)));
    expect(await checkIncomplete(raw, 'broken_stream', [RAW_BODY])).toEqual([
      'generate() threw Error, not an AiGatewayError',
    ]);
  });

  it('flags an adapter that ignores abort once text has started', async () => {
    const deaf = adapter(async function* () {
      yield { text: 'a' };
      await new Promise(() => undefined);
    });
    expect(await checkAbort(deaf, 50, true)).toEqual(['generate() did not settle within 50 ms of abort']);
  });

  it('flags an adapter that ignores abort', async () => {
    const deaf = adapter(async function* () {
      await new Promise(() => undefined);
      yield* [];
    });
    expect(await checkAbort(deaf, 50)).toEqual(['generate() did not settle within 50 ms of abort']);
  });

  it('flags an adapter that keeps answering after abort', async () => {
    const chatty = adapter(async function* () {
      await new Promise((resolve) => setTimeout(resolve, 20));
      yield { text: 'too late' };
    });
    expect(await checkAbort(chatty, 200)).toEqual(['generate() yielded a delta after the request was aborted']);
  });

  it('flags a configured flag that does not match reality', async () => {
    const claims = adapter(() => play([], new AiGatewayError('unconfigured')), {
      name: 'Claims',
      version: '1',
      configured: true,
    });
    expect(await checkUnconfigured(claims)).toEqual(['describe().configured is true, expected false']);
  });

  it('flags a malformed description', () => {
    const blank = adapter(() => play([]), { name: '', version: ' ', configured: true });
    expect(checkDescription(blank, true)).toEqual([
      'describe().name is not a non-empty string',
      'describe().version is not a non-empty string',
    ]);
  });

  it('expects the retryability ResilientAiGateway relies on', () => {
    expect(EXPECTED_FAILURES).toEqual({
      rate_limited: { kind: 'rate_limited_upstream', retryable: true },
      server_error: { kind: 'unavailable', retryable: true },
      malformed: { kind: 'invalid_response', retryable: false },
      timeout: { kind: 'timeout', retryable: true },
    });
  });
});
