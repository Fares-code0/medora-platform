/**
 * Which of the patient's own data a message needs (Medora AI, ADR-050
 * amendment of 2026-12-12).
 *
 * A **unified** patient thread attaches no patient data by default. For
 * each message this deterministic, server-side classifier decides which
 * of the three approved categories — appointments, lab-test status,
 * insurance on file — the message is actually asking about, and only those
 * are read (and audited) for that turn. It never grants anything: the
 * patient-only check, thread ownership and the session's own-record
 * resolution (`PatientSelfScopeService`) still run independently before
 * any row is read, and an unlinked account still gets nothing.
 *
 * ## Conservative by construction
 *
 * The failure modes are chosen to be private:
 *
 * - A topic word alone is not enough. "What is a CBC test?" or "Is an MRI
 *   covered by insurance?" is general — nothing is attached. A category
 *   counts only when a first-person or own-record cue sits near it ("my
 *   test", "do I have an appointment", "am I covered", "موعدي",
 *   "عندي تحليل", "next appointment", "results ready").
 * - A relative's or a friend's record ("my son's test", "موعد ابني")
 *   attaches **nothing**: the caller's own record does not answer it.
 * - Ambiguous own-data requests ("what's my status?", "شو عندي؟") attach
 *   **nothing**; the prompt tells the model to ask which category is meant.
 * - A short follow-up ("when is it?", "ومتى؟") reuses only the categories
 *   of the immediately preceding question, never all of them.
 * - A missed question (false negative) costs the patient an answer that
 *   asks them to be specific; it never costs them data they did not ask
 *   to share. A false positive attaches one approved category the message
 *   did not strictly need — never results, records or anything outside
 *   the patient-facing layer, which the reader cannot even select.
 *
 * ## How it reads text
 *
 * The same normalisation as the red-flag pre-check (`normalizeForRedFlags`:
 * NFKC, lower case, Arabic diacritics and tatweel removed, hamza / alef /
 * ta-marbuta / alef-maqsura folded). Then, per token:
 *
 * - **Latin** — exact vocabulary, plus a bounded edit distance against the
 *   long anchor words, so "appointmnet", "insurence" and "labratory" match
 *   while short words never drift ("test" is exact only).
 * - **Arabic** — clitics are peeled off (و / ف, ب / ل / ك, ال / لل, and a
 *   pronoun suffix), a stripped first-person suffix ("موعدي", "تحاليلنا")
 *   is itself an own-record cue, and a feminine ت is tried as ة
 *   ("زيارتي" → زياره).
 * - **Arabizi** — the common transliterations (maw3ed, ta7lil, ta2meen).
 *
 * Mixed-language messages work because both vocabularies and both cue
 * sets are applied to every message.
 *
 * ## Known limits
 *
 * It is a vocabulary classifier, not a language model. It will miss
 * paraphrases that name no category at all ("is everything sorted for
 * Thursday?") — those get the ask-which answer if they carry an own-data
 * cue, a general answer otherwise — and dialect words not listed below.
 * `patient-ai-intent.spec.ts` holds the corpus that pins its behaviour in
 * both languages.
 */

import { normalizeForRedFlags } from './patient-ai-red-flags';

export const PATIENT_DATA_CATEGORIES = ['appointments', 'tests', 'insurance'] as const;
export type PatientDataCategory = (typeof PATIENT_DATA_CATEGORIES)[number];

export interface PatientIntent {
  /** The categories to read for this turn, in canonical order. Empty = attach nothing. */
  readonly categories: readonly PatientDataCategory[];
  /** Asks about the patient's own data without saying which: attach nothing, ask. */
  readonly ambiguous: boolean;
  /** The categories were carried over from the previous question (a short follow-up). */
  readonly carriedOver: boolean;
}

const GENERAL: PatientIntent = { categories: [], ambiguous: false, carriedOver: false };

/** How many tokens may separate an own-record cue from the category word it qualifies. */
const CUE_WINDOW = 3;
/** A follow-up is short; a long message without a category is a new question. */
const FOLLOW_UP_MAX_TOKENS = 8;
/** A question word refers back only when almost nothing else is said ("when?", "which doctor?"). */
const BARE_QUESTION_MAX_TOKENS = 2;

// ── Vocabulary ────────────────────────────────────────────────────────

/** Latin tokens matched exactly. */
const LATIN_EXACT: Readonly<Record<PatientDataCategory, readonly string[]>> = {
  appointments: [
    'appointment',
    'appointments',
    'appt',
    'appts',
    'booking',
    'bookings',
    'booked',
    'rebook',
    'reservation',
    'reservations',
    'visit',
    'visits',
    'consultation',
    'consultations',
    'checkup',
    'checkups',
    'reschedule',
    'rescheduled',
    // Arabizi
    'maw3ed',
    'maw3id',
    'mw3d',
    'mawa3ed',
    'mi3ad',
    'me3ad',
    'ma3ad',
    '7agz',
    '7ajz',
    'hagz',
    'hajz',
  ],
  tests: [
    'test',
    'tests',
    'lab',
    'labs',
    'laboratory',
    'bloodwork',
    'analysis',
    'analyses',
    'sample',
    'samples',
    'specimen',
    'specimens',
    'result',
    'results',
    'cbc',
    // Arabizi
    'ta7lil',
    'ta7leel',
    'ta7alil',
    'ta7aleel',
    'tahlil',
    'tahleel',
    'tahaleel',
    'fa7s',
    'fahs',
    'fo7osat',
    'mo5tabar',
    'mukhtabar',
    'natiga',
    'nateega',
    'nateeja',
  ],
  insurance: [
    'insurance',
    'insured',
    'insurer',
    'insurers',
    'coverage',
    'covered',
    'copay',
    'copayment',
    'deductible',
    'preauthorization',
    'preapproval',
    // Arabizi
    'ta2meen',
    'ta2min',
    'tameen',
    'ta2meeni',
  ],
};

/** Latin bigrams, for words a hyphen or a space splits. */
const LATIN_BIGRAMS: Readonly<Record<PatientDataCategory, readonly string[]>> = {
  appointments: ['check up', 'follow up', 'doctor visit'],
  tests: ['blood work', 'blood test', 'lab work', 'x ray'],
  insurance: ['co pay', 'health plan'],
};

/** Long Latin words that tolerate typos: [anchor, max edit distance]. */
const LATIN_FUZZY: Readonly<Record<PatientDataCategory, readonly (readonly [string, number])[]>> =
  {
    appointments: [
      ['appointment', 2],
      ['appointments', 2],
      ['reservation', 2],
      ['consultation', 2],
      ['booking', 1],
    ],
    tests: [
      ['laboratory', 2],
      ['results', 1],
      ['analysis', 1],
      ['specimen', 1],
    ],
    insurance: [
      ['insurance', 2],
      ['coverage', 1],
      ['deductible', 2],
    ],
  };

/** Arabic stems, written normally and normalised at load. */
const ARABIC_STEMS_SOURCE: Readonly<Record<PatientDataCategory, readonly string[]>> = {
  appointments: [
    'موعد',
    'مواعيد',
    'ميعاد',
    'معاد',
    'حجز',
    'حجوز',
    'زيارة',
    'زيار',
    'كشف',
    'استشارة',
    'مراجعة',
  ],
  tests: ['تحليل', 'تحاليل', 'فحص', 'فحوص', 'مختبر', 'معمل', 'نتيجة', 'نتائج', 'عينة'],
  insurance: ['تأمين', 'بوليصة', 'تغطية', 'مغطى'],
};

// ── Own-record cues ──────────────────────────────────────────────────

/** Single Latin tokens that make a nearby category the patient's own. */
const LATIN_OWN_TOKENS = new Set(['my', 'our', 'mine', "i'm", 'im', "i've", 'ive']);
/** Two-token Latin cues ("do i", "i have"), matched on adjacent tokens. */
const LATIN_OWN_PAIRS = new Set([
  'do i',
  'did i',
  'have i',
  'am i',
  'will i',
  'was i',
  'i have',
  'i had',
  'i got',
  'i booked',
  'i made',
  'i did',
  'i took',
  'for me',
  'for us',
]);
/**
 * Words that say "a record exists": next appointment, results ready. A bare
 * date is not one: "is the lab open today?" is a general question.
 */
const LATIN_RECORD_TOKENS = new Set([
  'next',
  'upcoming',
  'scheduled',
  'pending',
  'status',
  'ready',
]);
/** Generic-advice openers whose "I" is anyone ("how do I book…", "should I fast…"). */
const LATIN_GENERIC_OPENERS = /\b(how|what|when|where|why) (do|can|should|would|could) i\b|\b(do i need|should i|can i|could i)\b/g;

/** Arabic own-record tokens (normalised). `لي` is weak: it must touch the category word. */
const ARABIC_OWN_TOKENS_SOURCE = ['عندي', 'لدي', 'عندنا', 'لدينا', 'تبعي', 'حقي', 'خاصتي', 'عندى'];
const ARABIC_WEAK_OWN_TOKENS_SOURCE = ['لي', 'الي'];
/** First-person past verbs that imply the patient's own record ("حجزت", "سويت تحليل"). */
const ARABIC_OWN_VERBS_SOURCE = ['حجزت', 'سويت', 'عملت', 'أخذت', 'سجلت', 'عملنا', 'حجزنا'];
const ARABIC_RECORD_TOKENS_SOURCE = [
  'القادم',
  'القادمة',
  'الجاي',
  'الجاية',
  'حالة',
  'وضع',
  'جاهز',
  'جاهزة',
  'طلعت',
  'طلع',
  'صدرت',
  'ظهرت',
];
const ARABIZI_OWN_TOKENS = new Set(['3andi', '3ndy', '3andy', '3ndi']);

/**
 * Relatives and friends. "My son's test" is about someone else, so the
 * caller's own record is not what it asks for (and is all the reader can
 * ever return): that mention of a category never counts.
 */
const LATIN_OTHER_PERSON =
  /^(mother|mom|mum|mama|father|dad|parents?|wife|husband|spouse|partner|son|daughter|child|children|kids?|baby|brother|sister|friend|grandmother|grandma|grandfather|grandpa|aunt|uncle|cousin|neighbou?r)('?s)?'?$/;
const ARABIC_OTHER_PERSON_SOURCE = [
  'أمي',
  'والدتي',
  'أبي',
  'أبوي',
  'والدي',
  'زوجي',
  'زوجتي',
  'مرتي',
  'ابني',
  'ولدي',
  'ابنتي',
  'بنتي',
  'طفلي',
  'طفلتي',
  'أخي',
  'أخوي',
  'أختي',
  'صديقي',
  'صديقتي',
];

// ── Ambiguity and follow-up cues ─────────────────────────────────────

const LATIN_AMBIGUOUS = [
  /\bmy (status|info|information|details|data|account|profile|updates?|stuff|things|file|case)\b/,
  /\banything (new )?for me\b/,
  /\bwhat do i have\b/,
  /\bwhat'?s (pending|new) for me\b/,
  /\b(check|look up|pull up|show me) my\b/,
  /\bwhat do you know about me\b/,
  /\bany updates? for me\b/,
  /\bis mine\b/,
];
const ARABIC_AMBIGUOUS_SOURCE = [
  'حالتي',
  'معلوماتي',
  'بياناتي',
  'تفاصيلي',
  'حسابي',
  'ملفي',
  'شو عندي',
  'ايش عندي',
  'وش عندي',
  'ماذا لدي',
  'ماذا عندي',
  'شي جديد',
  'اي جديد',
  'تحديثاتي',
];

const LATIN_FOLLOW_UP = new Set([
  'it',
  'its',
  "it's",
  'that',
  'this',
  'those',
  'these',
  'they',
  'them',
  'one',
  'there',
  'also',
  'else',
  'again',
  'time',
  'date',
  'and',
  'then',
  'about',
]);
/**
 * Question words open new questions too ("How do I treat a fever?"), so on
 * their own they are a follow-up only in a bare question.
 */
const LATIN_QUESTION = new Set(['when', 'where', 'what', 'which', 'why', 'how']);
const ARABIC_QUESTION_SOURCE = ['متى', 'وين', 'أين', 'فين', 'كم', 'كيف', 'ليش', 'لماذا'];
const ARABIC_FOLLOW_UP_SOURCE = [
  'هو',
  'هي',
  'هذا',
  'هذه',
  'ذلك',
  'تلك',
  'ذاك',
  'الساعة',
  'الوقت',
  'التاريخ',
  'وماذا',
  'وايش',
  'وشو',
  'أيضا',
  'كمان',
  'طيب',
  'عنه',
  'عنها',
];

// ── Normalised tables (built once) ──────────────────────────────────

function norm(word: string): string {
  return normalizeForRedFlags(word).trim();
}

const ARABIC_STEMS: Readonly<Record<PatientDataCategory, ReadonlySet<string>>> = Object.fromEntries(
  PATIENT_DATA_CATEGORIES.map((category) => [
    category,
    new Set(ARABIC_STEMS_SOURCE[category].map(norm)),
  ]),
) as unknown as Record<PatientDataCategory, ReadonlySet<string>>;

const ARABIC_OWN_TOKENS = new Set(ARABIC_OWN_TOKENS_SOURCE.map(norm));
const ARABIC_WEAK_OWN_TOKENS = new Set(ARABIC_WEAK_OWN_TOKENS_SOURCE.map(norm));
const ARABIC_OWN_VERBS = new Set(ARABIC_OWN_VERBS_SOURCE.map(norm));
const ARABIC_RECORD_TOKENS = new Set(ARABIC_RECORD_TOKENS_SOURCE.map(norm));
const ARABIC_OTHER_PERSON = new Set(ARABIC_OTHER_PERSON_SOURCE.map(norm));
const ARABIC_AMBIGUOUS = ARABIC_AMBIGUOUS_SOURCE.map(norm);
const ARABIC_FOLLOW_UP = new Set(ARABIC_FOLLOW_UP_SOURCE.map(norm));
const ARABIC_QUESTION = new Set(ARABIC_QUESTION_SOURCE.map(norm));

const ARABIC_LETTER = /[؀-ۿ]/;

// ── Token analysis ───────────────────────────────────────────────────

interface TokenReading {
  readonly categories: ReadonlySet<PatientDataCategory>;
  /** The token itself marks the patient's own record (a first-person suffix). */
  readonly ownSuffix: boolean;
}

/**
 * The Arabic readings of one token: the token, and the token with its
 * clitics peeled off. A stripped `ي` / `نا` suffix is first person.
 */
function arabicCandidates(token: string): { readonly stem: string; readonly own: boolean }[] {
  const out: { stem: string; own: boolean }[] = [{ stem: token, own: false }];
  const prefixed = new Set<string>([token]);

  // Prefixes: an optional و / ف, then an optional ب / ل / ك, then an optional ال.
  for (const a of ['', 'و', 'ف']) {
    if (!token.startsWith(a)) continue;
    const t1 = token.slice(a.length);
    for (const b of ['', 'ب', 'ل', 'ك']) {
      if (!t1.startsWith(b)) continue;
      const t2 = t1.slice(b.length);
      prefixed.add(t2);
      if (t2.startsWith('ال')) prefixed.add(t2.slice(2));
      // ل + ال contracts to لل ("للتحليل").
      if (b === 'ل' && t2.startsWith('ل')) prefixed.add(t2.slice(1));
    }
  }

  for (const base of prefixed) {
    if (base.length < 2) continue;
    out.push({ stem: base, own: false });
    for (const [suffix, own] of [
      ['ي', true],
      ['نا', true],
      ['ه', false],
      ['ها', false],
      ['هم', false],
      ['كم', false],
      ['ك', false],
    ] as const) {
      if (!base.endsWith(suffix) || base.length - suffix.length < 3) continue;
      const stem = base.slice(0, -suffix.length);
      out.push({ stem, own });
      // A feminine noun keeps its ة as ت before a suffix: زيارتي → زياره.
      if (stem.endsWith('ت')) out.push({ stem: `${stem.slice(0, -1)}ه`, own });
      if (stem.endsWith('ات')) out.push({ stem: stem.slice(0, -2), own });
    }
    if (base.endsWith('ات') && base.length > 4) out.push({ stem: base.slice(0, -2), own: false });
  }

  return out;
}

function readToken(token: string): TokenReading {
  const categories = new Set<PatientDataCategory>();
  let ownSuffix = false;

  if (ARABIC_LETTER.test(token)) {
    for (const { stem, own } of arabicCandidates(token)) {
      for (const category of PATIENT_DATA_CATEGORIES) {
        if (ARABIC_STEMS[category].has(stem)) {
          categories.add(category);
          if (own) ownSuffix = true;
        }
      }
    }
    return { categories, ownSuffix };
  }

  for (const category of PATIENT_DATA_CATEGORIES) {
    if (LATIN_EXACT[category].includes(token)) {
      categories.add(category);
      continue;
    }
    if (token.length >= 6) {
      for (const [anchor, max] of LATIN_FUZZY[category]) {
        if (Math.abs(anchor.length - token.length) <= max && editDistance(token, anchor) <= max) {
          categories.add(category);
          break;
        }
      }
    }
  }
  // "ta2meeni"-style Arabizi possessive.
  if (categories.size > 0 && /^(maw3ed|ta7alil|ta2meen|ta7lil)i$/.test(token)) ownSuffix = true;

  return { categories, ownSuffix };
}

/** Optimal-string-alignment distance (Damerau–Levenshtein with adjacent swaps). */
export function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, d[i - 2]![j - 2]! + 1);
      }
      d[i]![j] = best;
    }
  }
  return d[a.length]![b.length]!;
}

interface Analysis {
  readonly tokens: readonly string[];
  readonly text: string;
  /** Category → token positions. */
  readonly hits: ReadonlyMap<PatientDataCategory, readonly number[]>;
  /** Positions that are own-record cues (strong or record words). */
  readonly cues: readonly number[];
  /** Positions of the weak Arabic `لي`, which only counts when adjacent. */
  readonly weakCues: readonly number[];
  /** Categories whose own token carried a first-person suffix. */
  readonly suffixed: ReadonlySet<PatientDataCategory>;
  /** A category was named, but as someone else's ("my son's test"). */
  readonly aboutOther: boolean;
}

/**
 * Whether the category word at `at` belongs to someone else: "my son's
 * [test]", "[results] for my son", "[نتيجة] تحليل ابني", "[موعد] لابني".
 * A nearer "my" wins ("my wife and my [appointment]").
 */
function isAnotherPersons(tokens: readonly string[], at: number): boolean {
  for (let i = at - 1; i >= Math.max(1, at - CUE_WINDOW); i--) {
    if (LATIN_OWN_TOKENS.has(tokens[i]!)) break;
    if (LATIN_OTHER_PERSON.test(tokens[i]!) && isPossessive(tokens[i - 1])) return true;
  }
  for (let i = at + 1; i <= Math.min(tokens.length - 1, at + CUE_WINDOW); i++) {
    if (tokens[i] === 'for' && isPossessive(tokens[i + 1])) {
      return LATIN_OTHER_PERSON.test(tokens[i + 2] ?? '');
    }
  }
  // Arabic puts the owner after the noun, at most one noun apart.
  return [tokens[at + 1], tokens[at + 2]].some(
    (token, offset) =>
      token !== undefined &&
      (ARABIC_OTHER_PERSON.has(token) || ARABIC_OTHER_PERSON.has(token.replace(/^ل/, ''))) &&
      (offset === 0 || readToken(tokens[at + 1]!).categories.size > 0),
  );
}

function isPossessive(token: string | undefined): boolean {
  return token === 'my' || token === 'our';
}

function analyse(message: string): Analysis {
  const text = normalizeForRedFlags(message).replace(/\s+/g, ' ');
  const tokens = text.trim() === '' ? [] : text.trim().split(' ');

  // Neutralise generic-advice openers before looking for "do i" / "can i".
  const neutral = ` ${text.trim()} `.replace(LATIN_GENERIC_OPENERS, (match) =>
    match.replace(/\bi\b/, '_'),
  );
  const neutralTokens = neutral.trim() === '' ? [] : neutral.trim().split(' ');

  const hits = new Map<PatientDataCategory, number[]>();
  const suffixed = new Set<PatientDataCategory>();
  let aboutOther = false;
  const add = (category: PatientDataCategory, index: number, ownSuffix = false) => {
    // A first-person suffix ("تحليلي") settles whose it is.
    if (!ownSuffix && isAnotherPersons(tokens, index)) {
      aboutOther = true;
      return;
    }
    const list = hits.get(category) ?? [];
    list.push(index);
    hits.set(category, list);
  };

  tokens.forEach((token, index) => {
    const reading = readToken(token);
    for (const category of reading.categories) {
      add(category, index, reading.ownSuffix);
      if (reading.ownSuffix) suffixed.add(category);
    }
    const next = tokens[index + 1];
    if (next !== undefined) {
      const pair = `${token} ${next}`;
      for (const category of PATIENT_DATA_CATEGORIES) {
        if (LATIN_BIGRAMS[category].includes(pair)) add(category, index + 1);
      }
    }
  });

  const cues: number[] = [];
  const weakCues: number[] = [];
  neutralTokens.forEach((token, index) => {
    const next = neutralTokens[index + 1];
    if (
      LATIN_OWN_TOKENS.has(token) ||
      LATIN_RECORD_TOKENS.has(token) ||
      ARABIZI_OWN_TOKENS.has(token)
    ) {
      cues.push(index);
    }
    // A two-word cue counts from its second word ("i had | a blood test").
    if (next !== undefined && LATIN_OWN_PAIRS.has(`${token} ${next}`)) cues.push(index + 1);
    if (ARABIC_LETTER.test(token)) {
      const bare = token.replace(/^[وف]/, '');
      const previousToken = neutralTokens[index - 1];
      if (
        // "التأمين الخاص بي" — of mine.
        (token === 'بي' && previousToken !== undefined && /^(ال)?خاص(ه)?$/.test(previousToken)) ||
        ARABIC_OWN_TOKENS.has(token) ||
        ARABIC_OWN_TOKENS.has(bare) ||
        ARABIC_OWN_VERBS.has(token) ||
        ARABIC_OWN_VERBS.has(bare) ||
        ARABIC_RECORD_TOKENS.has(token) ||
        ARABIC_RECORD_TOKENS.has(bare)
      ) {
        cues.push(index);
      } else if (ARABIC_WEAK_OWN_TOKENS.has(token) || ARABIC_WEAK_OWN_TOKENS.has(bare)) {
        weakCues.push(index);
      }
    }
  });

  return { tokens, text, hits, cues, weakCues, suffixed, aboutOther };
}

/**
 * The categories in this message that are clearly about the patient's own
 * record. An own category's words are themselves cues for their
 * neighbours, so a list after one "my" ("my appointments, tests and
 * insurance") is read whole — still only within the window, word by word.
 */
function ownCategories(analysis: Analysis): PatientDataCategory[] {
  const own = new Set<PatientDataCategory>();
  const cues = [...analysis.cues];
  let grew = true;
  while (grew) {
    grew = false;
    for (const category of PATIENT_DATA_CATEGORIES) {
      if (own.has(category)) continue;
      const positions = analysis.hits.get(category);
      if (positions === undefined) continue;
      const isOwn =
        analysis.suffixed.has(category) ||
        positions.some(
          (at) =>
            cues.some((cue) => Math.abs(cue - at) <= CUE_WINDOW) ||
            analysis.weakCues.some((cue) => Math.abs(cue - at) <= 1),
        );
      if (isOwn) {
        own.add(category);
        cues.push(...positions);
        grew = true;
      }
    }
  }
  return PATIENT_DATA_CATEGORIES.filter((category) => own.has(category));
}

function isAmbiguous(analysis: Analysis): boolean {
  const padded = ` ${analysis.text.trim()} `;
  return (
    LATIN_AMBIGUOUS.some((pattern) => pattern.test(padded)) ||
    ARABIC_AMBIGUOUS.some((phrase) => padded.includes(` ${phrase} `) || padded.includes(` و${phrase} `))
  );
}

function isFollowUp(analysis: Analysis): boolean {
  if (analysis.tokens.length === 0 || analysis.tokens.length > FOLLOW_UP_MAX_TOKENS) return false;
  const bare = analysis.tokens.length <= BARE_QUESTION_MAX_TOKENS;
  return analysis.tokens.some((token) => {
    if (LATIN_FOLLOW_UP.has(token) || (bare && LATIN_QUESTION.has(token))) return true;
    if (!ARABIC_LETTER.test(token)) return false;
    return [token, token.replace(/^[وف]/, '')].some(
      (word) => ARABIC_FOLLOW_UP.has(word) || (bare && ARABIC_QUESTION.has(word)),
    );
  });
}

/**
 * Classifies one patient message.
 *
 * `previous` is the patient's immediately preceding message in the same
 * thread, if any: a short follow-up may reuse its categories — only its
 * own, read directly, never carried further back.
 */
export function classifyPatientIntent(message: string, previous?: string): PatientIntent {
  const analysis = analyse(message);
  const own = ownCategories(analysis);
  if (own.length > 0) return { categories: own, ambiguous: false, carriedOver: false };

  // "And my son's appointment?" is not a follow-up about the caller's own.
  if (analysis.aboutOther) return GENERAL;

  // A category named without an own-record cue in a short follow-up
  // ("and the blood test?") counts when the previous question was personal.
  if (previous !== undefined && isFollowUp(analysis)) {
    const before = ownCategories(analyse(previous));
    if (before.length > 0) {
      const named = PATIENT_DATA_CATEGORIES.filter((category) => analysis.hits.has(category));
      return {
        categories: named.length > 0 ? named : before,
        ambiguous: false,
        carriedOver: true,
      };
    }
  }

  if (isAmbiguous(analysis)) return { categories: [], ambiguous: true, carriedOver: false };

  return GENERAL;
}
