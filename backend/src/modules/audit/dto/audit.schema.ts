/**
 * Request validation for the audit surface (API §14, RM M28.3–M28.4).
 *
 * ## The filter vocabulary is the writer's, imported rather than repeated
 *
 * `category` and `severity` come from `shared/audit`, which is where the
 * writer files rows under them. Two copies of a five-member union drift,
 * and the drift would be silent: a filter offering a category no row is
 * ever written under returns an empty page that looks like "no events".
 */

import { isIP, isIPv4 } from 'node:net';

import { z } from 'zod';

import { roleCodeSchema } from '../../../common/validation/role-code.schema';

export const AUDIT_CATEGORIES = [
  'authentication',
  'security',
  'user_action',
  'admin_activity',
  'system',
] as const;

export const AUDIT_SEVERITIES = ['info', 'warning', 'critical'] as const;

/**
 * The `actorRole` value for events with no actor. The ledger stores those with
 * a NULL role, so the filter matches them by absence (`audit.repository.ts`).
 */
export const SYSTEM_ACTOR_ROLE = 'system';

/** What an `ip` filter matches, as a condition on the `inet` column. */
type IpCondition = { readonly equals: string } | { readonly gte: string; readonly lte: string };

/**
 * An address matches itself; one to three whole IPv4 octets match every
 * address under them. `null` is anything PostgreSQL could not read as either.
 *
 * `inet` has no `LIKE`, but it sorts a network before the addresses in it, so
 * a prefix is a range, which `audit_events_ip_address_idx` can serve.
 */
function ipCondition(value: string): IpCondition | null {
  // `address/netmask` equals only a row stored with that netmask. It is not
  // a subnet search.
  const [address = '', netmask, ...rest] = value.split('/');
  const version = isIP(address);
  if (version !== 0) {
    // A zone (`fe80::1%eth0`) is an address to Node and not to `inet`.
    if (address.includes('%') || rest.length > 0) return null;
    if (netmask === undefined) return { equals: value };

    return /^(0|[1-9]\d{0,2})$/.test(netmask) && Number(netmask) <= (version === 4 ? 32 : 128)
      ? { equals: value }
      : null;
  }

  const octets = value.replace(/\.$/, '').split('.');
  const missing = 4 - octets.length;
  if (missing < 1) return null;

  const fill = (octet: string) => [...octets, ...Array<string>(missing).fill(octet)].join('.');
  if (!isIPv4(fill('0'))) return null;

  return { gte: `${fill('0')}/${String(octets.length * 8)}`, lte: fill('255') };
}

/**
 * §14.1's filters, plus keyset pagination.
 *
 * `cursor` rather than `page`, and that is the requirement rather than a
 * preference: §14.1 says "keyset pagination (100k+ rows)". An `OFFSET`
 * deep into a hundred thousand rows makes the database count its way
 * there on every page, and — worse for a ledger that is still being
 * written to — a row inserted between two requests shifts every
 * subsequent page by one, so a reader paging through an incident silently
 * skips an event. A keyset cursor cannot skip.
 */
export const auditQuerySchema = z.object({
  /** Free text over `summary`, trigram-backed (`audit_events_summary_trgm_idx`). */
  q: z.string().trim().min(2, 'Search for at least two characters').max(120).optional(),
  /**
   * Any role code, or {@link SYSTEM_ACTOR_ROLE}. Snapshotted on the row from
   * `roles.code`, not joined, and custom roles exist, so it is validated as a
   * role code rather than against a list of known roles.
   */
  actorRole: roleCodeSchema.optional(),
  actorId: z.string().uuid().optional(),
  category: z.enum(AUDIT_CATEGORIES).optional(),
  severity: z.enum(AUDIT_SEVERITIES).optional(),
  /** Time precision, as §14.1 asks: ISO instants, not dates. */
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  /** An address or a prefix — `ip=10.` finds a subnet. */
  ip: z
    .string()
    .trim()
    .max(45)
    .transform((value, ctx) => {
      const condition = ipCondition(value);
      if (condition !== null) return condition;

      ctx.addIssue({
        code: 'custom',
        message: 'Enter an IP address, or the first octets of an IPv4 address such as 203.0.113',
      });
      return z.NEVER;
    })
    .optional(),
  incidentRef: z.string().trim().max(40).optional(),
  /** `<occurredAt ISO>|<uuid>` — opaque to clients, and validated here. */
  cursor: z.string().trim().max(120).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  /**
   * Whether to return the pivot (RM M28.3, M32.3). Absent: yes on the
   * first page, no on a cursor page.
   *
   * The pivot counts the *filtered set*, and a cursor does not change the
   * filtered set, so every page of one listing has the same pivot. Counting
   * it again on page two is two full scans of the filtered ledger that tell
   * the client what page one already did. `pivot=true` asks for it anyway
   * (a client that lost page one's); `pivot=false` skips it on page one.
   */
  pivot: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export type AuditQuery = z.infer<typeof auditQuerySchema>;

/**
 * §14.3's export.
 *
 * The same filters, because "filter-respecting" is the whole point, plus
 * the format. A hard row ceiling rather than "everything": an unbounded
 * export of a partitioned ledger is a way to read a hundred thousand rows
 * into one response and take the process down with it.
 */
export const auditExportSchema = auditQuerySchema
  .omit({ cursor: true, pageSize: true, pivot: true })
  .extend({
    format: z.enum(['csv', 'json']).default('csv'),
    limit: z.coerce.number().int().min(1).max(10_000).default(1_000),
  });

export type AuditExportInput = z.infer<typeof auditExportSchema>;

/* ── Incident bookmarks (§14.4) ───────────────────────────────────── */

export const incidentBookmarkSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).optional(),
  /**
   * The selection. Bounded, because `event_ids` is a `uuid[]` on one row
   * (ADR-024) rather than a join table — a saved selection is a case
   * file, not a dataset.
   */
  eventIds: z.array(z.string().uuid()).max(500).default([]),
  incidentRef: z.string().trim().max(40).optional(),
});

export type IncidentBookmarkInput = z.infer<typeof incidentBookmarkSchema>;
