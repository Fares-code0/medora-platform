/**
 * Reported record issues (API §6.9, `GET`/`PATCH /admin/record-issues`), as
 * `record-issue.service.ts` serves them: the record's reference and the
 * patient's `PT-` handle, never a name or an MRN.
 */

export const RECORD_ISSUE_STATUSES = ['open', 'investigating', 'resolved'] as const;
export type RecordIssueStatus = (typeof RECORD_ISSUE_STATUSES)[number];
/** `open` is never a target: a recurrence is a new report. */
export type RecordIssueMove = Exclude<RecordIssueStatus, 'open'>;

export const RECORD_ISSUE_PAGE_SIZE = 20;

export interface RecordIssue {
  readonly id: string;
  readonly status: RecordIssueStatus;
  /** The clinician's own words. */
  readonly description: string;
  readonly record: {
    readonly id: string;
    /** A calendar day. */
    readonly visitDate: string;
    readonly department: string | null;
  };
  readonly patientId: string;
  readonly reportedBy: string | null;
  readonly reportedAt: string;
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  /** The moves the server says are legal now. */
  readonly moves: readonly RecordIssueMove[];
}

export interface RecordIssueQuery {
  readonly page: number;
  readonly status?: RecordIssueStatus;
}
