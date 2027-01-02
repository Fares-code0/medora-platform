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

`retired_patient_notes` holds what was in `patients.medical_notes`, which every hospital could overwrite (`20270102100100`). A note of a
patient with one record went to that record. A note of a patient with several records, or none, waits.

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
```

- The name, the role and the reason are required. `legacy_record_decisions` keeps them, and nobody changes or deletes a decision.
- A hospital where the patient has no record, or with which the conversation has nothing to do, is refused (`23514`).
- A row that has its hospital is refused (`55000`). **An assignment cannot be taken back by these functions**, so look at the evidence first.
- Evidence is something that names the hospital: its paper file, the person who wrote the row and where they worked then, the
  patient's own answer. A guess is not.

**Who decides is open, and nobody may be assumed.** A chronic condition or a medical note is a clinical judgement: **PENDING CLINICAL APPROVAL**, no
Clinical Lead has been named. A contact: staff of the hospital who asked the patient. A conversation: whoever answers for privacy.
