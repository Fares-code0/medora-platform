import { type DynamicModule, Module } from '@nestjs/common';

import { ConfigService } from '../config';
import { loadEnv } from '../config/env';
import { RetentionService } from './retention-dry-run.service';
import { PrismaService } from '../shared/database';

/** The retention dry-run command's whole application: configuration, one database client, the service. */
@Module({})
export class RetentionDryRunCliModule {
  static forEnv(): DynamicModule {
    return {
      module: RetentionDryRunCliModule,
      providers: [{ provide: ConfigService, useFactory: () => new ConfigService(loadEnv()) }, PrismaService, RetentionService],
      exports: [RetentionService],
    };
  }
}
