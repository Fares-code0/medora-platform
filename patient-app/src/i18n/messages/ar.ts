import type { Messages } from './index';

/**
 * Arabic (C-09).
 *
 * Typed as `Messages`, which is `Record<MessageKey, string>` derived from
 * the English catalogue — so a key added to English and forgotten here is
 * a **compile error**, and a key misspelled here is one too. There is no
 * runtime "untranslated" state to discover on a device.
 *
 * ⚠ **These translations have not been reviewed by a native speaker.**
 * They are plain, non-clinical interface strings — "Try again", "You are
 * offline" — chosen for exactly that reason, and they are honest to the
 * English rather than idiomatic. The row that ships Arabic to patients
 * (S-08, RTL verified) should have them read by someone who speaks it
 * before that happens. Recording the caveat here rather than in a commit
 * message is deliberate: this file is where the next person looks.
 *
 * Emergency and clinical copy IS translated here since the W-10 owner
 * approved localizing all application-controlled copy on 2026-11-23
 * (`emergency.*`, `crash.*`, `support.urgent.*`, `upgrade.emergency`,
 * `messages.urgencyNotice`, and the clinical vocabulary under
 * `health.allergy.severity.*`, `health.medication.status.*`,
 * `health.history.kind.*`, `health.labs.flag.*`,
 * `health.prescriptions.status.*`). ⚠ That approval covers translating
 * only: the W-10 clinical sign-off is NOT given, and this Arabic is an
 * ENGINEERING DRAFT awaiting the named clinical reviewer in
 * `docs/SIGNOFF.md`. It must preserve the English clinical meaning
 * exactly; a reviewer who finds it does not should change it here.
 *
 * Phone numbers inside Arabic sentences are wrapped in LRI…PDI
 * (⁦…⁩) and free-text labels (a contact's name, an operator
 * label) in FSI…PDI (⁨…⁩), so they keep their own direction.
 * Digits are Western (0-9) wherever a number is interpolated, matching
 * the dates `Intl` formats for `ar` in current CLDR; see
 * `docs/A11Y_AUDIT.md` §6.
 */

export const ar: Messages = {
  'state.empty.title': 'لا يوجد شيء هنا بعد',
  'state.empty.body': 'عندما يتوفر شيء لعرضه، سيظهر هنا.',
  'state.offline.banner':
    'أنت غير متصل بالإنترنت. يمكنك قراءة ما هو معروض، لكن التغييرات لن تُحفظ.',

  'state.error.title': 'حدث خطأ ما',
  'state.error.body': 'حالت مشكلة غير متوقعة دون تحميل هذا المحتوى.',
  'state.error.network.title': 'أنت غير متصل بالإنترنت',
  'state.error.network.body': 'تعذّر على ميدورا الاتصال. تحقق من اتصالك وحاول مرة أخرى.',
  'state.error.timeout.title': 'استغرق ذلك وقتًا طويلًا',
  'state.error.timeout.body': 'لم يتلقَّ ميدورا ردًا في الوقت المحدد. حاول مرة أخرى بعد قليل.',
  'state.error.auth.title': 'يرجى تسجيل الدخول مرة أخرى',
  'state.error.auth.body': 'انتهت جلستك حفاظًا على أمانك.',
  'state.error.forbidden.title': 'غير متاح لك',
  'state.error.forbidden.body': 'هذه المعلومات ليست ضمن ما يمكنك الاطلاع عليه في ميدورا.',
  'state.error.notFound.title': 'غير موجود',
  'state.error.notFound.body': 'لم يعد هذا موجودًا. ربما تم تغييره أو حذفه.',
  'state.error.conflict.title': 'تغيّر هذا أثناء اطلاعك عليه',
  'state.error.conflict.body':
    'قام أحد العاملين في المستشفى بتحديثه. أعد التحميل لعرض النسخة الحالية.',
  'state.error.rateLimited.title': 'محاولات كثيرة جدًا',
  'state.error.rateLimited.body': 'يرجى الانتظار {seconds} ثانية قبل المحاولة مرة أخرى.',
  'state.error.validation.title': 'لم ينجح ذلك',
  'state.error.validation.body': 'لم يتم قبول بعض البيانات. راجع النموذج وحاول مرة أخرى.',
  'state.error.cancelled.title': 'أُلغي',
  'state.error.cancelled.body': 'تم إيقاف هذا الطلب.',
  'state.error.server.title': 'واجه ميدورا مشكلة',
  'state.error.server.body': 'حدث خطأ من جانبنا. الرقم المرجعي {ref}.',
  'state.error.contract.title': 'يبدو أن هناك خطأ ما',
  'state.error.contract.body':
    'تلقّى ميدورا استجابة غير متوقعة. حاول مرة أخرى، وتواصل مع مستشفاك إذا تكرر ذلك.',
  'state.error.unavailable.title': 'غير متاح بعد',
  // ── What an unbuilt endpoint was going to do (the seam) ───────────
  //
  // `EndpointNotImplementedError` carries one of these, and `ErrorState`
  // and `authErrorKey` interpolate it into a translated sentence. They
  // used to be plain English strings in the service layer, which made
  // every refusal half-translated: "Recent activity غير متاح بعد."
  'capability.profileEdit': 'تعديل بياناتك الشخصية',
  'capability.privacyRequests': 'عرض طلبات الخصوصية الخاصة بك',
  'capability.dataExport': 'طلب بياناتك',
  'capability.accountClosure': 'طلب إغلاق حسابك',
  'capability.clinic': 'معلومات المستشفى',
  'capability.recentActivity': 'النشاط الأخير',
  'capability.healthRecords': 'سجلّك الصحي',
  'capability.messages': 'الرسائل',

  'state.error.unavailable.body':
    'ما زال {capability} قيد الإنشاء. سيظهر هنا بمجرد أن يصبح جاهزًا.',

  'auth.error.unknown': 'حدث خطأ ما. يرجى المحاولة مرة أخرى.',
  'auth.error.unavailable': '{capability} غير متاح بعد. هذا الجزء من ميدورا ما زال قيد الإنشاء.',
  'auth.error.invalidCredentials':
    'البريد الإلكتروني وكلمة المرور غير متطابقين. تحقق منهما وحاول مرة أخرى.',
  'auth.error.emailUnverified':
    'أكّد بريدك الإلكتروني قبل تسجيل الدخول. تحقق من بريدك بحثًا عن الرابط.',
  'auth.error.accountInactive':
    'هذا الحساب غير مفعّل، لذا لا يمكنه تسجيل الدخول الآن. تواصل مع الدعم للمساعدة.',
  'auth.error.otpInvalid':
    'هذا الرمز غير صحيح أو سبق استخدامه. انتظر الرمز التالي في تطبيق المصادقة، ثم حاول مرة أخرى.',
  'auth.error.tokenInvalid': 'لم يعد هذا الرابط صالحًا. اطلب رابطًا جديدًا.',
  'auth.error.emailTaken': 'يوجد حساب بالفعل بهذا البريد الإلكتروني.',
  'auth.error.weakPassword': 'اختر كلمة مرور أقوى.',
  'auth.error.rateLimited': 'محاولات كثيرة جدًا. انتظر {seconds} ثانية وحاول مرة أخرى.',
  'auth.error.validation': 'لم يتم قبول بعض البيانات. راجع النموذج وحاول مرة أخرى.',
  'auth.error.network': 'تعذّر على ميدورا الاتصال. تحقق من اتصالك.',
  'auth.error.timeout': 'استغرق ذلك وقتًا طويلًا. حاول مرة أخرى بعد قليل.',
  'auth.error.forbidden': 'لا يمكن لهذا الحساب تسجيل الدخول إلى تطبيق ميدورا للمرضى.',
  'auth.error.conflict': 'يوجد حساب بالفعل بهذه البيانات.',
  'auth.error.server': 'واجه ميدورا مشكلة. الرقم المرجعي {ref}.',
  'auth.error.currentPasswordWrong': 'هذه ليست كلمة المرور الحالية.',

  'action.retry': 'حاول مرة أخرى',
  'action.cancel': 'إلغاء',
  'action.close': 'إغلاق',
  'action.back': 'رجوع',

  'a11y.readOnly': '{value}، للقراءة فقط',
  'a11y.listSeparator': '{title}، {value}',
  'a11y.loading': 'جارٍ التحميل، يرجى الانتظار',
  'a11y.field.required': '{label}، حقل مطلوب',
  'a11y.password.show': 'إظهار كلمة المرور',
  'a11y.password.hide': 'إخفاء كلمة المرور',
  'a11y.pageLoaded': 'تم التحميل. يتم عرض {shown} من {total}.',

  'language.title': 'اللغة',
  'language.restartRequired':
    'تعرض اللغة العربية الشاشة من اليمين إلى اليسار. أغلق ميدورا وأعد فتحه لتطبيق ذلك.',

  'language.reviewPending': 'لم تراجَع الترجمة العربية بعد من متحدث أصلي باللغة.',

  // Preferences — the first screen migrated onto the catalogue.
  'preferences.appearance.title': 'المظهر',
  'preferences.theme.title': 'السمة',
  'preferences.theme.system': 'اتّبع إعدادات هاتفي',
  'preferences.theme.light': 'فاتح',
  'preferences.theme.dark': 'داكن',
  'preferences.textSize.title': 'حجم النص',
  'preferences.textSize.body':
    'يتبع ميدورا حجم النص المضبوط على هاتفك. غيّره من إعدادات الوصول في هاتفك وسيطابقه ميدورا.',

  'auth.field.email': 'البريد الإلكتروني',
  'auth.field.password': 'كلمة المرور',
  'auth.field.firstName': 'الاسم الأول',
  'auth.field.lastName': 'اسم العائلة',
  'auth.field.phone': 'رقم الهاتف',
  'auth.field.confirmPassword': 'تأكيد كلمة المرور',
  'auth.action.signIn': 'تسجيل الدخول',
  'auth.action.createAccount': 'إنشاء حساب',
  'auth.action.backToSignIn': 'العودة إلى تسجيل الدخول',

  'auth.welcome.tagline': 'مواعيدك وسجلاتك ومستشفياتك في مكان واحد.',
  'auth.welcome.disclaimer':
    'ميدورا خدمة طبية. لا يقدّم استشارات طبية ولا تتم متابعته على مدار الساعة.',

  'auth.login.notice.sessionExpired': 'انتهت جلستك من أجل حماية حسابك. سجّل الدخول للمتابعة.',
  // `{duration}` is `formatMinutes`, not a bare number: "1 minutes" is
  // wrong in English and "5 دقيقة" is wrong in Arabic.
  'auth.login.notice.locked':
    'سجّل ميدورا خروجك بعد {duration} دون استخدام، من أجل حماية حسابك. سجّل الدخول للمتابعة.',
  'auth.login.forgotPassword': 'هل نسيت كلمة المرور؟',

  'auth.otp.title': 'التحقق بخطوتين',
  'auth.otp.body': 'أدخل الرمز المكوّن من ٦ أرقام من تطبيق المصادقة. يتغيّر الرمز كل ٣٠ ثانية.',
  'auth.otp.field': 'رمز التحقق',
  'auth.otp.submit': 'تحقّق',
  'auth.otp.resend': 'أحتاج إلى رمز أحدث',
  'auth.otp.resendCooldown': 'أحتاج إلى رمز أحدث ({seconds} ث)',
  'auth.otp.resent':
    'يعرض تطبيق المصادقة رمزًا جديدًا كل ٣٠ ثانية. تنتهي محاولة تسجيل الدخول هذه بعد ١٠ دقائق من بدايتها.',
  'auth.otp.expired': 'انتهت صلاحية تسجيل الدخول هذا. ارجع وسجّل الدخول مرة أخرى.',
  'auth.otp.useRecovery': 'استخدام رمز استرداد بدلًا من ذلك',
  'auth.otp.useAuthenticator': 'استخدام تطبيق المصادقة بدلًا من ذلك',
  'auth.otp.recoveryBody':
    'أدخل أحد رموز الاسترداد التي حفظتها عند تفعيل التحقق بخطوتين. يعمل كل رمز مرة واحدة فقط.',
  'auth.otp.recoveryField': 'رمز الاسترداد',
  'auth.otp.recoverySubmit': 'تحقّق من رمز الاسترداد',
  'auth.otp.recoveryRequired': 'أدخل رمز استرداد.',
  'auth.otp.recoveryInvalid': 'رمز الاسترداد غير صالح. تحقّق منه وحاول مرة أخرى.',

  'auth.register.title': 'أنشئ حسابك',
  'auth.register.passwordHint': 'ثمانية أحرف على الأقل، مع حرف كبير ورقم ورمز.',
  'auth.register.acceptTerms': 'أوافق على الشروط والأحكام',
  'auth.register.acceptPrivacy': 'أوافق على سياسة الخصوصية',

  // ── Consent (E-05) ────────────────────────────────────────────────
  'consent.title': 'الشروط والخصوصية',
  'consent.intro': 'ما توافق عليه عند استخدام ميدورا، وكيف تُستخدم معلوماتك.',
  'consent.terms.title': 'الشروط والأحكام',
  'consent.terms.body':
    'كيف يمكن استخدام ميدورا، وما ليس هو — فهو ليس خدمة طوارئ ولا يقدّم استشارات طبية.',
  'consent.privacy.title': 'سياسة الخصوصية',
  'consent.privacy.body': 'ما يُسجَّل عنك، ومن يمكنه الاطلاع عليه، ومدة الاحتفاظ به.',
  'consent.read': 'اقرأ الوثيقة',
  'consent.unpublished': 'لم تُنشر هذه الوثيقة في التطبيق بعد. اطلب نسخة من الاستقبال.',
  'consent.openFailed': 'تعذّر فتح الوثيقة. تحقق من اتصالك وحاول مرة أخرى.',
  'consent.version': 'الإصدار {version}',
  'consent.reviewLink': 'اقرأ الشروط وسياسة الخصوصية',
  'profile.consent': 'الشروط والخصوصية',
  'auth.register.submit': 'إنشاء الحساب',
  'auth.register.recordsNotice':
    'إنشاء حساب لا يمنح ميدورا الوصول إلى سجلات محفوظة في مكان آخر. يربط المستشفى الذي يحتفظ بسجلك الطبي حسابَك به بشكل منفصل.',
  'auth.register.haveAccount': 'لديّ حساب بالفعل',

  'auth.verify.title': 'أكّد بريدك الإلكتروني',
  'auth.verify.body': 'أرسلنا رابطًا إلى {email}. افتحه لإكمال إعداد حسابك.',
  'auth.verify.resend': 'إعادة إرسال الرابط',
  'auth.verify.resendCooldown': 'إعادة إرسال الرابط ({seconds} ث)',
  'auth.verify.resent': 'أعدنا إرسال الرابط.',

  'auth.forgot.title': 'إعادة تعيين كلمة المرور',
  'auth.forgot.body':
    'أدخل البريد الإلكتروني المسجّل في حسابك على ميدورا وسنرسل رابط إعادة التعيين.',
  // Worded "if there is an account" in every language. A confirmation
  // that only appears for real addresses is an enumeration oracle with a
  // friendly tone, and a translation that says "we have sent you an
  // email" would reintroduce it.
  'auth.forgot.sent':
    'إذا كان هناك حساب مسجّل بهذا العنوان، فإن رابط إعادة التعيين في طريقه إليه. تنتهي صلاحية الرابط بعد وقت قصير.',
  'auth.forgot.submit': 'إرسال رابط إعادة التعيين',
  'auth.forgot.haveCode': 'لديّ رمز إعادة تعيين',

  'auth.reset.title': 'اختر كلمة مرور جديدة',
  'auth.reset.tokenLabel': 'رمز إعادة التعيين',
  'auth.reset.tokenHint': 'من الرسالة التي أرسلناها إليك.',
  'auth.reset.newPassword': 'كلمة المرور الجديدة',
  'auth.reset.confirmNewPassword': 'تأكيد كلمة المرور الجديدة',
  'auth.reset.submit': 'حفظ كلمة المرور الجديدة',
  'auth.reset.done': 'تم تغيير كلمة المرور. سجّل الدخول بكلمة المرور الجديدة.',

  'auth.password.rule.length': '{count} أحرف على الأقل',
  'auth.password.rule.lower': 'حرف لاتيني صغير',
  'auth.password.rule.upper': 'حرف لاتيني كبير',
  'auth.password.rule.digit': 'رقم',
  'auth.password.rule.symbol': 'رمز',
  'auth.password.rules.a11y': 'متطلبات كلمة المرور. ما زال مطلوبًا: {missing}.',
  'auth.password.rules.a11yMet': 'متطلبات كلمة المرور. جميعها مستوفاة.',

  // ── Security: password change and 2FA (P-05, D-16) ────────────────
  'security.changePassword.success':
    'تم تغيير كلمة المرور. تم تسجيل الخروج من كل جهاز آخر مسجّل الدخول إلى ميدورا.',
  'security.changePassword.current': 'كلمة المرور الحالية',
  'security.changePassword.new': 'كلمة المرور الجديدة',
  'security.changePassword.confirm': 'تأكيد كلمة المرور الجديدة',
  'security.changePassword.notice':
    'يؤدي تغيير كلمة المرور إلى تسجيل خروجك من كل مكان آخر. ويبقى هذا الهاتف مسجَّل الدخول.',
  'security.changePassword.submit': 'تغيير كلمة المرور',

  'security.twoFactor.start': 'إعداد التحقق بخطوتين',
  'security.twoFactor.passwordIntro':
    'أكّد هويتك أولًا بإدخال كلمة المرور. لن يُعدّ أي شيء قبل التحقق منها.',
  'security.twoFactor.continue': 'متابعة',
  'security.twoFactor.cancel': 'إلغاء',
  'security.twoFactor.intro':
    'أضف ميدورا إلى تطبيق المصادقة لديك، ثم أدخل الرمز المكوّن من ٦ أرقام الذي يعرضه.',
  'security.twoFactor.openApp': 'فتح تطبيق المصادقة',
  'security.twoFactor.manualKey': 'أو أدخل هذا المفتاح يدويًا',
  'security.twoFactor.recoveryTitle': 'رموز الاسترداد',
  'security.twoFactor.recoveryBody':
    'دوّن هذه الرموز واحتفظ بها في مكان آمن. تُعرض مرة واحدة ولا يمكن عرضها مجددًا — وإذا فقدت هاتفك فهي وسيلتك للعودة.',
  'security.twoFactor.codeLabel': 'رمز من ٦ أرقام',
  'security.twoFactor.confirm': 'تفعيل التحقق بخطوتين',
  'security.twoFactor.enabled':
    'التحقق بخطوتين مفعّل. سيُطلب منك رمز جديد في المرة القادمة التي تسجّل فيها الدخول. يعمل كل رمز مرة واحدة فقط.',
  'security.twoFactor.disableIntro':
    'هل تستخدم التحقق بخطوتين بالفعل؟ أدخل كلمة المرور لإيقافه. سيتم تسجيل خروجك من كل الأجهزة، بما في ذلك هذا الهاتف، وعليك تسجيل الدخول مرة أخرى.',
  'security.twoFactor.disable': 'إيقاف التحقق بخطوتين',
  'security.twoFactor.disabled':
    'أدّى إيقاف التحقق بخطوتين إلى تسجيل خروجك من كل الأجهزة، بما في ذلك هذا الهاتف. سجّل الدخول مرة أخرى للمتابعة.',
  'security.twoFactor.statusOn': 'التحقق بخطوتين مُفعّل.',
  'security.twoFactor.statusOff': 'التحقق بخطوتين غير مُفعّل.',
  'security.twoFactor.codesLeftOne': 'تبقّى رمز استرداد واحد.',
  'security.twoFactor.codesLeftMany': 'تبقّى {count} من رموز الاسترداد.',
  'security.twoFactor.codesLow':
    'الرموز توشك على النفاد. استبدال تطبيق المصادقة يمنحك مجموعة جديدة.',
  'security.twoFactor.codesNone':
    'لم يتبقَّ أي رمز استرداد. إذا فقدت تطبيق المصادقة فلن تتمكن من تسجيل الدخول. استبدل التطبيق للحصول على مجموعة جديدة.',
  'security.twoFactor.replace': 'استبدال تطبيق المصادقة',
  'security.twoFactor.replaceIntro':
    'يبقى تطبيقك الحالي ورموز الاسترداد صالحة حتى تأكيد التطبيق الجديد.',
  'security.twoFactor.currentCodeLabel': 'رمز من تطبيقك الحالي',
  'security.twoFactor.newCodeLabel': 'رمز من التطبيق الجديد',
  'security.twoFactor.replaceConfirm': 'استبدال تطبيق المصادقة',
  'security.twoFactor.replaced':
    'أصبح تطبيق المصادقة الجديد قيد الاستخدام. لم يعد التطبيق القديم ولا رموز الاسترداد القديمة صالحة.',
  'security.twoFactor.newCodesTitle': 'رموز الاسترداد الجديدة',
  'security.twoFactor.replaceExpired': 'انتهت صلاحية هذا الاستبدال قبل تأكيده. ابدأ من جديد.',
  'security.twoFactor.currentCodeInvalid':
    'هذا الرمز لا يطابق تطبيق المصادقة الحالي أو سبق استخدامه. انتظر الرمز التالي، ثم حاول مرة أخرى.',
  'security.twoFactor.lockedOut':
    'محاولات فاشلة كثيرة. حفاظًا على أمانك، تم تسجيل الخروج من هذه الجلسة.',
  'security.twoFactor.signInAgain': 'تسجيل الدخول مرة أخرى',
  'security.twoFactor.done': 'تم',

  // ── Navigation (the shell) ────────────────────────────────────────
  //
  // "Medora" is not a key anywhere: it is a name, and a name does not
  // get translated.
  'nav.tab.home': 'الرئيسية',
  'nav.tab.discover': 'استكشاف',
  'nav.tab.appointments': 'المواعيد',
  'nav.tab.messages': 'الرسائل',
  'nav.tab.profile': 'حسابي',
  // `{count}` is a whole number of unread notifications; the two forms
  // are the reason this is two keys rather than one with a plural slot.
  'nav.tab.unreadOne': '{tab}، إشعار واحد غير مقروء',
  'nav.tab.unreadMany': '{tab}، {count} إشعارًا غير مقروء',
  'nav.title.discover': 'استكشاف',
  'nav.title.doctor': 'الطبيب',
  'nav.title.hospitals': 'المستشفيات',
  'nav.title.compareHospitals': 'مقارنة المستشفيات',
  'nav.title.hospital': 'المستشفى',
  'nav.title.rescheduleRequest': 'طلب تغيير الموعد',
  'nav.title.appointments': 'المواعيد',
  'nav.title.appointment': 'الموعد',
  'nav.title.messages': 'الرسائل',
  'nav.title.conversation': 'المحادثة',
  'nav.title.profile': 'حسابي',
  'nav.title.yourDetails': 'بياناتك',
  'nav.title.healthRecords': 'السجلات الصحية',
  'nav.title.tests': 'الفحوصات',
  'nav.title.insurance': 'التأمين',
  'nav.title.notifications': 'الإشعارات',
  'nav.title.notificationPrefs': 'إعدادات الإشعارات',
  'nav.title.privacy': 'بياناتك',
  'nav.title.consent': 'الشروط والخصوصية',
  'nav.title.appearance': 'المظهر',
  'nav.title.security': 'الأمان',
  'nav.title.help': 'المساعدة',

  // ── Home (F-01…F-04) ──────────────────────────────────────────────
  'home.greeting': 'مرحبًا، {name}',
  // Used when the session carries no display name. "there" is what the
  // English sentence needs; Arabic greets without one.
  'home.greetingAnonymous': 'مرحبًا بك',
  'home.subtitle': 'هذا ما هو قادم.',
  'home.nextAppointment': 'الموعد القادم',
  'home.seeAll': 'عرض الكل',
  'home.empty.title': 'لا توجد مواعيد محجوزة',
  'home.empty.body': 'عندما يكون لديك موعد سيظهر هنا.',
  'home.empty.action': 'حجز موعد',
  'home.nextAppointment.a11y': 'الموعد القادم، {when} مع {doctor}',
  'home.nextAppointment.a11yHospital': 'الموعد القادم، {when} مع {doctor}، في {hospital}',
  'home.nextAppointment.hint': 'يفتح الموعد',
  'home.quickActions': 'إجراءات سريعة',
  'home.action.book': 'حجز',
  'home.action.find': 'البحث عن طبيب',
  'home.action.messages': 'الرسائل',
  'home.action.records': 'السجلات',
  'home.disclaimer':
    'لا يقدّم ميدورا استشارات طبية. لأي أمر عاجل اتصل بعيادتك. وفي حالة الطوارئ استخدم «مساعدة طارئة».',
  'home.activity.title': 'النشاط الأخير',
  'home.announcements.title': 'الإعلانات',
  // The expanded Home header (2026-12-11 redesign). Notifications and
  // settings are reachable from the header as well as from Profile.
  'home.header.notifications': 'الإشعارات',
  'home.header.notifications.hint': 'يفتح إشعاراتك',
  'home.header.settings': 'الملف الشخصي والإعدادات',
  'home.header.settings.hint': 'يفتح ملفك الشخصي وإعداداتك',
  // The assistant banner — see en.ts for why these four topics.
  'home.assistant.tag': 'ذكاء اصطناعي',
  'home.assistant.cta': 'تحدّث مع مساعد ميدورا الذكي',
  'home.assistant.cta.unavailable': 'افتح مساعد ميدورا الذكي',
  'home.assistant.unavailable':
    'مساعد ميدورا الذكي غير متاح بعد، لذلك لا يستطيع الإجابة عن الأسئلة.',
  'home.assistant.a11y': '{title}، {body}',
  'home.assistant.topic.general': 'أسئلة صحية',
  'home.assistant.topic.appointments': 'المواعيد',
  'home.assistant.topic.tests': 'حالة الفحوصات',
  'home.assistant.topic.insurance': 'التأمين',
  // The floating assistant button on the main tabs.
  'ai.fab.hint': 'يفتح مساعد ميدورا الذكي',
  'ai.fab.hint.unavailable': 'يفتح مساعد ميدورا الذكي، وهو غير متاح بعد',
  'home.activity.empty.title': 'لم يحدث شيء بعد',
  'home.activity.empty.body': 'ستُدرج هنا المواعيد والنتائج والرسائل فور وصولها.',
  'home.activity.hint': 'يفتح الموعد',
  'home.activity.note':
    'التفاصيل تبقى داخل كل قسم، حتى تبقى هذه القائمة آمنة إن نظر إليها أحد بجانبك.',
  'home.activity.appointment-booked': 'قمت بحجز موعد',
  'home.activity.appointment-confirmed': 'تم تأكيد أحد المواعيد',
  'home.activity.appointment-cancelled': 'تم إلغاء أحد المواعيد',
  'home.activity.appointment-rescheduled': 'تم نقل أحد المواعيد',
  'home.activity.record-updated': 'تم تحديث سجلك الصحي',
  'home.activity.result-available': 'تتوفر نتيجة فحص جديدة',
  'home.activity.prescription-updated': 'تم تحديث إحدى الوصفات',
  'home.activity.message-received': 'وصلتك رسالة',

  // ── Onboarding (E-02) ─────────────────────────────────────────────
  'onboarding.slide.appointments.title': 'مواعيدك في مكان واحد',
  'onboarding.slide.appointments.body':
    'اطّلع على ما هو محجوز ومتى ومع مَن، دون الحاجة للاتصال بالمستشفى للسؤال.',
  'onboarding.slide.clinic.title': 'اعثر على الطبيب المناسب',
  'onboarding.slide.clinic.body': 'تصفّح أطباء كل مستشفى حسب التخصص، واقرأ عنهم قبل الحجز.',
  'onboarding.slide.emergency.title': '«مساعدة طارئة» متاحة دائمًا',
  'onboarding.slide.emergency.body':
    'تعمل دون تسجيل الدخول ودون اتصال بالإنترنت. وهي على الشاشة الأولى وداخل التطبيق وقتما تحتاجها.',
  'onboarding.skip': 'تخطٍّ',
  'onboarding.next': 'التالي',
  'onboarding.finish': 'ابدأ',
  'onboarding.progress': 'الشريحة {position} من {total}',

  // ── Notifications (O-01, O-02) ────────────────────────────────────
  'notifications.title': 'الإشعارات',
  'notifications.unreadBadge': '{count} جديد',
  'notifications.markAll': 'تعليم الكل كمقروء',
  'notifications.new': 'جديد',
  'notifications.loadMore': 'عرض إشعارات أقدم',
  'notifications.loadMore.hint': 'يُعرض {shown} من {total}. يحمّل الصفحة التالية.',
  'notifications.end': 'هذه جميع الـ {total}.',
  'notifications.empty.title': 'لا يوجد ما تطّلع عليه',
  'notifications.empty.body': 'ستظهر هنا التحديثات المتعلقة بمواعيدك ونتائجك.',
  'notifications.markRead.failed': 'تعذّر تعليم هذا الإشعار كمقروء.',
  'notifications.markAll.failed': 'تعذّر تعليم إشعاراتك كمقروءة.',
  'notifications.unread.a11y': 'غير مقروء. {title}. {body}',
  'notifications.open.hint': 'يفتح الموعد',
  'notifications.open.hint.unread': 'يضع علامة مقروء ويفتح الموعد',
  'notifications.markUnread': 'وضع علامة غير مقروء',
  'notifications.markUnread.hint': 'يعيده إلى عدد غير المقروءة',
  'notifications.markUnread.failed': 'تعذّر وضع علامة غير مقروء على هذا الإشعار.',
  'notifications.markRead.hint': 'يعلّمه كمقروء',
  'notifications.noPush': 'لا يرسل ميدورا إشعارات فورية بعد. تابع التحديثات من هنا.',

  // ── Notification preferences (O-06) ───────────────────────────────
  'notificationPrefs.title': 'إعدادات الإشعارات',
  'notificationPrefs.intro':
    'اختر كيف يصل إليك ميدورا وبماذا يخبرك. مستشفاك يسجّل كل شيء في الحالتين.',
  'notificationPrefs.saveFailed': 'تعذّر حفظ هذا الإعداد، وقد أُعيد كما كان.',
  'notificationPrefs.unconfirmed.toast': 'تعذّر التأكد من حفظ هذا التغيير.',
  'notificationPrefs.unconfirmed.body':
    'تعذّر التأكد من تغييرك الأخير، فقد يكون حُفظ أو لم يُحفظ. سيتحقق ميدورا مجددًا عند عودة الاتصال.',
  'notificationPrefs.unconfirmed.check': 'تحقّق مجددًا',
  'notificationPrefs.unconfirmed.setting': 'غير مؤكد. ربما تغيّر هذا الإعداد بالفعل.',

  'notificationPrefs.section.channels': 'كيف يصل إليك ميدورا',
  'notificationPrefs.channel.push': 'الإشعارات الفورية',
  'notificationPrefs.channel.push.body': 'تنبيهات على هذا الهاتف، حتى عندما يكون ميدورا مغلقًا.',
  'notificationPrefs.channel.inApp': 'داخل التطبيق',
  'notificationPrefs.channel.inApp.body': 'الجرس في صفحة حسابك، والشارة على شريط التبويبات.',
  'notificationPrefs.channel.email': 'البريد الإلكتروني',
  'notificationPrefs.channel.email.body': 'إلى العنوان المسجّل في حسابك.',
  'notificationPrefs.channel.sms': 'رسالة نصية',
  'notificationPrefs.channel.sms.body': 'التنبيهات العاجلة فقط، إلى رقمك المسجّل.',
  'notificationPrefs.channel.unavailable': 'غير متاح بعد',
  'notificationPrefs.channel.push.unavailable':
    'لا يرسل ميدورا إشعارات فورية بعد، فلا يوجد ما يمكن تفعيله.',

  'notificationPrefs.section.categories': 'بماذا تريد أن نخبرك',
  'notificationPrefs.category.appointments': 'المواعيد',
  'notificationPrefs.category.appointments.body': 'التأكيدات والتغييرات والتذكيرات.',
  'notificationPrefs.category.medical-records': 'سجلك الصحي',
  'notificationPrefs.category.medical-records.body': 'عندما يضيف مستشفاك شيئًا إليه.',
  'notificationPrefs.category.laboratory': 'نتائج الفحوصات',
  'notificationPrefs.category.laboratory.body': 'عندما تصبح نتيجة جاهزة للاطلاع.',
  'notificationPrefs.category.pharmacy': 'الوصفات',
  'notificationPrefs.category.pharmacy.body': 'إعادة الصرف والتغييرات التي يجريها مستشفاك.',
  'notificationPrefs.category.system': 'عن ميدورا',
  'notificationPrefs.category.system.body': 'الصيانة المجدولة وتحديثات التطبيق.',
  'notificationPrefs.category.security': 'تسجيل الدخول وأمان الحساب',
  'notificationPrefs.category.security.body':
    'مفعّلة دائمًا. إذا سجّل أحدهم الدخول باسمك، فهذه هي الرسالة التي تحتاجها أكثر من غيرها.',
  'notificationPrefs.category.alwaysOn': 'مفعّلة دائمًا',

  'notificationPrefs.section.quietHours': 'ساعات الهدوء',
  'notificationPrefs.quietHours.toggle': 'تأجيل رسائل البريد ليلًا',
  'notificationPrefs.quietHours.from': 'من',
  'notificationPrefs.quietHours.to': 'حتى',
  'notificationPrefs.quietHours.hint': 'بنظام 24 ساعة، مثل 22:00',
  'notificationPrefs.quietHours.invalid': 'أدخل وقتًا بنظام 24 ساعة، مثل 22:00.',
  'notificationPrefs.quietHours.identical': 'اختر وقتين مختلفين.',
  'notificationPrefs.quietHours.window': 'تُؤجَّل رسائل البريد بين {from} و{to}.',
  'notificationPrefs.quietHours.urgent':
    'تُؤجَّل رسائل البريد حتى تنتهي ساعات الهدوء، ويظهر الإشعار في التطبيق فورًا. الأوقات بتوقيت المستشفى.',

  'notificationPrefs.entry': 'إعدادات الإشعارات',
  'notificationPrefs.entry.subtitle': 'القنوات والفئات وساعات الهدوء',

  // ── Profile (P-01, P-08) ──────────────────────────────────────────
  'profile.linked': 'مرتبط بسجلك الطبي',
  'profile.notLinked': 'غير مرتبط بسجل طبي',
  'profile.unlinked.title': 'حسابك غير مرتبط بسجل طبي بعد',
  'profile.unlinked.body':
    'تظهر هنا المواعيد والسجلات من مستشفاك بعد ربط حسابك بسجلك. حتى ذلك الحين لا يوجد ما يُعرض، وهذا ليس خطأ.',
  'profile.section.health': 'صحتك',
  'profile.section.account': 'الحساب',
  'profile.healthRecords': 'المعلومات الصحية',
  'profile.healthRecords.subtitle': 'الفحوصات والتأمين والمواعيد',
  'profile.tests': 'الفحوصات',
  'profile.insurance': 'التأمين',
  'profile.personalDetails': 'البيانات الشخصية',
  'profile.notifications': 'الإشعارات',
  'profile.appearance': 'المظهر',
  'profile.security': 'الأمان',
  'profile.help': 'المساعدة والملاحظات',
  'profile.signOut': 'تسجيل الخروج',
  'profile.signOut.confirmTitle': 'تسجيل الخروج من ميدورا؟',
  'profile.signOut.confirmDetail':
    'ستحتاج إلى كلمة المرور لتسجيل الدخول مجددًا. وتبقى «مساعدة طارئة» متاحة أثناء تسجيل خروجك.',

  'eligibility.navTitle': 'للمرضى فقط',
  'eligibility.title': 'هذا التطبيق مخصّص للمرضى فقط',
  'eligibility.body':
    'سجّلت الدخول بحساب ميدورا ليس حساب مريض. لا يمكن استخدام تطبيق ميدورا للمرضى إلا بحساب مريض.',
  'eligibility.staffHint':
    'إذا كنت تعمل في مستشفى أو عيادة، فاستخدم تطبيق ميدورا على الويب الذي توفّره جهة عملك.',
  'eligibility.signedOut': 'حفاظًا على أمانك، سُجِّل خروج هذا الحساب على هذا الهاتف.',
  'eligibility.signOut': 'تسجيل الخروج',
  'eligibility.signOut.hint': 'يعيدك إلى شاشة تسجيل الدخول',

  'link.title': 'ربط سجلّك في المستشفى',
  'link.banner.title': 'اربط سجلّك في المستشفى',
  'link.banner.body':
    'لتظهر مواعيدك وسجلاتك من المستشفى، يجب أن يربط موظفو ذلك المستشفى حسابك بسجلّك. وحتى ذلك الحين يمكنك البحث عن الأطباء واستخدام «مساعدة طارئة».',
  'link.banner.body.assistant':
    'لتظهر مواعيدك وسجلاتك من المستشفى، يجب أن يربط موظفو ذلك المستشفى حسابك بسجلّك. وحتى ذلك الحين يمكنك البحث عن الأطباء واستخدام «مساعدة طارئة» ومساعد ميدورا الذكي.',
  'link.banner.action': 'طريقة الربط',
  'link.banner.hint': 'يعرض الخطوات ورمز الربط الخاص بك',
  'link.intro':
    'يتمّ الربط حضوريًا على يد موظفي المستشفى، حتى لا يتمكّن أحد غيرك من ربط حسابك بسجلّك الطبي.',
  'link.steps.heading': 'كيف يتمّ الربط',
  'link.step.1': 'توجّه إلى مكتب الاستقبال أو خدمات المرضى في المستشفى.',
  'link.step.2':
    'أحضر وثيقة لإثبات الهوية: الهوية الوطنية أو جواز السفر أو تصريح الإقامة أو رخصة القيادة.',
  'link.step.3': 'احصل على رمز ربط من الأسفل، واطلب من الموظف ربط حسابك باستخدامه.',
  'link.code.heading': 'رمز الربط الخاص بك',
  'link.code.generate': 'احصل على رمز ربط',
  'link.code.regenerate': 'احصل على رمز جديد',
  'link.code.regenerate.hint': 'سيتوقّف الرمز السابق عن العمل',
  'link.code.label': 'رمز الربط: {code}',
  'link.code.expiresIn': 'تنتهي صلاحيته خلال {time}',
  'link.code.expired': 'انتهت صلاحية هذا الرمز. احصل على رمز جديد عندما تكون عند المكتب.',
  'link.code.announce': 'رمز الربط جاهز: {code}. تنتهي صلاحيته خلال {duration}.',
  'link.code.showStaff':
    'اعرض هذا الرمز على موظفي المستشفى عند المكتب فقط، ولا ترسله إلى أي أحد عبر الهاتف أو الرسائل.',
  'link.code.error': 'تعذّر إصدار رمز. تحقّق من اتصالك ثم حاول مرة أخرى.',
  'link.code.rateLimited': 'طُلبت رموز كثيرة. انتظر بضع دقائق ثم حاول مرة أخرى.',
  'link.linked.title': 'حسابك مرتبط',
  'link.linked.body': 'حسابك مرتبط بسجلّ المستشفى الخاص بـ{name}.',
  'link.profile.linkedAs': 'سجلّ المستشفى: {name}',

  // ── Privacy requests (P-09, P-10) ─────────────────────────────────
  'privacy.title': 'بياناتك',
  'privacy.requestedOn': 'طُلب في {date}',
  'privacy.failed': 'تعذّر إرسال الطلب. حاول مرة أخرى بعد قليل.',
  'privacy.status.pending': 'قيد التنفيذ',
  'privacy.status.ready': 'جاهز',
  'privacy.status.refused': 'لم يُعتمد',

  'privacy.export.title': 'احصل على نسخة من بياناتك',
  'privacy.export.body':
    'يُجهَّز ملف يضم المعلومات التي يحتفظ بها ميدورا عنك. يستغرق ذلك بعض الوقت، وسيصلك إشعار عندما يصبح جاهزًا.',
  'privacy.export.cta': 'اطلب نسخة',
  'privacy.export.pendingCta': 'سبق أن طلبتها',
  'privacy.export.requested': 'وصل طلبك، وسنخبرك عندما يصبح الملف جاهزًا.',

  'privacy.close.title': 'إغلاق حسابك',
  'privacy.close.body':
    'يمكن إغلاق حسابك في ميدورا بناءً على طلبك. عندها لن تتمكن من تسجيل الدخول، وستتوقف الرسائل والتذكيرات هنا.',
  'privacy.close.retention':
    'لا يُحذف سجلك الطبي. المستشفى الذي يحتفظ به ملزم بالاحتفاظ به، وإغلاق هذا الحساب لا يغيّر ما فيه ولا من يمكنه الاطلاع عليه.',
  'privacy.close.cta': 'أطلب إغلاق حسابي',
  'privacy.close.pendingCta': 'سبق أن طلبت ذلك',
  'privacy.close.confirmTitle': 'هل تطلب إغلاق هذا الحساب؟',
  'privacy.close.confirmDetail':
    'يُراجَع الطلب وسيتواصل معك أحد بشأنه. إعادة فتح الحساب لاحقًا تتطلب طلبًا جديدًا.',
  'privacy.close.confirmCta': 'إرسال الطلب',
  'privacy.close.requested': 'وصل طلبك، وسيتواصل معك أحد بشأنه.',

  'profile.privacy': 'بياناتك',
  'profile.privacy.subtitle': 'احصل على نسخة، أو أغلق حسابك',

  // ── Security (P-05, P-06, D-16) ───────────────────────────────────
  'security.title': 'الأمان',
  'security.section.password': 'كلمة المرور',
  'security.password.notice':
    'لن يطلب منك ميدورا كلمة المرور عبر البريد الإلكتروني أو الرسائل أبدًا.',
  'security.section.twoFactor': 'التحقق بخطوتين',
  'security.twoFactor.blurb':
    'رمز من تطبيق مصادقة، إضافةً إلى كلمة المرور. هذا يعني أن مَن يعرف كلمة مرورك لا يستطيع مع ذلك الدخول باسمك.',
  'security.section.devices': 'الأجهزة المسجّل دخولك منها',
  'security.devices.empty': 'لا توجد أجهزة أخرى',
  'security.devices.lastUsed': 'آخر استخدام {when}',
  'security.devices.thisDevice': 'هذا الجهاز',
  'security.devices.unnamed': 'جهاز غير معروف',
  'security.devices.signOut': 'تسجيل خروج هذا الجهاز',
  'security.devices.hint': 'يسجّل خروج هذا الجهاز من ميدورا',
  'security.devices.confirmTitle': 'تسجيل خروج {device}؟',
  'security.devices.confirmDetail':
    'سيحتاج ذلك الجهاز إلى تسجيل الدخول من جديد. ويبقى هذا الهاتف مسجَّل الدخول.',
  'security.devices.signedOut': 'تم تسجيل خروج ذلك الجهاز.',
  'security.devices.failed': 'تعذّر تسجيل خروج ذلك الجهاز. حاول مرة أخرى.',
  'security.devices.signOutOthers': 'تسجيل خروج جميع الأجهزة الأخرى',
  'security.devices.signOutOthersHint': 'يسجّل خروج كل جهاز من ميدورا ما عدا هذا الهاتف',
  'security.devices.signOutOthersTitle': 'تسجيل خروج جميع الأجهزة الأخرى؟',
  'security.devices.confirmOthersDetail':
    'سيحتاج كل جهاز آخر إلى تسجيل الدخول من جديد. ويبقى هذا الهاتف مسجَّل الدخول.',
  'security.devices.othersSignedOut': 'تم تسجيل خروج جميع الأجهزة الأخرى.',
  'security.devices.othersFailed': 'تعذّر تسجيل خروج الأجهزة الأخرى. حاول مرة أخرى.',
  'security.devices.notice': 'إذا لم تتعرّف على جهاز هنا، فسجّل خروجه وغيّر كلمة المرور.',
  'security.section.protection': 'كيف يحمي ميدورا معلوماتك',
  'security.protection.body':
    'لا تُحفظ معلوماتك الطبية على هذا الهاتف إطلاقًا. تبقى في الذاكرة فقط أثناء استخدامك للتطبيق، وتُمحى عند تسجيل الخروج أو بعد تركك التطبيق مدة من الوقت. أما بيانات دخولك فتُحفظ في مخزن المفاتيح الآمن في هاتفك.',

  // ── Help and feedback (W-11) ──────────────────────────────────────
  'support.title': 'المساعدة والملاحظات',
  'support.care.title': 'أسئلة عن رعايتك',
  'support.care.body':
    'تواصل مع مستشفاك مباشرةً، هاتفيًا أو في الاستقبال. من «استكشاف» افتح «المستشفيات» واختر مستشفاك لترى رقم هاتفه إن كان مدرجًا. يرجى عدم وصف ما تشعر به أو مشاركة تفاصيل طبية أدناه — الدعم يخصّ التطبيق لا صحتك.',
  'support.app.title': 'مشكلات في التطبيق',
  'support.app.noAddress':
    'لم تُضبط بيانات التواصل مع دعم التطبيق في هذه النسخة بعد. اسأل في الاستقبال، أو استخدم رقم الهاتف المدوّن في خطاب موعدك.',
  'support.app.body':
    'راسلنا على {address}. ستُفتح رسالتك في تطبيق البريد لديك لترى بالضبط ما سيُرسل.',
  'support.app.contact': 'التواصل مع الدعم',
  'support.build.title': 'هذه النسخة',

  // ── Discover and doctor profiles (G-01…G-10) ──────────────────────
  'discover.title': 'ابحث عن طبيب',
  'discover.search.label': 'بحث',
  'discover.search.placeholder': 'الاسم أو التخصص',
  'discover.search.hint': 'يجري البحث عبر الإنترنت، لذا تبقى النتائج محدّثة.',
  'discover.specialty.all': 'الكل',
  'discover.specialty.label': 'التخصص',
  'discover.filters': 'التصفية',
  'discover.filters.active': 'التصفية ({count})',
  'discover.filters.hint': 'يُظهر أو يُخفي التصفية حسب القسم والمستشفى',
  'discover.department.label': 'القسم',
  'discover.department.all': 'كل الأقسام',
  'discover.department.error': 'تعذّر تحميل الأقسام.',
  'discover.department.empty': 'لا توجد أقسام للتصفية بها حتى الآن.',
  'discover.hospital.label': 'المستشفى',
  'discover.hospital.all': 'أي مستشفى',
  'discover.hospitalsCard.title': 'المستشفيات',
  'discover.hospitalsCard.hint': 'يفتح قائمة المستشفيات',
  'discover.compareCard.title': 'مقارنة المستشفيات',
  'discover.compareCard.hint': 'يفتح مقارنة المستشفيات',
  'discover.recent': 'اطّلعت عليهم مؤخرًا',
  'discover.doctors': 'الأطباء',
  'discover.doctors.count': '{count} متاح',
  'discover.empty.title': 'لا يوجد أطباء مطابقون',
  'discover.empty.body': 'جرّب اسمًا أو تخصصًا آخر، أو امسح عوامل التصفية.',
  'discover.loadMore': 'عرض المزيد من الأطباء',
  'discover.loadMore.hint': 'يُعرض {shown} من {total}. يحمّل النتائج التالية.',
  'discover.end': 'هؤلاء جميع الـ {total}.',
  // The rating is spoken as well as drawn: a star is not a number to a
  // screen reader and not a comparison to a colour-blind reader.
  'doctor.card.a11y': '{name}، {specialty}',
  'doctor.card.a11yRated': '{name}، {specialty}، بتقييم {rating} من ٥',
  'doctor.card.hint': 'يفتح ملف هذا الطبيب',
  'doctor.card.a11yHospital': '{summary}، في {hospital}',
  'doctor.card.years': '{count} سنة',
  'doctor.rating': '{rating} / ٥',
  'doctor.years': '{count} سنة',
  'doctor.book': 'حجز موعد',
  'doctor.availability.title': 'أقرب المواعيد المتاحة',
  // The separator differs on purpose: Arabic sets a list with «،»
  // (U+060C), not the middle dot. There are no words in this string,
  // and that is exactly why the punctuation has to be the right one.
  'doctor.availability.slot': '{date}، {time}',
  'doctor.availability.seeAll': 'عرض الأوقات المتاحة',
  'doctor.availability.empty':
    'لا توجد أوقات متاحة خلال الأسبوع القادم. يمكنك طلب موعد على أي حال، وسيقترح المستشفى وقتًا.',
  'doctor.about': 'نبذة',
  'doctor.languages': 'اللغات',
  'doctor.education': 'المؤهلات',
  'doctor.where': 'مكان الكشف',

  // ── Our clinic (H-01…H-04) ────────────────────────────────────────
  'clinic.call': 'اتصل بـ {phone}',
  'clinic.openMap': 'فتح في الخرائط',
  'clinic.openWebsite': 'زيارة الموقع الإلكتروني',
  'clinic.hours': 'ساعات العمل',
  'clinic.hours.empty.title': 'ساعات العمل غير منشورة',
  'clinic.hours.empty.body': 'اتصل بالمستشفى لمعرفة أوقات العمل.',
  'clinic.closed': 'مغلقة',
  'clinic.holidays': 'أيام الإغلاق',
  'clinic.holidays.subtitle': 'الأيام التي أعلن المستشفى إغلاقه فيها',
  'clinic.holidays.empty.title': 'لا توجد أيام إغلاق منشورة',
  'clinic.holidays.empty.body': 'هذا لا يعني عدم وجودها. اتصل بالمستشفى قبل التوجّه إلى موعدك.',
  'clinic.departments': 'الأقسام',
  'clinic.departments.empty': 'لا توجد أقسام مدرجة',
  'clinic.department.hint': 'يعرض أطباء هذا القسم',
  'department.doctors': 'أطباء هذا القسم',
  'department.empty.title': 'لا يوجد أطباء مدرجون هنا بعد',
  'department.empty.body': 'جرّب قسمًا آخر، أو ابحث بالاسم من صفحة البحث عن طبيب.',
  'clinic.distanceNote': 'عرض المسافة إلى المستشفى ليس جزءًا من هذه النسخة.',
  // The backend sends `Weekday` as a lowercase literal. An unrecognised
  // value falls back to the server's own string rather than to a guess.
  'weekday.sunday': 'الأحد',
  'weekday.monday': 'الاثنين',
  'weekday.tuesday': 'الثلاثاء',
  'weekday.wednesday': 'الأربعاء',
  'weekday.thursday': 'الخميس',
  'weekday.friday': 'الجمعة',
  'weekday.saturday': 'السبت',

  // ── Appointment status (C-08) ─────────────────────────────────────
  //
  // The server's kebab-case literal is never rendered — `awaiting-patient`
  // is a database value and "Needs your response" is what a patient
  // reads — but the literal is what the client sends and compares,
  // verbatim (A-07).
  'appointment.status.scheduled': 'مجدول',
  'appointment.status.confirmed': 'مؤكَّد',
  'appointment.status.pending': 'بانتظار المستشفى',
  'appointment.status.completed': 'مكتمل',
  'appointment.status.cancelled': 'ملغى',
  'appointment.status.rescheduled': 'أُعيد جدولته',
  'appointment.status.noShow': 'لم يُحضَر',
  'appointment.status.awaitingPatient': 'يحتاج ردّك',

  // ── Appointments (I-01…I-10) ──────────────────────────────────────
  'appointments.title': 'المواعيد',
  'appointments.scope.upcoming': 'القادمة',
  'appointments.scope.past': 'السابقة',
  'appointments.book': 'حجز موعد',
  'appointments.empty.upcoming.title': 'لا توجد مواعيد محجوزة',
  'appointments.empty.upcoming.body': 'عند حجزك موعدًا سيظهر هنا.',
  'appointments.empty.past.title': 'لا توجد مواعيد سابقة',
  'appointments.empty.past.body': 'ستُدرج هنا المواعيد التي حضرتها سابقًا والمواعيد الملغاة.',
  'appointments.loadMore': 'عرض مواعيد أسبق',
  'appointments.loadMore.upcoming': 'عرض مواعيد لاحقة',
  'appointments.loadMore.hint': 'يُعرض {shown} من {total}. يحمّل الصفحة التالية.',
  'appointment.clinicTime': 'معروض بتوقيت المستشفى.',
  'appointments.end': 'هذه جميع الـ {total}.',
  'appointments.card.a11y': '{when} مع {doctor}، {specialty}',
  'appointments.card.hint': 'يفتح الموعد',
  'appointments.card.a11yHospital': '{when} مع {doctor}، {specialty}، في {hospital}',
  'appointment.hospital.a11y': 'في {hospital}',
  'appointment.location.title': 'الموقع',
  'appointment.location.a11y': 'الموقع: {place}',
  'appointment.location.unavailable': 'غير متوفر',
  'appointment.location.unavailableA11y': 'الموقع غير متوفر',
  'appointment.duration': '{minutes} دقيقة',
  'appointment.details': 'التفاصيل',
  'appointment.visitType': 'نوع الزيارة',
  'appointment.reason': 'السبب',
  'appointment.notes': 'ملاحظات',
  'appointment.cancelledBecause': 'سبب الإلغاء',
  'appointment.history': 'السجل',
  'appointment.event.a11y': 'قام {actor} بتحديث هذا في {when}',
  'appointment.event.a11yStatus': 'غيّر {actor} الحالة إلى {status} في {when}',
  'appointment.event.actor.patient': 'أنت',
  'appointment.event.actor.clinic': 'المستشفى',
  'appointment.event.actor.system': 'ميدورا',

  'appointment.action.reschedule': 'طلب إعادة الجدولة',
  'appointment.action.cancel': 'إلغاء الموعد',
  'appointment.cancel.sheetTitle': 'إلغاء هذا الموعد؟',
  'appointment.cancel.body': 'اختر سببًا. يُفرَج عن الوقت فورًا ليتمكن مريض آخر من حجزه.',
  'appointment.cancel.keep': 'الإبقاء عليه',
  'appointment.cancel.done': 'أُلغي الموعد',
  'appointment.action.failed': 'لم يتم ذلك. حاول مرة أخرى.',
  'appointment.error.slotTaken': 'حجز شخص آخر هذا الوقت. ما أدخلته محفوظ — اختر وقتًا آخر.',
  'appointment.error.slotTakenUnsure':
    'لم يعد هذا الوقت متاحًا. ربما حجزه طلبك السابق: راجع مواعيدك قبل اختيار وقت آخر. ما أدخلته محفوظ.',
  'appointment.error.requestPending':
    'لديك طلب لتغيير الموعد بانتظار المستشفى. اسحبه أولًا قبل أن تطلب وقتًا مختلفًا.',
  'appointment.error.notFound': 'لم يعد هذا الموعد أو الطلب متاحًا. وتم تحديث الشاشة.',
  'appointment.error.conflict': 'تغيّر هذا الموعد أثناء عملك عليه. وتم تحديثه.',
  'appointment.error.insurance': 'التأمين المسجَّل لديك لا يغطي هذا الحجز في هذا المستشفى.',
  'appointment.error.visitType': 'اختر نوع الزيارة للمتابعة.',
  'appointment.error.notLinked':
    'حسابك غير مرتبط بسجل مريض بعد. يربطه مكتب المستشفى بعد التحقق من هويتك حضوريًا.',
  'appointment.error.offline':
    'تعذّر الوصول إلى ميدورا. لم يضع شيء — تحقق من اتصالك وحاول مرة أخرى.',
  'appointment.error.linkAction': 'ربط حسابك',
  'appointment.error.slotNotEligible':
    'يجب أن يكون الوقت الجديد مع الطبيب نفسه في المستشفى نفسه. اختر وقتًا آخر.',
  'appointment.error.busy': 'يجري تحديث جدول الطبيب. لم يتغيّر شيء — حاول مرة أخرى بعد قليل.',
  'appointment.error.rateLimited': 'طلبات كثيرة في وقت قصير. حاول مرة أخرى بعد {seconds} ثانية.',
  'appointment.error.rateLimitedNoWait': 'طلبات كثيرة في وقت قصير. حاول مرة أخرى بعد قليل.',
  'appointment.error.limitUnavailable':
    'تعذّر تنفيذ ذلك الآن. لم يتغيّر شيء — حاول مرة أخرى بعد {seconds} ثانية.',
  'appointment.error.limitUnavailableNoWait':
    'تعذّر تنفيذ ذلك الآن. لم يتغيّر شيء — حاول مرة أخرى بعد قليل.',
  'appointment.error.limitReached':
    'لقد بلغت الحد الأقصى للمواعيد القادمة. ألغِ موعدًا لم تعد بحاجة إليه قبل حجز موعد آخر.',
  'appointment.error.inProgress':
    'لا يزال طلبك قيد المعالجة. حاول مرة أخرى بعد قليل — لن يُرسل مرتين.',
  'appointment.error.alreadyApplied': 'تم تنفيذ طلبك بالفعل.',
  'appointment.error.requestExpired':
    'انتهت صلاحية هذا الطلب قبل أن يقرّر المستشفى، لذا لا يوجد ما يمكن سحبه. لم يتغيّر موعدك.',
  'appointment.cancel.reasonLabel': 'سبب الإلغاء',
  'appointment.cancel.noteLabel': 'أضف ملاحظة (اختياري)',
  'appointment.cancel.noteHint': '{used} من {max} حرفًا.',
  'appointment.cancel.reason.scheduleConflict': 'لديّ ارتباط آخر في ذلك الوقت',
  'appointment.cancel.reason.feelingBetter': 'أشعر بتحسّن',
  'appointment.cancel.reason.bookedElsewhere': 'حجزت في مكان آخر',
  'appointment.cancel.reason.transport': 'لا أستطيع الوصول',
  'appointment.cancel.reason.cost': 'التكلفة',
  'appointment.cancel.reason.other': 'سبب آخر',

  // ── Booking (I-03…I-05) ───────────────────────────────────────────
  'booking.step': 'الخطوة {position} من {total}',
  'booking.doctor.title': 'اختر طبيبًا',
  'booking.doctor.empty.title': 'لا يوجد أطباء متاحون',
  'booking.doctor.empty.body': 'حاول مرة أخرى بعد قليل.',
  'booking.date.title': 'اختر يومًا',
  'booking.date.next': 'اختر وقتًا',
  'booking.time.title': 'اختر وقتًا',
  'booking.time.note': 'يحدّد المستشفى الأوقات وتتغيّر مع حجز الآخرين.',
  'booking.time.empty.title': 'لا توجد أوقات في ذلك اليوم',
  'booking.time.empty.body': 'ارجع وجرّب يومًا آخر.',
  'booking.time.next': 'متابعة',
  'booking.reason.title': 'ما سبب زيارتك؟',
  'booking.reason.label': 'سبب الموعد',
  'booking.reason.hint': '{used} من {max} حرفًا. يقرأ المستشفى هذا قبل زيارتك.',
  'booking.reason.help': 'اختر الأقرب إلى سبب زيارتك. يقرأ المستشفى هذا قبل زيارتك.',
  'booking.reason.otherLabel': 'أخبر المستشفى بالمزيد (اختياري)',
  'booking.reason.option.fever': 'حمّى',
  'booking.reason.option.headache': 'صداع',
  'booking.reason.option.fatigue': 'تعب أو قلة نشاط',
  'booking.reason.option.cough': 'سعال',
  'booking.reason.option.checkUp': 'فحص عام',
  'booking.reason.option.chestDiscomfort': 'انزعاج في الصدر',
  'booking.reason.option.palpitations': 'تسارع ضربات القلب أو عدم انتظامها',
  'booking.reason.option.bloodPressure': 'متابعة ضغط الدم',
  'booking.reason.option.skinRash': 'طفح جلدي',
  'booking.reason.option.acne': 'حب الشباب',
  'booking.reason.option.itching': 'حكّة',
  'booking.reason.option.skinExam': 'فحص الجلد',
  'booking.reason.option.jointPain': 'ألم في المفاصل',
  'booking.reason.option.backPain': 'ألم في الظهر',
  'booking.reason.option.injury': 'إصابة',
  'booking.reason.option.mobility': 'صعوبة في الحركة',
  'booking.reason.option.childCheckUp': 'فحص دوري للطفل',
  'booking.reason.option.eyePain': 'ألم في العين',
  'booking.reason.option.blurredVision': 'عدم وضوح الرؤية',
  'booking.reason.option.eyeExam': 'فحص العين',
  'booking.reason.option.toothache': 'ألم في الأسنان',
  'booking.reason.option.dentalCleaning': 'تنظيف الأسنان',
  'booking.reason.option.gums': 'مشكلات في اللثة',
  'booking.reason.option.bloodSugar': 'متابعة سكر الدم',
  'booking.reason.option.thyroid': 'متابعة الغدة الدرقية',
  'booking.reason.option.weightChange': 'تغيّر في الوزن',
  'booking.reason.option.dizziness': 'دوخة',
  'booking.reason.option.numbness': 'تنميل أو وخز',
  'booking.reason.option.memory': 'مشكلات في الذاكرة',
  'booking.reason.option.treatmentFollowUp': 'متابعة العلاج',
  'booking.reason.option.imaging': 'تصوير بالأشعة',
  'booking.reason.option.newConcern': 'مشكلة صحية جديدة',
  'booking.reason.option.results': 'مناقشة نتائج الفحوصات',
  'booking.reason.option.followUp': 'زيارة متابعة',
  'booking.reason.option.other': 'سبب آخر',
  'booking.reason.next': 'مراجعة',
  'booking.confirm.title': 'راجِع وأرسل',
  'booking.confirm.doctor': 'الطبيب',
  'booking.confirm.doctorUnnamed': 'الطبيب الذي اخترته',
  'booking.confirm.when': 'الموعد',
  'booking.confirm.reason': 'السبب',
  'booking.notes.label': 'أي شيء آخر ينبغي أن يعرفه المستشفى (اختياري)',
  'booking.notes.hint': 'اترك هذا فارغاً إذا لم يكن هناك ما تضيفه. {used} من {max} حرفًا.',
  'booking.confirm.notes': 'ملاحظتك',
  'booking.confirm.note': 'هذا طلب. يؤكده المستشفى، وسترى تغيّر الحالة هنا.',
  'booking.submit': 'إرسال الطلب',
  'booking.submitted.toast': 'طلبك لدى المستشفى',
  'booking.submitted.a11y': 'تم طلب الموعد. سيؤكده المستشفى.',
  'booking.slotTaken.a11y': 'حُجز ذلك الوقت. اختر وقتًا آخر.',
  'booking.discard.title': 'الخروج دون حجز؟',
  'booking.discard.detail': 'لم يُرسل شيء إلى المستشفى. وسيُفقد ما أدخلته.',
  'booking.discard.detailUnsure':
    'ربما وصل طلبك الأخير إلى المستشفى. راجع مواعيدك قبل الحجز مرة أخرى. وسيُفقد ما أدخلته هنا.',
  'booking.discard.confirm': 'خروج',
  'booking.discard.cancel': 'متابعة الحجز',
  'booking.slot.a11y': '{when}، في {hospital}',
  'booking.visitType.label': 'نوع الزيارة (اختياري)',
  'booking.visitType.hint': 'اتركه فارغًا ليختار المستشفى النوع المعتاد.',
  'booking.confirm.hospital': 'المستشفى',
  'booking.confirm.visitType': 'نوع الزيارة',

  // ── Reschedule requests ───────────────────────────────────────────
  'reschedule.title': 'طلب تغيير الموعد',
  'reschedule.current': 'موعدك الحالي',
  'reschedule.explainer.title': 'هذا طلب وليس تغييرًا',
  'reschedule.stays': 'يبقى موعدك محجوزًا في وقته الحالي إلى أن يوافق المستشفى على وقت جديد.',
  'reschedule.notHeld': 'الوقت الذي تطلبه غير محجوز لك. قد يحجزه شخص آخر قبل أن يردّ المستشفى.',
  'reschedule.pick.title': 'اختر وقتًا جديدًا',
  'reschedule.pick.empty.title': 'لا توجد أوقات أخرى متاحة',
  'reschedule.pick.empty.body':
    'لا توجد لدى هذا الطبيب أوقات شاغرة في هذا المستشفى خلال الأسبوعين القادمين. موعدك كما هو.',
  'reschedule.note.label': 'ملاحظة للمستشفى (اختياري)',
  'reschedule.note.hint': '{used} من {max} حرفًا.',
  'reschedule.chosen': 'تطلب الوقت {when}.',
  'reschedule.submit': 'إرسال الطلب',
  'reschedule.submitted.toast': 'أُرسل الطلب. لم يتغيّر موعدك بعد.',
  'reschedule.submitted.a11y': 'أُرسل طلب تغيير الموعد. يبقى موعدك كما هو إلى أن يوافق المستشفى.',
  'reschedule.unavailable':
    'لا يمكنك طلب تغيير هذا الموعد الآن. افتح الموعد من جديد لترى ما هو متاح.',
  'reschedule.status.pending': 'بانتظار المستشفى',
  'reschedule.status.approved': 'تمت الموافقة',
  'reschedule.status.rejected': 'لم تتم الموافقة',
  'reschedule.status.withdrawn': 'تم سحبه',
  'reschedule.status.superseded': 'لم يعد مطلوبًا',
  'reschedule.status.expired': 'منتهي الصلاحية',
  'reschedule.pending.title': 'طلب تغيير الموعد قيد الانتظار',
  'reschedule.pending.requested': 'طلبتَ الوقت {when}.',
  'reschedule.yourNote': 'ملاحظتك: {note}',
  'reschedule.withdraw.action': 'سحب الطلب',
  'reschedule.withdraw.title': 'سحب هذا الطلب؟',
  'reschedule.withdraw.detail': 'يبقى موعدك كما هو. ويمكنك طلب وقت آخر بعد ذلك.',
  'reschedule.withdraw.confirm': 'سحب',
  'reschedule.withdraw.keep': 'إبقاء الطلب',
  'reschedule.withdraw.done': 'تم سحب الطلب',
  'reschedule.history': 'الطلبات السابقة',
  'reschedule.decisionReason': 'قال المستشفى: {reason}',
  'reschedule.decidedAt': 'تم الرد {when}',

  // ── Hospitals ─────────────────────────────────────────────────────
  'hospitals.title': 'المستشفيات',
  'hospitals.search.label': 'البحث عن مستشفى',
  'hospitals.search.placeholder': 'اسم المستشفى',
  'hospitals.empty.title': 'لا توجد مستشفيات مطابقة',
  'hospitals.empty.body': 'جرّب اسمًا آخر.',
  'hospitals.card.counts': 'العيادات: {clinics} · الأقسام: {departments}',
  'hospitals.card.a11y': 'مستشفى {name}. {counts}',
  'hospitals.card.a11yCity': '{name}، {city}. {counts}',
  'hospitals.card.hint': 'يفتح هذا المستشفى',
  'hospitals.loadMore': 'عرض المزيد من المستشفيات',
  'hospitals.loadMore.hint': 'عرض {shown} من {total}. يحمّل النتائج التالية.',
  'hospitals.end': 'هذه كل المستشفيات وعددها {total}.',
  'compare.title': 'مقارنة المستشفيات',
  'compare.intro':
    'اعرف أين يمكنك الحصول على أقرب موعد وأي المستشفيات يغطيها تأمينك. المسافة اختيارية وتحتاج إلى موقعك.',
  'compare.search.label': 'ابحث عن مستشفيات وأطباء',
  'compare.search.placeholder': 'اسم المستشفى أو الطبيب',
  'compare.nearby.action': 'المستشفيات القريبة',
  'compare.nearby.hint': 'يعرض بُعد كل مستشفى باستخدام موقعك التقريبي',
  'compare.nearby.retry': 'جرّب المستشفيات القريبة مرة أخرى',
  'compare.nearby.turnOff': 'أوقف استخدام موقعي',
  'compare.nearby.turnOff.hint': 'ينسى موقعك ويزيل المسافات',
  'compare.nearby.openSettings': 'افتح الإعدادات للسماح بالموقع',
  'compare.nearby.checking': 'جارٍ التحقق من إذن الموقع…',
  'compare.nearby.locating': 'جارٍ تحديد موقعك التقريبي…',
  'compare.nearby.on': 'المسافات محسوبة من موقعك التقريبي. يُستخدم لهذه القائمة فقط ولا يُحفظ.',
  'compare.nearby.denied':
    'لم يُسمح بالموقع، لذلك لا تظهر المسافات. كل شيء آخر يعمل، ويمكنك المحاولة مرة أخرى في أي وقت.',
  'compare.nearby.blocked':
    'الموقع متوقف لميدورا، لذلك لا تظهر المسافات. لعرضها، اسمح لميدورا باستخدام الموقع من الإعدادات.',
  'compare.nearby.servicesOff':
    'خدمات الموقع متوقفة على هذا الهاتف، لذلك لا تظهر المسافات. شغّلها وحاول مرة أخرى.',
  'compare.nearby.unavailable':
    'تعذّر تحديد موقعك الآن، لذلك لا تظهر المسافات. يمكنك المحاولة مرة أخرى.',
  'compare.nearby.explain.title': 'استخدام موقعك؟',
  'compare.nearby.explain.body':
    'يستخدم ميدورا موقعك التقريبي مرة واحدة ليعرض بُعد كل مستشفى ويرتّب الأقرب أولًا. لا يُحفظ، ولا يُتتبَّع في الخلفية، ويُستخدم لهذه القائمة فقط. يمكنك متابعة المقارنة من دونه.',
  'compare.nearby.explain.continue': 'متابعة',
  'compare.nearby.explain.notNow': 'ليس الآن',
  'compare.sort.label': 'الترتيب حسب',
  'compare.sort.next': 'أقرب موعد متاح',
  'compare.sort.name': 'اسم المستشفى',
  'compare.sort.distance': 'الأقرب',
  'compare.sort.distanceNeedsLocation':
    'الترتيب حسب الأقرب يحتاج إلى موقعك: اختر المستشفيات القريبة.',
  'compare.filter.label': 'اعرض فقط',
  'compare.filter.available': 'التي لديها موعد متاح',
  'compare.filter.covered': 'التي يغطيها تأميني',
  'compare.card.noSlot': 'لا يوجد موعد متاح مؤكد بعد',
  'compare.card.nextSlot': 'أقرب موعد: {when}، مع {doctor}',
  'compare.card.covered': 'يغطيه تأمينك',
  'compare.card.notCovered': 'لا يغطيه تأمينك',
  'compare.card.distance': 'على بُعد {km} كم',
  'compare.card.doctors': 'الأطباء الذين وُجدوا: {count}',
  'compare.card.hint': 'يفتح صفحة المستشفى',
  'compare.empty.title': 'لا توجد مستشفيات للمقارنة',
  'compare.empty.body': 'لا يوجد مستشفى فيه أطباء يمكنك الحجز معهم بعد.',
  'compare.empty.filtered': 'جرّب بحثًا مختلفًا أو أوقف أحد عوامل التصفية.',
  'compare.loadMore': 'اعرض نتائج أكثر',
  'compare.loadMore.hint': 'يحمّل مزيدًا من الأطباء ويضيف مستشفياتهم إلى المقارنة',
  'compare.end': 'هذه كل المستشفيات التي وُجدت.',
  'hospital.findDoctors': 'ابحث عن أطباء هنا',
  'hospital.call': 'اتصل على {phone}',
  'hospital.locations': 'أين تجده',
  'hospital.openMap': 'فتح في الخرائط',
  'hospital.clinics': 'العيادات',
  'hospital.department.hint': 'يعرض أطباء هذا القسم في {hospital}',
  'department.heading.atHospital': '{department} في {hospital}',
  'hospital.departments': 'الأقسام',
  'hospital.specialties': 'التخصصات',

  // ── Messages (M-01…M-05) ──────────────────────────────────────────
  'messages.title': 'الرسائل',
  'messages.empty.title': 'لا توجد رسائل',
  'messages.empty.body': 'ستظهر هنا محادثاتك مع مستشفاك.',
  'messages.conversation.a11yUnread': '{title}، {count} غير مقروء. {preview}',
  'messages.conversation.hint': 'يفتح المحادثة',
  'thread.a11y': 'محادثة مع {name}',
  'thread.empty.title': 'لا توجد رسائل بعد',
  'thread.empty.body': 'ابدأ المحادثة بالأسفل.',
  'thread.sendFailed': 'لم تُرسَل هذه الرسالة. حاول مرة أخرى.',
  'thread.offline': 'أنت غير متصل بالإنترنت. لا يمكن إرسال الرسائل حتى تعود الاتصال.',
  'thread.composer.label': 'رسالة',
  'thread.composer.placeholder': 'اكتب رسالة',
  'thread.send': 'إرسال',
  'thread.attachments': 'المرفقات غير متاحة بعد.',
  'thread.closed.title': 'هذه المحادثة مغلقة',
  'thread.closed.body': 'لا يمكنك الرد هنا. اتصل بالمستشفى أو اطرح الأمر في موعدك القادم.',
  'thread.message.a11y': '{author}، {when}. {body}. {status}',
  'thread.message.edited': 'مُعدَّلة',
  'thread.status.sending': 'جارٍ الإرسال',
  'thread.status.sent': 'أُرسلت',
  'thread.status.delivered': 'وصلت',
  'thread.status.read': 'قُرئت',
  'thread.status.failed': 'لم تُرسَل',

  // ── Health records (J-01…J-09) ────────────────────────────────────
  //
  // The section titles, the empty states and the notices are here. The
  // CLINICAL VOCABULARY is not — see the exclusion note at the top.

  // ── المعلومات الصحية (ADR-050) ─────────────────────────────────────
  //
  // الطبقة المخصّصة للمريض فقط: حالة الفحوصات والتأمين المسجَّل. أمّا
  // النتائج والوصفات الطبية وملاحظات الزيارات والمستندات والتاريخ المرضي
  // فلا تُعرض في التطبيق (قرار المالك، 2026-11-26)، ولا يوجد هنا نص
  // يصفها بأنها «قريبًا».
  'health.hub.title': 'المعلومات الصحية',
  'health.hub.subtitle': 'فحوصاتك وتأمينك ومواعيدك في مكان واحد.',
  'health.hub.section': 'ما يمكنك الاطلاع عليه هنا',
  'health.hub.tests.subtitle': 'أين وصل كل فحص',
  'health.hub.insurance.subtitle': 'التغطية المسجَّلة لدى المستشفى',
  'health.hub.appointments': 'المواعيد',
  'health.hub.appointments.subtitle': 'الزيارات القادمة والسابقة',
  'health.hub.careTeam.title': 'سجلك الطبي لا يُعرض في التطبيق',
  'health.hub.careTeam.body':
    'نتائج الفحوصات والوصفات الطبية وملاحظات الزيارات والمستندات وتاريخك المرضي متاحة لدى فريق الرعاية. اطلبها منهم في موعدك القادم أو من مكتب الاستقبال في المستشفى.',
  'health.tests.title': 'الفحوصات',
  'health.tests.notice':
    'تعرض هذه الشاشة أين وصل كل فحص طُلب لك. النتائج لا تُعرض في التطبيق، وسيطلعك فريق الرعاية عليها بعد الإفراج عنها.',
  'health.tests.empty.title': 'لا توجد فحوصات بعد',
  'health.tests.empty.body': 'ستظهر هنا الفحوصات التي يطلبها لك فريق الرعاية.',
  'health.tests.status.awaiting_collection': 'بانتظار أخذ العيّنة',
  'health.tests.status.in_progress': 'قيد الإجراء',
  'health.tests.status.completed': 'مكتمل',
  'health.tests.status.cancelled': 'ملغى',
  'health.tests.requested': 'طُلب في {date}',
  'health.tests.collected': 'أُخذت العيّنة في {date}',
  'health.tests.completedOn': 'اكتمل في {date}',
  'health.tests.a11y': '{test}، {status}',
  'health.tests.resultsNote': 'سيطلعك فريق الرعاية على النتيجة بعد الإفراج عنها.',
  'health.tests.loadMore': 'عرض المزيد من الفحوصات',
  'health.tests.loadMore.hint': 'يحمّل الفحوصات التالية في قائمتك.',
  'health.tests.end': 'هذه كل فحوصاتك.',
  'health.insurance.title': 'التأمين',
  'health.insurance.section': 'المسجَّل لدينا',
  'health.insurance.empty.title': 'لا يوجد تأمين مسجَّل',
  'health.insurance.empty.body':
    'إن كان لديك تأمين، اطلب من مكتب الاستقبال في المستشفى إضافته إلى ملفك.',
  'health.insurance.policy': 'رقم الوثيقة المنتهي بـ \u2066{last4}\u2069',
  'health.insurance.validUntil': 'سارية حتى {date}',
  'health.insurance.noEnd': 'لا يوجد تاريخ انتهاء مسجَّل',
  'health.insurance.active': 'سارية',
  'health.insurance.inactive': 'غير سارية',
  'health.insurance.auth.title': 'حالة الموافقات غير متاحة بعد',
  'health.insurance.auth.body':
    'لا يمكن بعدُ عرض ما إذا كانت شركة التأمين قد وافقت على خدمة أو رفضتها. يُرجى سؤال مكتب الاستقبال في المستشفى أو شركة التأمين.',
  'health.notLinked.title': 'حسابك غير مرتبط بعد',
  'health.notLinked.body':
    'للاطلاع على معلومات مستشفاك، يجب ربط حسابك بملفك كمريض. يتم ذلك في مكتب الاستقبال بالمستشفى، حيث يتحقق الموظفون من هويتك شخصيًا. يُرجى إحضار وثيقة إثبات الهوية.',
  'health.notLinked.action': 'كيف أربط حسابي',

  // ── Forced upgrade (W-06) ─────────────────────────────────────────
  'upgrade.title': 'حدّث ميدورا للمتابعة',
  'upgrade.action': 'تحديث ميدورا',

  'upgrade.body':
    'لم تعد هذه النسخة من ميدورا مدعومة. حدّث إلى أحدث نسخة لتسجيل الدخول والاطلاع على مواعيدك وسجلاتك.',
  'upgrade.noStoreLink': 'افتح App Store أو Google Play على هذا الهاتف وحدّث ميدورا.',
  'deprecation.available': 'تتوفر نسخة أحدث من ميدورا. يرجى التحديث عندما يتسنى لك ذلك.',
  'deprecation.sunset': 'تتوقف هذه النسخة من ميدورا عن العمل في {date}. يرجى التحديث قبل ذلك.',

  'profile.edit.title': 'البيانات الشخصية',
  'profile.edit.editable': 'يمكنك تغيير هذه',
  'profile.edit.save': 'حفظ التغييرات',
  'profile.edit.saved': 'تم حفظ بياناتك',
  'profile.edit.saveFailed': 'لم تُحفظ هذه التغييرات. حاول مرة أخرى.',
  'profile.edit.clinicHeld': 'محفوظة لدى مستشفاك',
  'profile.edit.clinicHeldBody':
    'اسأل في الاستقبال أو في موعدك القادم إذا كان أيٌّ من هذا غير صحيح.',
  'profile.edit.keptBy': 'محفوظ لدى {owner}',
  'app.booting': 'جارٍ فتح ميدورا',

  'session.unconfirmed.title': 'تعذّر التأكد من تسجيل دخولك',
  'session.unconfirmed.body':
    'تعذّر الوصول إلى ميدورا. ما زلت مسجّل الدخول على هذا الهاتف، ولم يُحذف أي شيء.',
  'session.unconfirmed.offline': 'هذا الهاتف غير متصل بالإنترنت. سنحاول مرة أخرى عند عودة الاتصال.',
  'session.unconfirmed.online':
    'قد يكون الاتصال بطيئًا أو قد تكون ميدورا مشغولة. حاول مرة أخرى بعد قليل.',
  'session.unconfirmed.still': 'لا يزال الوصول إلى ميدورا متعذّرًا. حاول مرة أخرى بعد قليل.',
  'session.unconfirmed.retry': 'حاول مرة أخرى',
  'session.unconfirmed.signOut': 'تسجيل الخروج من هذا الهاتف',
  'session.unconfirmed.signOut.confirmTitle': 'تسجيل الخروج من هذا الهاتف؟',
  'session.unconfirmed.signOut.confirmDetail':
    'تعذّر الوصول إلى ميدورا، لذلك سيُسجَّل الخروج من هذا الهاتف فقط. سينتهي تسجيل دخولك لدى ميدورا من تلقاء نفسه عند انتهاء صلاحيته. ستحتاج إلى كلمة المرور لتسجيل الدخول مرة أخرى. وتبقى «مساعدة طارئة» متاحة.',

  'nav.title.signIn': 'تسجيل الدخول',
  'nav.title.sessionCheck': 'التحقق من تسجيل دخولك',
  'nav.title.verify': 'تحقّق',
  'nav.title.createAccount': 'إنشاء حساب',
  'nav.title.confirmEmail': 'تأكيد البريد',
  'nav.title.resetPassword': 'إعادة تعيين كلمة المرور',
  'nav.title.newPassword': 'كلمة مرور جديدة',

  // ── فتح التطبيق بالبصمة (D-15) ────────────────────────────────────
  'biometric.locked.title': 'ميدورا مقفل',
  'biometric.locked.a11y': 'ميدورا مقفل. {message}',
  'biometric.locked.default': 'ميدورا مقفل. افتح القفل للمتابعة.',
  'biometric.locked.cancelled': 'ميدورا مقفل. افتح القفل للمتابعة، أو سجّل الدخول بكلمة المرور.',
  'biometric.locked.failed': 'لم يتم التعرّف على ذلك. حاول مرة أخرى، أو سجّل الدخول بكلمة المرور.',
  'biometric.locked.unavailable':
    'لا يستطيع هذا الهاتف التحقق من بصمتك أو وجهك الآن. سجّل الدخول بكلمة المرور للمتابعة.',
  'biometric.unlock': 'فتح القفل',
  'biometric.usePassword': 'استخدام كلمة المرور بدلًا من ذلك',
  'biometric.setting.fallbackName': 'القياسات الحيوية',
  'biometric.setting.toggle': 'فتح القفل بواسطة \u2068{method}\u2069',
  'biometric.setting.body':
    'بعد إغلاق ميدورا لبضع دقائق، سيطلب {method} قبل عرض معلوماتك مجددًا. هذا يمنع مَن يمسك هاتفك المفتوح من قراءة سجلاتك. وهو لا يشفّر شيئًا ولا يغني عن تسجيل الخروج.',
  'biometric.setting.password': 'يمكنك دائمًا تسجيل الدخول بكلمة المرور بدلًا من ذلك.',
  // ── المساعد (ADR-050) ──────────────────────────────────────────────
  //
  // مساعدان: مساعد صحي عام لا تُعطى له أي بيانات للمريض، ومساعد رعاية
  // شخصي يعتمد على مواعيد المريض وحالة فحوصاته وتأمينه فقط — لا نتائج
  // ولا سجلات. يردّ الخادم برمز 503 إلى أن يُضبط مزوّد الخدمة، وتقول
  // النصوص ذلك بصدق: لا شيء هنا تحية من مساعد ولا جملة مولَّدة ولا وعد
  // بشيء يصل في تاريخ معيّن.
  'ai.disclaimer.body':
    'يقدّم مساعد ميدورا الذكي معلومات عامة فقط. وهو برنامج وليس طبيبًا. وهو ليس تشخيصًا، وليس للحالات الطارئة.',

  'ai.home.title': 'مساعد ميدورا الذكي',
  'ai.home.entry':
    'اطرح سؤالًا صحيًا عامًا. وإن اخترت ذلك، يستطيع مساعد ميدورا الذكي أن يستعين أيضًا بمواعيدك وفحوصاتك وتأمينك.',
  'ai.home.entry.hint': 'يفتح مساعد ميدورا الذكي.',

  'ai.safety.emergency.title': 'هذا ليس للطوارئ',
  'ai.safety.emergency.body':
    'إذا كان شخص مصابًا بشدة، أو لا يستطيع التنفس، أو فاقدًا للوعي، أو تعتقد أن الأمر قد يهدد الحياة، فلا تستخدم هذه الشاشة.',
  'ai.safety.emergency.action': 'مساعدة طارئة',
  'ai.safety.emergency.hint': 'يفتح إرشادات الطوارئ. ولا يُجري مكالمة.',
  'ai.safety.notADoctor.title': 'هذا برنامج، وليس طبيبًا',
  'ai.safety.notADoctor.body':
    'لا يستطيع فحصك، ولا تشخيصك، ولن يطلب منك أبدًا بدء دواء أو إيقافه أو تغييره.',
  'ai.safety.limits.title': 'قد يكون مخطئًا',
  'ai.safety.limits.body':
    'كل ما يكتبه معلومات عامة لم يقرأها أي فرد من الفريق الطبي قبلك. اعتبره بداية لحديث، ولا تعتبره إجابة أبدًا.',
  'ai.safety.escalate.title': 'القرار لشخص، لا لبرنامج',
  'ai.safety.escalate.body':
    'كل ما يخص جسدك أو نتائجك أو علاجك يعود إلى أحد أفراد الفريق الطبي ممن يستطيعون الاطلاع على سجلك.',
  'ai.safety.findCare': 'ابحث عن طبيب',

  'ai.disclaimer.personal':
    'في هذه المحادثة يعتمد مساعد ميدورا الذكي على مواعيدك (التواريخ والأطباء والأقسام والمستشفيات) وفحوصاتك (أسماء الفحوصات والمستشفيات وحالتها، دون النتائج) وتأمينك المسجَّل (الجهة والخطة والصلاحية). ولا يطّلع على نتائجك ولا على سجلك الطبي. وهو ليس تشخيصًا، وليس للحالات الطارئة.',
  'ai.disclaimer.neutral':
    'مساعد ميدورا الذكي برنامج وليس طبيبًا. وهو ليس تشخيصًا، وليس للحالات الطارئة.',
  'ai.personal.control': 'استخدم مواعيدي وفحوصاتي وتأميني',
  'ai.personal.control.hint':
    'يطلب منك التأكيد، ثم يبدأ محادثة جديدة يمكنها الاستعانة بمواعيدك وحالة فحوصاتك وتأمينك.',
  'ai.personal.confirm.title': 'هل تريد مشاركة مواعيدك وفحوصاتك وتأمينك؟',
  'ai.personal.confirm.body':
    'في محادثة جديدة، سيتمكّن مساعد ميدورا الذكي من الاطلاع على مواعيدك (التواريخ والأطباء والأقسام والمستشفيات) وفحوصاتك (أسماء الفحوصات والمستشفيات وحالتها، دون النتائج) وتأمينك المسجَّل (الجهة والخطة والصلاحية)، ليجيب عن أسئلتك بشأنها. ولا يطّلع على نتائج فحوصاتك ولا على سجلك الطبي. ينطبق هذا على تلك المحادثة فقط، ولا تتغير محادثاتك الأخرى، ويمكنك بدء محادثة عادية في أي وقت.',
  'ai.personal.confirm.action': 'ابدأ المحادثة بمعلوماتي',
  'ai.personal.confirm.cancel': 'ليس الآن',
  'ai.chat.new': 'محادثة جديدة',
  'ai.chat.new.hint': 'تبدأ محادثة عامة جديدة. وتبقى محادثاتك الأخرى محفوظة.',
  'ai.chat.history': 'سجل المحادثات',
  'ai.chat.history.hint': 'يعرض كل محادثاتك مع مساعد ميدورا الذكي.',
  'ai.conversations.title': 'سجل المحادثات',
  'ai.conversations.personal': 'تستخدم مواعيدك وفحوصاتك وتأمينك',
  'ai.conversations.personal.a11y': '{title}. تستخدم مواعيدك وفحوصاتك وتأمينك.',
  'ai.conversations.new': 'محادثة جديدة',
  'ai.conversations.new.hint': 'تبدأ محادثة عامة جديدة مع مساعد ميدورا الذكي.',
  'ai.conversations.empty.title': 'لا توجد محادثات بعد',
  'ai.conversations.empty.body':
    'ابدأ محادثة لتطرح سؤالًا. تُحفظ المحادثات على خوادمنا لا على هذا الهاتف، ويمكنك حذف أي منها.',
  'ai.conversations.untitled': 'محادثة بتاريخ {date}',
  'ai.conversations.open.hint': 'يفتح هذه المحادثة.',
  'ai.conversations.delete': 'حذف',
  'ai.conversations.delete.a11y': 'حذف {title}',
  'ai.conversations.delete.title': 'هل تريد حذف هذه المحادثة؟',
  'ai.conversations.delete.body': 'ستُزال من قائمتك، ولا يمكن التراجع عن ذلك.',
  'ai.conversations.delete.keep': 'إبقاؤها',
  'ai.conversations.delete.failed': 'تعذّر حذف المحادثة. يُرجى المحاولة مرة أخرى.',
  'ai.unavailable.title': 'المساعد غير متاح بعد',
  'ai.unavailable.body':
    'لم يُفعَّل مساعد ميدورا الذكي بعد، لذلك لا يستطيع الإجابة. ليس هناك خلل في هاتفك أو حسابك، وإعادة المحاولة لن تغيّر شيئًا.',
  'ai.unavailable.instead':
    'لأي أمر يخص صحتك، تواصل مع فريق الرعاية أو احجز موعدًا. وفي حالة الطوارئ، استخدم زر الطوارئ أعلى الشاشة.',
  'ai.chat.replyArrived': 'ردّ المساعد.',
  'ai.chat.failed': 'لم تكتمل العملية، أو انقطع الرد قبل أن ينتهي.',
  'ai.chat.rateLimited': 'رسائل كثيرة في وقت قصير. يمكنك المحاولة مرة أخرى بعد {seconds} ثانية.',
  'ai.chat.rateLimitedNoWait': 'رسائل كثيرة في وقت قصير. حاول مرة أخرى بعد قليل.',
  'ai.chat.escalation.title': 'يُرجى طلب المساعدة الآن',
  'ai.chat.escalation.note': 'هذه رسالة سلامة من ميدورا، وليست ردًّا من المساعد.',
  'ai.chat.escalation.a11y': 'رسالة سلامة. {body}',
  'ai.composer.counter': '{count} من {max} حرفًا',
  'ai.composer.disabledHint': 'المساعد غير متاح بعد، لذلك لا يمكن إرسال شيء.',

  'ai.chat.author.you': 'أنت',
  'ai.chat.author.assistant': 'مساعد ميدورا الذكي',
  'ai.chat.typing': 'يكتب ردًا',
  'ai.chat.bubble.a11y': 'قال {author}: {body}. {time}',
  'ai.chat.bubble.failedA11y': 'قال {author}: {body}. لم يُرسل.',
  'ai.chat.bubble.failed': 'لم يُرسل',
  'ai.chat.bubble.incomplete': 'لم يكتمل هذا الرد.',
  'ai.chat.stop': 'إيقاف الرد',
  'ai.chat.stop.hint': 'ينهي الرد الجاري كتابته. ويبقى سؤالك محفوظًا.',

  'ai.composer.label': 'رسالتك',
  'ai.composer.placeholder': 'اكتب سؤالك',
  'ai.composer.send': 'إرسال',
  'ai.composer.disabled': 'غير متاح بعد',

  'nav.title.assistant': 'مساعد ميدورا الذكي',
  'security.section.unlock': 'قفل هذا التطبيق',
  // ── الطوارئ (N-07, W-10) ──────────────────────────────────────────
  //
  // ⚠ Engineering draft. Translation approved by the owner 2026-11-23;
  // clinical sign-off NOT given. Awaiting the named clinical reviewer
  // (docs/SIGNOFF.md). Phone numbers are wrapped in LRI…PDI (U+2066/
  // U+2069) and free-text labels in FSI…PDI (U+2068/U+2069) so a Latin
  // name or a "+966 …" number keeps its own direction inside Arabic.
  'emergency.help': 'مساعدة طارئة',
  'emergency.short': 'الطوارئ',
  'emergency.entry.hint': 'يفتح إرشادات الطوارئ. ولا يُجري مكالمة.',
  'emergency.entry.welcomeDetail': 'متاحة دون تسجيل الدخول، ودون اتصال بالإنترنت.',
  'emergency.entry.threadHint': 'الرسائل ليست رعاية عاجلة',
  'emergency.disclaimer':
    'ميدورا ليس خدمة طوارئ. لا أحد يراقب هذا التطبيق الآن. إذا كانت هذه حالة طارئة تهدد الحياة، فاتصل برقم الطوارئ المحلي فورًا.',
  'emergency.numbers.title': 'اتصل لطلب المساعدة',
  'emergency.numbers.subtitle': 'أرقام قدّمتها عيادتك لهذه المنطقة',
  'emergency.unconfigured.title': 'اتصل برقم الطوارئ المحلي',
  'emergency.unconfigured.body':
    'لم تُزوَّد هذه النسخة من ميدورا بأرقام طوارئ لمنطقتك، لذلك لن تعرض أي رقم. استخدم رقم الطوارئ الخاص بالبلد الذي تُوجد فيه — وغالبًا ما يكون مكتوبًا على ظهر شريحة الاتصال في هاتفك، ويستطيع أي هاتف محمول الاتصال به حتى وهو مقفل أو بلا رصيد.',
  'emergency.redFlags.title': 'اتصل فورًا إذا لاحظت أيًّا مما يلي',
  'emergency.redFlag.breathing.title': 'صعوبة في التنفس',
  'emergency.redFlag.breathing.detail':
    'صعوبة في التقاط النفس، أو اختناق، أو عدم القدرة على قول جملة كاملة.',
  'emergency.redFlag.chest.title': 'ألم أو ضغط في الصدر',
  'emergency.redFlag.chest.detail': 'ألم أو ضيق أو ثقل في الصدر، خاصةً إذا صاحبه تعرّق أو غثيان.',
  'emergency.redFlag.stroke.title': 'علامات السكتة الدماغية',
  'emergency.redFlag.stroke.detail':
    'تدلّي الوجه، أو ضعف في أحد جانبي الجسم، أو صعوبة مفاجئة في الكلام أو الفهم.',
  'emergency.redFlag.consciousness.title': 'فقدان الوعي أو عدم الاستجابة',
  'emergency.redFlag.consciousness.detail': 'شخص لا يمكن إيقاظه، أو أصابته نوبة تشنّج لا تتوقف.',
  'emergency.redFlag.bleeding.title': 'نزيف شديد',
  'emergency.redFlag.bleeding.detail': 'نزيف لا يخفّ، أو إصابة خطيرة بعد سقوط أو حادث.',
  'emergency.redFlag.allergy.title': 'رد فعل تحسّسي شديد',
  'emergency.redFlag.allergy.detail':
    'تورّم الوجه أو الشفتين أو الحلق، أو طفح جلدي ينتشر، أو صعوبة مفاجئة في التنفس.',
  'emergency.redFlag.selfharm.title': 'أفكار عن إيذاء نفسك',
  'emergency.redFlag.selfharm.detail':
    'لست وحدك، وهذه حالة طارئة. اتصل الآن، أو اطلب من شخص قريب منك أن يتصل.',
  'emergency.contacts.title': 'جهات اتصالك في الطوارئ',
  'emergency.contacts.subtitle': 'سجّلتها عيادتك',
  'emergency.contacts.primary': 'أول من يُتصل به',
  'emergency.contacts.other': 'جهة اتصال في الطوارئ',
  'emergency.contacts.relationshipPrimary': '\u2068{relationship}\u2069 · أول من يُتصل به',
  'emergency.clinic.title': 'عيادتك',
  'emergency.clinic.subtitle': 'للمشكلات العاجلة التي ليست حالات طارئة',
  'emergency.clinic.target': 'العيادة',
  'emergency.clinic.openMaps': 'افتح في الخرائط',
  'emergency.when.title': 'متى تتصل، ومتى تحجز موعدًا',
  'emergency.when.callNow.label': 'اتصل برقم الطوارئ',
  'emergency.when.callNow.body':
    'أيٌّ من العلامات المذكورة أعلاه، أو أي شيء تعتقد أنه يهدد الحياة.',
  'emergency.when.callClinic.label': 'اتصل بالعيادة',
  'emergency.when.callClinic.body':
    'أعراض تزداد سوءًا، أو رد فعل تجاه دواء، أو جرح يحتاج إلى فحص اليوم.',
  'emergency.when.book.label': 'احجز موعدًا',
  'emergency.when.book.body':
    'عَرَض جديد لا يزداد سوءًا، أو موعد متابعة، أو تجديد وصفة طبية، أو فحص روتيني.',
  'emergency.when.neverMessage':
    'لا تستخدم رسائل ميدورا لأي أمر عاجل. قد لا يقرأ أحد أفراد الفريق الطبي الرسالة قبل يوم أو أكثر.',
  'emergency.source.unconfigured': 'لم تُضبط أي أرقام طوارئ لهذه النسخة من التطبيق.',
  'emergency.source.operator': 'أرقام الطوارئ مقدّمة من عيادتك.',
  'emergency.call.label': 'اتصل بـ\u2068{label}\u2069',
  'emergency.call.hint': 'يفتح تأكيدًا قبل الاتصال بالرقم \u2066{number}\u2069',
  'emergency.call.failedAnnouncement': 'تعذّر فتح تطبيق الهاتف. الرقم هو \u2066{number}\u2069.',
  'emergency.call.failedA11y':
    'لا يستطيع هذا الجهاز إجراء مكالمات. اطلب الرقم \u2066{number}\u2069 من هاتف آخر.',
  'emergency.call.failedText': 'لا يستطيع هذا الجهاز إجراء مكالمات. اطلب هذا الرقم من هاتف آخر:',
  'emergency.call.confirmTitle': 'الاتصال بـ\u2068{label}\u2069؟',
  'emergency.call.confirmDetail':
    'سيفتح ميدورا تطبيق الهاتف على الرقم \u2066{number}\u2069. لا تتابع إلا إذا كنت بحاجة إلى مساعدة طارئة الآن.',
  'emergency.call.confirmAction': 'اتصل بالرقم \u2066{number}\u2069',
  'emergency.call.notNow': 'ليس الآن',

  'crash.title': 'واجه ميدورا مشكلة',
  'crash.body':
    'توقفت هذه الشاشة عن العمل. لم يُرسَل أي شيء أدخلته. إذا كنت بحاجة إلى مساعدة عاجلة، فاتصل برقم الطوارئ المحلي.',
  'support.urgent.title': 'إذا كنت بحاجة إلى مساعدة طبية عاجلة',
  'support.urgent.body':
    'اتصل برقم الطوارئ المحلي من تطبيق الهاتف. لا تنتظر ردًا هنا — صندوق الرسائل هذا غير مراقَب لحالات الطوارئ الطبية.',
  'upgrade.emergency': 'إذا كنت بحاجة إلى مساعدة عاجلة، فاتصل برقم الطوارئ المحلي من تطبيق الهاتف.',

  // ── المفردات السريرية (W-10، بانتظار المراجعة السريرية) ───────────

  'validation.password.length': 'استخدم {count} أحرف على الأقل',
  'validation.password.lower': 'أضف حرفًا لاتينيًا صغيرًا',
  'validation.password.upper': 'أضف حرفًا لاتينيًا كبيرًا',
  'validation.password.digit': 'أضف رقمًا',
  'validation.password.symbol': 'أضف رمزًا',
  'validation.password.required': 'أدخل كلمة المرور',
  'validation.password.mismatch': 'كلمتا المرور غير متطابقتين',
  'validation.password.reused': 'اختر كلمة مرور لم تستخدمها هنا من قبل',
  'validation.confirmPassword.required': 'أعد إدخال كلمة المرور',
  'validation.currentPassword.required': 'أدخل كلمة المرور الحالية',
  'validation.confirmNewPassword.required': 'أعد إدخال كلمة المرور الجديدة',
  'validation.email.required': 'أدخل بريدك الإلكتروني',
  'validation.email.invalid': 'أدخل عنوان بريد إلكتروني صالحًا',
  'validation.code.length': 'أدخل الرمز المكوّن من ٦ أرقام',
  'validation.code.digits': 'يجب أن يتكوّن الرمز من أرقام فقط',
  'validation.firstName.required': 'أدخل اسمك الأول',
  'validation.lastName.required': 'أدخل اسم العائلة',
  'validation.name.max': 'استخدم {count} حرفًا أو أقل',
  'validation.phone.required': 'أدخل رقم هاتفك',
  'validation.phone.invalid': 'أدخل رقم هاتف صالحًا',
  'validation.terms.required': 'يجب أن توافق على الشروط والأحكام',
  'validation.privacy.required': 'يجب أن توافق على سياسة الخصوصية',
  'validation.token.required': 'الصق الرمز الوارد في بريدك الإلكتروني',

  'profile.field.fullName': 'الاسم الكامل',
  'profile.field.dateOfBirth': 'تاريخ الميلاد',
  'profile.field.bloodType': 'فصيلة الدم',
  'profile.field.email': 'البريد الإلكتروني',
  'profile.field.phone': 'الهاتف',
  'profile.field.address': 'العنوان',
  'profile.field.owner.clinic': 'مستشفاك',
  'profile.field.keptInAccount': 'محفوظ في حسابك',
  'profile.field.keptByYou': 'محفوظ لديك',

  'biometric.prompt': 'افتح قفل ميدورا',
  'biometric.method.fingerprint': 'بصمة الإصبع',

  'privacy.cover': 'ميدورا مخفي أثناء وجودك في تطبيق آخر.',

  'messages.urgencyNotice':
    'الرسائل ليست رعاية عاجلة. قد لا يقرأ أحد أفراد الفريق الطبي هذه الرسالة قبل يوم أو أكثر. إذا كان الأمر عاجلًا فاتصل بالعيادة؛ وإذا كانت حالة طارئة فاستخدم «مساعدة طارئة».',
};
