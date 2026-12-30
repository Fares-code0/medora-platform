import { Module } from '@nestjs/common';

import { ConfigService } from '../../config';
import { AiGatewayMetrics, MetricsKernelModule } from '../metrics';

import { AI_GATEWAY, type AiGatewayAdapter, type AiGatewayPort } from './ai-gateway.types';
import { AiTranscriptLog } from './ai-transcript.log';
import { AI_GATEWAY_INNER, ResilientAiGateway } from './resilient-ai-gateway';
import { UnconfiguredAiGateway } from './unconfigured-ai-gateway';

/**
 * Binds `AI_GATEWAY` (RM M16.1, M-8).
 *
 * Two layers: `AI_GATEWAY_INNER` is the adapter — today the 503 stub; a
 * provider adapter swaps in **there** and nowhere else — and `AI_GATEWAY`
 * is `ResilientAiGateway` around it (deadline, first-token timeout,
 * retry-before-first-token, circuit breaker; `resilient-ai-gateway.ts`).
 * Callers inject `AI_GATEWAY` only, so they get the resilience without
 * knowing it is there, and a test that overrides `AI_GATEWAY` replaces both.
 *
 * The module is what makes "no other module talks to a provider"
 * structural rather than a convention: `AI_API_KEY` is reachable only
 * from this folder, the token is the only thing exported, and M2.2's
 * zone 2 stops any module importing past `shared/ai/index.ts`.
 */
@Module({
  imports: [MetricsKernelModule],
  providers: [
    { provide: AI_GATEWAY_INNER, useClass: UnconfiguredAiGateway },
    {
      provide: AI_GATEWAY,
      inject: [AI_GATEWAY_INNER, ConfigService, AiGatewayMetrics],
      useFactory: (inner: AiGatewayAdapter, config: ConfigService, metrics: AiGatewayMetrics): AiGatewayPort =>
        new ResilientAiGateway(inner, config.aiGatewayResilience, metrics),
    },
    AiTranscriptLog,
  ],
  exports: [AI_GATEWAY, AiTranscriptLog],
})
export class AiKernelModule {}
