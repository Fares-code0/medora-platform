/**
 * English — the source catalogue (C-09).
 *
 * **English is the only file written by hand as prose.** Every other
 * locale is typed as `Record<MessageKey, string>` against this object, so
 * a missing or misspelled key in a translation is a compile error rather
 * than a silent fallback. Adding a string is: add it here, then add it to
 * every translation — the typechecker will not let you forget one.
 *
 * ── What is in here, and what is deliberately not ────────────────────
 *
 * The catalogue covers **every screen**. The state and auth-failure
 * blocks came first — they are what a patient reads when something has
 * gone wrong, which is the worst moment to be facing a language you do
 * not speak — and the rest of the app followed.
 *
 * ── The line: what does NOT get a key ───────────────────────────────
 *
 * Until 2026-11-23 there were three exclusions: the emergency guidance,
 * the affordances leading to it, and the clinical vocabulary the record
 * is written in (allergy severity, medication and prescription status,
 * lab flags, history kinds). On that date the W-10 owner APPROVED
 * localizing all application-controlled copy, those three included. They
 * now have keys here — `emergency.*`, `crash.*`, `support.urgent.*`,
 * `upgrade.emergency`, `messages.urgencyNotice`, `health.allergy.severity.*`,
 * `health.medication.status.*`, `health.history.kind.*`,
 * `health.labs.flag.*`, `health.prescriptions.status.*` — with English
 * byte-identical to what the screens showed before.
 *
 * ⚠ **The approval covers translating only.** The W-10 clinical and legal
 * sign-off (`docs/SIGNOFF.md`) is still NOT given. The Arabic of every
 * emergency and clinical key is an engineering draft awaiting the named
 * clinical reviewer; `i18n.test.tsx` lists those namespaces so the
 * review has a definite scope.
 *
 * What still gets no key is **data**: patient-entered text, names, doctor
 * names, the clinic's records, server-supplied notification text, and
 * operator-configured emergency number labels (`whenToUse`, `label`).
 * "Medora" is a name and is not a key either.
 *
 * **Disclaimers are on the near side of the line and DO get keys** — "does
 * not give medical advice", "not monitored around the clock", "support is
 * about the app, not your health". They say what Medora is not, which is
 * product and legal copy rather than clinical guidance. W-10's sign-off
 * covers this catalogue along with everything else before a build ships,
 * and the patient who chooses Arabic is told, in Arabic, that no native
 * speaker has read it yet (`language.reviewPending`).
 *
 * Keys are namespaced by surface (`state.*`, `action.*`, `a11y.*`,
 * `nav.*`, `home.*`, and so on). Interpolation is `{name}`; see `useT`.
 */

export const en = {
  // ── Generic screen states ──────────────────────────────────────────
  'state.empty.title': 'Nothing here yet',
  'state.empty.body': 'When there is something to show, it will appear here.',
  'state.offline.banner':
    "You're offline. You can read what's already here, but changes won't save.",

  // ── Errors, one pair per `ApiError` kind ───────────────────────────
  // The pairing is what `ErrorState` renders: a title that names what
  // happened and a body that says what to do about it. A kind with no
  // distinct pair here would be a kind the patient cannot tell apart
  // from another (checklist R-03).
  'state.error.title': 'Something went wrong',
  'state.error.body': 'An unexpected problem stopped this from loading.',
  'state.error.network.title': "You're offline",
  'state.error.network.body': 'Medora could not connect. Check your connection and try again.',
  'state.error.timeout.title': 'That took too long',
  'state.error.timeout.body': 'Medora did not get a response in time. Try again in a moment.',
  'state.error.auth.title': 'Please sign in again',
  'state.error.auth.body': 'Your session has ended for your security.',
  'state.error.forbidden.title': 'Not available to you',
  'state.error.forbidden.body': 'This information is not part of what you can see in Medora.',
  'state.error.notFound.title': 'Not found',
  'state.error.notFound.body': 'This is no longer here. It may have been changed or removed.',
  'state.error.conflict.title': 'This changed while you were looking',
  'state.error.conflict.body':
    'Someone at the hospital updated it. Reload to see the current version.',
  'state.error.rateLimited.title': 'Too many attempts',
  'state.error.rateLimited.body': 'Please wait {seconds} seconds before trying again.',
  'state.error.validation.title': "That didn't work",
  'state.error.validation.body':
    'Some of the details were not accepted. Check the form and try again.',
  'state.error.cancelled.title': 'Cancelled',
  'state.error.cancelled.body': 'That request was stopped.',
  // `{ref}` is a correlation id, not free text — see `ErrorState`'s rule
  // about never rendering a server message.
  'state.error.server.title': 'Medora had a problem',
  'state.error.server.body': 'Something failed on our side. Reference {ref}.',
  'state.error.contract.title': 'Something looks wrong',
  'state.error.contract.body':
    'Medora received an unexpected response. Try again, and contact your hospital if it keeps happening.',
  'state.error.unavailable.title': 'Not available yet',
  // ── What an unbuilt endpoint was going to do (the seam) ───────────
  //
  // `EndpointNotImplementedError` carries one of these, and `ErrorState`
  // and `authErrorKey` interpolate it into a translated sentence. They
  // used to be plain English strings in the service layer, which made
  // every refusal half-translated: "Recent activity غير متاح بعد."
  'capability.profileEdit': 'Editing your personal details',
  'capability.privacyRequests': 'Viewing your privacy requests',
  'capability.dataExport': 'Requesting your data',
  'capability.accountClosure': 'Requesting to close your account',
  'capability.clinic': 'Hospital information',
  'capability.recentActivity': 'Recent activity',
  'capability.healthRecords': 'Your health records',
  'capability.messages': 'Messages',

  'state.error.unavailable.body':
    '{capability} is still being built. It will appear here once it is ready.',

  // ── Authentication failures ────────────────────────────────────────
  // The same class of string as the block above — what a patient reads
  // when something has gone wrong — and, like it, entirely non-clinical.
  //
  // `auth.error.unknownAddress` is deliberately ABSENT. The backend
  // answers a wrong password and an unknown address identically, with
  // identical timing, and a catalogue entry saying "no account with that
  // email" would hand back the distinction the server hides.
  'auth.error.unknown': 'Something went wrong. Please try again.',
  'auth.error.unavailable':
    '{capability} is not available yet. This part of Medora is still being built.',
  'auth.error.invalidCredentials':
    'That email and password do not match. Check them and try again.',
  'auth.error.emailUnverified':
    'Confirm your email address before signing in. Check your inbox for the link.',
  'auth.error.accountInactive':
    'This account is not active, so it cannot sign in right now. Contact support for help.',
  'auth.error.otpInvalid':
    'That code is not right or was already used. Wait for the next code in your authenticator app, then try again.',
  'auth.error.tokenInvalid': 'That link is no longer valid. Request a new one.',
  'auth.error.emailTaken': 'There is already an account with that email address.',
  'auth.error.weakPassword': 'Choose a stronger password.',
  'auth.error.rateLimited': 'Too many attempts. Wait {seconds} seconds and try again.',
  'auth.error.validation': 'Some details were not accepted. Check the form and try again.',
  'auth.error.network': "Medora couldn't connect. Check your connection.",
  'auth.error.timeout': 'That took too long. Try again in a moment.',
  'auth.error.forbidden': 'This account cannot sign in to the Medora patient app.',
  'auth.error.conflict': 'There is already an account with those details.',
  'auth.error.server': 'Medora had a problem. Reference {ref}.',
  'auth.error.currentPasswordWrong': 'That is not your current password.',

  // ── Generic actions ────────────────────────────────────────────────
  'action.retry': 'Try again',
  'action.cancel': 'Cancel',
  'action.close': 'Close',
  'action.back': 'Back',

  // ── Accessibility labels that are not visible text ─────────────────
  'a11y.loading': 'Loading, please wait',
  // A read-only row, as a screen reader announces it.
  'a11y.readOnly': '{value}, read only',
  'a11y.listSeparator': '{title}, {value}',
  // A required field's spoken label: the visible asterisk is not read out.
  'a11y.field.required': '{label}, required',
  'a11y.password.show': 'Show password',
  'a11y.password.hide': 'Hide password',
  // Announced when a "Show more" brings a page in. Nothing moves focus
  // and nothing new is read, so without this a screen-reader user gets
  // silence where a sighted user gets twenty more rows (S-07).
  'a11y.pageLoaded': 'Loaded. Showing {shown} of {total}.',

  // ── The language switcher itself ───────────────────────────────────
  'language.title': 'Language',
  'language.restartRequired':
    'Arabic lays the screen out right to left. Close and reopen Medora to apply it.',

  'language.reviewPending': 'The Arabic translation has not yet been reviewed by a native speaker.',

  // Preferences — the first screen migrated onto the catalogue.
  'preferences.appearance.title': 'Appearance',
  'preferences.theme.title': 'Theme',
  'preferences.theme.system': 'Follow my phone',
  'preferences.theme.light': 'Light',
  'preferences.theme.dark': 'Dark',
  'preferences.textSize.title': 'Text size',
  'preferences.textSize.body':
    "Medora follows the text size set on your phone. Change it in your phone's accessibility settings and Medora will match.",

  'auth.field.email': 'Email',
  'auth.field.password': 'Password',
  'auth.field.firstName': 'First name',
  'auth.field.lastName': 'Last name',
  'auth.field.phone': 'Phone number',
  'auth.field.confirmPassword': 'Confirm password',
  'auth.action.signIn': 'Sign in',
  'auth.action.createAccount': 'Create an account',
  'auth.action.backToSignIn': 'Back to sign in',

  'auth.welcome.tagline': 'Your appointments, your records and your hospitals, in one place.',
  'auth.welcome.disclaimer':
    'Medora is a clinical service. It does not give medical advice and it is not monitored around the clock.',

  'auth.login.notice.sessionExpired': 'Your session ended for your security. Sign in to continue.',
  // `{duration}` is `formatMinutes`, not a bare number: "1 minutes" is
  // wrong in English and "5 دقيقة" is wrong in Arabic.
  'auth.login.notice.locked':
    'Medora signed you out after {duration} without use, for your security. Sign in to continue.',
  'auth.login.forgotPassword': 'Forgot your password?',

  // The second factor is an authenticator app's code (backend StepUpService):
  // nothing is sent, and `POST /auth/otp/resend` neither delivers a code nor
  // moves the challenge's expiry, ten minutes after it was issued. So the copy
  // promises no message and no extra time: a newer code comes from the app.
  // When email or SMS delivery exists (RM M19) the wording changes back.
  'auth.otp.title': 'Two-step verification',
  'auth.otp.body':
    'Enter the 6-digit code from your authenticator app. The code changes every 30 seconds.',
  'auth.otp.field': 'Verification code',
  'auth.otp.submit': 'Verify',
  'auth.otp.resend': 'I need a newer code',
  'auth.otp.resendCooldown': 'I need a newer code ({seconds}s)',
  'auth.otp.resent':
    'Your app shows a new code every 30 seconds. This sign-in ends 10 minutes after it began.',
  'auth.otp.expired': 'This sign-in has expired. Go back and sign in again.',
  'auth.otp.useRecovery': 'Use a recovery code instead',
  'auth.otp.useAuthenticator': 'Use my authenticator app instead',
  'auth.otp.recoveryBody':
    'Enter one of the recovery codes you saved when you turned on two-factor authentication. Each code works only once.',
  'auth.otp.recoveryField': 'Recovery code',
  'auth.otp.recoverySubmit': 'Verify recovery code',
  'auth.otp.recoveryRequired': 'Enter a recovery code.',
  'auth.otp.recoveryInvalid': 'That recovery code is not valid. Check it and try again.',

  'auth.register.title': 'Create your account',
  'auth.register.passwordHint':
    'At least 8 characters, with an uppercase letter, a number and a symbol.',
  'auth.register.acceptTerms': 'I accept the Terms & Conditions',
  'auth.register.acceptPrivacy': 'I accept the Privacy Policy',

  // ── Consent (E-05) ────────────────────────────────────────────────
  'consent.title': 'Terms and privacy',
  'consent.intro': 'What you agree to when you use Medora, and how your information is used.',
  'consent.terms.title': 'Terms and conditions',
  'consent.terms.body':
    'How Medora may be used, and what it is not — it is not an emergency service and it does not give medical advice.',
  'consent.privacy.title': 'Privacy policy',
  'consent.privacy.body': 'What is recorded about you, who may see it, and how long it is kept.',
  'consent.read': 'Read the document',
  'consent.unpublished':
    'This document has not been published in the app yet. Ask reception for a copy.',
  'consent.openFailed': 'That document could not be opened. Check your connection and try again.',
  'consent.version': 'Version {version}',
  'consent.reviewLink': 'Read the terms and the privacy policy',
  'profile.consent': 'Terms and privacy',
  'auth.register.submit': 'Create account',
  'auth.register.recordsNotice':
    'Creating an account does not give Medora access to records held elsewhere. The hospital that holds your medical record links your account to it separately.',
  'auth.register.haveAccount': 'I already have an account',

  'auth.verify.title': 'Confirm your email',
  'auth.verify.body': 'We sent a link to {email}. Open it to finish setting up your account.',
  'auth.verify.resend': 'Send the link again',
  'auth.verify.resendCooldown': 'Send the link again ({seconds}s)',
  'auth.verify.resent': 'We have sent the link again.',

  'auth.forgot.title': 'Reset your password',
  'auth.forgot.body':
    'Enter the email address on your Medora account and we will send a reset link.',
  // Worded "if there is an account" in every language. A confirmation
  // that only appears for real addresses is an enumeration oracle with a
  // friendly tone, and a translation that says "we have sent you an
  // email" would reintroduce it.
  'auth.forgot.sent':
    'If there is an account with that address, a reset link is on its way. The link expires shortly.',
  'auth.forgot.submit': 'Send reset link',
  'auth.forgot.haveCode': 'I have a reset code',

  'auth.reset.title': 'Choose a new password',
  'auth.reset.tokenLabel': 'Reset code',
  'auth.reset.tokenHint': 'From the email we sent you.',
  'auth.reset.newPassword': 'New password',
  'auth.reset.confirmNewPassword': 'Confirm new password',
  'auth.reset.submit': 'Save new password',
  'auth.reset.done': 'Your password has been changed. Sign in with your new password.',

  'auth.password.rule.length': 'At least {count} characters',
  'auth.password.rule.lower': 'A lowercase letter',
  'auth.password.rule.upper': 'An uppercase letter',
  'auth.password.rule.digit': 'A number',
  'auth.password.rule.symbol': 'A symbol',
  'auth.password.rules.a11y': 'Password requirements. {missing} still needed.',
  'auth.password.rules.a11yMet': 'Password requirements. All met.',

  // ── Security: password change and 2FA (P-05, D-16) ────────────────
  'security.changePassword.success':
    'Your password has been changed. Any other device signed in to Medora has been signed out.',
  'security.changePassword.current': 'Current password',
  'security.changePassword.new': 'New password',
  'security.changePassword.confirm': 'Confirm new password',
  'security.changePassword.notice':
    'Changing your password signs you out everywhere else. You stay signed in on this phone.',
  'security.changePassword.submit': 'Change password',

  'security.twoFactor.start': 'Set up two-factor authentication',
  'security.twoFactor.passwordIntro':
    'First confirm it is you: enter your password. Nothing is set up until it checks out.',
  'security.twoFactor.continue': 'Continue',
  'security.twoFactor.cancel': 'Cancel',
  'security.twoFactor.intro':
    'Add Medora to your authenticator app, then enter the 6-digit code it shows.',
  'security.twoFactor.openApp': 'Open my authenticator app',
  'security.twoFactor.manualKey': 'Or enter this key by hand',
  'security.twoFactor.recoveryTitle': 'Recovery codes',
  'security.twoFactor.recoveryBody':
    'Write these down and keep them somewhere safe. They are shown once and cannot be shown again — if you lose your phone, they are how you get back in.',
  'security.twoFactor.codeLabel': '6-digit code',
  'security.twoFactor.confirm': 'Turn on two-factor authentication',
  'security.twoFactor.enabled':
    'Two-factor authentication is on. You will be asked for a new code the next time you sign in. Each code works only once.',
  'security.twoFactor.disableIntro':
    'Already using two-factor authentication? Enter your password to turn it off. You will be signed out on every device, this phone included, and will need to sign in again.',
  'security.twoFactor.disable': 'Turn off two-factor authentication',
  'security.twoFactor.disabled':
    'Turning off two-factor authentication signed you out on every device, including this phone. Sign in again to continue.',
  'security.twoFactor.statusOn': 'Two-factor authentication is on.',
  'security.twoFactor.statusOff': 'Two-factor authentication is off.',
  'security.twoFactor.codesLeftOne': '1 recovery code left.',
  'security.twoFactor.codesLeftMany': '{count} recovery codes left.',
  'security.twoFactor.codesLow':
    'Running low. Replacing your authenticator app gives you a new set.',
  'security.twoFactor.codesNone':
    'No recovery codes left. If you lose your authenticator app you will not be able to sign in. Replace the app to get a new set.',
  'security.twoFactor.replace': 'Replace my authenticator app',
  'security.twoFactor.replaceIntro':
    'Your current app and recovery codes keep working until the new app is confirmed.',
  'security.twoFactor.currentCodeLabel': 'Code from your current app',
  'security.twoFactor.newCodeLabel': 'Code from the new app',
  'security.twoFactor.replaceConfirm': 'Replace authenticator app',
  'security.twoFactor.replaced':
    'Your new authenticator app is in use. The old app and the old recovery codes no longer work.',
  'security.twoFactor.newCodesTitle': 'Your new recovery codes',
  'security.twoFactor.replaceExpired':
    'This replacement expired before it was confirmed. Start again.',
  'security.twoFactor.currentCodeInvalid':
    'That code did not match your current authenticator app or was already used. Wait for the next code, then try again.',
  'security.twoFactor.lockedOut':
    'Too many failed attempts. For your security, this session has been signed out.',
  'security.twoFactor.signInAgain': 'Sign in again',
  'security.twoFactor.done': 'Done',

  // ── Navigation (the shell) ────────────────────────────────────────
  //
  // "Medora" is not a key anywhere: it is a name, and a name does not
  // get translated.
  'nav.tab.home': 'Home',
  'nav.tab.discover': 'Discover',
  'nav.tab.appointments': 'Appointments',
  'nav.tab.messages': 'Messages',
  'nav.tab.profile': 'Profile',
  // `{count}` is a whole number of unread notifications; the two forms
  // are the reason this is two keys rather than one with a plural slot.
  'nav.tab.unreadOne': '{tab}, 1 unread notification',
  'nav.tab.unreadMany': '{tab}, {count} unread notifications',
  'nav.title.discover': 'Discover',
  'nav.title.doctor': 'Doctor',
  'nav.title.hospitals': 'Hospitals',
  'nav.title.compareHospitals': 'Compare hospitals',
  'nav.title.hospital': 'Hospital',
  'nav.title.rescheduleRequest': 'Reschedule request',
  'nav.title.appointments': 'Appointments',
  'nav.title.appointment': 'Appointment',
  'nav.title.messages': 'Messages',
  'nav.title.conversation': 'Conversation',
  'nav.title.profile': 'Profile',
  'nav.title.yourDetails': 'Your details',
  'nav.title.healthRecords': 'Health records',
  'nav.title.tests': 'Tests',
  'nav.title.insurance': 'Insurance',
  'nav.title.notifications': 'Notifications',
  'nav.title.notificationPrefs': 'Notification settings',
  'nav.title.privacy': 'Your data',
  'nav.title.consent': 'Terms and privacy',
  'nav.title.appearance': 'Appearance',
  'nav.title.security': 'Security',
  'nav.title.help': 'Help',

  // ── Home (F-01…F-04) ──────────────────────────────────────────────
  'home.greeting': 'Hello, {name}',
  // Used when the session carries no display name. "there" is what the
  // English sentence needs; Arabic greets without one.
  'home.greetingAnonymous': 'Hello there',
  'home.subtitle': 'Here is what is coming up.',
  'home.nextAppointment': 'Next appointment',
  'home.seeAll': 'See all',
  'home.empty.title': 'Nothing booked',
  'home.empty.body': 'When you have an appointment it will show here.',
  'home.empty.action': 'Book an appointment',
  'home.nextAppointment.a11y': 'Next appointment, {when} with {doctor}',
  'home.nextAppointment.a11yHospital': 'Next appointment, {when} with {doctor}, at {hospital}',
  'home.nextAppointment.hint': 'Opens the appointment',
  'home.quickActions': 'Quick actions',
  'home.action.book': 'Book',
  'home.action.find': 'Find a doctor',
  'home.action.messages': 'Messages',
  'home.action.records': 'Records',
  'home.disclaimer':
    'Medora does not give medical advice. For anything urgent, call your clinic. For an emergency, use Emergency help.',
  'home.activity.title': 'Recent activity',
  'home.announcements.title': 'Announcements',
  // The expanded Home header (2026-12-11 redesign). Notifications and
  // settings are reachable from the header as well as from Profile.
  'home.header.notifications': 'Notifications',
  'home.header.notifications.hint': 'Opens your notifications',
  'home.header.settings': 'Profile and settings',
  'home.header.settings.hint': 'Opens your profile and settings',
  // The assistant banner. The topics are what Medora AI is documented to
  // cover (ADR-050): general questions, and — only if the patient opts in
  // — their own appointments, test status and insurance. Never results,
  // never the record, so neither is offered here.
  'home.assistant.tag': 'AI',
  'home.assistant.cta': 'Chat with Medora AI',
  'home.assistant.cta.unavailable': 'Open Medora AI',
  // With no AI provider connected (`env.assistantEnabled` off).
  'home.assistant.unavailable': 'Medora AI is not available yet, so it cannot answer questions.',
  'home.assistant.a11y': '{title}. {body}',
  'home.assistant.topic.general': 'Health questions',
  'home.assistant.topic.appointments': 'Appointments',
  'home.assistant.topic.tests': 'Test status',
  'home.assistant.topic.insurance': 'Insurance',
  // The floating assistant button on the main tabs.
  'ai.fab.hint': 'Opens Medora AI',
  'ai.fab.hint.unavailable': 'Opens Medora AI, which is not available yet',
  'home.activity.empty.title': 'Nothing has happened yet',
  'home.activity.empty.body':
    'Appointments, results and messages will be listed here as they arrive.',
  'home.activity.hint': 'Opens the appointment',
  'home.activity.note':
    'Details stay inside each section, so this list can be read over your shoulder.',
  'home.activity.appointment-booked': 'You booked an appointment',
  'home.activity.appointment-confirmed': 'An appointment was confirmed',
  'home.activity.appointment-cancelled': 'An appointment was cancelled',
  'home.activity.appointment-rescheduled': 'An appointment was moved',
  'home.activity.record-updated': 'Your health record was updated',
  'home.activity.result-available': 'A new test result is available',
  'home.activity.prescription-updated': 'A prescription was updated',
  'home.activity.message-received': 'You received a message',

  // ── Onboarding (E-02) ─────────────────────────────────────────────
  'onboarding.slide.appointments.title': 'Your appointments, in one place',
  'onboarding.slide.appointments.body':
    'See what is booked, when it is, and who you are seeing — without calling the hospital to ask.',
  'onboarding.slide.clinic.title': 'Find the right doctor',
  'onboarding.slide.clinic.body':
    'Browse each hospital’s practitioners by specialty, and read who they are before you book.',
  'onboarding.slide.emergency.title': 'Emergency help is always here',
  'onboarding.slide.emergency.body':
    'It works without signing in and without a connection. It is on the first screen, and in the app whenever you need it.',
  'onboarding.skip': 'Skip',
  'onboarding.next': 'Next',
  'onboarding.finish': 'Get started',
  'onboarding.progress': 'Slide {position} of {total}',

  // ── Notifications (O-01, O-02) ────────────────────────────────────
  'notifications.title': 'Notifications',
  'notifications.unreadBadge': '{count} new',
  'notifications.markAll': 'Mark all as read',
  'notifications.new': 'New',
  'notifications.loadMore': 'Show older notifications',
  'notifications.loadMore.hint': 'Showing {shown} of {total}. Loads the next page.',
  'notifications.end': 'That is all {total} of them.',
  'notifications.empty.title': 'Nothing to catch up on',
  'notifications.empty.body': 'Updates about your appointments and results will appear here.',
  'notifications.markRead.failed': 'That notification could not be marked as read.',
  'notifications.markAll.failed': 'Your notifications could not be marked as read.',
  'notifications.unread.a11y': 'Unread. {title}. {body}',
  'notifications.open.hint': 'Opens the appointment',
  'notifications.open.hint.unread': 'Marks it as read and opens the appointment',
  'notifications.markUnread': 'Mark as unread',
  'notifications.markUnread.hint': 'Puts it back in the unread count',
  'notifications.markUnread.failed': 'That notification could not be marked as unread.',
  'notifications.markRead.hint': 'Marks it as read',
  'notifications.noPush': 'Medora does not send push notifications yet. Check here for updates.',

  // ── Notification preferences (O-06) ───────────────────────────────
  'notificationPrefs.title': 'Notification settings',
  'notificationPrefs.intro':
    'Choose how Medora reaches you and what it tells you about. Your hospital still records everything either way.',
  'notificationPrefs.saveFailed': 'That setting could not be saved. It has been put back.',
  'notificationPrefs.unconfirmed.toast': 'We could not confirm that change.',
  'notificationPrefs.unconfirmed.body':
    'We could not confirm your last change. It may or may not have been saved. Medora will check again when your connection returns.',
  'notificationPrefs.unconfirmed.check': 'Check again',
  'notificationPrefs.unconfirmed.setting': 'Not confirmed. This may already have changed.',

  'notificationPrefs.section.channels': 'How Medora reaches you',
  'notificationPrefs.channel.push': 'Push notifications',
  'notificationPrefs.channel.push.body': 'Alerts on this phone, even when Medora is closed.',
  'notificationPrefs.channel.inApp': 'In the app',
  'notificationPrefs.channel.inApp.body': 'The bell on your profile, and the badge on the tab bar.',
  'notificationPrefs.channel.email': 'Email',
  'notificationPrefs.channel.email.body': 'To the address on your account.',
  'notificationPrefs.channel.sms': 'Text message',
  'notificationPrefs.channel.sms.body': 'Urgent alerts only, to your registered number.',
  'notificationPrefs.channel.unavailable': 'Not available yet',
  'notificationPrefs.channel.push.unavailable':
    'Medora does not send push notifications yet, so there is nothing to turn on.',

  'notificationPrefs.section.categories': 'What to tell you about',
  'notificationPrefs.category.appointments': 'Appointments',
  'notificationPrefs.category.appointments.body': 'Confirmations, changes and reminders.',
  'notificationPrefs.category.medical-records': 'Your health record',
  'notificationPrefs.category.medical-records.body': 'When your hospital adds something to it.',
  'notificationPrefs.category.laboratory': 'Test results',
  'notificationPrefs.category.laboratory.body': 'When a result is ready for you to see.',
  'notificationPrefs.category.pharmacy': 'Prescriptions',
  'notificationPrefs.category.pharmacy.body': 'Refills, and changes your hospital makes.',
  'notificationPrefs.category.system': 'About Medora',
  'notificationPrefs.category.system.body': 'Planned maintenance and app updates.',
  'notificationPrefs.category.security': 'Sign-ins and account security',
  'notificationPrefs.category.security.body':
    'Always on. If someone signs in as you, that is the message you need most.',
  'notificationPrefs.category.alwaysOn': 'Always on',

  'notificationPrefs.section.quietHours': 'Quiet hours',
  'notificationPrefs.quietHours.toggle': 'Hold emails overnight',
  'notificationPrefs.quietHours.from': 'From',
  'notificationPrefs.quietHours.to': 'Until',
  'notificationPrefs.quietHours.hint': '24-hour time, like 22:00',
  'notificationPrefs.quietHours.invalid': 'Enter a 24-hour time, like 22:00.',
  'notificationPrefs.quietHours.identical': 'Choose two different times.',
  'notificationPrefs.quietHours.window': 'Emails wait between {from} and {to}.',
  'notificationPrefs.quietHours.urgent':
    'Emails wait until quiet hours end. The notice is in the app straight away. The times follow your hospital’s clock.',

  'notificationPrefs.entry': 'Notification settings',
  'notificationPrefs.entry.subtitle': 'Channels, categories and quiet hours',

  // ── Profile (P-01, P-08) ──────────────────────────────────────────
  'profile.linked': 'Linked to your clinical record',
  'profile.notLinked': 'Not linked to a clinical record',
  // F-09: Home and Appointments, for an account with no clinical record.
  // No call to action — how an account is linked is undecided (RA-030.1).
  'profile.unlinked.title': 'Your account is not linked to a clinical record yet',
  'profile.unlinked.body':
    'Appointments and records from your hospital appear here once your account is linked to your record. Until then there is nothing to show, and that is not an error.',
  'profile.section.health': 'Your health',
  'profile.section.account': 'Account',
  'profile.healthRecords': 'Health information',
  'profile.healthRecords.subtitle': 'Tests, insurance and appointments',
  'profile.tests': 'Tests',
  'profile.insurance': 'Insurance',
  'profile.personalDetails': 'Personal details',
  'profile.notifications': 'Notifications',
  'profile.appearance': 'Appearance',
  'profile.security': 'Security',
  'profile.help': 'Help and feedback',
  'profile.signOut': 'Sign out',
  'profile.signOut.confirmTitle': 'Sign out of Medora?',
  'profile.signOut.confirmDetail':
    'You will need your password to sign back in. Emergency help stays available while you are signed out.',

  // ── Eligibility: patients only (C-11) ─────────────────────────────
  // Shown instead of the app when a non-patient account signs in. The
  // session has already been ended; nothing here names the account.
  'eligibility.navTitle': 'Patients only',
  'eligibility.title': 'This app is for patients only',
  'eligibility.body':
    'You signed in with a Medora account that is not a patient account. The Medora patient app can only be used with a patient account.',
  'eligibility.staffHint':
    'If you work at a hospital or clinic, use the Medora web app your organisation provides.',
  'eligibility.signedOut': 'For your security, this account has been signed out on this phone.',
  'eligibility.signOut': 'Sign out',
  'eligibility.signOut.hint': 'Returns to the sign-in screen',

  // ── Linking your hospital record (ADR-048, staff-mediated) ────────
  // Linking happens at the hospital desk after staff check an identity
  // document. The app only shows a short-lived code; it never links.
  'link.title': 'Link your hospital record',
  'link.banner.title': 'Link your hospital record',
  'link.banner.body':
    'To see your appointments and records from a hospital, staff there need to link your account to your record. Meanwhile you can still find doctors and use Emergency help.',
  // Only where Medora AI can answer (`env.assistantEnabled`).
  'link.banner.body.assistant':
    'To see your appointments and records from a hospital, staff there need to link your account to your record. Meanwhile you can still find doctors, use Emergency help and Medora AI.',
  'link.banner.action': 'How to link',
  'link.banner.hint': 'Opens the steps and your linking code',
  'link.intro':
    'Linking is done in person by hospital staff, so that nobody else can connect your account to your medical record.',
  'link.steps.heading': 'How it works',
  'link.step.1': 'Go to the reception or patient services desk at your hospital.',
  'link.step.2':
    'Bring an identity document: national ID, passport, residence permit or driving licence.',
  'link.step.3': 'Get a linking code below and ask the staff member to link your account with it.',
  'link.code.heading': 'Your linking code',
  'link.code.generate': 'Get a linking code',
  'link.code.regenerate': 'Get a new code',
  'link.code.regenerate.hint': 'The previous code stops working',
  'link.code.label': 'Linking code: {code}',
  'link.code.expiresIn': 'Expires in {time}',
  'link.code.expired': 'This code has expired. Get a new one when you are at the desk.',
  // `{duration}` is `formatMinutes`, as elsewhere.
  'link.code.announce': 'Linking code ready: {code}. It expires in {duration}.',
  'link.code.showStaff':
    'Show this code only to hospital staff at the desk. Do not send it to anyone by phone or message.',
  'link.code.error': 'A code could not be issued. Check your connection and try again.',
  'link.code.rateLimited': 'Too many codes were requested. Wait a few minutes, then try again.',
  'link.linked.title': 'Your account is linked',
  'link.linked.body': 'Your account is linked to the hospital record of {name}.',
  'link.profile.linkedAs': 'Hospital record: {name}',

  // ── Privacy requests (P-09, P-10) ─────────────────────────────────
  'privacy.title': 'Your data',
  'privacy.requestedOn': 'Requested on {date}',
  'privacy.failed': 'That request could not be sent. Try again in a moment.',
  'privacy.status.pending': 'In progress',
  'privacy.status.ready': 'Ready',
  'privacy.status.refused': 'Not approved',

  'privacy.export.title': 'Get a copy of your data',
  'privacy.export.body':
    'A file is prepared with the information Medora holds about you. It takes a little while, and you will get a notification when it is ready.',
  'privacy.export.cta': 'Request a copy',
  'privacy.export.pendingCta': 'Already requested',
  'privacy.export.requested':
    'Your request has been received. You will hear when the file is ready.',

  'privacy.close.title': 'Close your account',
  'privacy.close.body':
    'Your Medora account can be closed on request. You will not be able to sign in, and you will stop getting messages and reminders here.',
  'privacy.close.retention':
    'Your medical record is not deleted. The hospital that holds it has to keep it, and closing this account does not change what is in it or who may see it.',
  'privacy.close.cta': 'Ask to close my account',
  'privacy.close.pendingCta': 'Already requested',
  'privacy.close.confirmTitle': 'Request to close this account?',
  'privacy.close.confirmDetail':
    'The request is reviewed, and someone will be in touch. Reopening the account afterwards means asking again.',
  'privacy.close.confirmCta': 'Send the request',
  'privacy.close.requested': 'Your request has been received, and someone will be in touch.',

  'profile.privacy': 'Your data',
  'profile.privacy.subtitle': 'Get a copy, or close your account',

  // ── Security (P-05, P-06, D-16) ───────────────────────────────────
  'security.title': 'Security',
  'security.section.password': 'Password',
  'security.password.notice': 'Medora will never ask you for your password by email or message.',
  'security.section.twoFactor': 'Two-factor authentication',
  'security.twoFactor.blurb':
    'A code from an authenticator app, on top of your password. It means someone who learns your password still cannot sign in as you.',
  'security.section.devices': 'Where you are signed in',
  'security.devices.empty': 'No other devices',
  'security.devices.lastUsed': 'Last used {when}',
  'security.devices.thisDevice': 'This device',
  'security.devices.unnamed': 'Unrecognised device',
  /**
   * Revoking a session (P-06). The confirmation names the device and
   * says what does NOT happen — a patient signing another phone out
   * needs to know the phone in their hand is not about to be signed out
   * with it.
   */
  'security.devices.signOut': 'Sign out this device',
  'security.devices.hint': 'Signs this device out of Medora',
  'security.devices.confirmTitle': 'Sign out {device}?',
  'security.devices.confirmDetail':
    'That device will have to sign in again. This phone stays signed in.',
  'security.devices.signedOut': 'That device has been signed out.',
  'security.devices.failed': 'That device could not be signed out. Try again.',
  'security.devices.signOutOthers': 'Sign out all other devices',
  'security.devices.signOutOthersHint': 'Signs every device except this phone out of Medora',
  'security.devices.signOutOthersTitle': 'Sign out all other devices?',
  'security.devices.confirmOthersDetail':
    'Every other device will have to sign in again. This phone stays signed in.',
  'security.devices.othersSignedOut': 'All other devices have been signed out.',
  'security.devices.othersFailed': 'The other devices could not be signed out. Try again.',
  'security.devices.notice':
    'If you do not recognise a device here, sign it out and change your password.',
  'security.section.protection': 'How Medora protects your information',
  'security.protection.body':
    "Your medical information is never saved onto this phone. It is kept in memory only while you are using the app, and cleared when you sign out or leave the app for a while. Your sign-in is stored in your phone's secure keychain.",

  // ── Help and feedback (W-11) ──────────────────────────────────────
  'support.title': 'Help and feedback',
  'support.care.title': 'Questions about your care',
  'support.care.body':
    'Contact your hospital directly, by phone or at reception. In Discover, open Hospitals and choose your hospital to see its phone number if it has one listed. Please do not describe how you are feeling or share medical details below — support is about the app, not your health.',
  'support.app.title': 'Problems with the app',
  'support.app.noAddress':
    'Contact details for app support have not been set up in this build yet. Ask at reception, or use the phone number on your appointment letter.',
  'support.app.body':
    'Write to {address}. Your message will open in your mail app so you can see exactly what is sent.',
  'support.app.contact': 'Contact support',
  'support.build.title': 'This build',

  // ── Discover and doctor profiles (G-01…G-10) ──────────────────────
  'discover.title': 'Find a doctor',
  'discover.search.label': 'Search',
  'discover.search.placeholder': 'Name or specialty',
  'discover.search.hint': 'Searching happens online, so results stay current.',
  'discover.specialty.all': 'All',
  'discover.specialty.label': 'Specialty',
  'discover.filters': 'Filters',
  'discover.filters.active': 'Filters ({count})',
  'discover.filters.hint': 'Shows or hides the department and hospital filters',
  'discover.department.label': 'Department',
  'discover.department.all': 'Any department',
  'discover.department.error': 'Could not load departments.',
  'discover.department.empty': 'No departments to filter by yet.',
  'discover.hospital.label': 'Hospital',
  'discover.hospital.all': 'Any hospital',
  'discover.hospitalsCard.title': 'Hospitals',
  'discover.hospitalsCard.hint': 'Opens the list of hospitals',
  'discover.compareCard.title': 'Compare hospitals',
  'discover.compareCard.hint': 'Opens the hospital comparison',
  'discover.recent': 'Recently viewed',
  'discover.doctors': 'Doctors',
  'discover.doctors.count': '{count} available',
  'discover.empty.title': 'No doctors match that',
  'discover.empty.body': 'Try a different name or specialty, or clear the filters.',
  'discover.loadMore': 'Show more doctors',
  'discover.loadMore.hint': 'Showing {shown} of {total}. Loads the next results.',
  'discover.end': 'That is all {total} of them.',
  // The rating is spoken as well as drawn: a star is not a number to a
  // screen reader and not a comparison to a colour-blind reader.
  'doctor.card.a11y': '{name}, {specialty}',
  'doctor.card.a11yRated': '{name}, {specialty}, rated {rating} out of 5',
  'doctor.card.hint': "Opens this doctor's profile",
  'doctor.card.a11yHospital': '{summary}, at {hospital}',
  'doctor.card.years': '{count} yrs',
  'doctor.rating': '{rating} / 5',
  'doctor.years': '{count} years',
  'doctor.book': 'Book an appointment',
  'doctor.availability.title': 'Next available times',
  'doctor.availability.slot': '{date} · {time}',
  'doctor.availability.seeAll': 'See available times',
  'doctor.availability.empty':
    'No open times in the next week. You can still ask for an appointment — the hospital will offer a time.',
  'doctor.about': 'About',
  'doctor.languages': 'Languages',
  'doctor.education': 'Education',
  'doctor.where': "Where you'll be seen",

  // ── Our clinic (H-01…H-04) ────────────────────────────────────────
  'clinic.call': 'Call {phone}',
  'clinic.openMap': 'Open in maps',
  'clinic.openWebsite': 'Visit the website',
  'clinic.hours': 'Opening hours',
  'clinic.hours.empty.title': 'Opening hours are not published',
  'clinic.hours.empty.body': 'Call the hospital to check when it is open.',
  'clinic.closed': 'Closed',
  'clinic.holidays': 'Closures',
  'clinic.holidays.subtitle': 'Days the hospital has published as closed',
  'clinic.holidays.empty.title': 'No closures published',
  'clinic.holidays.empty.body':
    'This does not mean there are none. Call the hospital before travelling for an appointment.',
  'clinic.departments': 'Departments',
  'clinic.departments.empty': 'No departments listed',
  'clinic.department.hint': 'Shows the doctors in this department',
  'department.doctors': 'Doctors in this department',
  'department.empty.title': 'No doctors listed here yet',
  'department.empty.body': 'Try another department, or search by name on Find a doctor.',
  'clinic.distanceNote': 'Showing the distance to a hospital is not part of this version.',
  // The backend sends `Weekday` as a lowercase literal. An unrecognised
  // value falls back to the server's own string rather than to a guess.
  'weekday.sunday': 'Sunday',
  'weekday.monday': 'Monday',
  'weekday.tuesday': 'Tuesday',
  'weekday.wednesday': 'Wednesday',
  'weekday.thursday': 'Thursday',
  'weekday.friday': 'Friday',
  'weekday.saturday': 'Saturday',

  // ── Appointment status (C-08) ─────────────────────────────────────
  //
  // The server's kebab-case literal is never rendered — `awaiting-patient`
  // is a database value and "Needs your response" is what a patient
  // reads — but the literal is what the client sends and compares,
  // verbatim (A-07).
  'appointment.status.scheduled': 'Scheduled',
  'appointment.status.confirmed': 'Confirmed',
  'appointment.status.pending': 'Awaiting hospital',
  'appointment.status.completed': 'Completed',
  'appointment.status.cancelled': 'Cancelled',
  'appointment.status.rescheduled': 'Rescheduled',
  'appointment.status.noShow': 'Missed',
  'appointment.status.awaitingPatient': 'Needs your response',

  // ── Appointments (I-01…I-10) ──────────────────────────────────────
  'appointments.title': 'Appointments',
  'appointments.scope.upcoming': 'Upcoming',
  'appointments.scope.past': 'Past',
  'appointments.book': 'Book an appointment',
  'appointments.empty.upcoming.title': 'Nothing booked',
  'appointments.empty.upcoming.body': 'When you book an appointment it will appear here.',
  'appointments.empty.past.title': 'No past appointments',
  'appointments.empty.past.body':
    'Appointments you have already had, and ones that were cancelled, will be listed here.',
  'appointments.loadMore': 'Show earlier appointments',
  'appointments.loadMore.upcoming': 'Show later appointments',
  'appointments.loadMore.hint': 'Showing {shown} of {total}. Loads the next page.',
  'appointments.end': 'That is all {total} of them.',
  // Shown only when the phone is in a different zone from the hospital.
  // The time is always the hospital's (issue #41); this says so, once,
  // where a patient is deciding when to leave.
  'appointment.clinicTime': 'Shown in the hospital’s time zone.',
  'appointments.card.a11y': '{when} with {doctor}, {specialty}',
  'appointments.card.hint': 'Opens the appointment',
  'appointments.card.a11yHospital': '{when} with {doctor}, {specialty}, at {hospital}',
  'appointment.hospital.a11y': 'At {hospital}',
  // Where the appointment is (issue #41). No appointment payload carries
  // a location yet, so "unavailable" is what every patient sees today.
  'appointment.location.title': 'Location',
  'appointment.location.a11y': 'Location: {place}',
  'appointment.location.unavailable': 'Not available',
  'appointment.location.unavailableA11y': 'Location not available',
  'appointment.duration': '{minutes} minutes',
  'appointment.details': 'Details',
  'appointment.visitType': 'Visit type',
  'appointment.reason': 'Reason',
  'appointment.notes': 'Notes',
  'appointment.cancelledBecause': 'Cancelled because',
  'appointment.history': 'History',
  'appointment.event.a11y': '{actor} updated this on {when}',
  'appointment.event.a11yStatus': '{actor} set this to {status} on {when}',
  'appointment.event.actor.patient': 'You',
  'appointment.event.actor.clinic': 'The hospital',
  'appointment.event.actor.system': 'Medora',

  'appointment.action.reschedule': 'Ask to reschedule',
  'appointment.action.cancel': 'Cancel appointment',
  'appointment.cancel.sheetTitle': 'Cancel this appointment?',
  'appointment.cancel.body':
    'Choose a reason. The time is released straight away, so another patient can book it.',
  'appointment.cancel.keep': 'Keep it',
  'appointment.cancel.done': 'Appointment cancelled',
  'appointment.action.failed': 'That did not go through. Try again.',
  'appointment.error.slotTaken':
    'Someone else booked that time. What you entered is kept — choose another time.',
  'appointment.error.slotTakenUnsure':
    'That time is no longer free. Your earlier request may have taken it: check your appointments before you choose another time. What you entered is kept.',
  'appointment.error.requestPending':
    'You already have a reschedule request waiting for the hospital. Withdraw it before asking for a different time.',
  'appointment.error.notFound':
    'This appointment or request is no longer available. The screen has been refreshed.',
  'appointment.error.conflict':
    'This appointment changed while you were working on it. It has been refreshed.',
  'appointment.error.insurance':
    'Your insurance on file does not cover this booking at this hospital.',
  'appointment.error.visitType': 'Choose a visit type to continue.',
  'appointment.error.notLinked':
    'Your account is not linked to a patient record yet. The hospital desk links it after checking your ID in person.',
  'appointment.error.offline':
    'Medora could not be reached. Nothing was lost — check your connection and try again.',
  'appointment.error.linkAction': 'Link your account',
  'appointment.error.slotNotEligible':
    'A new time has to be with the same doctor at the same hospital. Choose another time.',
  'appointment.error.busy':
    "The doctor's schedule is being updated. Nothing was changed — try again in a moment.",
  'appointment.error.rateLimited': 'Too many requests just now. Try again in {seconds}s.',
  'appointment.error.rateLimitedNoWait': 'Too many requests just now. Try again in a moment.',
  'appointment.error.limitUnavailable':
    'This cannot be done just now. Nothing was changed — try again in {seconds}s.',
  'appointment.error.limitUnavailableNoWait':
    'This cannot be done just now. Nothing was changed — try again in a moment.',
  'appointment.error.limitReached':
    'You have reached the limit of upcoming appointments. Cancel one you no longer need before booking another.',
  'appointment.error.inProgress':
    'Your request is still being processed. Try again in a moment — it will not be sent twice.',
  'appointment.error.alreadyApplied': 'Your request already went through.',
  'appointment.error.requestExpired':
    'This request expired before the hospital decided, so there is nothing to withdraw. Your appointment has not changed.',
  'appointment.cancel.reasonLabel': 'Reason for cancelling',
  'appointment.cancel.noteLabel': 'Add a note (optional)',
  'appointment.cancel.noteHint': '{used} of {max} characters.',
  'appointment.cancel.reason.scheduleConflict': 'I have a scheduling conflict',
  'appointment.cancel.reason.feelingBetter': 'I am feeling better',
  'appointment.cancel.reason.bookedElsewhere': 'I booked somewhere else',
  'appointment.cancel.reason.transport': 'I cannot get there',
  'appointment.cancel.reason.cost': 'Cost',
  'appointment.cancel.reason.other': 'Another reason',

  // ── Booking (I-03…I-05) ───────────────────────────────────────────
  'booking.step': 'Step {position} of {total}',
  'booking.doctor.title': 'Choose a doctor',
  'booking.doctor.empty.title': 'No doctors available',
  'booking.doctor.empty.body': 'Try again shortly.',
  'booking.date.title': 'Choose a day',
  'booking.date.next': 'Choose a time',
  'booking.time.title': 'Choose a time',
  'booking.time.note': 'Times are set by the hospital and update as other people book.',
  'booking.time.empty.title': 'No times on that day',
  'booking.time.empty.body': 'Go back and try another day.',
  'booking.time.next': 'Continue',
  'booking.reason.title': 'Why are you coming in?',
  'booking.reason.label': 'Reason for the appointment',
  'booking.reason.hint': '{used} of {max} characters. The hospital reads this before your visit.',
  'booking.reason.help': 'Choose the closest match. The hospital reads this before your visit.',
  'booking.reason.otherLabel': 'Tell the hospital more (optional)',
  'booking.reason.option.fever': 'Fever',
  'booking.reason.option.headache': 'Headache',
  'booking.reason.option.fatigue': 'Tiredness or low energy',
  'booking.reason.option.cough': 'Cough',
  'booking.reason.option.checkUp': 'General check-up',
  'booking.reason.option.chestDiscomfort': 'Chest discomfort',
  'booking.reason.option.palpitations': 'Fast or irregular heartbeat',
  'booking.reason.option.bloodPressure': 'Blood pressure follow-up',
  'booking.reason.option.skinRash': 'Skin rash',
  'booking.reason.option.acne': 'Acne',
  'booking.reason.option.itching': 'Itching',
  'booking.reason.option.skinExam': 'Skin examination',
  'booking.reason.option.jointPain': 'Joint pain',
  'booking.reason.option.backPain': 'Back pain',
  'booking.reason.option.injury': 'Injury',
  'booking.reason.option.mobility': 'Difficulty moving',
  'booking.reason.option.childCheckUp': 'Routine child check-up',
  'booking.reason.option.eyePain': 'Eye pain',
  'booking.reason.option.blurredVision': 'Blurred vision',
  'booking.reason.option.eyeExam': 'Eye examination',
  'booking.reason.option.toothache': 'Toothache',
  'booking.reason.option.dentalCleaning': 'Dental cleaning',
  'booking.reason.option.gums': 'Gum problems',
  'booking.reason.option.bloodSugar': 'Blood sugar follow-up',
  'booking.reason.option.thyroid': 'Thyroid follow-up',
  'booking.reason.option.weightChange': 'Weight change',
  'booking.reason.option.dizziness': 'Dizziness',
  'booking.reason.option.numbness': 'Numbness or tingling',
  'booking.reason.option.memory': 'Memory concerns',
  'booking.reason.option.treatmentFollowUp': 'Treatment follow-up',
  'booking.reason.option.imaging': 'Scan or X-ray',
  'booking.reason.option.newConcern': 'A new health concern',
  'booking.reason.option.results': 'Discuss test results',
  'booking.reason.option.followUp': 'Follow-up visit',
  'booking.reason.option.other': 'Other reason',
  'booking.reason.next': 'Review',
  'booking.confirm.title': 'Check and send',
  'booking.confirm.doctor': 'Doctor',
  'booking.confirm.doctorUnnamed': 'The doctor you chose',
  'booking.confirm.when': 'When',
  'booking.confirm.reason': 'Reason',
  'booking.notes.label': 'Anything else the hospital should know (optional)',
  'booking.notes.hint': 'Leave this empty if there is nothing to add. {used} of {max} characters.',
  'booking.confirm.notes': 'Your note',
  'booking.confirm.note':
    'This is a request. The hospital confirms it, and you will see the status change here.',
  'booking.submit': 'Send request',
  'booking.submitted.toast': 'Your request is with the hospital',
  'booking.submitted.a11y': 'Appointment requested. The hospital will confirm it.',
  'booking.slotTaken.a11y': 'That time was taken. Choose another.',
  'booking.discard.title': 'Leave without booking?',
  'booking.discard.detail': 'Nothing has been sent to the hospital. What you entered will be lost.',
  'booking.discard.detailUnsure':
    'Your last request may have reached the hospital. Check your appointments before booking again. What you entered here will be lost.',
  'booking.discard.confirm': 'Leave',
  'booking.discard.cancel': 'Keep booking',
  'booking.slot.a11y': '{when}, at {hospital}',
  'booking.visitType.label': 'Type of visit (optional)',
  'booking.visitType.hint': 'Leave this empty and the hospital chooses the usual one.',
  'booking.confirm.hospital': 'Hospital',
  'booking.confirm.visitType': 'Visit type',

  // ── Reschedule requests ───────────────────────────────────────────
  'reschedule.title': 'Ask to reschedule',
  'reschedule.current': 'Your appointment now',
  'reschedule.explainer.title': 'This is a request, not a change',
  'reschedule.stays':
    'Your appointment stays booked at its current time until the hospital approves a new one.',
  'reschedule.notHeld':
    'The time you ask for is not held for you. Someone else can still book it before the hospital answers.',
  'reschedule.pick.title': 'Choose a new time',
  'reschedule.pick.empty.title': 'No other times open',
  'reschedule.pick.empty.body':
    'This doctor has no free times at this hospital in the next two weeks. Your appointment is unchanged.',
  'reschedule.note.label': 'Note for the hospital (optional)',
  'reschedule.note.hint': '{used} of {max} characters.',
  'reschedule.chosen': 'You are asking for {when}.',
  'reschedule.submit': 'Send request',
  'reschedule.submitted.toast': 'Request sent. Your appointment has not changed yet.',
  'reschedule.submitted.a11y':
    'Reschedule request sent. Your appointment stays as it is until the hospital approves.',
  'reschedule.unavailable':
    'You cannot ask to reschedule this appointment right now. Open it again to see what is possible.',
  'reschedule.status.pending': 'Waiting for the hospital',
  'reschedule.status.approved': 'Approved',
  'reschedule.status.rejected': 'Not approved',
  'reschedule.status.withdrawn': 'Withdrawn',
  'reschedule.status.superseded': 'No longer needed',
  'reschedule.status.expired': 'Expired',
  'reschedule.pending.title': 'Reschedule requested',
  'reschedule.pending.requested': 'You asked for {when}.',
  'reschedule.yourNote': 'Your note: {note}',
  'reschedule.withdraw.action': 'Withdraw request',
  'reschedule.withdraw.title': 'Withdraw this request?',
  'reschedule.withdraw.detail':
    'Your appointment stays as it is. You can ask for another time afterwards.',
  'reschedule.withdraw.confirm': 'Withdraw',
  'reschedule.withdraw.keep': 'Keep the request',
  'reschedule.withdraw.done': 'Request withdrawn',
  'reschedule.history': 'Earlier requests',
  'reschedule.decisionReason': 'The hospital said: {reason}',
  'reschedule.decidedAt': 'Answered {when}',

  // ── Hospitals ─────────────────────────────────────────────────────
  'hospitals.title': 'Hospitals',
  'hospitals.search.label': 'Search hospitals',
  'hospitals.search.placeholder': 'Hospital name',
  'hospitals.empty.title': 'No hospitals found',
  'hospitals.empty.body': 'Try a different name.',
  'hospitals.card.counts': 'Clinics: {clinics} · Departments: {departments}',
  'hospitals.card.a11y': '{name}. {counts}',
  'hospitals.card.a11yCity': '{name}, {city}. {counts}',
  'hospitals.card.hint': 'Opens this hospital',
  'hospitals.loadMore': 'Show more hospitals',
  'hospitals.loadMore.hint': 'Showing {shown} of {total}. Loads the next results.',
  'hospitals.end': 'That is all {total} of them.',
  'compare.title': 'Compare hospitals',
  'compare.intro':
    'See where you can be seen soonest and which hospitals your insurance covers. Distance is optional and needs your location.',
  'compare.search.label': 'Search hospitals and doctors',
  'compare.search.placeholder': 'Hospital or doctor name',
  'compare.nearby.action': 'Nearby hospitals',
  'compare.nearby.hint': 'Shows how far each hospital is, using your approximate location',
  'compare.nearby.retry': 'Try nearby hospitals again',
  'compare.nearby.turnOff': 'Stop using my location',
  'compare.nearby.turnOff.hint': 'Forgets your location and removes distances',
  'compare.nearby.openSettings': 'Open Settings to allow location',
  'compare.nearby.checking': 'Checking location access…',
  'compare.nearby.locating': 'Finding your approximate location…',
  'compare.nearby.on':
    'Distances are from your approximate location. It is used only for this list and is not saved.',
  'compare.nearby.denied':
    'Location was not allowed, so distances are not shown. Everything else still works, and you can try again at any time.',
  'compare.nearby.blocked':
    'Location is turned off for Medora. Distances are not shown. To see them, allow location for Medora in Settings.',
  'compare.nearby.servicesOff':
    'Location services are off on this phone, so distances are not shown. Turn them on and try again.',
  'compare.nearby.unavailable':
    'Your location could not be found right now, so distances are not shown. You can try again.',
  'compare.nearby.explain.title': 'Use your location?',
  'compare.nearby.explain.body':
    'Medora uses your approximate location once, to show how far each hospital is and sort the nearest first. It is not saved, not tracked in the background, and only used for this list. You can keep comparing without it.',
  'compare.nearby.explain.continue': 'Continue',
  'compare.nearby.explain.notNow': 'Not now',
  'compare.sort.label': 'Sort by',
  'compare.sort.next': 'Next available appointment',
  'compare.sort.name': 'Hospital name',
  'compare.sort.distance': 'Nearest',
  'compare.sort.distanceNeedsLocation':
    'Sorting by nearest needs your location: choose Nearby hospitals.',
  'compare.filter.label': 'Show only',
  'compare.filter.available': 'With an available appointment',
  'compare.filter.covered': 'Covered by my insurance',
  'compare.card.noSlot': 'No available appointment confirmed yet',
  'compare.card.nextSlot': 'Next available: {when}, with {doctor}',
  'compare.card.covered': 'Covered by your insurance',
  'compare.card.notCovered': 'Not covered by your insurance',
  'compare.card.distance': '{km} km away',
  'compare.card.doctors': 'Doctors found: {count}',
  'compare.card.hint': 'Opens the hospital',
  'compare.empty.title': 'No hospitals to compare',
  'compare.empty.body': 'No hospital has doctors you can book yet.',
  'compare.empty.filtered': 'Try a different search, or turn off a filter.',
  'compare.loadMore': 'Show more results',
  'compare.loadMore.hint': 'Loads more doctors and adds their hospitals to the comparison',
  'compare.end': 'That is every hospital found.',
  'hospital.findDoctors': 'Find doctors here',
  'hospital.call': 'Call {phone}',
  'hospital.locations': 'Where to find it',
  'hospital.openMap': 'Open in maps',
  'hospital.clinics': 'Clinics',
  'hospital.department.hint': 'Shows the doctors in this department at {hospital}',
  'department.heading.atHospital': '{department} at {hospital}',
  'hospital.departments': 'Departments',
  'hospital.specialties': 'Specialties',

  // ── Messages (M-01…M-05) ──────────────────────────────────────────
  'messages.title': 'Messages',
  'messages.empty.title': 'No messages',
  'messages.empty.body': 'Conversations with your hospital will appear here.',
  'messages.conversation.a11yUnread': '{title}, {count} unread. {preview}',
  'messages.conversation.hint': 'Opens the conversation',
  'thread.a11y': 'Conversation with {name}',
  'thread.empty.title': 'No messages yet',
  'thread.empty.body': 'Start the conversation below.',
  'thread.sendFailed': 'That message was not sent. Try again.',
  'thread.offline': "You're offline. Messages can't be sent until you reconnect.",
  'thread.composer.label': 'Message',
  'thread.composer.placeholder': 'Write a message',
  'thread.send': 'Send',
  'thread.attachments': 'Attachments are not available yet.',
  'thread.closed.title': 'This conversation is closed',
  'thread.closed.body':
    'You cannot reply here. Call the hospital, or raise it at your next appointment.',
  'thread.message.a11y': '{author}, {when}. {body}. {status}',
  'thread.message.edited': 'edited',
  'thread.status.sending': 'Sending',
  'thread.status.sent': 'Sent',
  'thread.status.delivered': 'Delivered',
  'thread.status.read': 'Read',
  'thread.status.failed': 'Not sent',

  // ── Health records (J-01…J-09) ────────────────────────────────────
  //
  // The section titles, the empty states and the notices are here. The
  // CLINICAL VOCABULARY is not — see the exclusion note at the top.

  // ── Health information (ADR-050) ──────────────────────────────────
  //
  // The patient-facing layer only: test STATUS and insurance on file.
  // Results, prescriptions, visit notes, documents and history are not
  // shown in the app (owner decision, 2026-11-26) and there is no copy
  // here that describes any of them as "coming soon".
  'health.hub.title': 'Health information',
  'health.hub.subtitle': 'Your tests, your insurance and your appointments, in one place.',
  'health.hub.section': 'What you can see here',
  'health.hub.tests.subtitle': 'Where each test has got to',
  'health.hub.insurance.subtitle': 'The cover your hospital has on file',
  'health.hub.appointments': 'Appointments',
  'health.hub.appointments.subtitle': 'Upcoming and past visits',
  'health.hub.careTeam.title': 'Your medical record is not shown in the app',
  'health.hub.careTeam.body':
    'Test results, prescriptions, visit notes, documents and your medical history are available from your care team. Ask them at your next appointment or at the hospital desk.',
  'health.tests.title': 'Tests',
  'health.tests.notice':
    'This shows where each test you were sent for has got to. Results are not shown in the app. Your care team will share them with you once they are released.',
  'health.tests.empty.title': 'No tests yet',
  'health.tests.empty.body': 'Tests your care team orders for you will appear here.',
  'health.tests.status.awaiting_collection': 'Waiting for your sample',
  'health.tests.status.in_progress': 'In progress',
  'health.tests.status.completed': 'Completed',
  'health.tests.status.cancelled': 'Cancelled',
  'health.tests.requested': 'Requested {date}',
  'health.tests.collected': 'Sample taken {date}',
  'health.tests.completedOn': 'Completed {date}',
  'health.tests.a11y': '{test}, {status}',
  'health.tests.resultsNote': 'Results will be shared by your care team once released.',
  'health.tests.loadMore': 'Show more tests',
  'health.tests.loadMore.hint': 'Loads the next tests in your list.',
  'health.tests.end': 'That is all of your tests.',
  'health.insurance.title': 'Insurance',
  'health.insurance.section': 'On file',
  'health.insurance.empty.title': 'No insurance on file',
  'health.insurance.empty.body':
    'If you have insurance, ask the hospital desk to add it to your record.',
  'health.insurance.policy': 'Policy number ending in {last4}',
  'health.insurance.validUntil': 'Valid until {date}',
  'health.insurance.noEnd': 'No end date on file',
  'health.insurance.active': 'Active',
  'health.insurance.inactive': 'Not active',
  'health.insurance.auth.title': 'Approvals are not available yet',
  'health.insurance.auth.body':
    'Whether your insurer has approved or declined a service cannot be shown in the app yet. Please ask the hospital desk or your insurer.',
  'health.notLinked.title': 'Your account is not linked yet',
  'health.notLinked.body':
    'To see information from your hospital, your account must be linked to your patient file. This is done at the hospital desk, where staff check your identity in person. Please bring an identity document.',
  'health.notLinked.action': 'How to link my account',

  // ── Forced upgrade (W-06) ─────────────────────────────────────────
  'upgrade.title': 'Update Medora to continue',
  'upgrade.action': 'Update Medora',

  // Where the order is in the laboratory's WORKFLOW — the same class of
  // fact as an appointment's status, and on the near side of the line in
  // the docblock above. The result FLAGS are not here and must not be:
  // "Critically high" is clinical vocabulary and is W-10's to sign off.
  /**
   * How the clinic filed a document — administrative, not clinical, so
   * it is translated. It reached a patient's screen as the wire literal
   * until 2026-09-13: `<Badge label={document.category} />` rendered
   * `external-record`, hyphen and all, in both languages.
   */

  /**
   * Visit summaries (J-08). "Summary" is doing deliberate work: this is
   * the patient projection of `medical_records`, not the clinician's
   * note, and the notice says so on both screens rather than leaving a
   * patient to assume they are reading everything their clinician wrote.
   */

  'upgrade.body':
    'This version of Medora is no longer supported. Update to the latest version to sign in and see your appointments and records.',
  'upgrade.noStoreLink': 'Open the App Store or Google Play on this phone and update Medora.',
  'deprecation.available': 'A newer version of Medora is available. Please update when you can.',
  'deprecation.sunset':
    'This version of Medora stops working on {date}. Please update before then.',

  'profile.edit.title': 'Personal details',
  'profile.edit.editable': 'You can change these',
  'profile.edit.save': 'Save changes',
  'profile.edit.saved': 'Your details were saved',
  'profile.edit.saveFailed': 'Those changes were not saved. Try again.',
  'profile.edit.clinicHeld': 'Held by your hospital',
  'profile.edit.clinicHeldBody':
    'Ask at reception or at your next appointment if any of this is wrong.',
  'profile.edit.keptBy': 'Kept by {owner}',
  'app.booting': 'Opening Medora',

  // ── A stored sign-in the server could not be reached to confirm ────
  'session.unconfirmed.title': 'We couldn’t confirm you’re signed in',
  'session.unconfirmed.body':
    'Medora could not be reached. You are still signed in on this phone, and nothing has been removed.',
  'session.unconfirmed.offline':
    'This phone is offline. We will try again when the connection comes back.',
  'session.unconfirmed.online':
    'The connection may be slow, or Medora may be busy. Try again in a moment.',
  'session.unconfirmed.still': 'Medora still could not be reached. Try again in a moment.',
  'session.unconfirmed.retry': 'Try again',
  'session.unconfirmed.signOut': 'Sign out of this phone',
  'session.unconfirmed.signOut.confirmTitle': 'Sign out of this phone?',
  'session.unconfirmed.signOut.confirmDetail':
    'Medora cannot be reached, so only this phone will be signed out. Your sign-in on Medora’s side will end by itself when it expires. You will need your password to sign back in. Emergency help stays available.',

  'nav.title.signIn': 'Sign in',
  'nav.title.sessionCheck': 'Checking your sign-in',
  'nav.title.verify': 'Verify',
  'nav.title.createAccount': 'Create account',
  'nav.title.confirmEmail': 'Confirm email',
  'nav.title.resetPassword': 'Reset password',
  'nav.title.newPassword': 'New password',

  // ── Biometric app-unlock (D-15) ───────────────────────────────────
  'biometric.locked.title': 'Medora is locked',
  'biometric.locked.a11y': 'Medora is locked. {message}',
  'biometric.locked.default': 'Medora is locked. Unlock to continue.',
  'biometric.locked.cancelled':
    'Medora is locked. Unlock to continue, or sign in with your password.',
  'biometric.locked.failed': 'That was not recognised. Try again, or sign in with your password.',
  'biometric.locked.unavailable':
    'This phone cannot check your fingerprint or face right now. Sign in with your password to continue.',
  'biometric.unlock': 'Unlock',
  'biometric.usePassword': 'Use your password instead',
  // `{method}` names the sensor: "Face ID" is Apple's product name and
  // stays as written; "Fingerprint" and the fallback are keys
  // (`biometric.method.fingerprint`, below).
  'biometric.setting.fallbackName': 'Biometrics',
  'biometric.setting.toggle': 'Unlock with {method}',
  'biometric.setting.body':
    'After Medora has been closed for a few minutes, it will ask for {method} before showing your information again. This stops someone using your unlocked phone from reading your records. It does not encrypt anything, and it does not replace signing out.',
  'biometric.setting.password': 'You can always sign in with your password instead.',
  // ── The assistant (ADR-050) ────────────────────────────────────────
  //
  // One assistant, "Medora AI". A chat is general by default and is given
  // no patient data; a personal chat, started only by the patient's
  // opt-in, is grounded in their own appointments, test STATUS and
  // insurance — never results or records.
  // The server answers 503 until a provider is configured, and the copy
  // below says so honestly: nothing here is a greeting from an assistant,
  // a generated sentence, or a promise that something is arriving on a
  // date.
  //
  // Disclaimers ARE on the near side of the catalogue's clinical line
  // (see this file's header): they say what Medora is not, which is
  // product and legal copy.
  'ai.disclaimer.body':
    'Medora AI gives general information only. It is software, not a doctor. It is not a diagnosis, and it is not for emergencies.',

  'ai.home.title': 'Medora AI',
  'ai.home.entry':
    'Ask a general health question. If you choose, Medora AI can also use your appointments, tests and insurance.',
  'ai.home.entry.hint': 'Opens Medora AI.',

  'ai.safety.emergency.title': 'This is not for emergencies',
  'ai.safety.emergency.body':
    'If someone is badly hurt, cannot breathe, is unconscious, or you think this could be life-threatening, do not use this screen.',
  'ai.safety.emergency.action': 'Emergency help',
  'ai.safety.emergency.hint': 'Opens emergency guidance. It does not place a call.',
  'ai.safety.notADoctor.title': 'It is software, not a doctor',
  'ai.safety.notADoctor.body':
    'It cannot examine you, it cannot diagnose you, and it will never tell you to start, stop or change a medicine.',
  'ai.safety.limits.title': 'It can be wrong',
  'ai.safety.limits.body':
    'Anything it writes is general information that no clinician has read before you. Treat it as a starting point for a conversation, never as an answer.',
  'ai.safety.escalate.title': 'A person should decide',
  'ai.safety.escalate.body':
    'Anything about your own body, your results or your treatment belongs with a clinician who can see your record.',
  'ai.safety.findCare': 'Find a doctor',

  'ai.disclaimer.personal':
    'In this conversation Medora AI uses your appointments (dates, doctors, departments, hospitals), your tests (names, hospitals and progress, not results) and your insurance on file (provider, plan, validity). It does not see your results or your medical record. It is not a diagnosis, and it is not for emergencies.',
  // Where no one conversation is in view (History, or a conversation whose
  // kind is not known yet): what Medora AI is not, and nothing about data.
  'ai.disclaimer.neutral':
    'Medora AI is software, not a doctor. It is not a diagnosis, and it is not for emergencies.',
  // The opt-in to personal data (a general chat is the default). The
  // confirmation names what is shared and that it is this conversation only.
  'ai.personal.control': 'Use my appointments, tests & insurance',
  'ai.personal.control.hint':
    'Asks you to confirm, then starts a new chat that can use your appointments, test status and insurance.',
  'ai.personal.confirm.title': 'Share your appointments, tests and insurance?',
  'ai.personal.confirm.body':
    'In a new chat, Medora AI will be able to see your appointments (dates, doctors, departments, hospitals), your tests (test names, hospitals and progress, not results) and your insurance on file (provider, plan, validity), so it can answer questions about them. It does not see your test results or your medical record. This applies to that chat only. Your other chats are not changed, and you can start a regular chat at any time.',
  'ai.personal.confirm.action': 'Start chat with my information',
  'ai.personal.confirm.cancel': 'Not now',
  'ai.chat.new': 'New chat',
  'ai.chat.new.hint': 'Starts a new general chat. Your other conversations are kept.',
  'ai.chat.history': 'History',
  'ai.chat.history.hint': 'Shows all of your Medora AI conversations.',
  'ai.conversations.title': 'Chat history',
  'ai.conversations.personal': 'Uses your appointments, tests & insurance',
  'ai.conversations.personal.a11y': '{title}. Uses your appointments, tests and insurance.',
  'ai.conversations.new': 'New conversation',
  'ai.conversations.new.hint': 'Starts a new general chat with Medora AI.',
  'ai.conversations.empty.title': 'No conversations yet',
  'ai.conversations.empty.body':
    'Start one to ask a question. Conversations are kept on our servers, not on this phone, and you can delete any of them.',
  'ai.conversations.untitled': 'Conversation from {date}',
  'ai.conversations.open.hint': 'Opens this conversation.',
  'ai.conversations.delete': 'Delete',
  'ai.conversations.delete.a11y': 'Delete {title}',
  'ai.conversations.delete.title': 'Delete this conversation?',
  'ai.conversations.delete.body': 'It will be removed from your list. This cannot be undone.',
  'ai.conversations.delete.keep': 'Keep it',
  'ai.conversations.delete.failed': 'The conversation could not be deleted. Please try again.',
  'ai.unavailable.title': 'The assistant is not available yet',
  'ai.unavailable.body':
    'Medora AI has not been switched on yet, so it cannot answer. Nothing is wrong with your phone or your account, and trying again will not change it.',
  'ai.unavailable.instead':
    'For anything about your health, contact your care team or book an appointment. For an emergency, use the Emergency button at the top of the screen.',
  'ai.chat.replyArrived': 'The assistant has replied.',
  'ai.chat.failed': 'That did not go through, or the reply was cut short.',
  'ai.chat.rateLimited': 'Too many messages just now. You can try again in {seconds}s.',
  'ai.chat.rateLimitedNoWait': 'Too many messages just now. Try again in a moment.',
  'ai.chat.escalation.title': 'Please get help now',
  'ai.chat.escalation.note':
    'This is a safety message from Medora, not an answer from the assistant.',
  'ai.chat.escalation.a11y': 'Safety message. {body}',
  'ai.composer.counter': '{count} of {max} characters',
  'ai.composer.disabledHint': 'The assistant is not available yet, so nothing can be sent.',

  'ai.chat.author.you': 'You',
  'ai.chat.author.assistant': 'Medora AI',
  'ai.chat.typing': 'Writing a reply',
  'ai.chat.bubble.a11y': '{author} said: {body}. {time}',
  'ai.chat.bubble.failedA11y': '{author} said: {body}. Not sent.',
  'ai.chat.bubble.failed': 'Not sent',
  'ai.chat.bubble.incomplete': 'This reply was not finished.',
  'ai.chat.stop': 'Stop reply',
  'ai.chat.stop.hint': 'Ends the reply being written. Your question is kept.',

  'ai.composer.label': 'Your message',
  'ai.composer.placeholder': 'Type your question',
  'ai.composer.send': 'Send',
  'ai.composer.disabled': 'Not available yet',

  // The intake vocabulary. Plain descriptions, not clinical terms — the
  // point of the screen is that a patient can say what they notice.

  'nav.title.assistant': 'Medora AI',
  'security.section.unlock': 'Unlocking this app',
  // ── Emergency (N-07, W-10) ────────────────────────────────────────
  //
  // Translation approved by the owner on 2026-11-23 (W-10). The CLINICAL
  // sign-off is still not given: every `emergency.*` key, and the clinical
  // vocabulary below, is an engineering draft in Arabic awaiting the named
  // clinical reviewer (`docs/SIGNOFF.md`). Recognition only — no key here
  // may carry a treatment instruction (`test/signoff.test.ts`).
  'emergency.help': 'Emergency help',
  'emergency.short': 'Emergency',
  'emergency.entry.hint': 'Opens emergency guidance. It does not place a call.',
  'emergency.entry.welcomeDetail': 'Available without signing in, and without a connection.',
  'emergency.entry.threadHint': 'Messages are not urgent care',
  'emergency.disclaimer':
    'Medora is not an emergency service. Nobody is monitoring this app right now. If this is a life-threatening emergency, call your local emergency number immediately.',
  'emergency.numbers.title': 'Call for help',
  'emergency.numbers.subtitle': 'Numbers provided by your clinic for this region',
  'emergency.unconfigured.title': 'Call your local emergency number',
  'emergency.unconfigured.body':
    "This copy of Medora has not been given emergency numbers for your region, so it will not show one. Use the emergency number for the country you are in — it is usually on the back of your phone's SIM card, and every mobile phone can dial it even when locked or out of credit.",
  'emergency.redFlags.title': 'Call immediately if you see any of these',
  'emergency.redFlag.breathing.title': 'Trouble breathing',
  'emergency.redFlag.breathing.detail':
    'Struggling for breath, choking, or unable to speak a full sentence.',
  'emergency.redFlag.chest.title': 'Chest pain or pressure',
  'emergency.redFlag.chest.detail':
    'Pain, tightness or heaviness in the chest, especially with sweating or nausea.',
  'emergency.redFlag.stroke.title': 'Signs of a stroke',
  'emergency.redFlag.stroke.detail':
    'A drooping face, weakness on one side, or sudden trouble speaking or understanding.',
  'emergency.redFlag.consciousness.title': 'Unconscious or unresponsive',
  'emergency.redFlag.consciousness.detail':
    'Someone who cannot be woken, or who has had a seizure that is not stopping.',
  'emergency.redFlag.bleeding.title': 'Severe bleeding',
  'emergency.redFlag.bleeding.detail':
    'Bleeding that does not slow, or a serious injury after a fall or accident.',
  'emergency.redFlag.allergy.title': 'A severe allergic reaction',
  'emergency.redFlag.allergy.detail':
    'Swelling of the face, lips or throat, a spreading rash, or sudden difficulty breathing.',
  'emergency.redFlag.selfharm.title': 'Thoughts of harming yourself',
  'emergency.redFlag.selfharm.detail':
    'You are not alone and this is an emergency. Call now, or ask someone near you to.',
  'emergency.contacts.title': 'Your emergency contacts',
  'emergency.contacts.subtitle': 'Recorded by your clinic',
  'emergency.contacts.primary': 'First to call',
  'emergency.contacts.other': 'Emergency contact',
  'emergency.contacts.relationshipPrimary': '{relationship} · first to call',
  'emergency.clinic.title': 'Your clinic',
  'emergency.clinic.subtitle': 'For urgent problems that are not emergencies',
  'emergency.clinic.target': 'the clinic',
  'emergency.clinic.openMaps': 'Open in maps',
  'emergency.when.title': 'When to call, and when to book',
  'emergency.when.callNow.label': 'Call the emergency number',
  'emergency.when.callNow.body':
    'Any of the signs above, or anything you believe is life-threatening.',
  'emergency.when.callClinic.label': 'Call the clinic',
  'emergency.when.callClinic.body':
    'Worsening symptoms, a reaction to a medicine, or a wound that needs looking at today.',
  'emergency.when.book.label': 'Book an appointment',
  'emergency.when.book.body':
    'A new symptom that is not getting worse, a follow-up, a repeat prescription, or a routine check.',
  'emergency.when.neverMessage':
    'Do not use Medora messages for anything urgent. A clinician may not read a message for a day or more.',
  'emergency.source.unconfigured': 'No emergency numbers are configured for this deployment.',
  'emergency.source.operator': 'Emergency numbers are supplied by your clinic.',
  'emergency.call.label': 'Call {label}',
  'emergency.call.hint': 'Opens a confirmation before calling {number}',
  'emergency.call.failedAnnouncement': 'Could not open the dialler. The number is {number}.',
  'emergency.call.failedA11y': 'This device cannot place calls. Dial {number} from another phone.',
  'emergency.call.failedText':
    'This device cannot place calls. Dial this number from another phone:',
  'emergency.call.confirmTitle': 'Call {label}?',
  'emergency.call.confirmDetail':
    "Medora will open your phone's dialler with {number}. Only continue if you need emergency help now.",
  'emergency.call.confirmAction': 'Call {number}',
  'emergency.call.notNow': 'Not now',

  // ── Urgent-help lines outside the emergency screen (W-10 review) ──
  'crash.title': 'Medora ran into a problem',
  'crash.body':
    'This screen stopped working. Nothing you entered was sent. If you need urgent help, call your local emergency number.',
  'support.urgent.title': 'If you need urgent medical help',
  'support.urgent.body':
    "Call your local emergency number from your phone's dialler. Do not wait for a reply here — this inbox is not monitored for medical emergencies.",
  'upgrade.emergency':
    "If you need urgent help, call your local emergency number from your phone's dialler.",

  // ── Clinical vocabulary of the record (W-10 review) ───────────────
  //
  // The words the record is written in. Keyed by the wire literal in
  // `types/vocabularies.ts`; the literal itself never reaches a screen.

  // ── Form validation (C-09) ────────────────────────────────────────
  //
  // `features/auth/schemas.ts` keeps its English messages — they mirror
  // the backend DTOs word for word. These keys are the same sentences,
  // and `i18n/validation.ts` maps a schema message to its key at render.
  // The English value of each key MUST equal the schema's message.
  'validation.password.length': 'Use at least {count} characters',
  'validation.password.lower': 'Add a lowercase letter',
  'validation.password.upper': 'Add an uppercase letter',
  'validation.password.digit': 'Add a number',
  'validation.password.symbol': 'Add a symbol',
  'validation.password.required': 'Enter your password',
  'validation.password.mismatch': 'Passwords do not match',
  'validation.password.reused': 'Choose a password you have not used here before',
  'validation.confirmPassword.required': 'Re-enter your password',
  'validation.currentPassword.required': 'Enter your current password',
  'validation.confirmNewPassword.required': 'Re-enter your new password',
  'validation.email.required': 'Enter your email',
  'validation.email.invalid': 'Enter a valid email address',
  'validation.code.length': 'Enter the 6-digit code',
  'validation.code.digits': 'Code must be digits only',
  'validation.firstName.required': 'Enter your first name',
  'validation.lastName.required': 'Enter your last name',
  'validation.name.max': 'Use {count} characters or fewer',
  'validation.phone.required': 'Enter your phone number',
  'validation.phone.invalid': 'Enter a valid phone number',
  'validation.terms.required': 'You must accept the Terms & Conditions',
  'validation.privacy.required': 'You must accept the Privacy Policy',
  'validation.token.required': 'Paste the code from your email',

  // ── Profile fields (P-03) ─────────────────────────────────────────
  'profile.field.fullName': 'Full name',
  'profile.field.dateOfBirth': 'Date of birth',
  'profile.field.bloodType': 'Blood type',
  'profile.field.email': 'Email',
  'profile.field.phone': 'Phone',
  'profile.field.address': 'Address',
  // Lower-case: they complete "Kept by {owner}".
  'profile.field.owner.clinic': 'your hospital',
  // Whole sentences, not owners: see `keptByLine` in EditProfileScreen.
  'profile.field.keptInAccount': 'Kept by your account',
  'profile.field.keptByYou': 'Kept by you',

  // ── The OS biometric sheet (JS-controlled text inside it) ─────────
  'biometric.prompt': 'Unlock Medora',
  'biometric.method.fingerprint': 'Fingerprint',

  // ── The app-switcher privacy cover (T-05) ─────────────────────────
  'privacy.cover': 'Medora is hidden while you are in another app.',

  // ── The Messages screen's urgency notice (W-10 review) ────────────
  'messages.urgencyNotice':
    'Messages are not urgent care. A clinician may not read this for a day or more. If something is urgent, call the clinic; if it is an emergency, use Emergency help.',
} as const;
