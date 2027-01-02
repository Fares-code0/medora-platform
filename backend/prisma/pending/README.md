# Database changes that are waiting for a decision

Nothing reads this folder: `prisma migrate deploy` does not install these files.

| Files | Change | Waits for |
|---|---|---|
| `20261231080100_vital_signs_temperature_floor.sql`, its `.down.sql`, and `20261231080200_vital_signs_temperature_floor_validate.sql` | The lowest body temperature that `patient_vital_signs` stores: 25 °C instead of 30 °C | Clinical validation (owner's decision, 2026-12-31) |

**Until then** the table keeps its limit of 30 °C. The API and the web form accept values from 25 °C, as they did before, so a reading
between 25 and 30 °C is answered with 422 and not stored. A test database that already ran an earlier version of this branch still has
the 25 °C limit, and `migrate status` does not report it: create it again, or run the `.down.sql` file. Which limit is right is a clinical question; nothing here answers it.

**When a clinical reviewer has confirmed a limit:** correct the value and the comments if needed, move the two files to
`prisma/migrations/<new timestamp>_<name>/migration.sql` with timestamps after the newest migration, move the `.down.sql` file to
`prisma/rollbacks/`, and restore the tests (commit that added this folder). If another limit is confirmed, change the API and the web form too.
