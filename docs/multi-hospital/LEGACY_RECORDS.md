# Older rows that belong to no hospital on the evidence

Before every hospital had its own record of a patient, four kinds of rows belonged to all hospitals or to none. The migrations
give a hospital only to a row that proves it. The others are kept, shown to no hospital, and counted here. Nothing assigns,
changes or deletes them without a person.

| `source` | The original, which stays as it is | `row_key` | Goes to a hospital as |
|---|---|---|---|
| `chronic_condition` | `patient_chronic_conditions` | `patient_id:condition_id` | A row of `hospital_medical_record_conditions` |
| `emergency_contact` | `patient_emergency_contacts` | `id` | The same row, with its hospital. Not primary if the hospital has a primary contact |
| `conversation` | `conversations`, between colleagues | `id` | The same row, with its hospital |
| `medical_note` | `retired_patient_notes` | `patient_id` | Text added below what the hospital has written itself |

`retired_patient_notes` holds what was in `patients.medical_notes`, which every hospital could overwrite (`20270102100100`). Nobody
wrote down when a note was written, so it went to the patient's record only if that is the only one **and was opened when the patient was
registered** (within five seconds: registration writes both). An only record that was opened later proves nothing, because the note may be
older and another hospital's. That note waits, as does one of a patient with several records, or none.

## The account

`app_rls_private.legacy_records` has every such row exactly once, with its state. It is a view of the rows themselves, so it cannot
disagree with them. Only the owner of the schema reads it.

| `state` | Meaning | Holds the release back |
|---|---|---|
| `placed` | The migration found the hospital, or a person named it | No |
| `recorded` | The hospital has recorded the same itself | No |
| `removed` | The row was deleted in the application before it had a hospital | No |
| `no-record` | The patient has a record at no hospital: no chart is missing it | No |
| `left` | A person decided that there is no evidence. It stays kept and closed, and can still be assigned | No |
| `waiting` | It could belong to more than one hospital, or nothing says to which. **Shown to none: a diagnosis or a contact is missing from the chart** | **Yes** |

`backend/prisma/ops/rows-without-hospital.sql` prints the numbers and the waiting rows (ids only), and fails while one waits. Run it
on a restored copy before the day of the release.

## Deciding

One row at a time, as the owner of the schema:

```sql
SELECT app_rls_private.assign_legacy_record(:source, :row_key, :hospital_id, :decided_by, :decided_role, :reason);
SELECT app_rls_private.leave_legacy_record(:source, :row_key, :decided_by, :decided_role, :reason);
-- A conversation that a person gave to the wrong hospital:
SELECT app_rls_private.withdraw_legacy_conversation(:row_key, :decided_by, :decided_role, :reason);
```

- The name, the role and the reason are required. `legacy_record_decisions` keeps them, and nobody changes or deletes a decision.
- A hospital where the patient has no record, or with which the conversation has nothing to do, is refused (`23514`).
- A conversation about a patient (`patient_id` in the account) goes only to a hospital where that patient has a record that was not removed.
  The patient decides before the people in it do.
- **Read the warnings; they refuse nothing.** They say when the record is newer than the row, or may be newer than the note; when somebody in
  the conversation never worked at that hospital and will not open it; and when its patient has a record at other hospitals too. To see them before
  deciding, run the assignment in a transaction and end it with `ROLLBACK`.
- A row that has its hospital is refused (`55000`).
- **A conversation can be taken back** with `withdraw_legacy_conversation`, if a person gave it. It is then shown to none and waits again, and both
  decisions are kept. Whoever read it meanwhile has read it. It locks `conversations` until the transaction ends: commit at once.
- **A condition, a contact or a note cannot be taken back by these functions**, so look at the evidence first.
- Evidence is something that names the hospital: its paper file, the person who wrote the row and where they worked then, the
  patient's own answer. A guess is not.

**Who decides is open, and nobody may be assumed.** A chronic condition or a medical note is a clinical judgement: **PENDING CLINICAL APPROVAL**, no
Clinical Lead has been named. A contact: staff of the hospital who asked the patient. A conversation: whoever answers for privacy.

## Not corrected yet: a release blocker

**`20261231100000` (chronic conditions) and `20261231100200` (emergency contacts) give a row to the patient's only record without asking whether that
record is older than the row.** A row from before the record was opened can therefore be `placed` at a hospital it did not come from, where it is
shown, and the account above does not count it as waiting. `20270102100100` no longer does this for notes; nothing in it corrects these two.

Both are merged and are not changed. **Do not run them on a database with older rows before this is decided and corrected separately.** On a
restored copy, compare `created_at` of each such row with `created_at` of the record it was given to.
