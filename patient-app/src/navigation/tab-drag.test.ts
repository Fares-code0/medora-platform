import { capsuleXForFinger, indexAtX, shouldClaimDrag, withAlpha } from './tab-drag';

// Five items, 60 wide, in a 300 wide track.
const LTR = [0, 60, 120, 180, 240].map((x) => ({ x, width: 60 }));
// The same row mirrored by RTL: index 0 has the largest x.
const RTL = [240, 180, 120, 60, 0].map((x) => ({ x, width: 60 }));

describe('shouldClaimDrag', () => {
  it('does not claim at exactly 10 points, claims just beyond', () => {
    expect(shouldClaimDrag(10, 0)).toBe(false);
    expect(shouldClaimDrag(-10, 0)).toBe(false);
    expect(shouldClaimDrag(10.5, 0)).toBe(true);
    expect(shouldClaimDrag(-11, 2)).toBe(true);
  });

  it('does not claim a vertical-dominant or diagonal move', () => {
    expect(shouldClaimDrag(20, 40)).toBe(false);
    expect(shouldClaimDrag(20, 14)).toBe(false); // 20 < 1.5 * 14
    expect(shouldClaimDrag(30, 20)).toBe(false); // exactly 1.5x is not enough
    expect(shouldClaimDrag(31, 20)).toBe(true);
  });
});

describe('indexAtX', () => {
  it('finds the containing item, with [x, x + width) boundaries', () => {
    expect(indexAtX(0, LTR)).toBe(0);
    expect(indexAtX(59.9, LTR)).toBe(0);
    expect(indexAtX(60, LTR)).toBe(1);
    expect(indexAtX(150, LTR)).toBe(2);
    expect(indexAtX(299, LTR)).toBe(4);
  });

  it('clamps to the nearest item beyond either end', () => {
    expect(indexAtX(-40, LTR)).toBe(0);
    expect(indexAtX(500, LTR)).toBe(4);
  });

  it('works on a mirrored (RTL) layout, where index 0 is on the right', () => {
    expect(indexAtX(270, RTL)).toBe(0);
    expect(indexAtX(150, RTL)).toBe(2);
    expect(indexAtX(10, RTL)).toBe(4);
    expect(indexAtX(-40, RTL)).toBe(4);
    expect(indexAtX(500, RTL)).toBe(0);
  });

  it('skips unmeasured items and returns null when nothing is measured', () => {
    expect(indexAtX(10, [])).toBeNull();
    expect(indexAtX(10, [undefined, undefined])).toBeNull();
    expect(indexAtX(10, [undefined, { x: 60, width: 60 }])).toBe(1);
  });
});

describe('capsuleXForFinger', () => {
  it('centres the capsule under the finger', () => {
    expect(capsuleXForFinger(150, 56, 300)).toBe(122);
  });

  it('clamps inside the track at both ends', () => {
    expect(capsuleXForFinger(5, 56, 300)).toBe(0);
    expect(capsuleXForFinger(-100, 56, 300)).toBe(0);
    expect(capsuleXForFinger(295, 56, 300)).toBe(244);
    expect(capsuleXForFinger(900, 56, 300)).toBe(244);
  });

  it('never goes negative when the capsule is wider than the track', () => {
    expect(capsuleXForFinger(50, 400, 300)).toBe(0);
  });
});

describe('withAlpha', () => {
  it('converts 6 and 3 digit hex, and leaves other formats alone', () => {
    expect(withAlpha('#ffffff', 0.92)).toBe('rgba(255, 255, 255, 0.92)');
    expect(withAlpha('#1b1b1e', 0.72)).toBe('rgba(27, 27, 30, 0.72)');
    expect(withAlpha('#fff', 0.5)).toBe('rgba(255, 255, 255, 0.5)');
    expect(withAlpha('rgb(1, 2, 3)', 0.5)).toBe('rgb(1, 2, 3)');
  });
});
