/**
 * Patients' scheduled jobs.
 *
 * `patients.link-code-purge` (#87, ADR-048) deletes account-link codes that
 * are no longer worth keeping, hourly:
 *
 *  - **unused codes** more than an hour past `expires_at` — no decision
 *    needed. With the hourly schedule an unused code is deleted 1–2 h after
 *    it expires (later only if a backlog exceeds one run's batch cap),
 *    well inside the 24 h the issue allows;
 *  - **spent codes** (`used_at` set) older than
 *    `LINK_CODE_SPENT_RETENTION_DAYS` — only when that variable is set. The
 *    period is an owner/DPO decision; unset, spent rows are kept.
 *
 * The audit ledger, not this table, is the durable record of a link.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { ConfigService } from '../../../config';
import { DEFAULT_RETRY, everyHours, JobRegistry } from '../../../shared/jobs';
import { PatientAccountLinkRepository } from '../repositories/patient-account-link.repository';

@Injectable()
export class PatientsJobs implements OnModuleInit {
  constructor(
    private readonly registry: JobRegistry,
    private readonly links: PatientAccountLinkRepository,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'patients.link-code-purge',
      summary:
        'Deletes expired unused account-link codes, and spent ones past LINK_CODE_SPENT_RETENTION_DAYS when set (#87).',
      schedule: everyHours(1),
      retry: DEFAULT_RETRY,
      timeoutMs: 60_000,
      handler: async () => {
        const result = await this.links.purgeLinkCodes(this.config.linkCodeSpentRetentionDays);
        return { expired: result.expired, spent: result.spent };
      },
    });
  }
}
