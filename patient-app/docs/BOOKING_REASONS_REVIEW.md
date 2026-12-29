# Booking: visit reasons and chest-discomfort notice, for review

> ⛔ **PENDING REVIEW. NOT CLINICALLY APPROVED.**
> Nothing in this file has been read by a clinician or by a native Arabic
> speaker. The words were drafted by engineering. This file asks for a review;
> it does not record one.

| Review                  | Reviewer   | Role                                | Date | Outcome |
| ----------------------- | ---------- | ----------------------------------- | ---- | ------- |
| Visit reasons, English  | ⛔ pending | Clinician                           | —    | —       |
| Visit reasons, Arabic   | ⛔ pending | Clinician and native Arabic speaker | —    | —       |
| Chest-discomfort notice | ⛔ pending | Clinical owner                      | —    | —       |

## 1. How the reasons are used

While booking, a patient picks one reason from a list that follows the doctor's
specialty. The reason is sent to the hospital as text, in the language the
patient is using. The app draws no conclusion from it: it is not a diagnosis, it
does not change the urgency of the request, and it triggers no warning.

## 2. Which reasons each specialty shows

The specialty arrives as free text, so it is matched on its whole name.

| Specialty names matched                                                              | Reasons, in the order shown                                                                                                  |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| general practice, general medicine, internal medicine, family medicine, primary care | Fever; Headache; Tiredness or low energy; General check-up; Discuss test results; Follow-up visit; Other reason              |
| cardiology                                                                           | Chest discomfort; Fast or irregular heartbeat; Blood pressure follow-up; Discuss test results; Follow-up visit; Other reason |
| dermatology                                                                          | Skin rash; Acne; Itching; Skin examination; Follow-up visit; Other reason                                                    |
| orthopaedics, orthopedics, orthopaedic surgery, orthopedic surgery                   | Joint pain; Back pain; Injury; Difficulty moving; Follow-up visit; Other reason                                              |
| paediatrics, pediatrics                                                              | Fever; Cough; Routine child check-up; Follow-up visit; Other reason                                                          |
| ophthalmology                                                                        | Eye pain; Blurred vision; Eye examination; Follow-up visit; Other reason                                                     |
| dentistry, dental                                                                    | Toothache; Dental cleaning; Gum problems; Follow-up visit; Other reason                                                      |
| endocrinology                                                                        | Blood sugar follow-up; Thyroid follow-up; Weight change; Discuss test results; Follow-up visit; Other reason                 |
| neurology                                                                            | Headache; Dizziness; Numbness or tingling; Memory concerns; Follow-up visit; Other reason                                    |
| oncology                                                                             | Treatment follow-up; A new health concern; Discuss test results; Follow-up visit; Other reason                               |
| radiology                                                                            | Scan or X-ray; Discuss test results; Follow-up visit; Other reason                                                           |
| _any other or unknown specialty_                                                     | A new health concern; General check-up; Discuss test results; Follow-up visit; Other reason                                  |

## 3. Wording to review

Tick a column when the wording is acceptable, or write the correction.

| Code                | English                     | Arabic (draft)                    | Clinician | Arabic speaker | Correction |
| ------------------- | --------------------------- | --------------------------------- | --------- | -------------- | ---------- |
| `fever`             | Fever                       | حمّى                              | ☐         | ☐              |            |
| `headache`          | Headache                    | صداع                              | ☐         | ☐              |            |
| `fatigue`           | Tiredness or low energy     | تعب أو قلة نشاط                   | ☐         | ☐              |            |
| `cough`             | Cough                       | سعال                              | ☐         | ☐              |            |
| `checkUp`           | General check-up            | فحص عام                           | ☐         | ☐              |            |
| `chestDiscomfort`   | Chest discomfort            | انزعاج في الصدر                   | ☐         | ☐              |            |
| `palpitations`      | Fast or irregular heartbeat | تسارع ضربات القلب أو عدم انتظامها | ☐         | ☐              |            |
| `bloodPressure`     | Blood pressure follow-up    | متابعة ضغط الدم                   | ☐         | ☐              |            |
| `skinRash`          | Skin rash                   | طفح جلدي                          | ☐         | ☐              |            |
| `acne`              | Acne                        | حب الشباب                         | ☐         | ☐              |            |
| `itching`           | Itching                     | حكّة                              | ☐         | ☐              |            |
| `skinExam`          | Skin examination            | فحص الجلد                         | ☐         | ☐              |            |
| `jointPain`         | Joint pain                  | ألم في المفاصل                    | ☐         | ☐              |            |
| `backPain`          | Back pain                   | ألم في الظهر                      | ☐         | ☐              |            |
| `injury`            | Injury                      | إصابة                             | ☐         | ☐              |            |
| `mobility`          | Difficulty moving           | صعوبة في الحركة                   | ☐         | ☐              |            |
| `childCheckUp`      | Routine child check-up      | فحص دوري للطفل                    | ☐         | ☐              |            |
| `eyePain`           | Eye pain                    | ألم في العين                      | ☐         | ☐              |            |
| `blurredVision`     | Blurred vision              | عدم وضوح الرؤية                   | ☐         | ☐              |            |
| `eyeExam`           | Eye examination             | فحص العين                         | ☐         | ☐              |            |
| `toothache`         | Toothache                   | ألم في الأسنان                    | ☐         | ☐              |            |
| `dentalCleaning`    | Dental cleaning             | تنظيف الأسنان                     | ☐         | ☐              |            |
| `gums`              | Gum problems                | مشكلات في اللثة                   | ☐         | ☐              |            |
| `bloodSugar`        | Blood sugar follow-up       | متابعة سكر الدم                   | ☐         | ☐              |            |
| `thyroid`           | Thyroid follow-up           | متابعة الغدة الدرقية              | ☐         | ☐              |            |
| `weightChange`      | Weight change               | تغيّر في الوزن                    | ☐         | ☐              |            |
| `dizziness`         | Dizziness                   | دوخة                              | ☐         | ☐              |            |
| `numbness`          | Numbness or tingling        | تنميل أو وخز                      | ☐         | ☐              |            |
| `memory`            | Memory concerns             | مشكلات في الذاكرة                 | ☐         | ☐              |            |
| `treatmentFollowUp` | Treatment follow-up         | متابعة العلاج                     | ☐         | ☐              |            |
| `imaging`           | Scan or X-ray               | تصوير بالأشعة                     | ☐         | ☐              |            |
| `newConcern`        | A new health concern        | مشكلة صحية جديدة                  | ☐         | ☐              |            |
| `results`           | Discuss test results        | مناقشة نتائج الفحوصات             | ☐         | ☐              |            |
| `followUp`          | Follow-up visit             | زيارة متابعة                      | ☐         | ☐              |            |
| `other`             | Other reason                | سبب آخر                           | ☐         | ☐              |            |

The text around the list:

| Key                         | English                                                                | Arabic (draft)                                            | Clinician | Arabic speaker | Correction |
| --------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------- | --------- | -------------- | ---------- |
| `booking.reason.title`      | Why are you coming in?                                                 | ما سبب زيارتك؟                                            | ☐         | ☐              |            |
| `booking.reason.label`      | Reason for the appointment                                             | سبب الموعد                                                | ☐         | ☐              |            |
| `booking.reason.hint`       | {used} of {max} characters. The hospital reads this before your visit. | {used} من {max} حرفًا. يقرأ المستشفى هذا قبل زيارتك.      | ☐         | ☐              |            |
| `booking.reason.help`       | Choose the closest match. The hospital reads this before your visit.   | اختر الأقرب إلى سبب زيارتك. يقرأ المستشفى هذا قبل زيارتك. | ☐         | ☐              |            |
| `booking.reason.otherLabel` | Tell the hospital more (optional)                                      | أخبر المستشفى بالمزيد (اختياري)                           | ☐         | ☐              |            |

`{used}` and `{max}` are filled in by the app.

### Questions for the clinician

1. Should any reason not be bookable at all, and send the patient to Emergency
   instead? The ones to look at first are "Chest discomfort",
   "Fast or irregular heartbeat", "Numbness or tingling", "Injury" and "Eye pain".
2. Is a reason missing that patients of a specialty commonly need?
3. Is any reason listed under the wrong specialty?
4. Fever is offered for children without asking their age. Is that acceptable?

## 4. Proposed chest-discomfort notice

> ⛔ **DRAFT, REQUIRES CLINICAL APPROVAL. NOT IN THE APP.** No screen shows this
> notice and no code refers to it.

**The gap.** The Emergency screen lists "Chest pain or pressure" under "Call
immediately if you see any of these". The booking screen offers
"Chest discomfort" as a reason for a visit that may be days away, and says
nothing about emergencies.

**Draft wording.** It is assembled from wording the app already uses on its
Emergency screen, which is itself still unsigned (`docs/SIGNOFF.md`, item 1).

| Part   | English                                                                                | Arabic (draft)                                                        | Taken from                                       |
| ------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------ |
| Title  | Chest pain or pressure                                                                 | ألم أو ضغط في الصدر                                                   | `emergency.redFlag.chest.title`, unchanged       |
| Sign   | Pain, tightness or heaviness in the chest, especially with sweating or nausea.         | ألم أو ضيق أو ثقل في الصدر، خاصةً إذا صاحبه تعرّق أو غثيان.           | `emergency.redFlag.chest.detail`, unchanged      |
| Action | If this is a life-threatening emergency, call your local emergency number immediately. | إذا كانت هذه حالة طارئة تهدد الحياة، فاتصل برقم الطوارئ المحلي فورًا. | `emergency.disclaimer`, last sentence, unchanged |
| Button | Emergency help                                                                         | مساعدة طارئة                                                          | `emergency.help`, unchanged                      |

**Decisions for the clinical owner**

1. Is a notice needed when a patient picks "Chest discomfort"?
2. Is the wording right? In particular, should it say "if this is
   life-threatening", which asks the patient to judge, or tell everyone with
   this symptom to call now, as the Emergency screen does?
3. What should happen to the booking?
   - A: show the notice and let the patient continue.
   - B: ask the patient to confirm that this is not an emergency first.
   - C: do not offer this reason for booking; show Emergency help instead.
4. Should other reasons show the same notice? See question 1 in section 3.
5. No emergency number has been confirmed for deployment (issue #499). Is the
   notice acceptable before one is?

## 5. After the review

Corrections go into `src/i18n/messages/en.ts` and `ar.ts`, the lists into
`src/features/appointments/booking-reasons.ts`, and then into this file. A test
in `booking-options.test.tsx` fails if the wording here and in the app differ,
so what was reviewed is what patients see.
