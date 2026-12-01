/**
 * English — the source catalogue (F-19).
 *
 * **English is the only file written by hand as prose.** Arabic is typed
 * `Messages` against this object — every key, so a key added here without its
 * Arabic is a compile error. French, Persian and Turkish are typed
 * `PartialMessages` (owner decision, 2026-11-23): a key they lack renders in
 * English. Adding a string is therefore: add it here, add it to `ar.ts`, and
 * add it to the other three when a translator has it. See `../README.md`.
 *
 * A plural message is an object of CLDR forms (`{ one, other }` in English;
 * all six — zero, one, two, few, many, other — in Arabic), selected by
 * `t(key, { count })`.
 *
 * Keys are namespaced by surface (`login.*`, `nav.*`, `ui.*`, `state.*`).
 * The `login.*` / `signup.*` / `otp.*` / `forgot.*` / `reset.*` /
 * `verifyEmail.*` / `lock.*` / `brand.*` / `strength.*` / `common.*` families
 * are inherited verbatim from the auth-local dictionary this replaced, so
 * every existing `t('login.title')` call site is unchanged.
 *
 * Interpolation is `{name}`; see `useT`.
 */

export const en = {
  // Brand panel
  'brand.welcome': 'Welcome to Medora',
  'brand.tagline': 'The AI-powered platform for modern healthcare teams.',
  'brand.benefit.records': 'Unified patient records, labs, and prescriptions',
  'brand.benefit.scheduling': 'Smart scheduling that adapts to your day',
  'brand.benefit.ai': 'AI assistance for notes, summaries, and safety checks',
  'brand.security': 'HIPAA-aligned · End-to-end encrypted',

  // Shared
  'common.email': 'Email address',
  'common.password': 'Password',
  'common.confirmPassword': 'Confirm password',
  'common.emailPlaceholder': 'you@hospital.org',
  'common.back': 'Back to sign in',
  'common.showPassword': 'Show password',
  'common.hidePassword': 'Hide password',
  'common.language': 'Language',
  'common.theme': 'Theme',
  'common.rateLimited': 'Too many attempts. Wait a few minutes, then try again.',

  // Login
  'login.title': 'Sign in to Medora',
  'login.subtitle': 'Enter your credentials to access your workspace.',
  'login.remember': 'Remember me',
  'login.forgot': 'Forgot password?',
  'login.submit': 'Sign in',
  'login.noAccount': "Don't have an account?",
  'login.signupLink': 'Create one',
  'login.demoTitle': 'Demo credentials',
  'login.demoBody': 'Use these seeded accounts to explore the mock flows.',
  'login.error.invalid': 'Incorrect email or password. Please try again.',
  'login.error.generic': 'Something went wrong signing you in. Please try again.',
  'login.sessionEnded': 'Your session has ended. Sign in again to continue.',
  'login.error.inactive': 'This account is not active. Contact your administrator.',
  'login.error.twoFactorRequired':
    'This account requires two-factor authentication. Contact your administrator.',
  'login.error.rateLimited': 'Too many sign-in attempts. Wait a few minutes, then try again.',
  'login.error.unsupportedRole':
    "This account's role has no workspace in the Medora web app yet. Ask your administrator to assign a supported role.",
  'login.error.patientRole':
    'Patients use the Medora patient mobile app. Sign in there instead — the web app is for clinic staff.',

  // Signup
  'signup.title': 'Create your account',
  'signup.subtitle': 'Join your care team on Medora.',
  'signup.firstName': 'First name',
  'signup.lastName': 'Last name',
  'signup.phone': 'Phone number',
  'signup.professionalSection': 'Professional details',
  'signup.professionalNumber': 'Professional registration number',
  'signup.professionalNumberHelp': 'The number on your practising register entry',
  'signup.professionalCategory': 'Professional category',
  'signup.specialty': 'Specialty',
  'signup.registrationExpiry': 'Registration expires',
  'signup.registrationExpiryHelp': 'Optional',
  'signup.verificationNotice':
    'Your registration will be reviewed before your account is activated for clinical use.',
  'signup.terms': 'I agree to the Terms & Conditions',
  'signup.privacy': 'I have read the Privacy Policy',
  'signup.submit': 'Create account',
  'signup.haveAccount': 'Already have an account?',
  'signup.loginLink': 'Sign in',
  'signup.error.taken': 'An account with this email already exists.',
  'signup.error.professionalNumberTaken':
    'That professional registration number is already registered.',
  'signup.error.generic': 'We could not create your account. Please try again.',

  // Password strength
  'strength.label': 'Password strength',
  'strength.0': 'Very weak',
  'strength.1': 'Weak',
  'strength.2': 'Fair',
  'strength.3': 'Strong',
  'strength.4': 'Very strong',

  // Forgot password
  'forgot.title': 'Reset your password',
  'forgot.subtitle': "Enter your email and we'll send you a reset link.",
  'forgot.submit': 'Send reset link',
  'forgot.successTitle': 'Check your inbox',
  'forgot.successBody':
    'If an account exists for that email, a reset link is on its way. The link expires in 30 minutes.',
  'forgot.error.generic': 'We could not send the reset link. Please try again.',

  // Reset password
  'reset.title': 'Choose a new password',
  'reset.subtitle': 'Your new password must be different from previous ones.',
  'reset.newPassword': 'New password',
  'reset.submit': 'Reset password',
  'reset.successTitle': 'Password updated',
  'reset.successBody': 'Your password has been changed. You can now sign in.',
  'reset.successCta': 'Continue to sign in',
  'reset.error.token': 'This reset link is invalid or has expired.',
  'reset.error.generic': 'We could not reset your password. Please try again.',

  // Verify email
  'verifyEmail.title': 'Verify your email',
  'verifyEmail.subtitle': "We've sent a verification link to your inbox.",
  'verifyEmail.pending': "Didn't get it? Check your spam folder or resend below.",
  'verifyEmail.resend': 'Resend email',
  'verifyEmail.resendIn': 'Resend available in',
  'verifyEmail.verifying': 'Verifying your email…',
  'verifyEmail.successTitle': 'Email verified',
  'verifyEmail.successBody': 'Your email is confirmed. You can now sign in.',
  'verifyEmail.successCta': 'Continue to sign in',
  'verifyEmail.error.token': 'This verification link is invalid or has expired.',
  'verifyEmail.error.resend': 'We could not send a new verification email. Please try again.',

  // Verify OTP
  'otp.title': 'Two-factor verification',
  'otp.subtitle': 'Enter the 6-digit code from your authenticator app.',
  'otp.hint': 'Demo code: 123456',
  'otp.submit': 'Verify',
  // The second factor is an authenticator app's code: nothing is sent, and
  // `POST /auth/otp/resend` extends the challenge window instead (backend
  // StepUpService). "Resend code" promised a message that never arrives.
  // When email or SMS delivery exists (RM M19) the wording goes back.
  'otp.resend': 'Need more time?',
  'otp.resendIn': 'More time available in',
  'otp.error.invalid': 'That code is incorrect. Please try again.',
  'otp.error.generic': 'We could not verify the code. Please try again.',
  'otp.error.expired': 'This sign-in has expired. Go back and sign in again.',
  'otp.useRecoveryCode': 'Use a recovery code instead',
  'otp.useAuthenticator': 'Use your authenticator app instead',
  'otp.recovery.subtitle':
    'Enter one of the recovery codes you saved when you turned on two-factor authentication. Each code works only once.',
  'otp.recovery.label': 'Recovery code',
  'otp.recovery.submit': 'Verify recovery code',
  'otp.recovery.error.invalid': 'That recovery code is not valid. Check it and try again.',
  'otp.recovery.error.generic': 'We could not verify the recovery code. Please try again.',

  // Lock screen
  'lock.title': 'Session locked',
  'lock.subtitle': 'Enter your password to continue where you left off.',
  'lock.unlock': 'Unlock',
  'lock.logout': 'Not you? Log out',
  'lock.error.invalid': 'Incorrect password. Please try again.',
  'lock.error.twoFactor':
    'This account uses two-factor sign-in, which the lock screen cannot complete. Log out, then sign in again.',
  'lock.error.generic': 'We could not unlock your session. Please try again.',
  'lock.error.lockedOut':
    'Too many incorrect attempts. For your security, this session has been signed out. Wait a few minutes, then sign in again.',
  'lock.signInAgain': 'Sign in again',

  /* ── Language switcher ──────────────────────────────────────── */
  'locale.label': 'Language',
  'locale.en': 'English',
  'locale.ar': 'Arabic',
  'locale.fr': 'French',
  'locale.fa': 'Persian',
  'locale.tr': 'Turkish',

  /* ── Shell chrome ───────────────────────────────────────────── */
  'shell.skipToContent': 'Skip to main content',
  'shell.navigation': 'Navigation',
  'shell.toggleNavigation': 'Toggle navigation',
  'shell.primary': 'Primary',
  'shell.breadcrumb': 'Breadcrumb',
  'shell.breadcrumbExpand': 'Show all breadcrumb levels',
  'shell.globalSearch': 'Global search',
  'shell.searchResults': 'Search results',
  'shell.searchPlaceholder': 'Search…',
  'shell.searchPatientsPlaceholder': 'Search patients…',
  'shell.notifications': 'Notifications',
  'shell.activeHospital': 'Active hospital: ',
  'shell.dismissNotification': 'Dismiss notification',
  'shell.unread': 'Unread',
  'shell.more': 'More',
  'shell.account': 'Account',
  'shell.profile': 'My Profile',
  'shell.settings': 'Settings',
  'shell.help': 'Help',
  'shell.signOut': 'Sign out',
  'shell.theme': 'Theme',
  'shell.themeLight': 'Light theme',
  'shell.themeDark': 'Dark theme',
  'shell.themeSystem': 'System theme',
  'shell.openAssistant': 'Open Medora AI',

  /* ── Navigation — doctor ────────────────────────────────────── */
  'nav.overview': 'Overview',
  'nav.patients': 'Patients',
  'nav.patientsNew': 'Add Patient',
  'nav.appointments': 'Appointments',
  'nav.appointmentsNew': 'Add Appointment',
  'nav.appointmentsUpcomingTimeOff': 'Upcoming Time Off',
  'nav.appointmentsBlockTimeOff': 'Block Time Off',
  'nav.medicalRecords': 'Medical Records',
  'nav.medicalRecordsNew': 'New Medical Record',
  'nav.assistant': 'Medora AI',
  'nav.section.clinical': 'Clinical',
  'nav.myClinic': 'My clinic',
  'nav.labs': 'Labs',
  'nav.labsNew': 'New Order',
  'nav.pharmacy': 'Pharmacy',
  'nav.pharmacyAll': 'Prescriptions',
  'nav.pharmacyNew': 'New Prescription',
  'nav.testCatalogue': 'Test catalogue',
  'nav.section.inbox': 'Inbox',
  'nav.messages': 'Messages',
  'nav.notifications': 'Notifications',
  'nav.reports': 'Reports',

  /* ── Navigation — administrator ─────────────────────────────── */
  'nav.clinicOverview': 'Hospital Overview',
  'nav.section.liveOperations': 'Live operations',
  'nav.doctors': 'Doctors',
  'nav.queue': 'Queue',
  'nav.waitingRoom': 'Waiting Room',
  'nav.section.peopleAndTime': 'People & time',
  'nav.staff': 'Staff',
  'nav.departments': 'Departments',
  'nav.shifts': 'Shifts',
  'nav.workingSchedule': 'Working Schedule',
  'nav.holidays': 'Holidays',
  'nav.section.facility': 'Facility',
  'nav.rooms': 'Rooms',
  'nav.resources': 'Resources',
  'nav.section.governance': 'Governance',
  'nav.communications': 'Communication Monitoring',
  'nav.logs': 'System Logs',
  'nav.announcements': 'Announcements',
  'nav.policies': 'Hospital Policies',
  'nav.templates': 'Document Templates',
  'nav.section.account': 'Account',

  /* ── Shared states ──────────────────────────────────────────── */
  'state.loading': 'Loading…',
  'state.error': 'Something went wrong',
  'state.errorBody': 'We could not load this. Please try again.',
  'state.retry': 'Try again',
  'state.empty': 'Nothing to show',
  'state.emptyBody': 'There is nothing here yet.',
  'state.noResults': 'No results',
  'state.noResultsBody': 'No items match the current filters.',
  'state.offline': 'You appear to be offline.',

  /* ── Shared controls ────────────────────────────────────────── */
  'ui.search': 'Search',
  'ui.clearSearch': 'Clear search',
  'ui.filters': 'Filters',
  'ui.activeFilters': 'Active filters',
  'ui.clearFilters': 'Clear filters',
  'ui.export': 'Export',
  'ui.close': 'Close',
  'ui.closeDialog': 'Close dialog',
  'ui.closePanel': 'Close panel',
  'ui.dismiss': 'Dismiss message',
  'ui.cancel': 'Cancel',
  'ui.confirm': 'Confirm',
  'ui.save': 'Save',
  'ui.saving': 'Saving…',
  'ui.edit': 'Edit',
  'ui.delete': 'Delete',
  'ui.add': 'Add',
  'ui.required': 'Required',
  'ui.optional': 'Optional',
  'ui.select': 'Select…',
  'ui.selectAllRows': 'Select all rows',
  'ui.sortBy': 'Sort by',
  'ui.pagination': 'Pagination',
  'ui.previousPage': 'Previous page',
  'ui.nextPage': 'Next page',
  'ui.rowsPerPage': 'Rows per page',
  'ui.pageOf': 'Page {page} of {total}',
  'ui.zoomIn': 'Zoom in',
  'ui.zoomOut': 'Zoom out',

  /* ── Multi-step flows (FlowStepper) ─────────────────────────── */
  'flow.stepOf': 'Step {step} of {total}',
  'flow.complete': 'complete',
  'flow.current': 'current',
  'flow.locked': 'locked',

  /* ── Form validation ────────────────────────────────────────── */
  'validation.required': 'This field is required',
  'validation.email': 'Enter a valid email address',
  'validation.minLength': 'Must be at least {count} characters',
  'validation.passwordMismatch': 'Passwords do not match',
  'validation.selectOne': 'Choose an option',

  // Administrator invitation (ADR-035 §5)
  'invitation.title': 'Accept your invitation',
  'invitation.subtitle': 'Choose a password for your Medora administrator account.',
  'invitation.mfaNotice':
    'Administrator accounts require two-factor authentication. You will set it up on the next step.',
  'invitation.submitPassword': 'Continue',
  'invitation.mfaTitle': 'Set up two-factor authentication',
  'invitation.mfaSubtitle': 'Add this key to your authenticator app, then enter the code it shows.',
  'invitation.secretLabel': 'Setup key',
  'invitation.secretHelp': 'Enter this key manually in your authenticator app.',
  'invitation.recoveryLabel': 'Recovery codes',
  'invitation.recoveryHelp': 'Save these now. They are shown once and cannot be retrieved later.',
  'invitation.codeLabel': 'Enter the 6-digit code',
  'invitation.submitCode': 'Activate account',
  'invitation.successTitle': 'Your account is active',
  'invitation.successBody':
    'Sign in with your email, your new password and your authenticator code.',
  'invitation.successCta': 'Go to sign in',
  'invitation.error.token':
    'This invitation link is no longer valid. Ask an administrator for a new one.',
  'invitation.error.code': 'That code is not valid. Check your authenticator and try again.',
  'invitation.error.taken': 'An account with this email already exists.',
  'invitation.error.weakPassword': 'Choose a stronger password.',
  'invitation.error.generic': 'We could not complete your invitation. Please try again.',
  /* ── Shared controls, continued (foundation phase) ─────────── */
  'ui.goBack': 'Go back',
  'ui.done': 'Done',
  'ui.remove': 'Remove',
  'ui.removeAll': 'Remove all',
  'ui.removeItem': 'Remove {label}',
  'ui.removeFilter': 'Remove filter: {label}',
  'ui.clearAll': 'Clear all',
  'ui.reset': 'Reset',
  'ui.center': 'Center',
  'ui.zoom': 'Zoom',
  'ui.retry': 'Retry',
  'ui.loadingShort': 'Loading',
  'ui.mainNavigation': 'Main',
  'ui.selectRow': 'Select row {id}',
  'ui.tableLoadError': "Couldn't load this table",
  'ui.tableEmpty': 'No records to show',
  'ui.sectionLoadError': "Couldn't load this section",
  'ui.loadErrorNamed': "Couldn't load {name}",
  'ui.notConnected': 'Not connected yet',
  'ui.notConnectedBody': 'This area is not available from the Medora server in this deployment.',
  'ui.showingRange': 'Showing {from}–{to} of {total}',
  'ui.pageNumber': 'Page {page}',
  'ui.resultCount': { one: '{count} result', other: '{count} results' },
  'ui.viewDetails': 'View {label} details',
  'ui.exportOptions': 'Export options',
  'ui.exportCsv': 'Export as CSV',
  'ui.exportExcel': 'Export as Excel',
  'ui.exportPdf': 'Export as PDF',
  'ui.print': 'Print',
  /* ── Customizable dashboards ──────────────────────────────── */
  'dashboard.label': 'Dashboard',
  'dashboard.widgets': 'Dashboard widgets',
  'dashboard.customize': 'Customize',
  'dashboard.customizeTitle': 'Customize dashboard',
  'dashboard.customizeIntro':
    'Choose what appears on your Overview. Your dashboard updates when you select Done, and the layout rearranges itself around whatever you pick.',
  'dashboard.widgetsSelected': '{selected} of {total} widgets selected',
  'dashboard.sampleData': 'Sample data',
  'dashboard.notAvailableYet': 'Not available yet',
  'dashboard.greeting.morning': 'Good morning, {name}',
  'dashboard.greeting.afternoon': 'Good afternoon, {name}',
  'dashboard.greeting.evening': 'Good evening, {name}',
  /* ── Profile photo field ──────────────────────────────────── */
  'photo.title': 'Profile photo',
  'photo.change': 'Change photo',
  'photo.upload': 'Upload photo',
  'photo.uploadLabel': 'Upload profile photo',
  'photo.hint': 'JPG or PNG. You can zoom, move, and crop before saving.',
  'photo.editTitle': 'Edit profile photo',
  'photo.editDescription': 'Drag to move, zoom to frame, then crop to a circle.',
  'photo.save': 'Save photo',
  'photo.error.notImage': 'Choose an image file.',
  'photo.error.tooLarge': 'Keep the image under 4 MB.',
  'photo.error.unreadable': 'Could not read that file.',
  'photo.error.unloadable': 'Could not load that image.',
  'photo.error.process': 'Could not process the image.',
  /* ── Rich text ────────────────────────────────────────────── */
  'richText.copyCode': 'Copy code',
  'richText.copied': 'Copied',
  'richText.copyFailedShort': "Couldn't copy",
  'richText.codeCopied': 'Code copied',
  'richText.copyFailed': "Couldn't copy the code — select it instead",
  'richText.copyToClipboard': 'Copy code to clipboard',
  'richText.helper': 'Markdown: **bold**, *italic*, `code`, - lists, ## headings.',
  'richText.bold': 'Bold',
  'richText.italic': 'Italic',
  'richText.bulletedList': 'Bulleted list',
  'richText.list': 'List',
  'richText.preview': 'Preview',
  'richText.write': 'Write',
  'richText.previewOf': '{label} — preview',
  'richText.empty': 'Nothing written yet.',
  /* ── Shell chrome, continued ──────────────────────────────── */
  'shell.pageLoadError': "This page couldn't be loaded",
  'shell.pageLoadErrorBody':
    'Something went wrong while rendering it. The rest of Medora is unaffected — use the menu to go somewhere else, or try again.',
  'shell.searching': 'Searching…',
  'shell.noMatches': 'No matches for “{term}”.',
  'shell.notificationUnread': '{title} (unread) — mark as read',
  'shell.allCaughtUp': "You're all caught up",
  'shell.allCaughtUpBody': 'New notifications appear here as clinical activity happens.',
  'shell.markAllRead': 'Mark all as read',
  'shell.clearRead': 'Clear read',
  'shell.viewAllNotifications': 'View all notifications',
  'shell.unreadCount': { one: '{count} unread', other: '{count} unread' },
  'shell.notificationsUnread': {
    one: 'Notifications ({count} unread)',
    other: 'Notifications ({count} unread)',
  },
  'shell.unreadNotificationsBadge': {
    one: '{count} unread — Notifications',
    other: '{count} unread — Notifications',
  },
  'shell.loadingAdministration': 'Loading the administration area',
  /* ── Page titles (route handles: document title, announcer, breadcrumb) ── */
  'route.newAppointment': 'New appointment',
  'route.appointment': 'Appointment',
  'route.newLabOrder': 'New order',
  'route.labResult': 'Result',
  'route.medicalRecords': 'Medical records',
  'route.newRecord': 'New record',
  'route.record': 'Record',
  'route.addPatient': 'Add patient',
  'route.patientProfile': 'Patient profile',
  'route.newPrescription': 'New prescription',
  'route.prescription': 'Prescription',
  'route.patientDirectory': 'Patient directory',
  'route.doctorProfile': 'Doctor profile',
  'route.patientAccount': 'Patient account',
  'route.conversation': 'Conversation',
  'route.upcomingTimeOff': 'Upcoming time off',
  'route.blockTimeOff': 'Block time off',
  'route.newMessage': 'New message',
  /* ── Administration sections (SECTION_META) ───────────────── */
  'admin.section.overview': 'Overview',
  'admin.section.overview.description':
    'Platform health, security alerts and the work waiting on you.',
  'admin.section.clinic': 'Hospital Overview',
  'admin.section.clinic.description': 'Live snapshot of today’s clinic activity and utilization.',
  'admin.section.doctors': 'Doctors',
  'admin.section.doctors.description':
    'Onboarding, verification, and the standing of every doctor on the platform.',
  'admin.section.patients': 'Patients',
  'admin.section.patients.description':
    'Account support, access governance and lifecycle — never clinical review.',
  'admin.section.appointments': 'Appointment Oversight',
  'admin.section.appointments.description':
    'Every doctor’s appointments, the ones that are stuck, and what to do about them.',
  'admin.section.queue': 'Queue Management',
  'admin.section.queue.description': 'Who is next, who is waiting and who is running late.',
  'admin.section.waitingRoom': 'Waiting Room',
  'admin.section.waitingRoom.description': 'Patients checked in and waiting to be seen.',
  'admin.section.staff': 'Staff Management',
  'admin.section.staff.description': 'Clinic team, roles, availability and permissions.',
  'admin.section.departments': 'Departments',
  'admin.section.departments.description': 'Clinic departments, their heads and staffing.',
  'admin.section.shifts': 'Shift Management',
  'admin.section.shifts.description': 'Weekly shift planner across the whole team.',
  'admin.section.schedule': 'Working Schedule',
  'admin.section.schedule.description': 'Clinic opening hours across the week.',
  'admin.section.holidays': 'Holidays',
  'admin.section.holidays.description': 'Public and clinic closures for the year.',
  'admin.section.rooms': 'Room Management',
  'admin.section.rooms.description': 'Consultation, lab, procedure, pharmacy and waiting areas.',
  'admin.section.resources': 'Resources',
  'admin.section.resources.description': 'Equipment and consumable stock across the clinic.',
  'admin.section.announcements': 'Announcements',
  'admin.section.announcements.description': 'Internal notices for the clinic team.',
  'admin.section.policies': 'Hospital Policies',
  'admin.section.policies.description': 'Operating policies and compliance documents.',
  'admin.section.templates': 'Document Templates',
  'admin.section.templates.description': 'Reusable clinical document templates.',
  'admin.section.communications': 'Communication Monitoring',
  'admin.section.communications.description':
    'Conversation oversight, safety flags and gated content access.',
  'admin.section.logs': 'System Logs',
  'admin.section.logs.description':
    'Every authentication, security and administrative event on the platform.',
  'admin.section.reports': 'Reports',
  'admin.section.reports.description':
    'Growth, utilization, clinical operations and platform performance.',
  'admin.section.settings': 'Platform Settings',
  'admin.section.settings.description':
    'Organization, communication, security and data configuration.',
  'admin.section.preferences': 'My Preferences',
  'admin.section.preferences.description':
    'Your personal account, appearance, and workspace preferences.',
  'admin.section.profile': 'My Profile',
  'admin.section.profile.description': 'Your administrator identity, security and activity.',
  /* ── Form validation, continued (auth schemas) ────────────── */
  'validation.enterEmail': 'Enter your email',
  'validation.enterPassword': 'Enter your password',
  'validation.confirmYourPassword': 'Confirm your password',
  'validation.codeLength': 'Enter the {count}-digit code',
  'validation.digitsOnly': 'Code must be digits only',
  'validation.passwordLength': {
    one: 'Use at least {count} characters',
    other: 'Use at least {count} characters',
  },
  'validation.passwordLower': 'Add a lowercase letter',
  'validation.passwordUpper': 'Add an uppercase letter',
  'validation.passwordDigit': 'Add a number',
  'validation.passwordSymbol': 'Add a symbol',
  'validation.firstName': 'Enter your first name',
  'validation.lastName': 'Enter your last name',
  'validation.phone': 'Enter your phone number',
  'validation.phoneInvalid': 'Enter a valid phone number',
  'validation.acceptTerms': 'You must accept the Terms & Conditions',
  'validation.acceptPrivacy': 'You must accept the Privacy Policy',
  'validation.professionalNumber': 'Enter your professional registration number',
  'validation.professionalCategory': 'Select your professional category',
  'validation.specialty': 'Enter your specialty',
  'validation.dateFormat': 'Use the format YYYY-MM-DD',
  'validation.realDate': 'Enter a real date',
  'validation.registrationExpired': 'That registration has already expired',
  /* ── Auth, continued ──────────────────────────────────────── */
  'signup.category.physician': 'Physician',
  'signup.category.dentist': 'Dentist',
  'signup.category.pharmacist': 'Pharmacist',
  'signup.category.nurse': 'Nurse',
  'signup.category.technician': 'Technician',
  'otp.codeLabel': 'Verification code',
  'otp.digitOf': 'Digit {index} of {total}',
  'login.demoPassword': 'Password: {password}',
  'demo.account.doctor': 'Doctor',
  'demo.account.admin': 'Admin',
  'demo.account.doctorUnverified': 'Doctor (unverified)',
  'demo.account.doctorTwoFactor': 'Doctor (2FA)',
  'demo.account.reception': 'Reception',
  'demo.account.laboratory': 'Laboratory',
  'demo.account.pharmacy': 'Pharmacy',
  'demo.note.unverified': 'Email unverified — see the verification screen',
  'demo.note.twoFactor': '2FA enabled — see the OTP step-up',
  /* ── Shared clinical vocabularies (features/shared-domain) ─── */
  'lab.status.ordered': 'Ordered',
  'lab.status.collected': 'Collected',
  'lab.status.processing': 'Processing',
  'lab.status.completed': 'Completed',
  'lab.status.cancelled': 'Cancelled',
  'lab.priority.routine': 'Routine',
  'lab.priority.urgent': 'Urgent',
  'lab.priority.stat': 'STAT',
  'lab.flag.normal': 'Normal',
  'lab.flag.low': 'Low',
  'lab.flag.high': 'High',
  'lab.flag.criticalLow': 'Critical low',
  'lab.flag.criticalHigh': 'Critical high',
  'lab.flag.abnormal': 'Abnormal',
  'lab.attachment.report': 'Report',
  'lab.attachment.addendum': 'Addendum',
  'lab.attachment.external': 'External',
  'lab.attachment.raw': 'Raw data',
  'patient.status.active': 'Active',
  'patient.status.underTreatment': 'Under treatment',
  'patient.status.critical': 'Critical',
  'patient.status.followUp': 'Follow-up',
  'patient.status.discharged': 'Discharged',
  'patient.risk.low': 'Low',
  'patient.risk.medium': 'Medium',
  'patient.risk.high': 'High',
  'patient.risk.critical': 'Critical',
  'rx.status.draft': 'Draft — not issued',
  'rx.status.active': 'Active',
  'rx.status.dispensed': 'Dispensed',
  'rx.status.completed': 'Completed',
  'rx.status.discontinued': 'Discontinued',
  'rx.status.pendingApproval': 'Pending approval',
  'rx.status.expired': 'Expired',
  'rx.refill.none': 'No refills',
  'rx.refill.available': 'Refills available',
  'rx.refill.due': 'Refill due',
  'rx.refill.pending': 'Refill pending',
  'rx.warning.interaction': 'Drug interaction',
  'rx.warning.allergy': 'Allergy conflict',
  'rx.warning.duplicate': 'Duplicate therapy',
  'rx.warning.dosage': 'Dosage alert',
  'rx.severity.info': 'Info',
  'rx.severity.warning': 'Warning',
  'rx.severity.critical': 'Critical',
  'rx.timeline.prescribed': 'Prescribed',
  'rx.timeline.dispensed': 'Dispensed',
  'rx.timeline.refillRequested': 'Refill requested',
  'rx.timeline.refillApproved': 'Refill approved',
  'rx.timeline.renewed': 'Renewed',
  'rx.timeline.noteAdded': 'Note added',
  'rx.timeline.discontinued': 'Discontinued',
  'rx.timeline.expired': 'Expired',
  /* ── Prescription safety screening (authoring) ────────────── */
  'rx.severityBadge': '{severity} severity',
  'rx.cannotOverride': 'Cannot be overridden',
  'rx.foundAgainst': 'Found against:',
  'rx.acknowledge': 'I have reviewed this {severity} {kind} and accept it',
  'rx.evidence.demoFormulary': 'Demo formulary',
  'rx.evidence.demoFormulary.detail':
    'Screened against a five-medication demo formulary and its canned notes — not a clinical interaction service. Verdicts here are illustrative and must not be relied on for care.',
  'rx.evidence.clinicalService': 'Clinical interaction service',
  'rx.evidence.clinicalService.detail':
    'Screened against the licensed drug interaction and allergy service.',
  'patient.riskLabel': 'Risk: {level}',
  /* ── Time off (appointments: Upcoming Time Off, Block Time Off) ───────── */
  'timeOff.back': 'Back to appointments',
  'timeOff.span': '{start} – {end}',
  'timeOff.duration.days': '{count} d',
  'timeOff.duration.hours': '{count} h',
  'timeOff.duration.minutes': '{count} min',
  'timeOff.kind.vacation': 'Planned time off',
  'timeOff.kind.emergency': 'Emergency — unavailable now',
  'timeOff.badge.vacation': 'Planned',
  'timeOff.badge.emergency': 'Emergency',
  'timeOff.badge.inProgress': 'In progress',
  'timeOff.badge.followUp': 'Follow-up needed',
  'timeOff.list.loading': 'Loading time off',
  'timeOff.list.error': "Couldn't load your time off",
  'timeOff.list.empty': 'No upcoming time off',
  'timeOff.list.emptyHint': 'Time off you block appears here until it ends.',
  'timeOff.review': 'Review',
  'timeOff.reviewLabel': 'Review time off {span}',
  'timeOff.cancel': 'Cancel',
  'timeOff.cancelLabel': 'Cancel time off {span}',
  'timeOff.handle': 'Handle appointments',
  'timeOff.handleLabel': 'Handle the appointments inside time off {span}',
  'timeOff.drawer.title': 'Time off',
  'timeOff.drawer.cancel': 'Cancel time off',
  'timeOff.field.starts': 'Starts',
  'timeOff.field.ends': 'Ends',
  'timeOff.field.duration': 'Duration',
  'timeOff.field.kind': 'Kind',
  'timeOff.field.reference': 'Reference',
  'timeOff.toast.cancelled': 'Time off cancelled',
  'timeOff.toast.cancelFailed': "Couldn't cancel the time off",
  'timeOff.confirmCancel.title': 'Cancel this time off?',
  'timeOff.confirmCancel.body':
    '{span} becomes bookable again. Appointments already cancelled or moved for it stay as they are.',
  'timeOff.confirmCancel.keep': 'Keep it',
  'timeOff.recovery.title': 'Appointments still need a decision',
  'timeOff.recovery.body': {
    one: '{count} block of time off was booked, but the appointments inside it have not been handled and patients have not been told. Choose “Handle appointments” on it below.',
    other:
      '{count} blocks of time off were booked, but the appointments inside them have not been handled and patients have not been told. Choose “Handle appointments” on each below.',
  },
  'timeOff.recovery.stillSaving':
    'Time off you just booked has not been confirmed by the server yet.',
  'timeOff.recovery.refresh': 'Check again',
  'timeOff.recovery.notFound':
    'Time off you tried to book ({span}) is not in your upcoming time off: it was not saved, or it has already ended.',
  'timeOff.recovery.dismiss': 'Dismiss',
  'timeOff.followUp.title': 'Appointments inside this time off',
  'timeOff.followUp.loading': 'Checking the appointments inside this time off',
  'timeOff.followUp.error': "Couldn't read the appointments inside this time off",
  'timeOff.followUp.none': 'No appointments are inside this time off any more',
  'timeOff.followUp.noneHint': 'There is nothing left to decide.',
  'timeOff.followUp.done': 'Done',
  'timeOff.form.title': 'Time off window',
  'timeOff.form.subtitle':
    'New bookings are refused inside this window. You will see any appointments it affects before anything is sent.',
  'timeOff.form.kind': 'Kind',
  'timeOff.form.from': 'From',
  'timeOff.form.to': 'To',
  'timeOff.form.cancel': 'Cancel',
  'timeOff.form.submit': 'Block time',
  'timeOff.form.saving': 'Saving your time off…',
  'timeOff.form.fromRequired': 'Enter the start date and time',
  'timeOff.form.toRequired': 'Enter the end date and time',
  'timeOff.form.order': 'The end must be after the start',
  'timeOff.form.alreadyBooked':
    'This time off was already booked, so it was not booked again. Decide what happens to the appointments inside it.',
  'timeOff.error.generic': 'Nothing was changed — try again.',
  'timeOff.error.unknown':
    'The server did not confirm the booking, so it may or may not have been saved. Trying again will not book it twice.',
  'timeOff.error.checkFailed':
    "Couldn't check your existing time off, so nothing was booked. Try again.",
  'timeOff.guard.savingTitle': 'Your time off is still being saved',
  'timeOff.guard.savingBody':
    'If you leave now it may still be booked. You can then decide about the appointments inside it from Upcoming time off.',
  'timeOff.guard.impactTitle': 'Leave without deciding about these appointments?',
  'timeOff.guard.impactBody':
    'The time off is booked, but the appointments inside it are unchanged and patients have not been told. You can handle them later from Upcoming time off.',
  'timeOff.guard.stay': 'Stay',
  'timeOff.guard.leave': 'Leave anyway',
  'timeOff.impact.title': {
    one: '{count} appointment falls inside this time',
    other: '{count} appointments fall inside this time',
  },
  'timeOff.impact.subtitle':
    'The time off is booked ({span}). Nothing has been sent to patients yet. Choose what happens to them.',
  'timeOff.impact.list': 'Appointments inside this time off',
  'timeOff.impact.when': '{date} {time} · {status}',
  'timeOff.impact.question': 'What should happen to them?',
  'timeOff.impact.leave': 'Leave them for now',
  'timeOff.impact.leaveHint':
    'The time stays blocked for new bookings; these appointments are unchanged.',
  'timeOff.impact.notify': {
    one: 'Notify {count} patient',
    other: 'Notify {count} patients',
  },
  'timeOff.impact.message': 'Message to patients',
  'timeOff.impact.messagePlaceholder': 'e.g. The doctor is unavailable due to an emergency.',
  'timeOff.impact.close': 'Close',
  'timeOff.impact.reload': 'Review the list again',
  'timeOff.resolution.reschedule': 'Ask patients to pick a new time',
  'timeOff.resolution.reschedule.description':
    'Each patient is told the slot is gone and asked to choose again. Applies to requests still awaiting your decision; booked appointments are reported as skipped.',
  'timeOff.resolution.handover': 'Offer a colleague handover',
  'timeOff.resolution.handover.description':
    'Patients and the clinic are notified; the appointments stay as they are until an administrator reassigns them.',
  'timeOff.resolution.cancel': 'Cancel with an apology',
  'timeOff.resolution.cancel.description':
    'Each appointment is cancelled and the patient is sent the reason.',
  'timeOff.status.scheduled': 'Scheduled',
  'timeOff.status.confirmed': 'Confirmed',
  'timeOff.status.pending': 'Pending',
  'timeOff.status.rescheduled': 'Rescheduled',
  'timeOff.status.awaitingPatient': 'Awaiting patient',
  'timeOff.toast.blocked': 'Time off blocked',
  'timeOff.toast.noneInside': '{span}. No appointments fall inside this time.',
  'timeOff.toast.leftAsIs': {
    one: '{count} appointment left as it is — open it from the appointment book.',
    other: '{count} appointments left as they are — open each from the appointment book.',
  },
  'timeOff.outcome.summary': '{resolved} handled · {notified} notified',
  'timeOff.outcome.skipped': '{count} skipped — still need a decision',
  'timeOff.outcome.view': 'View upcoming time off',
  /* ── New message (messaging: choose a patient or a colleague) ───────── */
  'newMessage.back': 'Back to Messages',
  'newMessage.chooseTitle': 'Who do you want to write to?',
  'newMessage.tabsLabel': 'Recipient type',
  'newMessage.tab.patients': 'Patients',
  'newMessage.tab.colleagues': 'Colleagues',
  'newMessage.search.patients': 'Search patients',
  'newMessage.search.patientsPlaceholder': 'Search by name or patient ID…',
  'newMessage.search.colleagues': 'Search colleagues',
  'newMessage.search.colleaguesPlaceholder': 'Search by name, role or department…',
  'newMessage.patientLine': 'Patient ID {id} · {department}',
  'newMessage.colleagueLine': '{role} · {department}',
  'newMessage.selectPatient': 'Message {name}, patient ID {id}',
  'newMessage.selectColleague': 'Message {name}, {role}',
  'newMessage.role.doctor': 'Doctor',
  'newMessage.role.nurse': 'Nurse',
  'newMessage.role.pharmacist': 'Pharmacist',
  'newMessage.role.patient': 'Patient',
  'newMessage.presence.online': 'Online',
  'newMessage.presence.away': 'Away',
  'newMessage.presence.offline': 'Offline',
  'newMessage.empty.patients': 'No patients to message',
  'newMessage.empty.patientsHint': 'Patients appear here once they have portal messaging.',
  'newMessage.empty.colleagues': 'No colleagues to message',
  'newMessage.empty.colleaguesHint': 'Colleagues appear here once they are in your contacts.',
  'newMessage.noResults.title': 'No matches',
  'newMessage.noResults.body': 'Nobody matches “{query}”.',
  'newMessage.noResults.clear': 'Clear search',
  'newMessage.error.listTitle': "Couldn't load your contacts",
  'newMessage.error.listBody': 'The list of people you can message did not load.',
  'newMessage.error.recipientTitle': "Couldn't load this recipient",
  'newMessage.error.notConnected': 'Messaging is not connected in this deployment.',
  'newMessage.error.notSent': 'The message was not sent. Try again.',
  'newMessage.unavailable.patient': "This patient can't be messaged",
  'newMessage.unavailable.colleague': "This colleague can't be messaged",
  'newMessage.unavailable.body': 'They are not in the list of people you can message.',
  'newMessage.unavailable.back': 'Choose someone else',
  'newMessage.compose.title': 'Write your message',
  'newMessage.compose.change': 'Change recipient',
  'newMessage.compose.label': 'Message',
  'newMessage.compose.required': 'Write a message before sending.',
  'newMessage.compose.send': 'Send message',
  /* ── Notifications (doctor inbox) ───────── */
  'notifications.tabsLabel': 'Notifications and messages',
  'notifications.viewsLabel': 'Notification views',
  'notifications.loading': 'Loading notifications',
  'notifications.error.load': "Couldn't load notifications",
  'notifications.search.label': 'Search notifications',
  'notifications.search.placeholder': 'Search title, message, sender…',
  'notifications.filter.category': 'Filter by category',
  'notifications.sort.label': 'Sort notifications',
  'notifications.filters': 'Filters',
  'notifications.filtersCount': 'Filters ({count})',
  'notifications.refresh': 'Refresh',
  'notifications.refreshLabel': 'Refresh notifications',
  'notifications.clearFilters': 'Clear filters',
  'notifications.clearRead': 'Clear read',
  'notifications.preferences': 'Preferences',
  'notifications.selectAll': 'Select all notifications on this page',
  'notifications.bulk.markRead': 'Mark read',
  'notifications.bulk.markUnread': 'Mark unread',
  'notifications.bulk.archive': 'Archive',
  'notifications.bulk.delete': 'Delete',
  'notifications.bulk.clearSelection': 'Clear selection',
  'notifications.range.one': '{first} of {total}',
  'notifications.range.many': '{first}–{last} of {total}',
  'notifications.empty.noMatch.title': 'No notifications match',
  'notifications.empty.noMatch.body':
    'Nothing in this view matches the current search and filters.',
  'notifications.empty.none.title': 'No notifications yet',
  'notifications.empty.none.body': 'New notifications appear here as clinical activity happens.',
  'notifications.empty.active.title': 'Your inbox is clear',
  'notifications.empty.active.body':
    'Nothing is waiting here. Archived notifications are under Archived.',
  'notifications.empty.unread.title': "You're all caught up",
  'notifications.empty.unread.body': 'Every notification has been read.',
  'notifications.empty.read.title': 'No read notifications',
  'notifications.empty.read.body': 'Notifications you have opened or marked as read appear here.',
  'notifications.empty.starred.title': 'No starred notifications',
  'notifications.empty.starred.body': 'Star a notification from its actions menu to keep it here.',
  'notifications.empty.archived.title': 'Nothing archived',
  'notifications.empty.archived.body': 'Archived notifications leave the inbox and are kept here.',
  'notifications.toast.updateFailed': {
    one: 'Could not update the notification',
    other: 'Could not update {count} notifications',
  },
  'notifications.toast.updateFailedOne': 'Nothing was changed.',
  'notifications.toast.updateFailedMany':
    'Some or all of them were not changed. The list shows what was saved.',
  'notifications.delete.title': {
    one: 'Delete {count} notification?',
    other: 'Delete {count} notifications?',
  },
  'notifications.delete.body': 'Deleted notifications cannot be recovered on this device.',
  'notifications.clearRead.title': 'Archive all read notifications?',
  'notifications.clearRead.body':
    'Read notifications move to the Archived view; nothing is deleted.',
  'notifications.clearRead.confirm': 'Archive read',
  'notifications.row.markRead': 'Mark as read',
  'notifications.row.markUnread': 'Mark as unread',
  'notifications.row.addFavorite': 'Add to favorites',
  'notifications.row.removeFavorite': 'Remove favorite',
  'notifications.row.pin': 'Pin to top',
  'notifications.row.unpin': 'Unpin',
  'notifications.row.moveToInbox': 'Move to inbox',
  'notifications.row.archive': 'Archive',
  'notifications.row.delete': 'Delete',
  'notifications.row.select': 'Select "{title}"',
  'notifications.row.actions': 'Actions for "{title}"',
  'notifications.row.unread': 'Unread.',
  'notifications.row.pinned': 'Pinned',
  'notifications.row.starred': 'Starred',
  'notifications.row.patient': 'Patient:',
  /* ── Reschedule requests (ADR-049) and patient account linking (ADR-048) ── */
  'nav.appointmentsRescheduleRequests': 'Reschedule Requests',
  'route.rescheduleRequests': 'Reschedule requests',
  'rescheduleRequests.caption':
    'Patients asking, from the app, to move an appointment to another time.',
  'rescheduleRequests.loading': 'Loading reschedule requests',
  'rescheduleRequests.error': "Couldn't load reschedule requests",
  'rescheduleRequests.empty': 'No pending reschedule requests',
  'rescheduleRequests.emptyHint':
    'When a patient asks to move an appointment from the app, the request appears here.',
  'rescheduleRequests.listLabel': 'Pending reschedule requests',
  'rescheduleRequests.unknownPatient': 'Appointment {reference}',
  'rescheduleRequests.unavailable': 'Not available',
  'rescheduleRequests.zone.device':
    "Times are in this device's time zone — this request arrived without its hospital's.",
  'rescheduleRequests.field.current': 'Current time',
  'rescheduleRequests.field.requested': 'Requested time',
  'rescheduleRequests.field.received': 'Received',
  'rescheduleRequests.field.note': "Patient's note",
  'rescheduleRequests.requestedValue': '{time} · {minutes} min',
  'rescheduleRequests.status.pending': 'Pending',
  'rescheduleRequests.status.approved': 'Approved',
  'rescheduleRequests.status.rejected': 'Rejected',
  'rescheduleRequests.status.withdrawn': 'Withdrawn',
  'rescheduleRequests.status.superseded': 'Superseded',
  'rescheduleRequests.status.expired': 'Expired',
  'rescheduleRequests.forbidden.title': "You can't view reschedule requests here",
  'rescheduleRequests.forbidden.body':
    'Your account does not have access to this queue at this hospital. Retrying will not change that; ask an administrator if you need it.',
  'rescheduleRequests.forbidden.noHospital':
    'Your account is not assigned to a hospital desk, so there is no queue to show. Ask an administrator to link your account to a hospital.',
  'rescheduleRequests.approve': 'Approve',
  'rescheduleRequests.approveLabel': 'Approve the reschedule request for {patient}',
  'rescheduleRequests.reject': 'Reject',
  'rescheduleRequests.rejectLabel': 'Reject the reschedule request for {patient}',
  'rescheduleRequests.confirmApprove.title': 'Move this appointment?',
  'rescheduleRequests.confirmApprove.body':
    "{patient}'s appointment moves to {requested}. Its current time is freed.",
  'rescheduleRequests.confirmApprove.confirm': 'Approve and move',
  'rescheduleRequests.confirmApprove.keep': 'Not now',
  'rescheduleRequests.rejectDialog.title': 'Reject this reschedule request?',
  'rescheduleRequests.rejectDialog.body':
    'The appointment stays at its current time. Your reason is kept with the request.',
  'rescheduleRequests.rejectDialog.reasonLabel': 'Reason',
  'rescheduleRequests.rejectDialog.reasonHint': 'Between {min} and {max} characters.',
  'rescheduleRequests.rejectDialog.reasonTooShort': 'Enter at least {min} characters.',
  'rescheduleRequests.rejectDialog.confirm': 'Reject request',
  'rescheduleRequests.rejectDialog.cancel': 'Keep pending',
  'rescheduleRequests.slotTaken.title': 'The requested time is no longer free',
  'rescheduleRequests.slotTaken.body':
    'That slot was taken while the request waited, so the appointment was not moved. The request stays pending: reject it with a reason so the patient can choose another time.',
  'rescheduleRequests.toast.approved': 'Appointment moved',
  'rescheduleRequests.toast.rejected': 'Request rejected',
  'rescheduleRequests.toast.failed': 'The request was not decided',
  'rescheduleRequests.error.expired':
    'This request expired: a request can be decided only within 48 hours of being sent. Nothing was changed. The list has been refreshed.',
  'rescheduleRequests.error.notPending':
    'This request is no longer pending: the patient withdrew it, the appointment changed, or it was already decided. The list has been refreshed.',
  'rescheduleRequests.error.notFound':
    'This request is no longer in your book. The list has been refreshed.',
  'rescheduleRequests.error.notFoundDesk':
    'This request is no longer in this hospital’s queue. The list has been refreshed.',
  'rescheduleRequests.error.stale':
    'The appointment changed while you were deciding. The list has been refreshed; try again.',
  'rescheduleRequests.error.generic': 'Nothing was changed. Try again.',
  'accountLink.title': 'Patient app account',
  'accountLink.description':
    "Link this record to the patient's Medora app account, at the desk, with the code the app shows and an identity document checked in person.",
  'accountLink.stateUnknown':
    'This page cannot show whether an app account is already linked; the server answers that when you link or unlink.',
  'accountLink.link': 'Link app account',
  'accountLink.unlink': 'Unlink app account',
  'accountLink.linked.title': 'App account linked',
  'accountLink.linked.body': 'Linked {time}.',
  'accountLink.unlinked.title': 'App account unlinked',
  'accountLink.linkDialog.title': 'Link a patient app account',
  'accountLink.linkDialog.body':
    'Ask the patient to open the Medora app and show their linking code. Check an identity document in person before you link.',
  'accountLink.linkDialog.confirm': 'Link account',
  'accountLink.linkDialog.cancel': 'Cancel',
  'accountLink.linkDialog.failed': 'Nothing was linked',
  'accountLink.code.label': 'Linking code',
  'accountLink.code.placeholder': 'e.g. ABCD-EFGH',
  'accountLink.code.hint':
    "8 characters, as shown in the patient's app. A code lasts 15 minutes and works once.",
  'accountLink.code.invalid': 'Enter the 8-character code exactly as the app shows it.',
  'accountLink.document.label': 'Identity document checked',
  'accountLink.document.placeholder': 'Select the document…',
  'accountLink.document.nationalId': 'National ID card',
  'accountLink.document.passport': 'Passport',
  'accountLink.document.residencePermit': 'Residence permit',
  'accountLink.document.drivingLicence': 'Driving licence',
  'accountLink.attest.label':
    'I checked this document in person, and its holder is the patient on this record.',
  'accountLink.attest.description': 'Only the document type is recorded, never its number.',
  'accountLink.unlinkDialog.title': 'Unlink the patient app account?',
  'accountLink.unlinkDialog.body':
    'The app account loses this record and is signed out on every device at once. Its personal assistant conversations are deleted. The patient can link again at the desk with a new code.',
  'accountLink.unlinkDialog.confirm': 'Unlink and sign out',
  'accountLink.unlinkDialog.cancel': 'Keep linked',
  'accountLink.toast.linked': 'Account linked',
  'accountLink.toast.unlinked': 'Account unlinked',
  'accountLink.toast.unlinkFailed': 'Nothing was unlinked',
  'accountLink.error.codeInvalid':
    'This code cannot link this record: it is unknown, expired or already used, or the account cannot be linked here. Ask the patient to issue a new code in the app.',
  'accountLink.error.notFound':
    'Your hospital does not hold this patient record, has no clinical relationship with the patient yet, or the record no longer exists. A booking alone is not enough.',
  'accountLink.error.limiterUnavailable':
    'Account linking is briefly unavailable. Try again in a few seconds.',
  'accountLink.error.rateLimited': 'Too many attempts. Wait a moment, then try again.',
  'accountLink.error.forbidden': 'Your account is not allowed to manage patient accounts.',
  'accountLink.error.linkGeneric': 'The server did not link the account. Try again.',
  'accountLink.error.notLinked': 'This record is not linked to an app account.',
  'accountLink.error.unlinkGeneric': 'The server did not unlink the account. Try again.',
  'accountLink.unlinked.body': {
    one: 'Unlinked {time}. {count} session was signed out.',
    other: 'Unlinked {time}. {count} sessions were signed out.',
  },
  'admin.refusal.hospitalScopeRequired':
    'This is a hospital function. Your account is not scoped to a single hospital, so it cannot open it here — sign in with a hospital administrator account for that hospital.',
  'rescheduleRequests.openAppointment': 'Open appointment {reference}',
  /* ── Published slots (DR-10, OD-08) ── */
  'nav.appointmentsPublishedSlots': 'Published Slots',
  'route.publishedSlots': 'Published slots',
  'publishedSlots.caption':
    'The online times you offer patients at your hospital. Patients book them from the app.',
  'publishedSlots.zone.loading': 'Loading the clinic time zone',
  'publishedSlots.zone.error': "Couldn't load the clinic time zone",
  'publishedSlots.zone.clinic': "Times are in the clinic's time zone ({zone}).",
  'publishedSlots.zone.device':
    "Times are in this device's time zone — the server did not report the clinic's.",
  'publishedSlots.form.title': 'Publish slots',
  'publishedSlots.form.date': 'Date',
  'publishedSlots.form.firstStart': 'Start time',
  'publishedSlots.form.duration': 'Duration (minutes)',
  'publishedSlots.form.durationHint': 'Between {min} and {max} minutes.',
  'publishedSlots.form.mode': 'How many slots',
  'publishedSlots.form.mode.single': 'One slot',
  'publishedSlots.form.mode.until': 'A series until a last start time',
  'publishedSlots.form.mode.count': 'A series of a set number',
  'publishedSlots.form.lastStart': 'Last start time',
  'publishedSlots.form.count': 'Number of slots',
  'publishedSlots.form.countHint': 'At most {max} in one request.',
  'publishedSlots.form.seriesHint':
    'Slots follow one another back to back, with your {buffer}-minute buffer between them.',
  'publishedSlots.form.submit': 'Publish slot',
  'publishedSlots.form.submitMany': {
    one: 'Publish {count} slot',
    other: 'Publish {count} slots',
  },
  'publishedSlots.preview.label': 'Slots to publish',
  'publishedSlots.preview.count': {
    one: '{count} slot will be published:',
    other: '{count} slots will be published:',
  },
  'publishedSlots.preview.overCapTitle': 'Too many slots for one request',
  'publishedSlots.preview.overCap': {
    one: 'These settings describe {count} slot; one request publishes at most {max}. Choose a later start, an earlier last start or a smaller number.',
    other:
      'These settings describe {count} slots; one request publishes at most {max}. Choose a later start, an earlier last start or a smaller number.',
  },
  'publishedSlots.issue.date': 'Choose a date.',
  'publishedSlots.issue.time': 'Enter a time.',
  'publishedSlots.issue.duration': 'Enter a whole number of minutes between 5 and 480.',
  'publishedSlots.issue.count': 'Enter a whole number of at least 1.',
  'publishedSlots.issue.lastBeforeFirst': 'The last start time must not be before the first.',
  'publishedSlots.issue.pastMidnight': 'A slot cannot run past midnight in the clinic time zone.',
  'publishedSlots.issue.skippedTime':
    'That time does not exist on this date in the clinic time zone (a clock change skips it).',
  'publishedSlots.issue.past': 'A slot must start in the future.',
  'publishedSlots.error.publishTitle': 'Nothing was published',
  'publishedSlots.conflict.pastMidnight':
    'A slot cannot run past midnight in the clinic time zone.',
  'publishedSlots.conflict.timeOff': 'It falls in your time off.',
  'publishedSlots.conflict.outsideHours':
    'It is outside your working hours for that day, or overlaps a break.',
  'publishedSlots.conflict.outsideHoursHint':
    'If your working hours already cover this time, open your working hours and save them again, then try once more.',
  'publishedSlots.error.reload': 'Reload',
  'publishedSlots.conflict.appointment':
    'It overlaps appointment {reference}, including your buffer time.',
  'publishedSlots.conflict.ownSlot': 'It overlaps one of your published slots.',
  'publishedSlots.conflict.withinRequest':
    'Two slots in this request overlap each other, including your buffer time.',
  'publishedSlots.conflict.generic':
    'It conflicts with your schedule. Check your time off and appointments, then try again.',
  'publishedSlots.conflict.inSlot': 'Slot {number}: {reason}',
  'publishedSlots.conflict.atTime': 'The slot at {time}: {reason}',
  'publishedSlots.error.fields': 'Some details were refused. They are marked above.',
  'publishedSlots.error.validation':
    'The server could not accept these slots. Check them and try again.',
  'publishedSlots.error.inProgress':
    'These slots are still being published. Wait a moment, then check the list before trying again.',
  'publishedSlots.error.employmentEnded':
    'You have no active employment at this hospital, so no slot can be published.',
  'publishedSlots.error.noEmployment':
    'Your account has no active clinical employment, so slots cannot be published or withdrawn.',
  'publishedSlots.error.forbidden': 'Your account does not have permission to manage your slots.',
  'publishedSlots.error.network':
    'The connection was lost. Check the list before trying again; a repeat of the same slots is not published twice.',
  'publishedSlots.error.publishGeneric': 'The server could not publish the slots. Try again.',
  'publishedSlots.error.booked':
    'A patient has booked this slot. Cancel or reschedule the appointment instead. The list has been refreshed.',
  'publishedSlots.error.withdrawNotFound':
    'This slot is no longer in your list. The list has been refreshed.',
  'publishedSlots.error.withdrawGeneric': 'The slot was not withdrawn. Try again.',
  'publishedSlots.list.title': 'Your slots',
  'publishedSlots.list.from': 'From',
  'publishedSlots.list.to': 'To',
  'publishedSlots.list.windowInvalid': 'Choose an end date on or after the start date.',
  'publishedSlots.list.loading': 'Loading your slots',
  'publishedSlots.list.error': "Couldn't load your slots",
  'publishedSlots.list.empty': 'No slots in these dates',
  'publishedSlots.list.emptyHint': 'Publish a slot above, or choose other dates.',
  'publishedSlots.list.label': 'Your published slots',
  'publishedSlots.list.when': '{date} · {time}',
  'publishedSlots.list.duration': '{minutes} min',
  'publishedSlots.list.durationBooked': '{minutes} min · appointment {reference}',
  'publishedSlots.status.published': 'Open',
  'publishedSlots.status.booked': 'Booked',
  'publishedSlots.status.withdrawn': 'Withdrawn',
  'publishedSlots.status.past': 'Past',
  'publishedSlots.withdraw': 'Withdraw',
  'publishedSlots.withdrawLabel': 'Withdraw the slot on {date} at {time}',
  'publishedSlots.confirmWithdraw.title': 'Withdraw this slot?',
  'publishedSlots.confirmWithdraw.body':
    'Patients can no longer book {date} at {time}. Nothing else changes.',
  'publishedSlots.confirmWithdraw.confirm': 'Withdraw slot',
  'publishedSlots.confirmWithdraw.keep': 'Keep it open',
  'publishedSlots.toast.published': {
    one: '{count} slot published',
    other: '{count} slots published',
  },
  'publishedSlots.toast.withdrawn': 'Slot withdrawn',
  'publishedSlots.toast.withdrawFailed': 'The slot was not withdrawn',
  /* ── Appointment book: reschedule, propose, refusals ── */
  'appointments.dialog.cancel': 'Cancel',
  'appointments.reschedule.title': 'Reschedule {reference}',
  'appointments.reschedule.current': 'Currently {date} at {time} with {patient}.',
  'appointments.reschedule.review': 'Review new time',
  'appointments.reschedule.newDate': 'New date',
  'appointments.reschedule.newTime': 'New time: {date} at {time}',
  'appointments.reschedule.reason': 'Reason',
  'appointments.reschedule.reasonPlaceholder': 'Sent to the patient with the new time.',
  'appointments.reschedule.confirmTitle': 'Confirm reschedule',
  'appointments.reschedule.confirmBody':
    "Move {patient}'s appointment to {date} at {time}? The patient will be asked to re-confirm.",
  'appointments.reschedule.confirm': 'Reschedule appointment',
  'appointments.propose.title': 'Propose other times for {reference}',
  'appointments.propose.description':
    '{patient} asked for {date} at {time}. Offer up to {max} alternatives; the patient picks one.',
  'appointments.propose.review': 'Review proposal',
  'appointments.propose.date': 'Date',
  'appointments.propose.heading': 'Proposed times ({chosen} of {max})',
  'appointments.propose.empty': 'Pick a slot above. You can choose times on different days.',
  'appointments.propose.slotLabel': '{date} at {time}',
  'appointments.propose.remove': 'Remove {slot}',
  'appointments.propose.note': 'Note to the patient (optional)',
  'appointments.propose.notePlaceholder': 'Sent to the patient with the proposed times.',
  'appointments.propose.send': 'Send proposal',
  'appointments.propose.confirmBody': {
    one: 'Offer {patient} this time instead of the requested one: {times}? The request waits for the patient to choose.',
    other:
      'Offer {patient} these {count} times instead of the requested one: {times}? The request waits for the patient to choose.',
  },
  'appointments.toast.updateFailed': "Couldn't update the appointment",
  'appointments.toast.rescheduled': '{reference} rescheduled',
  'appointments.toast.proposed': {
    one: 'Proposed {count} time to {patient}',
    other: 'Proposed {count} times to {patient}',
  },
  'appointments.toast.confirmed': '{reference} confirmed',
  'appointments.toast.declined': '{reference} declined',
  'appointments.toast.cancelled': '{reference} cancelled',
  'appointments.toast.completed': '{reference} marked completed',
  'appointments.toast.noShow': '{reference} marked as no-show',
  'appointments.toast.exported': 'Appointments exported ({format})',
  'appointments.toast.exportedSelected': {
    one: 'Exported {count} appointment',
    other: 'Exported {count} appointments',
  },
  'appointments.toast.booked': 'Appointment booked',
  'appointments.slots.blocked': {
    one: '{count} slot is blocked by existing appointments on this day',
    other: '{count} slots are blocked by existing appointments on this day',
  },
  'appointments.slots.legend': 'Available slots',
  'appointments.slots.hintMock':
    'Mock availability — unavailable slots are booked or outside working preferences.',
  'appointments.slots.hint':
    'Slots holding one of your appointments are unavailable. Your working hours are checked when you confirm.',
  'adminDoctors.invite.title': 'Invite a doctor',
  'adminDoctors.invite.description':
    'They receive an onboarding link and upload their credentials before they can see a patient.',
  'adminDoctors.invite.send': 'Send invitation',
  'adminDoctors.invite.nothingSent': 'Nothing was sent',
  'adminDoctors.invite.email': 'Work email',
  'adminDoctors.invite.emailRequired': 'An email address is required.',
  'adminDoctors.invite.specialty': 'Specialty',
  'adminDoctors.invite.roleTemplate': 'Role template',
  'adminDoctors.invite.roleTemplateHint':
    'Sets the capabilities their account starts with; changeable later.',
  'adminDoctors.invite.note':
    'They join as {status} and appear in the queue once their documents arrive. Their clinic assignment can be set on their profile.',
  'adminDoctors.invite.pendingStatus': 'Pending verification',
  'appointments.refusal.slotConflict':
    'That time is not free: it is outside your working hours, in your time off, or overlaps another appointment. Nothing was changed.',
  'appointments.calendar.otherZone': '{zone} time',
  'appointments.calendar.labelSeparator': ', ',
  'appointments.booking.notBooked': 'The appointment was not booked',
  'appointments.booking.limitReached':
    'This patient already has the maximum number of upcoming appointments allowed. Nothing was booked.',
  'appointments.refusal.limitReached':
    'This patient already has the maximum number of upcoming appointments allowed. Nothing was changed.',
  'appointments.refusal.stale':
    'This appointment was changed in another session. Refresh to see it, then try again.',
  'appointments.refusal.conflict':
    'This appointment can no longer be changed that way. Refresh to see where it stands.',
  'appointments.refusal.validation': 'Some details were refused. Check them and try again.',
  'appointments.refusal.generic': 'Nothing was changed — try again.',
  'appointments.error.scheduleBusy':
    'Your schedule is being changed right now. Try again in a moment.',
  'publishedSlots.conflict.otherAppointment':
    'It overlaps another of your appointments, including your buffer time.',
  'rescheduleRequests.bookError.title': "Couldn't load your appointment book",
  'rescheduleRequests.bookError.body':
    'Patient names and current times are shown once it loads. You can still decide each request.',
  'rescheduleRequests.bookError.retry': 'Try again',
  'accountLink.error.rateLimitedFor': 'Too many attempts. Try again in {seconds} seconds.',
  'accountLink.error.limiterUnavailableFor':
    'Account linking is briefly unavailable. Try again in {seconds} seconds.',
  'admin.refusal.notAccepted': 'The platform did not accept that change. Nothing was altered.',
  'admin.refusal.validation': 'The server did not accept those details. Check them and try again.',
  'admin.refusal.forbidden':
    'Your account does not hold the permission this needs. Nothing was changed.',
  'admin.refusal.notFound': 'That record is no longer on the platform. Refresh and try again.',
  'admin.refusal.sessionEnded': 'Your session has ended. Sign in again to continue.',
  'admin.refusal.rateLimited': 'Too many attempts. Try again in {seconds} seconds.',
  'admin.refusal.notConnected': 'This is not connected to the Medora server yet.',
  'admin.refusal.server': 'The server could not complete this ({ref}). Nothing was changed.',
  'admin.refusal.loadForbidden': 'Your account does not hold the permission this section needs.',
  'admin.refusal.refused': 'The platform refused that change. Nothing was altered.',
  'errorPage.forbidden.title': "You don't have access to this page",
  'errorPage.forbidden.description':
    "Your account doesn't include permission to view this area. If you believe this is a mistake, contact your administrator.",
  'errorPage.notFound.title': 'Page not found',
  'errorPage.notFound.description':
    "The page you're looking for doesn't exist or may have been moved.",
  'errorPage.routeError.code': 'Error',
  'errorPage.routeError.title': "This page couldn't be loaded",
  'errorPage.routeError.description':
    'Something went wrong while loading this page. Going back to the dashboard usually resolves it.',
  'errorPage.goToDashboard': 'Go to dashboard',
  'appointmentStatus.scheduled': 'Scheduled',
  'appointmentStatus.confirmed': 'Confirmed',
  'appointmentStatus.pending': 'Pending',
  'appointmentStatus.completed': 'Completed',
  'appointmentStatus.cancelled': 'Cancelled',
  'appointmentStatus.rescheduled': 'Rescheduled',
  'appointmentStatus.noShow': 'No-show',
  'appointmentStatus.awaitingPatient': 'Awaiting patient',
  'oversight.status.all': 'All statuses',
  // Appointment detail drawer — hospital, zone provenance, reschedule request (#94, #101)
  'appointmentDetail.title': 'Appointment {reference}',
  'appointmentDetail.viewPatient': 'View patient',
  'appointmentDetail.newPatient': 'New patient',
  'appointmentDetail.followUp': 'Follow-up',
  'appointmentDetail.date': 'Date',
  'appointmentDetail.time': 'Time',
  'appointmentDetail.visitType': 'Visit type',
  'appointmentDetail.department': 'Department',
  'appointmentDetail.doctor': 'Doctor',
  'appointmentDetail.reference': 'Appointment ID',
  'appointmentDetail.visitReason': 'Visit reason',
  'appointmentDetail.notes': 'Notes',
  'appointmentDetail.noNotes': 'No notes for this appointment.',
  'appointmentDetail.attachments': 'Attachments',
  'appointmentDetail.noAttachments':
    'No attachments — file uploads arrive with the backend files service.',
  'appointmentDetail.sendMessage': 'Send message',
  'appointmentDetail.hospital': 'Hospital',
  'appointmentDetail.hospitalNone': 'No hospital recorded',
  'appointmentDetail.zone.fallback':
    "Times are shown in the platform's default time zone ({zone}) because this appointment's hospital time zone is not available.",
  'appointmentDetail.zone.fallbackUnknown':
    "This appointment's hospital time zone is not available, so its times may not match the hospital's clock.",
  'appointmentDetail.reschedule.title': 'Reschedule request',
  'appointmentDetail.reschedule.loading': 'Loading the reschedule request',
  'appointmentDetail.reschedule.none': 'The patient has not asked to move this appointment.',
  'appointmentDetail.reschedule.error': "Couldn't check for a reschedule request",
  'appointmentDetail.reschedule.retry': 'Try again',
  'appointmentDetail.reschedule.unavailable': 'Reschedule request not available',
  'appointmentDetail.reschedule.forbidden':
    "Your account can't view this appointment's reschedule requests.",
  'appointmentDetail.reschedule.notFound': 'This appointment is no longer in your book.',
  'appointmentDetail.reschedule.stale':
    'This may be out of date: the latest check did not complete.',
  'appointmentDetail.reschedule.review': 'Review in reschedule requests',
  // Calendar date navigator (#49, #101)
  'appointments.calendar.today': 'Today',
  'appointments.calendar.previous': 'Previous period',
  'appointments.calendar.next': 'Next period',
  'appointments.calendar.jumpTo': 'Jump to date',
} as const;

/**
 * A CLDR plural category, as `Intl.PluralRules#select` returns it.
 *
 * English uses two (`one`, `other`); Arabic uses all six — zero, one, two,
 * few (3–10), many (11–99) and other (100, 101, …).
 */
export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

/**
 * A message that varies with `{count}`: one form per plural category the
 * language uses. `other` is the one every language has and the form chosen
 * when a category is missing.
 */
export type PluralForms = { readonly other: string } & {
  readonly [Category in Exclude<PluralCategory, 'other'>]?: string;
};

type Source = typeof en;

/** Every key the app can translate. */
export type MessageKey = keyof Source;

/** The keys whose English value is a plural object rather than a string. */
export type PluralMessageKey = {
  [Key in MessageKey]: Source[Key] extends string ? never : Key;
}[MessageKey];

/**
 * A complete catalogue: every key, a string where English has a string and a
 * plural object where English has one. Arabic is typed this way, so a key
 * added to `en` without its Arabic is a compile error.
 */
export type Messages = {
  readonly [Key in MessageKey]: Source[Key] extends string ? string : PluralForms;
};

/**
 * A partial catalogue — what French, Persian and Turkish are typed as (owner
 * decision, 2026-11-23). A key they lack renders in English, which is what
 * those users already saw for every untranslated feature interior, rather
 * than blocking a string from shipping in Arabic until three more languages
 * have it. See `src/i18n/README.md`.
 */
export type PartialMessages = Partial<Messages>;
