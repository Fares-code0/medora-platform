import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import { patientDirectory } from '@/features/shared-domain/patient-identity';
import { expectSoundHeadingOutline } from '@/test/heading-outline';

import { __resetPharmacyStore } from '../mock/mock-prescription-service';
import { emptyDraft } from '../model/authoring';
import type { AuthoringSafetyWarning } from '../model/safety-check';
import { prescriptionService } from '../service';

import { NewPrescriptionPage } from './NewPrescriptionPage';

/**
 * The flow end to end, in the DOM.
 *
 * The load-bearing test here is the fail-closed one: with the interaction
 * check faulted, **no signing control is rendered at all**. It asserts
 * absence rather than a disabled attribute on purpose — "disabled" is the
 * weaker property, and the whole design is that there is nothing to enable.
 */

const CHECK_TIMEOUT = { timeout: 10_000 };

function renderFlow(search = '') {
  return render(
    <MemoryRouter initialEntries={[`/doctor/pharmacy/new${search}`]}>
      <AppProviders>
        <Routes>
          <Route path="/doctor/pharmacy/new" element={<NewPrescriptionPage />} />
          <Route path="/doctor/pharmacy/:prescriptionId" element={<h1>Prescription detail</h1>} />
          <Route path="/doctor/pharmacy" element={<h1>Pharmacy list</h1>} />
        </Routes>
      </AppProviders>
    </MemoryRouter>,
  );
}

/** Medication → strength → dosage, landing on a complete, unscreened draft. */
async function fillToDosage(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('radio', { name: /Glucophage \(Metformin\)/ }));

  await user.click(screen.getByRole('combobox', { name: /Strength/ }));
  await user.click(await screen.findByRole('option', { name: '500 mg' }));

  await user.click(screen.getByRole('button', { name: 'Continue' }));

  await user.click(await screen.findByRole('combobox', { name: /Frequency/ }));
  await user.click(await screen.findByRole('option', { name: 'Twice daily' }));

  const duration = screen.getByRole('spinbutton', { name: /Duration/ });
  await user.clear(duration);
  await user.type(duration, '30');
}

/**
 * The screen cannot run until the patient's current medications are known —
 * screening against a list that has not loaded would report no interaction
 * and no duplicate for a patient who has both.
 */
async function runSafetyScreen(user: ReturnType<typeof userEvent.setup>) {
  const run = screen.getByRole('button', { name: 'Run safety screen' });
  await waitFor(() => {
    expect(run).toBeEnabled();
  });
  await user.click(run);
}

beforeEach(() => {
  __resetPharmacyStore();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('NewPrescriptionPage — structure and accessibility', () => {
  it('renders exactly one h1 and skips no heading level (F-17)', async () => {
    renderFlow('?patient=PT-1001');
    await screen.findByRole('radio', { name: /Glucophage \(Metformin\)/ });

    expectSoundHeadingOutline();
  });

  /**
   * The first version of this suite only checked the medication step, and
   * missed a real h2 → h4 skip on the safety screen: `Card` emits a heading
   * element only for a *string* title, so the icon-decorated title rendered
   * no h3 at all and a visually-hidden h4 sat directly under the step's h2.
   * Checking every step is the point.
   */
  it('skips no heading level on the safety screen either', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1001');
    await fillToDosage(user);
    await runSafetyScreen(user);
    await waitFor(
      () => {
        expect(screen.getAllByText(/Duplicate therapy/).length).toBeGreaterThan(0);
      },
      CHECK_TIMEOUT,
    );

    // The h3 specifically: `Card` emits a heading element only for a *string*
    // title, so the regression this test was written for showed up as a
    // missing level rather than as a skip the generic walk would catch.
    expect(
      screen.getAllByRole('heading').map((heading) => Number(heading.tagName.slice(1))),
    ).toContain(3);
    expectSoundHeadingOutline();
  }, 20_000);

  it('names each step with its position and state, not by colour alone', async () => {
    renderFlow('?patient=PT-1001');
    const stepper = await screen.findByRole('navigation', { name: 'Prescription steps' });

    expect(within(stepper).getByText(/Step 1 of 4 · complete/)).toBeInTheDocument();
    expect(within(stepper).getByText(/Step 2 of 4 · current/)).toBeInTheDocument();
    expect(within(stepper).getByText(/Step 4 of 4 · locked/)).toBeInTheDocument();
  });

  it('marks the current step with aria-current', async () => {
    renderFlow('?patient=PT-1001');
    const stepper = await screen.findByRole('navigation', { name: 'Prescription steps' });
    const current = within(stepper)
      .getAllByRole('button')
      .filter((button) => button.getAttribute('aria-current') === 'step');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent('Medication');
  });
});

describe('NewPrescriptionPage — entry points', () => {
  it('a cold start opens on the patient picker', async () => {
    renderFlow();
    expect(await screen.findByRole('radiogroup', { name: /Patient/ })).toBeInTheDocument();
  });

  it('a patient deep link pre-selects and opens on the medication step', async () => {
    renderFlow('?patient=PT-1002');
    await screen.findByRole('radio', { name: /Glucophage \(Metformin\)/ });
    // The pinned context strip carries the patient for the rest of the flow.
    expect(screen.getByText(/MRN \u20664436-58/)).toBeInTheDocument();
    expect(screen.getByText('Mona Adel')).toBeInTheDocument();
  });

  it('pins the patient allergy strip', async () => {
    renderFlow('?patient=PT-1002');
    const allergies = await screen.findByRole('region', { name: 'Recorded allergies' });
    expect(within(allergies).getByText('Penicillin')).toBeInTheDocument();
  });
});

describe('NewPrescriptionPage — the blocking safety screen', () => {
  it('blocks between Dosage and Review while the check runs, then reaches Review', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1005');
    await fillToDosage(user);

    await runSafetyScreen(user);

    // Blocked, not merely busy — the review summary does not exist yet.
    expect(await screen.findByTestId('safety-blocking')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Prescription summary' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign & issue/ })).not.toBeInTheDocument();

    await screen.findByRole('heading', { name: 'Prescription summary' }, CHECK_TIMEOUT);
    expect(screen.getByRole('button', { name: /Sign & issue/ })).toBeInTheDocument();
  }, 20_000);

  it('announces the outcome in a live region (F-18)', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1001');
    await fillToDosage(user);

    await runSafetyScreen(user);

    const announcement = await screen.findByTestId('safety-announcement');
    expect(announcement).toHaveAttribute('aria-live', 'polite');
    expect(announcement).toHaveTextContent(/Checking interactions/);

    await waitFor(
      () => {
        expect(announcement).toHaveTextContent(/Safety screen complete/);
      },
      CHECK_TIMEOUT,
    );
  }, 20_000);

  it('states what it found and against what, with the demo source from the data', async () => {
    const user = userEvent.setup();
    // Mona is on Amoxicillin and allergic to Penicillin; prescribing it
    // again is both an allergy conflict and a duplicate.
    renderFlow('?patient=PT-1002');
    await user.click(await screen.findByRole('radio', { name: /Amoxil \(Amoxicillin\)/ }));
    await user.click(screen.getByRole('combobox', { name: /Strength/ }));
    await user.click(await screen.findByRole('option', { name: '500 mg' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(await screen.findByRole('combobox', { name: /Frequency/ }));
    await user.click(await screen.findByRole('option', { name: 'Twice daily' }));
    await runSafetyScreen(user);

    const allergy = await screen.findByText(/Allergy conflict — Penicillin/, {}, CHECK_TIMEOUT);
    expect(allergy).toBeInTheDocument();
    expect(screen.getAllByText(/Found against:/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Demo formulary/).length).toBeGreaterThan(0);

    // A blocking conflict has no override: the medication must change.
    expect(screen.getByText('Cannot be overridden')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change medication' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign & issue/ })).not.toBeInTheDocument();
  }, 20_000);
});

describe('NewPrescriptionPage — acknowledgment', () => {
  /**
   * Khaled is already on Metformin, so prescribing it again is a critical
   * duplicate — a real finding from the seeded data, not a contrived one.
   */
  it('withholds the signing control until the warning is ticked and a reason given', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1001');
    await fillToDosage(user);
    await runSafetyScreen(user);

    await screen.findByText(/Duplicate therapy — Metformin is already active/, {}, CHECK_TIMEOUT);
    expect(screen.queryByRole('button', { name: /Sign & issue/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Acknowledge every safety warning before signing/)).toBeInTheDocument();

    // Prescribing Metformin to a patient already on it raises two findings:
    // the critical duplicate and the interaction with that same drug. Both
    // have to be ticked — acknowledging one does not cover the other.
    const ticks = screen.getAllByRole('checkbox', { name: /I have reviewed/i });
    expect(ticks).toHaveLength(2);
    await user.click(ticks[0]!);
    expect(screen.queryByRole('button', { name: /Sign & issue/ })).not.toBeInTheDocument();
    await user.click(ticks[1]!);
    // Ticked is not enough for a critical finding: a reason is required too.
    expect(screen.queryByRole('button', { name: /Sign & issue/ })).not.toBeInTheDocument();

    await user.type(
      screen.getByRole('textbox', { name: /Reason for proceeding/ }),
      'Existing prescription is being cancelled today.',
    );

    expect(await screen.findByRole('button', { name: /Sign & issue/ })).toBeInTheDocument();
  }, 20_000);

  it('drops the acknowledgment when the dosage changes, and locks Review again', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1001');
    await fillToDosage(user);
    await runSafetyScreen(user);

    await waitFor(
      () => {
        expect(screen.getAllByText(/Duplicate therapy/).length).toBeGreaterThan(0);
      },
      CHECK_TIMEOUT,
    );
    for (const tick of screen.getAllByRole('checkbox', { name: /I have reviewed/i })) {
      await user.click(tick);
    }
    await user.type(
      screen.getByRole('textbox', { name: /Reason for proceeding/ }),
      'Accepted.',
    );
    expect(await screen.findByRole('button', { name: /Sign & issue/ })).toBeInTheDocument();

    // Go back and change what was screened.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    const quantity = await screen.findByRole('spinbutton', { name: /Quantity/ });
    await user.clear(quantity);
    await user.type(quantity, '90');

    // The verdict and the tick went together; Review is unreachable again.
    expect(screen.queryByRole('button', { name: /Sign & issue/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run safety screen' })).toBeInTheDocument();
  }, 20_000);
});

describe('NewPrescriptionPage — fail closed', () => {
  it('A FAILED CHECK RENDERS NO SIGNING CONTROL AT ALL', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1001&simulate=error');
    await fillToDosage(user);

    await runSafetyScreen(user);

    await screen.findByText(/Interaction check unavailable/, {}, CHECK_TIMEOUT);

    // Not "disabled" — absent. There is no control to re-enable.
    expect(screen.queryByRole('button', { name: /Sign/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Prescription summary' })).not.toBeInTheDocument();

    // Exactly the two actions UX §2.7 allows on a failed screen.
    expect(screen.getByRole('button', { name: 'Retry check' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Save as draft' }).length).toBeGreaterThan(0);
  }, 20_000);

  it('a result it cannot read is a failure, not an empty clear verdict', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1001&simulate=unreadable');
    await fillToDosage(user);

    await runSafetyScreen(user);

    await screen.findByText(/Interaction check unavailable/, {}, CHECK_TIMEOUT);
    expect(screen.getByText('No usable result')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign/ })).not.toBeInTheDocument();
  }, 20_000);
});

describe('NewPrescriptionPage — validation and navigation', () => {
  it('will not continue past a step with nothing chosen', async () => {
    const user = userEvent.setup();
    renderFlow();
    await screen.findByRole('radiogroup', { name: /Patient/ });

    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('Select the patient this prescription is for.')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: /Patient/ })).toBeInTheDocument();
  });

  it('preserves what was entered when stepping back', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1001');
    await fillToDosage(user);

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('radio', { name: /Glucophage \(Metformin\)/ })).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('spinbutton', { name: /Duration/ })).toHaveValue(30);
  }, 20_000);
});

describe('NewPrescriptionPage — signing', () => {
  it('signs a clear prescription and lands on its detail page', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1005');
    await fillToDosage(user);
    await runSafetyScreen(user);

    const sign = await screen.findByRole('button', { name: /Sign & issue/ }, CHECK_TIMEOUT);
    await user.click(sign);

    await screen.findByRole('heading', { name: 'Prescription detail' }, CHECK_TIMEOUT);
  }, 20_000);

  it('does not claim a prescription was sent anywhere', async () => {
    const user = userEvent.setup();
    renderFlow('?patient=PT-1005');
    await fillToDosage(user);
    await runSafetyScreen(user);
    await screen.findByRole('button', { name: /Sign & issue/ }, CHECK_TIMEOUT);

    expect(screen.getByText(/No pharmacy system is connected/)).toBeInTheDocument();
  }, 20_000);
});

describe('NewPrescriptionPage — what the services say', () => {
  it('a formulary that will not load is an error, and no form is offered', async () => {
    vi.spyOn(prescriptionService, 'listMedications').mockRejectedValue(
      Object.assign(new Error('API error: server'), { kind: 'server', ref: 'x' }),
    );
    renderFlow('?patient=PT-1005');

    expect(
      await screen.findByText("Couldn't load the formulary", undefined, CHECK_TIMEOUT),
    ).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });

  it.each([
    ['its answer was lost', { kind: 'network' }],
    ['it was already issued', { kind: 'conflict', code: 'idempotency_request_committed', detail: 'x' }],
    ['an error of the server’s own', { kind: 'server', ref: 'req-1' }],
  ])('does not claim nothing was issued after: %s, nor after a refused retry', async (_name, answer) => {
    const user = userEvent.setup();
    const sign = vi
      .spyOn(prescriptionService, 'sign')
      .mockRejectedValueOnce(Object.assign(new Error('API error'), answer))
      .mockRejectedValue(Object.assign(new Error('API error'), { kind: 'not_found' }));
    renderFlow('?patient=PT-1005');
    await fillToDosage(user);
    await runSafetyScreen(user);

    const button = await screen.findByRole('button', { name: /Sign & issue/ }, CHECK_TIMEOUT);
    await user.click(button);
    expect(await screen.findByText('The outcome is not known', undefined, CHECK_TIMEOUT)).toBeInTheDocument();
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await waitFor(() => expect(sign).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByText('The outcome is not known')).toHaveLength(2));
    expect(screen.queryByText(/Could not sign|Nothing was issued/)).toBeNull();
  }, 20_000);

  it('a refused signature reports the server’s reason, not a generic retry', async () => {
    const user = userEvent.setup();
    vi.spyOn(prescriptionService, 'sign').mockRejectedValue(
      Object.assign(new Error('API error: conflict'), {
        kind: 'conflict',
        code: 'allergy_conflict',
        detail: 'Omar Farouk has a recorded Penicillin allergy.',
      }),
    );
    renderFlow('?patient=PT-1005');
    await fillToDosage(user);
    await runSafetyScreen(user);

    await user.click(await screen.findByRole('button', { name: /Sign & issue/ }, CHECK_TIMEOUT));

    expect(
      await screen.findByText(
        'Omar Farouk has a recorded Penicillin allergy.',
        undefined,
        CHECK_TIMEOUT,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Prescription detail' })).not.toBeInTheDocument();
  }, 20_000);
});

/**
 * #439 — the patient's record can change between the screen and the signature.
 * The server refuses; the page must then screen again and show that result,
 * never the outdated clear one beside a live signing control.
 */
describe('NewPrescriptionPage — a safety refusal at signing', () => {
  const ALLERGY: AuthoringSafetyWarning = {
    id: 'allergy-1',
    kind: 'allergy',
    severity: 'critical',
    title: 'Allergy conflict (test)',
    detail: 'Synthetic allergy finding.',
    against: ['Recorded allergy (test)'],
    blocking: true,
    source: 'clinical-service',
  };
  const INTERACTION: AuthoringSafetyWarning = {
    ...ALLERGY,
    id: 'interaction-1',
    kind: 'interaction',
    title: 'Interaction (test)',
    detail: 'Synthetic interaction finding.',
    blocking: false,
  };

  const refusal = (code: string) =>
    Object.assign(new Error('API error: conflict'), {
      kind: 'conflict',
      code,
      detail: `Refused: ${code}`,
    });

  /** A clean first screen, then a signature refused with `code`. */
  async function signAndBeRefused(
    code: string,
    recheck: () => Promise<readonly AuthoringSafetyWarning[]>,
  ) {
    const user = userEvent.setup();
    const check = vi
      .spyOn(prescriptionService, 'checkSafety')
      .mockResolvedValueOnce([])
      .mockImplementation(recheck);
    const sign = vi.spyOn(prescriptionService, 'sign').mockRejectedValueOnce(refusal(code));
    renderFlow('?patient=PT-1005');
    await fillToDosage(user);
    await runSafetyScreen(user);
    const button = await screen.findByRole('button', { name: /Sign & issue/ }, CHECK_TIMEOUT);
    expect(screen.getByText('No allergy, interaction or duplicate-therapy warnings')).toBeInTheDocument();
    await user.click(button);
    await screen.findByText(`Refused: ${code}`, undefined, CHECK_TIMEOUT);
    return { user, check, sign };
  }

  function expectNoClearResultAndNoSigning() {
    expect(screen.queryByText('No allergy, interaction or duplicate-therapy warnings')).not.toBeInTheDocument();
    expect(screen.queryByText(/No allergy, interaction or duplicate-therapy warnings/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sign & issue/ })).not.toBeInTheDocument();
  }

  it('allergy_conflict: shows the new conflict and withdraws signing', async () => {
    const { check, sign } = await signAndBeRefused('allergy_conflict', () =>
      Promise.resolve([ALLERGY]),
    );

    expect(
      await screen.findByText(/Allergy conflict \(test\)/, undefined, CHECK_TIMEOUT),
    ).toBeInTheDocument();
    expect(screen.getByText('Cannot be overridden')).toBeInTheDocument();
    expect(screen.getByText(/A blocking safety warning stands/)).toBeInTheDocument();
    expectNoClearResultAndNoSigning();
    expect(check).toHaveBeenCalledTimes(2);
    expect(sign).toHaveBeenCalledTimes(1);
  }, 20_000);

  const allergyStrip = () => within(screen.getByRole('region', { name: 'Recorded allergies' }));

  it('the patient panel shows the allergy that caused the refusal, never that there are none', async () => {
    const record = vi
      .spyOn(prescriptionService, 'listRecordedAllergies')
      .mockResolvedValue({ allergies: [], hasSevereAllergy: false });
    const directory = vi.spyOn(patientDirectory, 'listPatients');
    let answer: (warnings: readonly AuthoringSafetyWarning[]) => void = () => undefined;
    await signAndBeRefused('allergy_conflict', () => {
      record.mockResolvedValue({ allergies: ['Penicillin'], hasSevereAllergy: true });
      return new Promise((resolve) => {
        answer = resolve;
      });
    });

    // The directory behind the patient picker is read again too.
    expect(directory).toHaveBeenCalledTimes(2);
    // While the new screen runs, the old answer is no longer stated as fact.
    expect(allergyStrip().queryByText('No allergies on this hospital’s allergy list')).not.toBeInTheDocument();
    expect(allergyStrip().getByText('Checking the patient’s record…')).toBeInTheDocument();

    answer([ALLERGY]);
    expect(await allergyStrip().findByText('Penicillin')).toBeInTheDocument();
    expect(allergyStrip().queryByText('No allergies on this hospital’s allergy list')).not.toBeInTheDocument();
    expect(screen.getByText(/Allergy conflict \(test\)/)).toBeInTheDocument();
  }, 20_000);

  it('a panel read that fails after the refusal says so, never that there are none', async () => {
    const record = vi
      .spyOn(prescriptionService, 'listRecordedAllergies')
      .mockResolvedValue({ allergies: [], hasSevereAllergy: false });
    await signAndBeRefused('allergy_conflict', () => {
      record.mockRejectedValue(
        Object.assign(new Error('API error: server'), { kind: 'server', detail: 'down' }),
      );
      return Promise.resolve([ALLERGY]);
    });

    expect(await allergyStrip().findByRole('alert', undefined, CHECK_TIMEOUT)).toHaveTextContent(
      'Couldn’t load the current allergies.',
    );
    expect(allergyStrip().queryByText('No allergies on this hospital’s allergy list')).not.toBeInTheDocument();
  }, 20_000);

  it('withdraws the clear result and signing while the new screen is running', async () => {
    await signAndBeRefused('allergy_conflict', () => new Promise(() => undefined));

    expect(await screen.findByTestId('safety-blocking')).toBeInTheDocument();
    expectNoClearResultAndNoSigning();
  }, 20_000);

  it('a new screen that fails is reported as failed, and signing waits for a retry', async () => {
    let down = true;
    const { user, check } = await signAndBeRefused('allergy_conflict', () =>
      down ? Promise.reject(new Error('down')) : Promise.resolve([ALLERGY]),
    );

    await screen.findByText(/Interaction check unavailable/, undefined, CHECK_TIMEOUT);
    expect(screen.getByText(/The safety screen could not complete/)).toBeInTheDocument();
    expectNoClearResultAndNoSigning();

    down = false;
    await user.click(screen.getByRole('button', { name: 'Retry check' }));
    await screen.findByText(/Allergy conflict \(test\)/, undefined, CHECK_TIMEOUT);
    expectNoClearResultAndNoSigning();
    expect(check).toHaveBeenCalledTimes(3);
  }, 20_000);

  it('acknowledgment_required: asks for the acknowledgment, then signs with it', async () => {
    const { user, sign } = await signAndBeRefused('acknowledgment_required', () =>
      Promise.resolve([INTERACTION]),
    );

    const tick = await screen.findByRole('checkbox', { name: /I have reviewed/i }, CHECK_TIMEOUT);
    expectNoClearResultAndNoSigning();

    await user.click(tick);
    await user.type(screen.getByRole('textbox', { name: /Reason for proceeding/ }), 'Reviewed.');
    await user.click(await screen.findByRole('button', { name: /Sign & issue/ }));

    await screen.findByRole('heading', { name: 'Prescription detail' }, CHECK_TIMEOUT);
    expect(sign).toHaveBeenCalledTimes(2);
    expect(sign.mock.calls[1]?.[0].acknowledgment).toMatchObject({
      warningIds: ['interaction-1'],
      reason: 'Reviewed.',
    });
  }, 20_000);

  it('safety_check_unavailable: signing returns only after a fresh clear screen', async () => {
    let answer: (warnings: readonly AuthoringSafetyWarning[]) => void = () => undefined;
    const { check } = await signAndBeRefused(
      'safety_check_unavailable',
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    await screen.findByTestId('safety-blocking');
    expectNoClearResultAndNoSigning();

    answer([]);
    expect(
      await screen.findByRole('button', { name: /Sign & issue/ }, CHECK_TIMEOUT),
    ).toBeInTheDocument();
    expect(check).toHaveBeenCalledTimes(2);
  }, 20_000);

  it('a late refusal does not screen a prescription that was edited meanwhile', async () => {
    const user = userEvent.setup();
    const check = vi.spyOn(prescriptionService, 'checkSafety').mockResolvedValue([]);
    let refuse: (error: Error) => void = () => undefined;
    vi.spyOn(prescriptionService, 'sign').mockImplementation(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    renderFlow('?patient=PT-1005');
    await fillToDosage(user);
    await runSafetyScreen(user);
    await user.click(await screen.findByRole('button', { name: /Sign & issue/ }, CHECK_TIMEOUT));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    const quantity = await screen.findByRole('spinbutton', { name: /Quantity/ });
    await user.clear(quantity);
    await user.type(quantity, '90');

    refuse(refusal('allergy_conflict'));
    await screen.findByText('Refused: allergy_conflict', undefined, CHECK_TIMEOUT);

    expect(check).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Run safety screen' })).toBeInTheDocument();
    expectNoClearResultAndNoSigning();
  }, 20_000);

  it('a late refusal also drops a newer clear result, screened before the refusal', async () => {
    const user = userEvent.setup();
    const check = vi
      .spyOn(prescriptionService, 'checkSafety')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValue([ALLERGY]);
    let refuse: (error: Error) => void = () => undefined;
    vi.spyOn(prescriptionService, 'sign').mockImplementation(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    renderFlow('?patient=PT-1005');
    await fillToDosage(user);
    await runSafetyScreen(user);
    await user.click(await screen.findByRole('button', { name: /Sign & issue/ }, CHECK_TIMEOUT));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    const quantity = await screen.findByRole('spinbutton', { name: /Quantity/ });
    await user.clear(quantity);
    await user.type(quantity, '90');
    await runSafetyScreen(user);
    await screen.findByText('No allergy, interaction or duplicate-therapy warnings', undefined, CHECK_TIMEOUT);
    expect(check).toHaveBeenCalledTimes(2);

    refuse(refusal('allergy_conflict'));
    await screen.findByText(/Allergy conflict \(test\)/, undefined, CHECK_TIMEOUT);
    expect(check).toHaveBeenCalledTimes(3);
    expectNoClearResultAndNoSigning();
  }, 20_000);

  it('a refusal that is not about safety does not re-run the screen', async () => {
    const { check } = await signAndBeRefused('invalid_status_transition', () =>
      Promise.resolve([ALLERGY]),
    );
    expect(check).toHaveBeenCalledTimes(1);
  }, 20_000);
});

describe('NewPrescriptionPage — a renewal whose old dose is not a listed strength', () => {
  it('shows what the old prescription said, and does not go on without a strength', async () => {
    const user = userEvent.setup();
    const [source] = await prescriptionService.listPrescriptions();
    if (source === undefined) throw new Error('seed dataset is empty');
    await prescriptionService.saveDraft({
      ...emptyDraft('draft-renew-test', '2026-12-30T09:00:00.000Z'),
      patient: source.patient,
      medication: { genericName: 'Metformin', strength: '' },
      origin: 'renewal',
      renewedFrom: 'RX-200009',
      previous: {
        name: 'Glucophage',
        strength: '850 mg',
        dosage: '1 tablet',
        frequency: 'Twice daily',
      },
    });
    renderFlow('?draft=draft-renew-test');

    expect(await screen.findByText('What prescription RX-200009 says')).toBeInTheDocument();
    expect(screen.getByText('1 tablet')).toBeInTheDocument();
    const old = screen.getByText('850 mg');
    const strength = await screen.findByRole('combobox', { name: /Strength/ });
    // Directly above the choice, below the list of medications.
    const last = screen.getAllByRole('radio').at(-1)!;
    expect(last.compareDocumentPosition(old)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(old.compareDocumentPosition(strength)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(strength).toHaveTextContent('Choose a strength…');

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Choose a strength stocked for Glucophage.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Frequency/ })).not.toBeInTheDocument();

    await user.click(strength);
    await user.click(await screen.findByRole('option', { name: '850 mg' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('combobox', { name: /Frequency/ })).toBeInTheDocument();
    expect(screen.getByText('What prescription RX-200009 says')).toBeInTheDocument();
  });
});
