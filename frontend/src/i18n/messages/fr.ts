import type { PartialMessages } from './en';

/**
 * French (Français) — left-to-right.
 *
 * French UI text is reliably 15–25% longer than English, which is the
 * practical reason the RTL audit and the French pass were done together:
 * both break layouts that assume the English string's width. Where a label
 * had no shorter faithful rendering it was left long on purpose — truncating
 * the *translation* to fit a box sized for English is how a French UI ends up
 * unreadable.
 *
 * Typography follows French convention: a narrow no-break space before `?`
 * and `:` is what a French typesetter uses, but it does not survive every
 * font and input path in a web app, so a normal space is used consistently
 * rather than inconsistently.
 */
export const fr: PartialMessages = {
  // Shared
  'common.email': 'Adresse e-mail',
  'common.password': 'Mot de passe',
  'common.confirmPassword': 'Confirmer le mot de passe',
  'common.emailPlaceholder': 'vous@hopital.org',
  'common.back': 'Retour à la connexion',
  'common.showPassword': 'Afficher le mot de passe',
  'common.hidePassword': 'Masquer le mot de passe',
  'common.language': 'Langue',
  'common.theme': 'Thème',
  'common.rateLimited': 'Trop de tentatives. Patientez quelques minutes, puis réessayez.',

  // Login
  'login.title': 'Connexion à Medora',
  'login.subtitle': 'Saisissez vos identifiants pour accéder à votre espace de travail.',
  'login.remember': 'Se souvenir de moi',
  'login.forgot': 'Mot de passe oublié ?',
  'login.submit': 'Se connecter',
  'login.noAccount': 'Vous n’avez pas de compte ?',
  'login.signupLink': 'Créer un compte',
  'login.demoTitle': 'Identifiants de démonstration',
  'login.demoBody': 'Utilisez ces comptes de démonstration pour explorer l’application.',
  'login.error.invalid': 'E-mail ou mot de passe incorrect. Veuillez réessayer.',
  'login.error.generic': 'Un problème est survenu lors de la connexion. Veuillez réessayer.',
  'login.sessionEnded': 'Votre session a pris fin. Reconnectez-vous pour continuer.',
  'login.error.inactive': 'Ce compte n’est pas actif. Contactez votre administrateur.',
  'login.error.twoFactorRequired':
    'Ce compte exige une authentification à deux facteurs. Contactez votre administrateur.',
  'login.error.rateLimited':
    'Trop de tentatives de connexion. Patientez quelques minutes, puis réessayez.',
  'login.error.unsupportedRole':
    'Le rôle de ce compte n’a pas encore d’espace de travail dans l’application web Medora. Demandez à votre administrateur de lui attribuer un rôle pris en charge.',
  'login.error.patientRole':
    'Les patients utilisent l’application mobile Medora pour les patients. Connectez-vous depuis cette application : l’application web est réservée au personnel de la clinique.',

  // Signup
  'signup.title': 'Créer votre compte',
  'signup.subtitle': 'Rejoignez votre équipe soignante sur Medora.',
  'signup.firstName': 'Prénom',
  'signup.lastName': 'Nom',
  'signup.phone': 'Numéro de téléphone',
  'signup.professionalSection': 'Informations professionnelles',
  'signup.professionalNumber': 'Numéro d’inscription professionnelle',
  'signup.professionalNumberHelp': 'Le numéro figurant sur votre inscription à l’ordre',
  'signup.professionalCategory': 'Catégorie professionnelle',
  'signup.specialty': 'Spécialité',
  'signup.registrationExpiry': 'Fin de validité de l’inscription',
  'signup.registrationExpiryHelp': 'Facultatif',
  'signup.verificationNotice':
    'Votre inscription sera vérifiée avant l’activation de votre compte pour un usage clinique.',
  'signup.terms': 'J’accepte les conditions générales',
  'signup.privacy': 'J’ai lu la politique de confidentialité',
  'signup.submit': 'Créer le compte',
  'signup.haveAccount': 'Vous avez déjà un compte ?',
  'signup.loginLink': 'Se connecter',
  'signup.error.taken': 'Un compte existe déjà avec cette adresse e-mail.',
  'signup.error.professionalNumberTaken':
    'Ce numéro d’inscription professionnelle est déjà enregistré.',
  'signup.error.generic': 'Nous n’avons pas pu créer votre compte. Veuillez réessayer.',

  // Password strength
  'strength.label': 'Robustesse du mot de passe',
  'strength.0': 'Très faible',
  'strength.1': 'Faible',
  'strength.2': 'Moyenne',
  'strength.3': 'Robuste',
  'strength.4': 'Très robuste',

  // Forgot password
  'forgot.title': 'Réinitialiser votre mot de passe',
  'forgot.subtitle': 'Saisissez votre e-mail et nous vous enverrons un lien de réinitialisation.',
  'forgot.submit': 'Envoyer le lien',
  'forgot.successTitle': 'Consultez votre boîte de réception',
  'forgot.successBody':
    'Si un compte existe pour cette adresse, un lien de réinitialisation est en route. Le lien expire dans 30 minutes.',
  'forgot.error.generic': 'Nous n’avons pas pu envoyer le lien. Veuillez réessayer.',

  // Reset password
  'reset.title': 'Choisir un nouveau mot de passe',
  'reset.subtitle': 'Votre nouveau mot de passe doit être différent des précédents.',
  'reset.newPassword': 'Nouveau mot de passe',
  'reset.submit': 'Réinitialiser le mot de passe',
  'reset.successTitle': 'Mot de passe mis à jour',
  'reset.successBody': 'Votre mot de passe a été modifié. Vous pouvez maintenant vous connecter.',
  'reset.successCta': 'Continuer vers la connexion',
  'reset.error.token': 'Ce lien de réinitialisation est invalide ou a expiré.',
  'reset.error.generic':
    'Nous n’avons pas pu réinitialiser votre mot de passe. Veuillez réessayer.',

  // Verify email
  'verifyEmail.title': 'Vérifier votre e-mail',
  'verifyEmail.subtitle':
    'Nous avons envoyé un lien de vérification dans votre boîte de réception.',
  'verifyEmail.pending':
    'Rien reçu ? Vérifiez vos courriers indésirables ou renvoyez le message ci-dessous.',
  'verifyEmail.resend': 'Renvoyer l’e-mail',
  'verifyEmail.resendIn': 'Nouvel envoi possible dans',
  'verifyEmail.verifying': 'Vérification de votre e-mail…',
  'verifyEmail.successTitle': 'E-mail vérifié',
  'verifyEmail.successBody': 'Votre e-mail est confirmé. Vous pouvez maintenant vous connecter.',
  'verifyEmail.successCta': 'Continuer vers la connexion',
  'verifyEmail.error.token': 'Ce lien de vérification est invalide ou a expiré.',
  'verifyEmail.error.resend':
    'Impossible d’envoyer un nouvel e-mail de vérification. Veuillez réessayer.',

  // Verify OTP
  'otp.title': 'Vérification en deux étapes',
  'otp.subtitle': 'Saisissez le code à 6 chiffres de votre application d’authentification.',
  'otp.hint': 'Code de démonstration : 123456',
  'otp.submit': 'Vérifier',
  'otp.resend': 'Besoin de plus de temps ?',
  'otp.resendIn': 'Plus de temps disponible dans',
  'otp.error.invalid': 'Ce code est incorrect. Veuillez réessayer.',
  'otp.error.generic': 'Nous n’avons pas pu vérifier le code. Veuillez réessayer.',
  'otp.error.expired': 'Cette connexion a expiré. Revenez en arrière et reconnectez-vous.',
  'otp.useRecoveryCode': 'Utiliser plutôt un code de récupération',
  'otp.useAuthenticator': 'Utiliser plutôt votre application d’authentification',
  'otp.recovery.subtitle':
    'Saisissez l’un des codes de récupération enregistrés lors de l’activation de l’authentification à deux facteurs. Chaque code ne fonctionne qu’une seule fois.',
  'otp.recovery.label': 'Code de récupération',
  'otp.recovery.submit': 'Vérifier le code de récupération',
  'otp.recovery.error.invalid':
    'Ce code de récupération n’est pas valide. Vérifiez-le et réessayez.',
  'otp.recovery.error.generic':
    'Impossible de vérifier le code de récupération. Veuillez réessayer.',

  // Lock screen
  'lock.title': 'Session verrouillée',
  'lock.subtitle': 'Saisissez votre mot de passe pour reprendre où vous en étiez.',
  'lock.unlock': 'Déverrouiller',
  'lock.logout': 'Ce n’est pas vous ? Se déconnecter',
  'lock.error.invalid': 'Mot de passe incorrect. Veuillez réessayer.',
  'lock.error.twoFactor':
    'Ce compte utilise la connexion à deux facteurs, que l’écran de verrouillage ne peut pas terminer. Déconnectez-vous, puis reconnectez-vous.',
  'lock.error.generic': 'Impossible de déverrouiller votre session. Veuillez réessayer.',
  'lock.error.lockedOut':
    'Trop de tentatives incorrectes. Par sécurité, cette session a été fermée. Patientez quelques minutes, puis reconnectez-vous.',
  'lock.signInAgain': 'Se reconnecter',

  // Language switcher
  'locale.label': 'Langue',
  'locale.en': 'Anglais',
  'locale.ar': 'Arabe',
  'locale.fr': 'Français',
  'locale.fa': 'Persan',
  'locale.tr': 'Turc',

  // Shell chrome
  'shell.skipToContent': 'Aller au contenu principal',
  'shell.navigation': 'Navigation',
  'shell.toggleNavigation': 'Afficher ou masquer la navigation',
  'shell.primary': 'Principal',
  'shell.breadcrumb': 'Fil d’Ariane',
  'shell.breadcrumbExpand': 'Afficher tous les niveaux du fil d’Ariane',
  'shell.globalSearch': 'Recherche globale',
  'shell.searchResults': 'Résultats de recherche',
  'shell.searchPlaceholder': 'Rechercher…',
  'shell.searchPatientsPlaceholder': 'Rechercher un patient…',
  'shell.notifications': 'Notifications',
  'shell.dismissNotification': 'Ignorer la notification',
  'shell.unread': 'Non lu',
  'shell.more': 'Plus',
  'shell.account': 'Compte',
  'shell.profile': 'Mon profil',
  'shell.settings': 'Paramètres',
  'shell.help': 'Aide',
  'shell.signOut': 'Se déconnecter',
  'shell.theme': 'Thème',
  'shell.themeLight': 'Thème clair',
  'shell.themeDark': 'Thème sombre',
  'shell.themeSystem': 'Thème du système',
  'shell.openAssistant': 'Ouvrir Medora AI',

  // Navigation — doctor
  'nav.overview': 'Vue d’ensemble',
  'nav.patients': 'Patients',
  'nav.patientsNew': 'Ajouter un patient',
  'nav.appointments': 'Rendez-vous',
  'nav.appointmentsNew': 'Ajouter un rendez-vous',
  // The phone's bottom tab: "Rendez-vous" fits it on two lines, broken at the hyphen.
  'nav.short.appointments': 'Rendez-vous',
  'nav.medicalRecords': 'Dossiers médicaux',
  'nav.medicalRecordsNew': 'Nouveau dossier médical',
  'nav.assistant': 'Medora AI',
  'nav.section.clinical': 'Clinique',
  'nav.myClinic': 'Mon cabinet',
  'nav.labs': 'Laboratoire',
  'nav.labsNew': 'Nouvelle demande',
  'nav.pharmacy': 'Pharmacie',
  'nav.pharmacyAll': 'Ordonnances',
  'nav.pharmacyNew': 'Nouvelle ordonnance',
  'nav.testCatalogue': 'Catalogue des analyses',
  'nav.section.inbox': 'Boîte de réception',
  'nav.messages': 'Messages',
  'nav.notifications': 'Notifications',
  'nav.reports': 'Rapports',

  // Navigation — administrator
  'nav.clinicOverview': 'Vue d’ensemble de l’hôpital',
  'nav.section.liveOperations': 'Activité en cours',
  'nav.doctors': 'Médecins',
  'nav.queue': 'File d’attente',
  'nav.waitingRoom': 'Salle d’attente',
  'nav.section.peopleAndTime': 'Personnel et horaires',
  'nav.staff': 'Personnel',
  'nav.departments': 'Services',
  'nav.shifts': 'Gardes',
  'nav.workingSchedule': 'Horaires d’ouverture',
  'nav.holidays': 'Jours fériés',
  'nav.section.facility': 'Établissement',
  'nav.rooms': 'Salles',
  'nav.resources': 'Ressources',
  'nav.section.governance': 'Gouvernance',
  'nav.communications': 'Surveillance des échanges',
  'nav.logs': 'Journaux système',
  'nav.announcements': 'Annonces',
  'nav.policies': 'Politiques de l’hôpital',
  'nav.templates': 'Modèles de documents',
  // Page titles of the same two sections (#49), so the heading matches the menu.
  'admin.section.clinic': 'Vue d’ensemble de l’hôpital',
  'admin.section.policies': 'Politiques de l’hôpital',
  'admin.section.clinic.description':
    'Aperçu en direct de l’activité et du taux d’utilisation de l’hôpital aujourd’hui.',
  /* ── Hospital Overview (/admin/clinic) ── */
  'admin.clinic.todaysPatients': 'Patients du jour',
  'admin.clinic.waitingNow': 'En attente',
  'admin.clinic.waitingNowHint': 'patients en salle d’attente',
  'admin.clinic.pulse': 'Pouls de l’hôpital',
  'admin.clinic.doctorUtilization': 'Occupation des médecins',
  'admin.clinic.occupancy': 'Taux d’occupation de l’hôpital',
  'admin.clinic.averageWaiting': 'Attente moy.',
  'admin.clinic.minutesUnit': { one: 'minute', other: 'minutes' },
  'admin.clinic.completedByHour': 'Consultations terminées par heure',
  'admin.clinic.quickActions': 'Actions rapides',
  'admin.clinic.manageStaff': 'Gérer le personnel',
  'admin.clinic.openQueue': 'Ouvrir la file d’attente',
  'admin.clinic.postAnnouncement': 'Publier une annonce',
  'admin.clinic.roomStatus': 'État des salles',
  'admin.clinic.documentTemplates': 'Modèles de documents',
  'admin.clinic.upNext': 'Prochains dans la file',
  'admin.clinic.latestAnnouncements': 'Dernières annonces',
  'admin.clinic.view': 'Voir',
  'admin.clinic.queueTicket': 'Ticket de file {ticket}',
  'admin.clinic.waiting.now': 'en attente',
  'admin.clinic.waiting.minutes': 'attend depuis {minutes}',
  'admin.clinic.waiting.hours': 'attend depuis {hours}',
  'admin.clinic.waiting.hoursMinutes': 'attend depuis {hours} {minutes}',
  'admin.clinic.queuePriority.routine': 'Courant',
  'admin.clinic.queuePriority.priority': 'Prioritaire',
  'admin.clinic.queuePriority.urgent': 'Urgent',
  'admin.clinic.announcementPriority.low': 'Basse',
  'admin.clinic.announcementPriority.normal': 'Normale',
  'admin.clinic.announcementPriority.high': 'Haute',
  /* ── Dashboards ── */
  'dashboard.notAvailableYet': 'Pas encore disponible',
  'dashboard.emptyTitle': 'Votre tableau de bord est prêt à être personnalisé',
  'dashboard.widgetOptions': 'Options de {title}',
  'dashboard.removeWidget': 'Retirer du tableau de bord',
  'dashboard.removed': 'Widget « {title} » retiré du tableau de bord',
  'dashboard.removedHint': 'Rajoutez-le à tout moment depuis Personnaliser.',
  'dashboard.customize': 'Personnaliser',
  'dashboard.customizeTitle': 'Personnaliser le tableau de bord',
  'dashboard.customizeIntro':
    'Choisissez ce qui apparaît sur votre vue d’ensemble. Le tableau de bord se met à jour lorsque vous validez, et la disposition s’adapte à ce que vous choisissez.',
  'dashboard.undo': 'Annuler',
  'dashboard.saveFailedTitle': 'Votre tableau de bord n’a pas pu être enregistré',
  'dashboard.saveFailedBody':
    'Les widgets choisis s’affichent maintenant, mais ce navigateur ne les a pas enregistrés : ils seront réinitialisés au rechargement de la page.',
  'doctorDashboard.doctorFallback': 'Médecin',
  'doctorDashboard.summary.appointments': {
    one: '{count} rendez-vous aujourd’hui',
    other: '{count} rendez-vous aujourd’hui',
  },
  'doctorDashboard.summary.requests': {
    one: '{count} demande attend votre décision',
    other: '{count} demandes attendent votre décision',
  },
  'doctorDashboard.emptyBody':
    'Choisissez les informations et les outils à afficher ici : planning du jour, alertes, indicateurs clés, analyses et raccourcis. Vous pouvez les modifier quand vous voulez.',
  'doctorDashboard.openAppointments': 'Ouvrir les rendez-vous',
  'doctorDashboard.viewAll': 'Tout voir',
  'doctorDashboard.viewDetails': 'Voir le détail',
  'doctorDashboard.group.today': 'Aujourd’hui',
  'doctorDashboard.group.metrics': 'Indicateurs clés',
  'doctorDashboard.group.analytics': 'Analyses',
  'doctorDashboard.group.tools': 'Activité et outils',
  'doctorDashboard.widget.schedule.title': 'Planning du jour',
  'doctorDashboard.widget.schedule.description':
    'Tous les rendez-vous du jour, avec leur statut et le prochain patient.',
  'doctorDashboard.widget.notifications.title': 'Notifications',
  'doctorDashboard.widget.notifications.description':
    'Résultats critiques, demandes de rendez-vous et messages qui vous attendent.',
  'doctorDashboard.widget.quickActions.title': 'Actions rapides',
  'doctorDashboard.widget.quickActions.description':
    'Lancez une ordonnance, un dossier, une demande d’analyse ou un message en un clic.',
  'doctorDashboard.widget.appointmentsToday.title': 'Rendez-vous du jour',
  'doctorDashboard.widget.appointmentsToday.description':
    'Combien de consultations sont prévues aujourd’hui, et quand a lieu la prochaine.',
  'doctorDashboard.widget.pendingRequests.title': 'Demandes en attente',
  'doctorDashboard.widget.pendingRequests.description':
    'Demandes de rendez-vous qui attendent votre décision.',
  'doctorDashboard.widget.activePatients.title': 'Patients actifs',
  'doctorDashboard.widget.activePatients.description':
    'Les patients que vous suivez, et combien sont à haut risque.',
  'doctorDashboard.widget.completedWeek.title': 'Terminés cette semaine',
  'doctorDashboard.widget.completedWeek.description':
    'Consultations terminées cette semaine par rapport à la semaine dernière.',
  'doctorDashboard.widget.pulse.title': 'Pouls du cabinet',
  'doctorDashboard.widget.pulse.description':
    'Durée des consultations, délai de réponse et taux d’absence.',
  'doctorDashboard.widget.trend.title': 'Évolution des rendez-vous',
  'doctorDashboard.widget.trend.description':
    'Consultations terminées et annulées sur les 14 derniers jours.',
  'doctorDashboard.widget.satisfaction.title': 'Satisfaction des patients',
  'doctorDashboard.widget.satisfaction.description':
    'Notes des questionnaires post-consultation de ce mois-ci.',
  'doctorDashboard.widget.activity.title': 'Activité récente',
  'doctorDashboard.widget.activity.description':
    'Vos dernières notes signées, ordonnances émises et résultats d’analyse publiés.',
  'doctorDashboard.widget.ai.description': 'Un raccourci vers l’espace de l’assistant clinique.',
  'doctorDashboard.alerts.failedTitle': 'Impossible de vérifier les alertes critiques',
  'doctorDashboard.alerts.checkAgain': 'Vérifier à nouveau',
  'doctorDashboard.alerts.failedBody':
    'Les résultats critiques non revus, les alertes critiques sur les patients du jour et les déplacements urgents n’ont pas pu être chargés. Tant que cette vérification échoue, consultez directement les analyses et les rendez-vous du jour.',
  'doctorDashboard.alerts.count': {
    one: '{count} alerte critique requiert votre attention',
    other: '{count} alertes critiques requièrent votre attention',
  },
  'doctorDashboard.noSource.figure': 'Le serveur Medora ne fournit pas encore cette valeur.',
  'doctorDashboard.noSource.trend':
    'Le serveur Medora ne fournit pas encore l’évolution des rendez-vous.',
  'doctorDashboard.noSource.pulse':
    'Le serveur Medora ne fournit pas encore les indicateurs opérationnels.',
  'doctorDashboard.noSource.satisfaction':
    'Le serveur Medora ne fournit pas encore les questionnaires de satisfaction.',
  'doctorDashboard.noSource.activity':
    'Le serveur Medora ne fournit pas encore de fil d’activité récente.',
  'doctorDashboard.ai.body':
    'Résumez des antécédents, rédigez des notes de consultation et interprétez des résultats d’analyse, toujours relus par vous avant d’atteindre un dossier.',
  'doctorDashboard.ai.disclaimer':
    'Medora AI aide le jugement clinique sans jamais le remplacer.',
  'doctorDashboard.trend.subtitle': 'Terminés et annulés · 14 derniers jours',
  'doctorDashboard.trend.chartLabel':
    'Rendez-vous terminés et annulés par jour sur les 14 derniers jours',
  'doctorDashboard.pulse.subtitle': 'Indicateurs opérationnels · 30 derniers jours',
  'doctorDashboard.satisfaction.subtitle': 'Questionnaires post-consultation · ce mois-ci',
  'doctorDashboard.satisfaction.emptyTitle': 'Aucune réponse ce mois-ci',
  'doctorDashboard.satisfaction.emptyBody':
    'Les notes apparaîtront ici dès que des patients auront répondu.',
  'doctorDashboard.satisfaction.responses': 'Réponses',
  'doctorDashboard.satisfaction.chartLabel':
    'Résultats du questionnaire de satisfaction des patients pour ce mois-ci',
  'doctorDashboard.activity.emptyTitle': 'Aucune activité récente',
  'doctorDashboard.activity.emptyBody':
    'Les notes que vous signez, les ordonnances que vous émettez et les résultats qui vous sont transmis apparaissent ici.',
  'doctorDashboard.notifications.empty': 'Rien ne requiert votre attention.',
  'doctorDashboard.schedule.count': { one: '{count} rendez-vous', other: '{count} rendez-vous' },
  'doctorDashboard.schedule.upNext': 'Prochain',
  'doctorDashboard.schedule.emptyTitle': 'Aucun rendez-vous aujourd’hui',
  'doctorDashboard.schedule.emptyBody': 'Votre planning s’affichera ici.',
  'doctorDashboard.schedule.setAvailability': 'Définir mes disponibilités',
  'doctorDashboard.quick.newPrescription': 'Nouvelle ordonnance',
  'doctorDashboard.quick.newRecord': 'Nouveau dossier',
  'doctorDashboard.quick.orderLab': 'Prescrire une analyse',
  'doctorDashboard.quick.messagePatient': 'Écrire à un patient',
  'doctorDashboard.quick.openSchedule': 'Ouvrir le planning',
  'adminOverview.adminFallback': 'Administrateur',
  'adminOverview.attention': {
    one: '{count} élément requiert votre attention',
    other: '{count} éléments requièrent votre attention',
  },
  'adminOverview.emptyBody':
    'Choisissez les chiffres et les panneaux à afficher ici : indicateurs clés, file d’actions, santé de la plateforme, activité et inscriptions. Vous pouvez les modifier quand vous voulez.',
  'adminOverview.onboarding.title': 'Lancer la plateforme',
  'adminOverview.onboarding.description': 'Rien ne s’est encore passé ici.',
  'adminOverview.onboarding.inviteDoctor':
    '{link} : la vérification, la planification et la supervision commencent là.',
  'adminOverview.onboarding.inviteDoctorLink': 'Invitez votre premier médecin',
  'adminOverview.onboarding.reviewPermissions': '{link} avant toute connexion.',
  'adminOverview.onboarding.reviewPermissionsLink': 'Vérifiez la matrice des autorisations',
  'adminOverview.viewAll': 'Tout voir',
  'adminOverview.group.metrics': 'Indicateurs clés',
  'adminOverview.group.operations': 'Opérations',
  'adminOverview.group.platform': 'Plateforme',
  'adminOverview.group.activity': 'Activité',
  'adminOverview.widget.totalDoctors.title': 'Médecins au total',
  'adminOverview.widget.totalDoctors.description':
    'Médecins vérifiés, et combien attendent leur vérification.',
  'adminOverview.widget.totalPatients.title': 'Patients au total',
  'adminOverview.widget.totalPatients.description': 'Patients inscrits, et combien sont actifs.',
  'adminOverview.widget.appointmentsToday.title': 'Rendez-vous du jour',
  'adminOverview.widget.appointmentsToday.description':
    'Les rendez-vous du jour, et la part de la capacité du jour qu’ils occupent.',
  'adminOverview.widget.activeUsers.title': 'Utilisateurs actifs',
  'adminOverview.widget.activeUsers.description':
    'Qui utilise la plateforme en ce moment, mis à jour toutes les 15 secondes.',
  'adminOverview.widget.actionQueue.title': 'File d’actions de l’administrateur',
  'adminOverview.widget.actionQueue.description':
    'Vérifications, autorisations d’exercice arrivant à échéance, problèmes ouverts, rendez-vous bloqués et signalements de sécurité qui vous attendent.',
  'adminOverview.widget.funnel.title': 'Parcours des rendez-vous',
  'adminOverview.widget.funnel.description':
    'Rendez-vous demandés, confirmés et terminés sur les 7 derniers jours.',
  'adminOverview.widget.platformActivity.title': 'Activité de la plateforme',
  'adminOverview.widget.platformActivity.description':
    'Utilisateurs actifs par jour, rendez-vous pris et messages envoyés.',
  'adminOverview.widget.systemHealth.title': 'Santé du système',
  'adminOverview.widget.systemHealth.description':
    'L’état de chaque service de la plateforme, avec sa note d’incident.',
  'adminOverview.widget.storage.title': 'Stockage et utilisation',
  'adminOverview.widget.storage.description':
    'Stockage utilisé et licences occupées, par rapport à ce que prévoit l’offre.',
  'adminOverview.widget.adminActivity.title': 'Activité récente des administrateurs',
  'adminOverview.widget.adminActivity.description':
    'Les dernières actions des administrateurs, d’après le journal d’audit.',
  'adminOverview.widget.recentSignups.title': 'Inscriptions récentes',
  'adminOverview.widget.recentSignups.description': 'Les derniers comptes de médecins et de patients.',
  'adminOverview.pendingVerification': {
    one: '{count} en attente de vérification',
    other: '{count} en attente de vérification',
  },
  'adminOverview.activePatients': { one: '{count} actif', other: '{count} actifs' },
  'adminOverview.utilization': '{percent} % d’occupation',
  'adminOverview.activeUsers.hint': 'En direct · mis à jour toutes les 15 s',
  'adminOverview.adminActivity.description': 'D’après le journal d’audit.',
  'adminOverview.adminActivity.empty': 'Aucune activité d’administration enregistrée pour l’instant.',
  'adminOverview.signups.description': 'Les derniers comptes de médecins et de patients.',
  'adminOverview.signups.empty': 'Aucune inscription pour l’instant.',
  'adminOverview.funnel.window': '7 derniers jours',
  'adminOverview.funnel.empty':
    'Aucun rendez-vous sur les 7 derniers jours : aucun taux ne peut être calculé.',
  'adminOverview.funnel.rates': {
    one: '{cancelled} % annulés · {noShow} % d’absences, sur {count} rendez-vous',
    other: '{cancelled} % annulés · {noShow} % d’absences, sur {count} rendez-vous',
  },
  'adminOverview.activity.range7': '7 jours',
  'adminOverview.activity.range30': '30 jours',
  'adminOverview.activity.chartLabel': 'Activité de la plateforme dans le temps',
  'adminOverview.systemHealth.description': 'Services de la plateforme',
  'adminOverview.storage.plan': 'Offre {plan} · renouvellement le {date}',
  'adminOverview.storage.fallback': 'Marge de stockage et de licences.',
  'adminOverview.storage.manage': 'Gérer',
  'adminOverview.storage.storage': 'Stockage',
  'adminOverview.storage.used': '{used} Go utilisés sur {total} Go',
  'adminOverview.storage.seats': 'Licences',
  'adminOverview.storage.seatsUsed': '{used} licences utilisées sur {total}',
  'adminOverview.security.unavailableTitle': 'État de sécurité indisponible',
  'adminOverview.security.unavailableBody':
    'La plateforme n’a pas pu être vérifiée pour des événements de sécurité non résolus. Cela ne signifie pas qu’il n’y en a aucun.',
  'adminOverview.security.count': {
    one: '{count} alerte de sécurité non résolue',
    other: '{count} alertes de sécurité non résolues',
  },
  'adminOverview.security.critical': 'Critique',
  'adminOverview.security.warning': 'Avertissement',
  'adminOverview.security.investigate': 'Examiner',
  'adminOverview.security.investigateLabel': 'Examiner : {summary}',
  'staffHome.title.reception': 'Accueil',
  'staffHome.title.laboratory': 'Laboratoire',
  'staffHome.title.pharmacy': 'Pharmacie',
  'staffHome.signedInAs': 'Connecté en tant que {name}',
  'staffHome.availableHeading': 'Ce que vous pouvez faire ici',
  'staffHome.directory.description':
    'Recherchez un patient inscrit par son identifiant patient. Les identifiants sont masqués.',
  'staffHome.directory.open': 'Ouvrir l’annuaire des patients',
  'staffHome.account.title': 'Compte et sécurité',
  'staffHome.account.description':
    'Vos identifiants de connexion, mot de passe, authentification à deux facteurs et sessions.',
  'staffHome.account.open': 'Ouvrir Compte et sécurité',
  'staffHome.oversight.title': 'Supervision des rendez-vous',
  'staffHome.oversight.description':
    'Tous les rendez-vous de l’établissement : ce qui attend trop longtemps, les rappels et la réaffectation à un autre médecin.',
  'staffHome.oversight.open': 'Ouvrir la supervision des rendez-vous',
  'staffHome.catalogue.description':
    'Les analyses proposées par le laboratoire, avec prélèvement, contenant et paramètres.',
  'staffHome.catalogue.open': 'Ouvrir le catalogue des analyses',
  'staffHome.booking.title': 'Prise, report et annulation de rendez-vous pour un médecin',
  'staffHome.booking.description':
    'Seul le médecin titulaire de l’agenda peut le modifier. Prendre rendez-vous au nom d’un médecin exige une capacité serveur qui n’existe pas encore.',
  'staffHome.checkIn.title': 'Enregistrement et salle d’attente',
  'staffHome.checkIn.description':
    'La file et la salle d’attente ne sont pas encore reliées à des données en direct ; là où elles s’affichent, elles sont en lecture seule pour l’accueil. Seuls les administrateurs peuvent les modifier.',
  'staffHome.labOrders.title': 'Demandes d’analyse, saisie des résultats et suivi',
  'staffHome.labOrders.description':
    'Le serveur ne donne pas encore aux comptes du laboratoire l’accès aux demandes. Tant qu’il n’a pas défini sur quelles demandes un technicien peut travailler, la liste de travail, la saisie des résultats et l’avancement des demandes ne peuvent pas être proposés ici.',
  'staffHome.prescriptions.title': 'Consultation et délivrance des ordonnances',
  'staffHome.prescriptions.description':
    'Le serveur ne donne pas encore aux comptes de la pharmacie d’accès aux ordonnances : la file des ordonnances et la délivrance ne peuvent pas être proposées ici.',
  /* ── Appointments page ── */
  'appointmentStatus.scheduled': 'Planifié',
  'appointmentStatus.confirmed': 'Confirmé',
  'appointmentStatus.pending': 'En attente',
  'appointmentStatus.completed': 'Terminé',
  'appointmentStatus.cancelled': 'Annulé',
  'appointmentStatus.rescheduled': 'Déplacé',
  'appointmentStatus.noShow': 'Absent',
  'appointmentStatus.awaitingPatient': 'En attente du patient',
  'oversight.status.all': 'Tous les statuts',
  'appointmentDetail.title': 'Rendez-vous {reference}',
  'appointmentDetail.viewPatient': 'Voir le patient',
  'appointmentDetail.newPatient': 'Nouveau patient',
  'appointmentDetail.followUp': 'Suivi',
  'appointmentDetail.date': 'Date',
  'appointmentDetail.time': 'Heure',
  'appointmentDetail.visitType': 'Type de consultation',
  'appointmentDetail.department': 'Service',
  'appointmentDetail.doctor': 'Médecin',
  'appointmentDetail.reference': 'N° de rendez-vous',
  'appointmentDetail.visitReason': 'Motif de consultation',
  'appointmentDetail.notes': 'Remarques',
  'appointmentDetail.noNotes': 'Aucune remarque pour ce rendez-vous.',
  'appointmentDetail.attachments': 'Pièces jointes',
  'appointmentDetail.noAttachments':
    'Aucune pièce jointe : le téléversement arrivera avec le service de fichiers du serveur.',
  'appointmentDetail.sendMessage': 'Envoyer un message',
  'appointmentDetail.hospital': 'Hôpital',
  'appointmentDetail.hospitalNone': 'Aucun hôpital enregistré',
  'appointmentPriority.low': 'Basse',
  'appointmentPriority.normal': 'Normale',
  'appointmentPriority.high': 'Haute',
  'appointmentPriority.urgent': 'Urgente',
  'appointments.action.approve': 'Approuver',
  'appointments.action.reject': 'Refuser',
  'appointments.action.proposeSlots': 'Proposer d’autres horaires',
  'appointments.action.cancel': 'Annuler le rendez-vous',
  'appointments.action.reschedule': 'Déplacer',
  'appointments.action.complete': 'Marquer comme terminé',
  'appointments.action.noShow': 'Marquer comme absent',
  'appointments.page.caption': 'Examinez, décidez et gérez votre planning.',
  'appointments.page.newAppointment': 'Nouveau rendez-vous',
  'appointments.page.unresolvedTitle': 'Ce rendez-vous ne figure pas dans votre agenda',
  'appointments.page.unresolvedBody':
    'Aucun rendez-vous {reference} ne vous est visible. Il a peut-être été supprimé, ou le lien n’est plus à jour.',
  'appointments.page.searchLabel': 'Rechercher des rendez-vous',
  'appointments.page.searchPlaceholder': 'Patient, n° de dossier, n° de rendez-vous, téléphone…',
  'appointments.page.refresh': 'Actualiser',
  'appointments.page.refreshLabel': 'Actualiser les rendez-vous',
  'appointments.page.filtersCount': 'Filtres ({count})',
  'appointments.page.selected': {
    one: '{count} rendez-vous sélectionné',
    other: '{count} rendez-vous sélectionnés',
  },
  'appointments.page.exportSelected': 'Exporter la sélection',
  'appointments.page.clearSelection': 'Effacer la sélection',
  'appointments.page.tableCaption':
    'Rendez-vous avec patient, horaire, statut et priorité',
  'appointments.page.noMatchTitle': 'Aucun rendez-vous correspondant',
  'appointments.page.noMatchBody': 'Rien ne correspond à la recherche et aux filtres actuels.',
  'appointments.page.clearSearchAndFilters': 'Effacer la recherche et les filtres',
  'appointments.page.emptyTitle': 'Aucun rendez-vous pour l’instant',
  'appointments.page.emptyBody':
    'Les rendez-vous apparaissent ici lorsque des patients réservent auprès de vous.',
  'appointments.page.loadError': 'Impossible de charger les rendez-vous',
  'appointments.view.label': 'Affichage des rendez-vous',
  'appointments.view.list': 'Liste',
  'appointments.view.day': 'Jour',
  'appointments.view.week': 'Semaine',
  'appointments.view.month': 'Mois',
  'appointments.summary.today': 'Aujourd’hui',
  'appointments.summary.upcoming': 'À venir',
  'appointments.summary.completed': 'Terminés',
  'appointments.summary.cancelled': 'Annulés',
  'appointments.summary.pending': 'À approuver',
  'appointments.summary.rescheduled': 'Déplacés',
  'appointments.column.id': 'Identifiant',
  'appointments.column.patient': 'Patient',
  'appointments.column.mrn': 'N° de dossier',
  'appointments.column.date': 'Date',
  'appointments.column.time': 'Heure',
  'appointments.column.duration': 'Durée',
  'appointments.column.status': 'Statut',
  'appointments.column.priority': 'Priorité',
  'appointments.column.visitType': 'Type de consultation',
  'appointments.column.department': 'Service',
  'appointments.column.actions': 'Actions',
  'appointments.export.dateTime': 'Date et heure',
  'appointments.patient.femaleShort': 'F',
  'appointments.patient.maleShort': 'H',
  'appointments.patient.female': 'Femme',
  'appointments.patient.male': 'Homme',
  'appointments.patient.newBadge': 'Nouveau',
  'appointments.card.appointment': 'Rendez-vous',
  'appointments.card.when': 'Quand',
  'appointments.card.type': 'Type de consultation',
  'appointments.row.viewDetails': 'Voir le détail',
  'appointments.row.viewDetailsOf': 'Voir le détail de {reference}',
  'appointments.row.actionsFor': 'Actions pour {reference}',
  'appointments.row.moreActionsFor': 'Plus d’actions pour {reference}',
  'appointments.drawer.mrnLine': 'Dossier {mrn} · {id}',
  'appointments.filters.title': 'Filtrer les rendez-vous',
  'appointments.filters.allDoctors': 'Tous les médecins',
  'appointments.filters.allDepartments': 'Tous les services',
  'appointments.filters.fromDate': 'À partir du',
  'appointments.filters.toDate': 'Jusqu’au',
  'appointments.filters.allTypes': 'Tous les types',
  'appointments.filters.allPriorities': 'Toutes les priorités',
  'appointments.filters.newPatientsOnly': 'Nouveaux patients uniquement',
  'appointments.filters.followUpsOnly': 'Suivis uniquement',
  'appointments.filterChip.status': 'Statut : {value}',
  'appointments.filterChip.doctor': 'Médecin : {value}',
  'appointments.filterChip.department': 'Service : {value}',
  'appointments.filterChip.from': 'Du : {value}',
  'appointments.filterChip.to': 'Au : {value}',
  'appointments.filterChip.visitType': 'Type : {value}',
  'appointments.filterChip.priority': 'Priorité : {value}',
  'appointments.filterChip.newPatients': 'Nouveaux patients',
  'appointments.filterChip.followUps': 'Suivis',
  'appointments.calendar.more': { one: '+{count} autre', other: '+{count} autres' },
  'appointments.calendar.openDay': 'Ouvrir la vue du jour pour le {date}',
  'appointments.calendar.weekRange': '{start} – {end} {year}',
  'appointments.calendar.dayEmptyTitle': 'Aucun rendez-vous ce jour-là',
  'appointments.calendar.dayEmptyBody':
    'Les rendez-vous prévus à cette date apparaîtront sur la chronologie.',
  'appointments.dialog.rejectTitle': 'Refuser {reference} ?',
  'appointments.dialog.cancelTitle': 'Annuler {reference} ?',
  'appointments.dialog.notifiedWithReason':
    '{patient} recevra immédiatement une notification avec le motif.',
  'appointments.dialog.rejectConfirm': 'Refuser la demande',
  'appointments.dialog.completeTitle': 'Marquer {reference} comme terminé ?',
  'appointments.dialog.completeBody': 'La consultation sera enregistrée comme terminée.',
  'appointments.dialog.noShowTitle': 'Marquer {reference} comme absent ?',
  'appointments.dialog.noShowBody': 'L’absence de {patient} à ce rendez-vous sera enregistrée.',
  'appointments.reason.keep': 'Conserver le rendez-vous',
  'appointments.reason.label': 'Motif',
  'appointments.reason.placeholder': 'Choisissez un motif…',
  'appointments.reason.details': 'Précisions (facultatif)',
  'appointments.reason.detailsPlaceholder': 'Ce que le patient doit savoir…',
  'appointments.reason.other': 'Autre',
  'appointments.rejectReason.scheduleConflict': 'Conflit d’horaire',
  'appointments.rejectReason.outsideSpecialty': 'Hors de ma spécialité',
  'appointments.rejectReason.insufficientInformation': 'Informations insuffisantes',
  'appointments.rejectReason.patientUnreachable': 'Patient injoignable',
  'appointments.cancelReason.doctorUnavailable': 'Médecin indisponible',
  'appointments.cancelReason.patientRequested': 'Annulation demandée par le patient',
  'appointments.cancelReason.duplicate': 'Rendez-vous en double',
  'nav.section.account': 'Compte',

  // Shared states
  'state.loading': 'Chargement…',
  'state.error': 'Une erreur est survenue',
  'state.errorBody': 'Nous n’avons pas pu charger ces données. Veuillez réessayer.',
  'state.retry': 'Réessayer',
  'state.empty': 'Rien à afficher',
  'state.emptyBody': 'Il n’y a encore rien ici.',
  'state.noResults': 'Aucun résultat',
  'state.noResultsBody': 'Aucun élément ne correspond aux filtres actuels.',
  'state.offline': 'Vous semblez être hors ligne.',

  // Shared controls
  'ui.search': 'Rechercher',
  'ui.clearSearch': 'Effacer la recherche',
  'ui.filters': 'Filtres',
  'ui.activeFilters': 'Filtres actifs',
  'ui.clearFilters': 'Effacer les filtres',
  'ui.export': 'Exporter',
  'ui.close': 'Fermer',
  'ui.closeDialog': 'Fermer la boîte de dialogue',
  'ui.closePanel': 'Fermer le panneau',
  'ui.dismiss': 'Ignorer le message',
  'ui.cancel': 'Annuler',
  'ui.confirm': 'Confirmer',
  'ui.save': 'Enregistrer',
  'ui.saving': 'Enregistrement…',
  'ui.edit': 'Modifier',
  'ui.delete': 'Supprimer',
  'ui.add': 'Ajouter',
  'ui.required': 'Obligatoire',
  'ui.optional': 'Facultatif',
  'ui.select': 'Sélectionner…',
  'ui.selectAllRows': 'Sélectionner toutes les lignes',
  'ui.sortBy': 'Trier par',
  'ui.pagination': 'Pagination',
  'ui.previousPage': 'Page précédente',
  'ui.nextPage': 'Page suivante',
  'ui.rowsPerPage': 'Lignes par page',
  'ui.pageOf': 'Page {page} sur {total}',
  'ui.zoomIn': 'Zoom avant',
  'ui.zoomOut': 'Zoom arrière',

  // Multi-step flows
  'flow.stepOf': 'Étape {step} sur {total}',
  'flow.complete': 'terminée',
  'flow.current': 'en cours',
  'flow.locked': 'verrouillée',

  // Form validation
  'validation.required': 'Ce champ est obligatoire',
  'validation.email': 'Saisissez une adresse e-mail valide',
  'validation.minLength': 'Doit contenir au moins {count} caractères',
  'validation.passwordMismatch': 'Les mots de passe ne correspondent pas',
  'validation.selectOne': 'Choisissez une option',

  // Administrator invitation (ADR-035 §5)
  'invitation.title': 'Accepter votre invitation',
  'invitation.subtitle': 'Choisissez un mot de passe pour votre compte administrateur Medora.',
  'invitation.mfaNotice':
    'Les comptes administrateurs exigent une authentification à deux facteurs ; vous la configurerez à l’étape suivante.',
  'invitation.submitPassword': 'Continuer',
  'invitation.mfaTitle': 'Configurer l’authentification à deux facteurs',
  'invitation.mfaSubtitle':
    'Ajoutez cette clé à votre application d’authentification, puis saisissez le code affiché.',
  'invitation.secretLabel': 'Clé de configuration',
  'invitation.secretHelp':
    'Saisissez cette clé manuellement dans votre application d’authentification.',
  'invitation.recoveryLabel': 'Codes de récupération',
  'invitation.recoveryHelp':
    'Enregistrez-les maintenant : ils ne s’affichent qu’une fois et ne peuvent pas être récupérés.',
  'invitation.codeLabel': 'Saisissez le code à 6 chiffres',
  'invitation.submitCode': 'Activer le compte',
  'invitation.successTitle': 'Votre compte est actif',
  'invitation.successBody':
    'Connectez-vous avec votre e-mail, votre nouveau mot de passe et le code de votre application.',
  'invitation.successCta': 'Aller à la connexion',
  'invitation.error.token':
    'Ce lien d’invitation n’est plus valide. Demandez-en un nouveau à un administrateur.',
  'invitation.error.code': 'Ce code n’est pas valide. Vérifiez votre application et réessayez.',
  'invitation.error.taken': 'Un compte existe déjà avec cette adresse e-mail.',
  'invitation.error.weakPassword': 'Choisissez un mot de passe plus robuste.',
  'invitation.error.generic': 'Nous n’avons pas pu finaliser votre invitation. Veuillez réessayer.',

  /* ── Unread counts (plural; were concatenated before the Arabic foundation) ── */
  'shell.unreadCount': { one: '{count} non lu', other: '{count} non lus' },
  'shell.notificationsUnread': {
    one: 'Notifications ({count} non lu)',
    other: 'Notifications ({count} non lus)',
  },
  'shell.unreadNotificationsBadge': {
    one: '{count} non lu — Notifications',
    other: '{count} non lus — Notifications',
  },
  'errorPage.notFound.title': 'Page introuvable',
  'errorPage.notFound.description':
    'La page que vous cherchez n’existe pas ou a peut-être été déplacée.',
  'errorPage.routeError.code': 'Erreur',
  'errorPage.routeError.title': 'Impossible de charger cette page',
  'errorPage.routeError.description':
    'Une erreur s’est produite lors du chargement de cette page. Revenir au tableau de bord résout généralement le problème.',
  'errorPage.goToDashboard': 'Aller au tableau de bord',
  'appointments.toast.confirmed': '{reference} confirmé',
  'appointments.toast.declined': '{reference} refusé',
  'appointments.toast.cancelled': '{reference} annulé',
  'appointments.toast.completed': '{reference} marqué comme terminé',
  'appointments.toast.noShow': '{reference} marqué comme absent',
  'appointments.toast.exported': 'Rendez-vous exportés ({format})',
  'appointments.toast.exportedSelected': {
    one: '{count} rendez-vous exporté',
    other: '{count} rendez-vous exportés',
  },
  'appointments.toast.booked': 'Rendez-vous réservé',
  'publishedSlots.error.publishTitle': 'Aucun créneau n’a été publié',
  'publishedSlots.conflict.inSlot': 'Créneau {number} : {reason}',
  'publishedSlots.conflict.atTime': 'Le créneau de {time} : {reason}',
  'publishedSlots.conflict.pastMidnight':
    'Un créneau ne peut pas dépasser minuit dans le fuseau horaire de la clinique.',
  'publishedSlots.conflict.outsideHours':
    'Il est en dehors de vos horaires de travail ce jour-là, ou chevauche une pause.',
  'publishedSlots.conflict.outsideHoursHint':
    'Si vos horaires de travail couvrent déjà ce créneau, ouvrez-les et enregistrez-les à nouveau, puis réessayez.',
  'publishedSlots.conflict.timeOff': 'Il tombe pendant votre absence.',
  'publishedSlots.conflict.otherAppointment':
    'Il chevauche un autre de vos rendez-vous, temps tampon compris.',
  'publishedSlots.conflict.ownSlot': 'Il chevauche l’un de vos créneaux publiés.',
  'publishedSlots.conflict.withinRequest':
    'Deux créneaux de cette demande se chevauchent, temps tampon compris.',
  'publishedSlots.conflict.generic':
    'Il entre en conflit avec votre planning. Vérifiez vos absences et vos rendez-vous, puis réessayez.',
  'publishedSlots.error.employmentEnded':
    'Vous n’avez plus d’emploi actif dans cet hôpital : aucun créneau ne peut être publié.',
  'publishedSlots.error.reload': 'Recharger',
  'appointments.calendar.otherZone': 'heure de {zone}',
  'appointments.calendar.labelSeparator': ', ',
  /* ── Reschedule requests (ADR-049): the doctor’s and the desk’s queue ── */
  'nav.appointmentsRescheduleRequests': 'Demandes de déplacement',
  'route.rescheduleRequests': 'Demandes de déplacement',
  'rescheduleRequests.caption':
    'Les patients qui demandent, depuis l’application, à déplacer un rendez-vous à un autre horaire.',
  'rescheduleRequests.loading': 'Chargement des demandes de déplacement',
  'rescheduleRequests.error': 'Impossible de charger les demandes de déplacement',
  'rescheduleRequests.empty': 'Aucune demande de déplacement en attente',
  'rescheduleRequests.emptyHint':
    'Lorsqu’un patient demande depuis l’application à déplacer un rendez-vous, la demande apparaît ici.',
  'rescheduleRequests.listLabel': 'Demandes de déplacement en attente',
  'rescheduleRequests.unknownPatient': 'Rendez-vous {reference}',
  'rescheduleRequests.unavailable': 'Non disponible',
  'rescheduleRequests.zone.device':
    'Les heures sont celles du fuseau horaire de cet appareil : cette demande est arrivée sans celui de son hôpital.',
  'rescheduleRequests.field.current': 'Horaire actuel',
  'rescheduleRequests.field.requested': 'Horaire demandé',
  'rescheduleRequests.field.received': 'Reçue',
  'rescheduleRequests.field.note': 'Note du patient',
  'rescheduleRequests.requestedValue': '{time} · {minutes} min',
  'rescheduleRequests.status.pending': 'En attente',
  'rescheduleRequests.status.approved': 'Approuvée',
  'rescheduleRequests.status.rejected': 'Refusée',
  'rescheduleRequests.status.withdrawn': 'Retirée',
  'rescheduleRequests.status.superseded': 'Remplacée',
  'rescheduleRequests.status.expired': 'Expirée',
  'rescheduleRequests.forbidden.title': 'Vous ne pouvez pas consulter les demandes de déplacement ici',
  'rescheduleRequests.forbidden.body':
    'Votre compte n’a pas accès à cette file dans cet hôpital. Réessayer n’y changera rien ; demandez l’accès à un administrateur si vous en avez besoin.',
  'rescheduleRequests.forbidden.noHospital':
    'Votre compte n’est rattaché à l’accueil d’aucun hôpital : il n’y a donc aucune file à afficher. Demandez à un administrateur de rattacher votre compte à un hôpital.',
  'rescheduleRequests.approve': 'Approuver',
  'rescheduleRequests.approveLabel': 'Approuver la demande de déplacement de {patient}',
  'rescheduleRequests.reject': 'Refuser',
  'rescheduleRequests.rejectLabel': 'Refuser la demande de déplacement de {patient}',
  'rescheduleRequests.confirmApprove.title': 'Déplacer ce rendez-vous ?',
  'rescheduleRequests.confirmApprove.body':
    'Le rendez-vous de {patient} est déplacé au {requested}. Son horaire actuel est libéré.',
  'rescheduleRequests.confirmApprove.confirm': 'Approuver et déplacer',
  'rescheduleRequests.confirmApprove.keep': 'Pas maintenant',
  'rescheduleRequests.rejectDialog.title': 'Refuser cette demande de déplacement ?',
  'rescheduleRequests.rejectDialog.body':
    'Le rendez-vous reste à son horaire actuel. Votre motif est conservé avec la demande.',
  'rescheduleRequests.rejectDialog.reasonLabel': 'Motif',
  'rescheduleRequests.rejectDialog.reasonHint': 'Entre {min} et {max} caractères.',
  'rescheduleRequests.rejectDialog.reasonTooShort': 'Saisissez au moins {min} caractères.',
  'rescheduleRequests.rejectDialog.confirm': 'Refuser la demande',
  'rescheduleRequests.rejectDialog.cancel': 'Laisser en attente',
  'rescheduleRequests.slotTaken.title': 'L’horaire demandé n’est plus libre',
  'rescheduleRequests.slotTaken.body':
    'Ce créneau a été pris pendant que la demande attendait : le rendez-vous n’a donc pas été déplacé. La demande reste en attente ; refusez-la avec un motif pour que le patient puisse choisir un autre horaire.',
  'rescheduleRequests.toast.approved': 'Rendez-vous déplacé',
  'rescheduleRequests.toast.rejected': 'Demande refusée',
  'rescheduleRequests.toast.failed': 'La demande n’a pas été traitée',
  'rescheduleRequests.error.expired':
    'Cette demande a expiré : une demande ne peut être traitée que dans les 48 heures suivant son envoi. Rien n’a été modifié. La liste a été actualisée.',
  'rescheduleRequests.error.notPending':
    'Cette demande n’est plus en attente : le patient l’a retirée, le rendez-vous a changé, ou elle a déjà été traitée. La liste a été actualisée.',
  'rescheduleRequests.error.notFound':
    'Cette demande ne figure plus dans votre agenda. La liste a été actualisée.',
  'rescheduleRequests.error.notFoundDesk':
    'Cette demande ne figure plus dans la file de cet hôpital. La liste a été actualisée.',
  'rescheduleRequests.error.stale':
    'Le rendez-vous a changé pendant que vous décidiez. La liste a été actualisée ; réessayez.',
  'rescheduleRequests.error.generic': 'Rien n’a été modifié. Réessayez.',
  'rescheduleRequests.openAppointment': 'Ouvrir le rendez-vous {reference}',
  'rescheduleRequests.bookError.title': 'Impossible de charger votre agenda',
  'rescheduleRequests.bookError.body':
    'Les noms des patients et les horaires actuels s’affichent une fois l’agenda chargé. Vous pouvez tout de même traiter chaque demande.',
  'rescheduleRequests.bookError.retry': 'Réessayer',
  // Rendered on the same page: its Back button, a busy schedule, and the shared states.
  'timeOff.back': 'Retour aux rendez-vous',
  'appointments.error.scheduleBusy':
    'Votre planning est en cours de modification. Réessayez dans un instant.',
  'ui.retry': 'Réessayer',
  'ui.notConnected': 'Pas encore connecté',
  'ui.notConnectedBody':
    'Cette partie n’est pas disponible depuis le serveur Medora dans ce déploiement.',
  'ui.showingRange': 'Affichage de {from} à {to} sur {total}',
  'ui.pageNumber': 'Page {page}',
};
