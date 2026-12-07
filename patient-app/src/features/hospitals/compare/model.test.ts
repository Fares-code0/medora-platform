import {
  filterComparisons,
  groupByHospital,
  sortComparisons,
  type DiscoveryRow,
  type HospitalComparison,
} from './model';

/**
 * Compare Hospitals — the pure rules.
 *
 * Pins how doctor rows fold into hospitals (earliest slot with that
 * doctor's name, smallest distance, doctor count, coverage), how the two
 * display filters combine, and that sorting is deterministic: missing
 * values last, ties broken by name then id, locale collation, the input
 * never mutated.
 */

const PLACE = { name: 'Main', addressLine1: '1 Street', city: 'Amman' };

function row(overrides: Partial<DiscoveryRow> & { id: string }): DiscoveryRow {
  return {
    hospital: { id: 'H1', name: 'Alpha' },
    location: PLACE,
    doctorName: `Dr ${overrides.id}`,
    specialty: 'Cardiology',
    distanceKm: null,
    nextSlot: null,
    covered: null,
    ...overrides,
  };
}

function hospital(overrides: Partial<HospitalComparison> & { id: string }): HospitalComparison {
  return {
    name: overrides.id,
    place: null,
    distanceKm: null,
    nextSlot: null,
    doctorCount: 1,
    covered: null,
    ...overrides,
  };
}

const slot = (startsAt: string) => ({ startsAt, timezone: 'Asia/Amman', doctorName: 'Dr X' });

describe('groupByHospital', () => {
  it('folds several doctors into one hospital, in first-appearance order', () => {
    const grouped = groupByHospital([
      row({ id: 'D1', hospital: { id: 'H2', name: 'Beta' } }),
      row({ id: 'D2', hospital: { id: 'H1', name: 'Alpha' } }),
      row({ id: 'D3', hospital: { id: 'H2', name: 'Beta' } }),
    ]);
    expect(grouped.map((h) => h.id)).toEqual(['H2', 'H1']);
    expect(grouped[0]?.doctorCount).toBe(2);
    expect(grouped[1]?.doctorCount).toBe(1);
  });

  it('takes the earliest slot, carrying that doctor’s name', () => {
    const [h] = groupByHospital([
      row({
        id: 'D1',
        doctorName: 'Dr Late',
        nextSlot: { startsAt: '2030-01-02T09:00:00.000Z', timezone: 'UTC' },
      }),
      row({
        id: 'D2',
        doctorName: 'Dr Early',
        nextSlot: { startsAt: '2030-01-01T09:00:00.000Z', timezone: 'UTC' },
      }),
      row({ id: 'D3', doctorName: 'Dr None', nextSlot: null }),
    ]);
    expect(h?.nextSlot).toEqual({
      startsAt: '2030-01-01T09:00:00.000Z',
      timezone: 'UTC',
      doctorName: 'Dr Early',
    });
  });

  it('compares slots as instants, not as strings', () => {
    // 10:00+03:00 is 07:00Z, earlier than 09:00Z although it sorts later as text.
    const [h] = groupByHospital([
      row({ id: 'D1', nextSlot: { startsAt: '2030-01-01T09:00:00.000Z', timezone: 'UTC' } }),
      row({
        id: 'D2',
        doctorName: 'Dr Offset',
        nextSlot: { startsAt: '2030-01-01T10:00:00+03:00', timezone: 'Asia/Amman' },
      }),
    ]);
    expect(h?.nextSlot?.doctorName).toBe('Dr Offset');
  });

  it('keeps a slot found only on a later row, and null when no row has one', () => {
    const [withSlot] = groupByHospital([
      row({ id: 'D1' }),
      row({ id: 'D2', nextSlot: { startsAt: '2030-01-01T09:00:00.000Z', timezone: 'UTC' } }),
    ]);
    expect(withSlot?.nextSlot?.doctorName).toBe('Dr D2');
    const [none] = groupByHospital([row({ id: 'D1' }), row({ id: 'D2' })]);
    expect(none?.nextSlot).toBeNull();
  });

  it('takes the smallest reported distance, ignoring missing ones', () => {
    const [h] = groupByHospital([
      row({ id: 'D1', distanceKm: 7 }),
      row({ id: 'D2', distanceKm: null }),
      row({ id: 'D3', distanceKm: 3.5 }),
    ]);
    expect(h?.distanceKm).toBe(3.5);
    const [none] = groupByHospital([row({ id: 'D1' }), row({ id: 'D2' })]);
    expect(none?.distanceKm).toBeNull();
  });

  it('is covered if any row says so, uncovered if rows only say false, null if none know', () => {
    expect(
      groupByHospital([
        row({ id: 'D1', covered: false }),
        row({ id: 'D2', covered: true }),
        row({ id: 'D3', covered: null }),
      ])[0]?.covered,
    ).toBe(true);
    expect(
      groupByHospital([row({ id: 'D1', covered: null }), row({ id: 'D2', covered: true })])[0]
        ?.covered,
    ).toBe(true);
    expect(
      groupByHospital([row({ id: 'D1', covered: false }), row({ id: 'D2', covered: null })])[0]
        ?.covered,
    ).toBe(false);
    expect(
      groupByHospital([row({ id: 'D1', covered: null }), row({ id: 'D2', covered: null })])[0]
        ?.covered,
    ).toBeNull();
  });

  it('uses the first non-null place', () => {
    const later = { name: 'Annex', addressLine1: '9 Road', city: 'Zarqa' };
    const [h] = groupByHospital([
      row({ id: 'D1', location: null }),
      row({ id: 'D2', location: later }),
      row({ id: 'D3', location: PLACE }),
    ]);
    expect(h?.place).toEqual(later);
  });

  it('returns nothing for no rows', () => {
    expect(groupByHospital([])).toEqual([]);
  });
});

describe('filterComparisons', () => {
  const list = [
    hospital({ id: 'a', nextSlot: slot('2030-01-01T09:00:00Z'), covered: true }),
    hospital({ id: 'b', nextSlot: slot('2030-01-01T09:00:00Z'), covered: false }),
    hospital({ id: 'c', nextSlot: null, covered: true }),
    hospital({ id: 'd', nextSlot: null, covered: null }),
  ];
  const ids = (items: HospitalComparison[]) => items.map((h) => h.id);

  it('keeps everything with no filter on', () => {
    expect(ids(filterComparisons(list, { availableOnly: false, coveredOnly: false }))).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('availableOnly drops hospitals with no confirmed slot', () => {
    expect(ids(filterComparisons(list, { availableOnly: true, coveredOnly: false }))).toEqual([
      'a',
      'b',
    ]);
  });

  it('coveredOnly keeps only hospitals known to be covered', () => {
    expect(ids(filterComparisons(list, { availableOnly: false, coveredOnly: true }))).toEqual([
      'a',
      'c',
    ]);
  });

  it('combines both filters', () => {
    expect(ids(filterComparisons(list, { availableOnly: true, coveredOnly: true }))).toEqual(['a']);
  });
});

describe('sortComparisons', () => {
  const ids = (items: HospitalComparison[]) => items.map((h) => h.id);

  it('nextAvailable: earliest first, hospitals with no slot last', () => {
    const sorted = sortComparisons(
      [
        hospital({ id: 'none', name: 'A' }),
        hospital({ id: 'late', name: 'B', nextSlot: slot('2030-03-01T09:00:00Z') }),
        hospital({ id: 'early', name: 'C', nextSlot: slot('2030-01-01T09:00:00Z') }),
      ],
      'nextAvailable',
      'en',
    );
    expect(ids(sorted)).toEqual(['early', 'late', 'none']);
  });

  it('name: orders by the locale’s collation', () => {
    const sorted = sortComparisons(
      [
        hospital({ id: '1', name: 'banana' }),
        hospital({ id: '2', name: 'Apple' }),
        hospital({ id: '3', name: 'cherry' }),
      ],
      'name',
      'en',
    );
    expect(ids(sorted)).toEqual(['2', '1', '3']);
  });

  it('name: works for Arabic names', () => {
    const sorted = sortComparisons(
      [
        hospital({ id: '1', name: 'مستشفى ياسمين' }),
        hospital({ id: '2', name: 'مستشفى الأمل' }),
        hospital({ id: '3', name: 'مستشفى بدر' }),
      ],
      'name',
      'ar',
    );
    expect(ids(sorted)).toEqual(['2', '3', '1']);
  });

  it('distance: nearest first, unknown distances last', () => {
    const sorted = sortComparisons(
      [
        hospital({ id: 'null', name: 'A' }),
        hospital({ id: 'far', name: 'B', distanceKm: 20 }),
        hospital({ id: 'near', name: 'C', distanceKm: 0 }),
      ],
      'distance',
      'en',
    );
    expect(ids(sorted)).toEqual(['near', 'far', 'null']);
  });

  it('breaks ties by name, then by id', () => {
    const same = slot('2030-01-01T09:00:00Z');
    const sorted = sortComparisons(
      [
        hospital({ id: 'z', name: 'Same', nextSlot: same }),
        hospital({ id: 'b', name: 'Same', nextSlot: same }),
        hospital({ id: 'm', name: 'Alpha', nextSlot: same }),
      ],
      'nextAvailable',
      'en',
    );
    expect(ids(sorted)).toEqual(['m', 'b', 'z']);
  });

  it('does not mutate its input and is stable across repeated calls', () => {
    const input = [
      hospital({ id: '3', name: 'C', distanceKm: 1 }),
      hospital({ id: '1', name: 'A', distanceKm: 1 }),
      hospital({ id: '2', name: 'B', distanceKm: null }),
    ];
    const snapshot = [...input];
    const first = sortComparisons(input, 'distance', 'en');
    const second = sortComparisons(input, 'distance', 'en');
    expect(input).toEqual(snapshot);
    expect(first).not.toBe(input);
    expect(ids(first)).toEqual(['1', '3', '2']);
    expect(ids(second)).toEqual(ids(first));
    expect(ids(sortComparisons([...input].reverse(), 'distance', 'en'))).toEqual(ids(first));
  });
});
