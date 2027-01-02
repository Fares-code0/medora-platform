# Privacy requirements matrix (DRAFT)

> **DRAFT engineering input for a qualified privacy owner. Not legal advice. Not a compliance claim.**
> It does not decide which obligations apply, who is controller or processor, or whether a control is enough. The article numbers are
> those of Regulation (EU) 2016/679 and are a starting list, to be confirmed. National health-record law is not covered.

Issue: #148. Checked against the repository at `604032df` (2026-12-31). Gap numbers (G-01 and so on) are those of
[DATA_INVENTORY.md](DATA_INVENTORY.md#6-gaps-for-the-privacy-owner).

**State** says only what the code does: *Built*, *Partly built*, *Not built*, or *Not code* (a document, contract or decision).
**Owner:** the repository names teams, not people. The privacy owner and the DPO are not appointed yet, so every "Privacy owner" below is open.

| Topic | Article | State | What exists, with evidence | What is missing | Owner |
|---|---|---|---|---|---|
| Purposes and lawful basis | 5(1)(a)-(b), 6, 9 | Not code | Purpose of every table is described in the inventory, section 3 | The lawful basis for each purpose, and the condition for health data (G-15) | Privacy owner |
| Information given to people | 12 to 14 | Partly built | Acceptance of terms and privacy notice is stamped at registration (`backend/src/modules/auth/dto/register.schema.ts`) | Reviewed notice text in both languages; which version was accepted is not stored (G-05) | Privacy owner, Backend |
| Consent | 7, 9(2)(a) | Partly built | Privacy switches in `user_settings` | Whether consent is the basis for anything; a record of consent over time (G-05) | Privacy owner |
| Data minimisation | 5(1)(c), 25 | Partly built | Responses are masked by role (`backend/src/shared/phi`); request bodies are never logged ([review](../../backend/docs/PHI_LOG_REDACTION_REVIEW.md)) | Free text outside clinical tables can hold health data (G-04) | Backend |
| Storage limitation | 5(1)(e) | Partly built | 21 categories in `retention_policies`, none with a period; purge jobs for operational data only (inventory, section 5) | An approved period and action for each category (G-01, #87) | Privacy owner, then Database |
| Access and copy | 15 | Not built | `POST /settings/data-export` answers 501 | What an export may contain, then the export (G-02, #139) | Privacy owner, Backend |
| Correction | 16 | Partly built | Staff and patients can edit some of their data | A request workflow and a log of requests (G-02) | Privacy owner, Backend |
| Erasure | 17 | Not built | Clinical records cannot be hard-deleted by the application (`20261205110100_clinical_hard_delete_guard`) | Whether erasure or the duty to keep medical records wins, per category (G-02) | Privacy owner, legal |
| Restriction and objection | 18, 21 | Not built | Table `legal_holds` exists; no code path restricts use | Whether it is needed, and the rule | Privacy owner |
| Portability | 20 | Not built | None | Whether it applies, and the format | Privacy owner |
| Automated decisions | 22 | Partly built | No AI provider is connected (`backend/src/shared/ai/unconfigured-ai-gateway.ts`), and the patient assistant's prompt leaves out test results (`backend/src/modules/ai/services/patient-ai-prompt.builder.ts`) | Whether the article applies; clinical and privacy approval before a provider is used. The [safety design](../multi-hospital/AI_SAFETY_AND_SECURITY.md) is a design, not evidence | Clinical owner, Privacy owner |
| Contracts with processors | 28 | Not code | Possible processors are listed in the inventory, section 4.4 | Contracts, and a list of sub-processors (G-07, #73, #142) | Owner, Privacy owner |
| Record of processing | 30 | Partly built | The inventory is technical input for it | The record itself | Privacy owner |
| Security: access | 32 | Built | Roles and capabilities, hospital isolation enforced by PostgreSQL (`test:e2e:runtime-role`), two-factor (off by default for staff) | An independent assessment (#147) | Security |
| Security: encryption | 32 | Partly built | Verified TLS is required to the database, Redis and object storage in production; five columns are encrypted; the insurance number can be since #410, but existing rows stay plain until an operator runs `insurance:encrypt` | Evidence for disks, storage and backups; who holds the keys (G-08, #343) | DevOps |
| Security: accountability | 5(2), 32 | Built | Append-only audit events with actor and hospital ([DATABASE_ROLES.md](../multi-hospital/DATABASE_ROLES.md)) | An approved retention period (G-06) | Privacy owner |
| Security: recovery | 32(1)(b)-(d) | Partly built | Backup and restore scripts, rehearsed on disposable servers ([runbook](../multi-hospital/BACKUP_RESTORE_RUNBOOK.md)) | A real environment, an off-host copy, agreed recovery times (#112, #113) | DevOps |
| Breach notification | 33, 34 | Partly built | [INCIDENT_RESPONSE.md](../../backend/docs/INCIDENT_RESPONSE.md) covers the first hours and lists the open decisions | Who decides, who notifies, the deadlines in each country | Owner, Privacy owner |
| Impact assessment | 35, 36 | Not code | The inventory and this file are input for it | Whether one is required, and its approval | DPO |
| Data protection officer | 37 to 39 | Not code | None | Whether one is required, and who | Owner |
| Transfers outside the EU | 44 to 49 | Not code | Staging is planned on one server in Germany, with fictional data only ([staging](../../deploy/staging/README.md)) | Region of every production provider; the web demo host, mail and AI providers (G-07) | Owner, Privacy owner |

## Questions for the privacy owner, in the order they block work

1. Which period and which action apply to each of the 21 retention categories? (blocks #87 and the audit partition drops in #118)
2. What may a patient export contain, and who approves it? (blocks #139)
3. When a patient asks for erasure, which records must be kept, and for how long?
4. Is an impact assessment required, and who signs it?
5. Which providers may process real data, and in which region? (blocks #73, #142 and production)
