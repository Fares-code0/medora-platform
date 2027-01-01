# ADR-065 — Emergency contacts and critical lab alerts belong to one hospital

**Status:** Accepted — owner decision, 2026-12-31 (D-065-01, D-065-02). The escalation path in §4 is **interim** and waits for clinical approval (ADR-061 item 26).
**Date:** 2026-12-31
**Owner source:** Fares, in the working conversation of 2026-12-31.
**Builds on:** [ADR-031 in the register](../DECISIONS.md), ADR-061 item 26, `docs/multi-hospital/DATA_MODEL_CHANGES.md` §6.
**Decision register:** [docs/DECISIONS.md](../DECISIONS.md).

This is a product owner's decision. It is not a Clinical, Security or Privacy review, and it authorizes no merge and no deployment.

## 1. Owner decisions

**D-065-01 — Emergency contacts.** Emergency contacts are hospital-scoped. A hospital cannot read, change or delete the contacts of another. A contact that is deliberately global would stay separate.

**D-065-02 — Critical lab results.** An alert goes to the doctors who are authorized to treat the patient now, at the hospital of the order, and not only to the doctor who ordered the test. The ordering doctor stays in the audit history. There is a safe escalation path when no such doctor is available. No hospital's clinical alert goes to another hospital.

§2 to §5 are engineering notes and may be revised by engineering review.

## 2. Emergency contacts

- `patient_emergency_contacts` has `hospital_id` and `hospital_medical_record_id`. Row-Level Security and every query keep to them. Each hospital has its own primary contact.
- The patient reads all of their own contacts.
- No contact was designed as global, so there is no global kind.
- A contact from before belongs to the hospital only where the database can prove it. Any other keeps no hospital, is shown to **no hospital** and is listed by `backend/prisma/ops/rows-without-hospital.sql` for a person to decide.
- An approved access request and Emergency Override do not open the contacts of another hospital.

## 3. Who receives a critical lab alert

- Every doctor with a live care assignment at the hospital of the order: active employment, verified, active account, permission `labs.review`. This is the care-team rule of the patient messages (#203), from one shared definition (`backend/src/shared/authz/live-care-assignment.ts`).
- The ordering doctor receives it when they are one of these doctors.
- Each fan-out writes the audit event `lab_result.critical_alert_sent` in its own transaction: the ordering doctor, whether they were told, every recipient, and whether it was escalated.
- A notice that carries a hospital (every notice about an order or an appointment) is shown, counted and sent by email or push only while its recipient works there. The patient keeps the notices about themselves.

## 4. When no treating doctor is available (interim)

| Situation | What happens |
|---|---|
| The treating doctors are all on vacation | They are told, and so are the Hospital Admins of that hospital |
| There is no treating doctor | The Hospital Admins of that hospital are told. Their notice names the order, links to the patient's number and says nothing clinical |
| There is no Hospital Admin either | A doctor on vacation is told. Then, or when there is none, the event fails: it is retried, and becomes a critical dead letter that operations are alerted to. This repeats once a day |

While the value is unreviewed, `notifications.critical-lab-reraise` raises it again, every 5 minutes and at most 100 results at a time:

| Situation | Who is told |
|---|---|
| A doctor who treats the patient was not told about the value | That doctor |
| A doctor is available again after a Hospital Admin was asked | That doctor, once more |
| No doctor is available, and a Hospital Admin was not asked yet, or not since the last notice to a doctor | That Hospital Admin |
| No doctor is available, and the Hospital Admins were asked 24 hours ago | The Hospital Admins again. Not for a patient whom the hospital removed or a value entered after a review, because nobody there can review those today |

A value that was entered after a review counts as unreviewed here.

**Needs clinical approval before real use:** who is on this path, how fast somebody must answer, cover out of hours, what vacation means for it, and the daily repetition. Nothing in the code sets a response deadline.

## 5. Open points

- Platform Admins are not told when a hospital has nobody. That would be an alert across hospitals, so it is the owner's to decide.
- No route gives an existing patient another treating doctor. An administrator who receives an escalation has to arrange it outside the system.
- After a hospital removes a patient, nobody there can open an unreviewed critical result of that patient, although the Hospital Admins are told. The choice is to refuse the removal, or to keep such a result open to the doctors. It needs the owner and the Clinical Lead.
- Whether a new critical value reopens an earlier review is the Clinical Lead's decision. Until then the dashboard does not show that value again; only the alert does. Nor can anybody close it: every doctor who takes over the patient later is alerted, and the alarm repeats daily while the hospital has nobody. The alarm also goes on for a patient whom that hospital removed.
- The daily reminder is one notice per result and Hospital Admin, without an upper limit. A daily summary per hospital is the alternative.
- The first alert about a value goes out even when the result was reviewed or corrected while it was waiting. One that is raised again does not.
- Two kinds of notice carry no hospital and stay with their recipient: a reported record issue, which names the record only, and notices from before the hospital column was filled.
- Ending an employment now ends the doctor's care assignments at that hospital when a Platform Admin does it too.
