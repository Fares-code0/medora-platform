# ADR-065 — Emergency contacts and critical lab alerts belong to one hospital

**Status:** Accepted — owner decisions, 2026-12-31 (D-065-01, D-065-02) and 2027-01-01 (D-065-03 to D-065-05). The escalation path in §4 is **interim** and waits for clinical approval (ADR-061 item 26).
**Date:** 2026-12-31, extended 2027-01-01
**Owner source:** Fares, in the working conversation of 2026-12-31 and 2027-01-01.
**Builds on:** [ADR-031 in the register](../DECISIONS.md), ADR-061 item 26, `docs/multi-hospital/DATA_MODEL_CHANGES.md` §6.
**Decision register:** [docs/DECISIONS.md](../DECISIONS.md).

This is a product owner's decision. It is not a Clinical, Security or Privacy review, and it authorizes no merge and no deployment.

## 1. Owner decisions

**D-065-01 — Emergency contacts.** Emergency contacts are hospital-scoped. A hospital cannot read, change or delete the contacts of another. A contact that is deliberately global would stay separate.

**D-065-02 — Critical lab results.** An alert goes to the doctors who are authorized to treat the patient now, at the hospital of the order, and not only to the doctor who ordered the test. The ordering doctor stays in the audit history. There is a safe escalation path when no such doctor is available. No hospital's clinical alert goes to another hospital.

**D-065-03 — Administrator reminders.** The daily reminder for each open critical result is replaced by one summary a day per hospital, for everything that is open there. There is no second one for the same hospital and day. Only those who administer the hospital at that moment receive it, and it says nothing clinical and names no patient. It changes nothing about the alerts to treating doctors.

**D-065-04 — Platform administrators.** When a hospital has no eligible treating doctor and no Hospital Admin, the Platform Admins are told as well as operations. They learn which hospital it is and that it has nobody, and nothing about a patient. The notice gives no access to clinical records. It is in the audit trail.

**D-065-05 — Additional treating doctors.** A hospital can give an existing patient another doctor who works there now, and end that. Only authorized roles of that hospital can. An assignment at one hospital never makes or changes one at another. Who assigned whom, where and from when is in the audit trail. An ended assignment stops granting access at once. The assignments decide who receives critical lab alerts, results that were missed before included.

§2 to §6 are engineering notes and may be revised by engineering review.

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
| There is no Hospital Admin either | A doctor on vacation is told. Then, or when there is none, the event fails: it is retried, and becomes a critical dead letter that operations are alerted to. This repeats once a day. The Platform Admins are told once a day per hospital, in an event of its own, so that it neither replaces nor stops the alarm |

While the value is unreviewed, `notifications.critical-lab-reraise` raises it again, every 5 minutes and at most 100 results at a time:

| Situation | Who is told |
|---|---|
| A doctor who treats the patient was not told about the value | That doctor |
| A doctor is available again after a Hospital Admin was asked | That doctor, once more |
| No doctor is available, and a Hospital Admin was not asked yet, or not since the last notice to a doctor | That Hospital Admin |

A value that was entered after a review counts as unreviewed here.

**The daily summary** (`notifications.critical-lab-summary`, every 15 minutes) comes once per hospital and calendar day, from 08:00 on the hospital's clock, when a value has been open since before then and the hospital has an administrator. Its numbers are those of the moment it is sent: how many results are open, how many of them have no available treating doctor, and how many nobody can mark as reviewed today (§6). It is not sent when nothing is open by then. 08:00 is a technical default. When a day's summary told nobody, because it failed for good or the last administrator left before it was sent, the day gets another, three in all. The notice to the Platform Admins follows the same rule. A summary is not sent after its day, nor when another one of the day has arrived.

**An alert never waits behind a summary.** The job that sends both takes a summary only when nothing else waits, an alert that failed before included.

**Neither notice can be silenced** by turning its category off or by quiet hours, because it stands in for an alert that reached no doctor. Both have normal priority and are not pinned.

**Needs clinical approval before real use:** who is on this path, how fast somebody must answer, cover out of hours, what vacation means for it, the daily repetition and the hour of the summary. Nothing in the code sets a response deadline.

Production and staging do not start without the reference of that signed decision (`CRITICAL_ROUTING_CLINICAL_APPROVAL`), and refuse a word such as `none` or `PENDING` in its place (owner decision, 2 January 2027). The check knows the form of a reference, not whether the decision exists.

## 5. Assigning another treating doctor

- **Who decides:** the Hospital Admin of the hospital (`patients.manageAccounts`), for a patient of that hospital. Everybody else is refused, a Platform Admin with 404, as for a patient who does not exist. The screen is the patient's drawer in the Hospital Admin workspace.
- **Who can be chosen:** a doctor employed there now, verified, in practice, with an active account and the permissions `records.view` and `labs.review`. Anybody else gets one answer, `doctor_not_eligible`, which does not say why. A doctor on vacation can be chosen and is shown as away.
- **What it gives:** a place in the care team at that hospital. The patient is on the doctor's lists, the two can write to each other (#203), and the doctor receives the critical lab alerts (§3). Results that are open already are raised for them at once.
- **What ending it takes:** all of that, with the next request. **It does not close the chart:** every doctor who works at the hospital can open the chart of any patient there, treating or not (ADR-054 O5). That changes only with [TREATMENT_RELATIONSHIP_ACCESS.md](../multi-hospital/TREATMENT_RELATIONSHIP_ACCESS.md).
- **The primary doctor stays as they are.** An added doctor is always `consulting`, and a primary assignment is neither made nor ended here: who may do that is open (T7 there).
- **At several hospitals:** one live assignment per patient, doctor **and hospital**. It was one for all hospitals together, so a row at one hospital stopped another from assigning the doctor and told it that the row exists.
- **In the database:** only the Hospital Admin of the row's hospital can add or end a `consulting` row, in their own name and for a doctor who works there, and nobody can change one in another way or bring it back. A registration writes the registering doctor's own `primary` row. A removal or the end of an employment runs as `system`.
- **It is no clinical relationship for account linking.** Linking or unlinking a patient's account needs one at the hospital (D4). The Hospital Admin who links accounts makes these assignments, so only the primary one of a registration counts there.
- **Left behind:** an earlier build could leave a live assignment when a doctor moved to another hospital. It gives neither alerts nor messages and is not shown, but once the doctor works at the hospital again, the patient is on their lists by it. Assigning the doctor anew ends it, as of the end of that employment, and the entry says so. The migration ends none: that would change who is shown as a patient's primary doctor. `PRODUCTION_SETUP.md` has the query that counts them.
- **Audit:** `patient.treating_doctor_assigned` and `patient.treating_doctor_ended`, in the transaction of the change: who decided, the doctor, the hospital, the time and the reason. An end that follows from something else is part of that event: the removal of the patient names the doctors, and the end or transfer of an employment says how many assignments ended with it.
- **At the same moment:** the change locks the patient, their record and the employment, in the order of the removal. A doctor who leaves, or a patient who is removed, just before is not assigned; just after, the new assignment is ended with the others.

## 6. Open points

- The doctor is not told about an assignment itself, only about the patient's open critical results.
- **Changed 2027-01-02, critical results of a patient the hospital removed:** removing a patient is switched off, is refused while such a result waits, and a result that an earlier removal left behind is in the laboratory list of every doctor of the hospital, who can read and review it. Who should is PENDING CLINICAL APPROVAL.
- Whether a new critical value reopens an earlier review is the Clinical Lead's decision. The dashboard shows that value again (2027-01-02), as the alert does. Nobody can close it: every doctor who takes over the patient later is alerted, and the alarm repeats daily while the hospital has nobody. The alarm also goes on for a patient whom that hospital removed.
- The daily summary counts the results of the two points above as well, and says how many they are. They stay in it until somebody decides.
- Somebody who no longer administers a hospital but still works there can read the summaries they received. They have numbers only. One that is still waiting to be emailed is not sent to them.
- A Platform Admin whose office ends keeps the notices about hospitals that have nobody. They name the hospital only.
- An email or push about a critical result that is still waiting when a doctor's assignment ends is not sent (D-065-02, D-065-05). The notice stays in the feed. A doctor who is assigned again while the result is open gets a new notice and the email, because the first one told them nothing outside the application. The same holds for somebody who left the hospital and works there again, and for somebody whose account was closed and is active again.
- How many critical results are open at a hospital is now known to its administrators. How many there are at other hospitals is not.
- The first alert about a value goes out even when the result was reviewed or corrected while it was waiting. One that is raised again does not.
- A notice that carries no hospital stays with its recipient: what a Platform Admin is told, what is about an account or a doctor's licence, and notices from before the hospital column was filled.
- Ending an employment now ends the doctor's care assignments at that hospital when a Platform Admin does it too.
