// Locks in the rotation-direction conventions verified against the backend
// during the 2026-12-18 audit (AUDIT.md "Verified correct"). Backend facts
// (django_picasa common/open_img_oriented.py):
//   'cw'  -> +90 deg -> PIL ROTATE_90  -> visually counter-clockwise (CSS -90)
//   'ccw' -> -90 deg -> PIL ROTATE_270 -> visually clockwise         (CSS +90)
//   preview_url renders the proposal snapped to the nearest of (90, -90, 180).
// This mapping has been found backwards once before (image #170), so any
// change here should be re-checked against real server-rendered images.
import { describe, it, expect } from 'vitest';
import {
  snapToDirection, directionToAngle, defaultAngle, angleToDirection,
  currentDirection, directionLabel,
} from './rotationReviewTool';

describe('snapToDirection (must match backend snap_to_canonical_rotation)', () => {
  it.each([
    [90, 'cw'], [80, 'cw'], [100, 'cw'], [-270, 'cw'],
    [270, 'ccw'], [-90, 'ccw'], [-80, 'ccw'],
    [180, '180'], [-180, '180'], [200, '180'],
  ])('%s deg -> %s', (degrees, expected) => {
    expect(snapToDirection(degrees)).toBe(expected);
  });
});

describe('directionToAngle (CSS rotation the backend applies for each word)', () => {
  it('maps the backend words to their visual CSS rotation', () => {
    expect(directionToAngle('cw')).toBe(-90);
    expect(directionToAngle('ccw')).toBe(90);
    expect(directionToAngle('180')).toBe(180);
    expect(directionToAngle('none')).toBe(0);
  });

  it('round-trips through angleToDirection', () => {
    for (const d of ['cw', 'ccw', '180', 'none']) {
      expect(angleToDirection(directionToAngle(d))).toBe(d);
    }
  });
});

describe('tile state', () => {
  const rows = [90, 270, 180, 95.5, -88].map((deg, i) => ({ id: i, proposed_rotation_degrees: deg }));

  it('starts every tile at the original orientation ("none")', () => {
    for (const row of rows) {
      expect(currentDirection(row, -defaultAngle(row))).toBe('none');
    }
  });

  it('cycles through all four orientations in 90-degree steps and wraps', () => {
    const row = rows[0];
    let visualDeg = -defaultAngle(row);
    const seen = [];
    for (let step = 0; step < 4; step++) {
      visualDeg += 90; // the "rotate clockwise" button (handleCycleDirection forward=false)
      seen.push(currentDirection(row, visualDeg));
    }
    expect(new Set(seen)).toEqual(new Set(['cw', 'ccw', '180', 'none']));
    expect(seen[3]).toBe('none');
  });

  it('a visual clockwise quarter-turn from original is sent as the backend word "ccw"', () => {
    const row = rows[0];
    const visualDeg = -defaultAngle(row) + 90;
    expect(currentDirection(row, visualDeg)).toBe('ccw');
    expect(directionLabel('ccw')).toBe('Clockwise');
  });
});
