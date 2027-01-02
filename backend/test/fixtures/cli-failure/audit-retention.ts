import 'reflect-metadata';

import { Logger, Module } from '@nestjs/common';

import { AuditRetentionCliModule } from '../../../src/cli/audit-retention.module';
import { PolicyService } from '../../../src/config';
import { AuditRepository } from '../../../src/modules/audit/repositories/audit.repository';
import { AuditRetentionService } from '../../../src/modules/audit/services/audit-retention.service';

import { EMAIL, HANDLE, PrismaClientKnownRequestError } from './synthetic-error';

/**
 * Child-process fixture for `cli-failure.e2e-spec.ts` (#301): the real
 * `audit-retention` entry point, with only its module's providers replaced,
 * so no database is reached. `argv`: the mode, then the command's own
 * arguments. Synthetic data only.
 */
const [mode, ...args] = process.argv.slice(2);

const fail = (when: string): void => {
  if (mode === when) throw new PrismaClientKnownRequestError();
};

@Module({})
class StubbedModule {}

AuditRetentionCliModule.forConnection = () => ({
  module: StubbedModule,
  providers: [
    {
      provide: AuditRepository,
      useFactory: () => {
        fail('di-failure');
        return { retentionEntitled: () => Promise.resolve(mode !== 'not-entitled') };
      },
    },
    {
      provide: PolicyService,
      useValue: {
        currentStrict: async () => {
          fail('window-prisma');
          return Promise.resolve({ auditLogDays: 400 });
        },
      },
    },
    {
      provide: AuditRetentionService,
      useValue: {
        sweep: async () => {
          fail('sweep-prisma');
          if (mode === 'sweep-plain') throw new Error(`lookup failed for ${HANDLE} (${EMAIL})`);
          // The shape the service itself logs: fields first, then the text.
          new Logger('AuditRetentionService').warn({ kept: [HANDLE] }, `Synthetic warning for ${HANDLE}`);
          return Promise.resolve({ dropped: [] });
        },
      },
    },
  ],
});

process.argv.splice(2, process.argv.length, ...args);
process.env['AUDIT_MAINTENANCE_DATABASE_URL'] = mode === 'no-url' ? '' : 'postgresql://synthetic.invalid/none';

void import('../../../src/cli/audit-retention');
