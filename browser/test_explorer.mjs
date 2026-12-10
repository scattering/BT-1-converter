import test from 'node:test';
import assert from 'node:assert/strict';
import { axisValue, inverseAxis, intensityValue, patternSegments } from './explorer.mjs';
import { parsePattern } from './pattern-data.mjs';

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('axis transforms obey Bragg geometry and invert on the physical interval', () => {
  close(axisValue(60, 2, 'd'), 2);
  close(axisValue(60, 2, 'q'), Math.PI);
  for (const axis of ['twoTheta', 'd', 'q']) {
    for (const angle of [0.01, 35, 90, 179.9]) close(inverseAxis(axisValue(angle, 1.5406, axis), 1.5406, axis), angle);
  }
  assert.ok(Number.isNaN(axisValue(0, 2, 'd')));
  assert.ok(Number.isNaN(axisValue(180, 2, 'q')));
  assert.ok(Number.isNaN(inverseAxis(0.5, 2, 'd')));
  assert.ok(Number.isNaN(inverseAxis(-1, 2, 'q')));
  assert.ok(Number.isNaN(axisValue(30, 0, 'q')));
});

test('display scaling preserves negative linear intensities without inventing log values', () => {
  assert.equal(intensityValue(-7), -7);
  assert.equal(intensityValue(0, 'sqrt'), 0);
  assert.equal(intensityValue(9, 'sqrt'), 3);
  assert.equal(intensityValue(100, 'log'), 2);
  assert.ok(Number.isNaN(intensityValue(-1, 'sqrt')));
  assert.ok(Number.isNaN(intensityValue(0, 'log')));
  assert.ok(Number.isNaN(intensityValue(-1, 'log')));
  assert.ok(Number.isNaN(intensityValue(Infinity)));
});

test('explicit validity gaps and nonfinite observations split traces and retain isolated points', () => {
  const pattern = { angles: [10, 11, 12, 13, 14, 15], intensity: [1, 2, 3, NaN, 5, 6], valid: [true, false, true, true, true, 0] };
  assert.deepEqual(patternSegments(pattern), [[[10, 1]], [[12, 3]], [[14, 5]]]);
});

test('log and square-root display gaps do not alter original pattern values', () => {
  const pattern = Object.freeze({
    angles: Object.freeze([10, 11, 12, 13, 14]), intensity: Object.freeze([1, -4, 0, 100, 10000]), valid: Object.freeze([true, true, true, true, true]),
  });
  assert.deepEqual(patternSegments(pattern, { scale: 'log' }), [[[10, 0]], [[13, 2], [14, 4]]]);
  assert.deepEqual(patternSegments(pattern, { scale: 'sqrt' }), [[[10, 1]], [[12, 0], [13, 10], [14, 100]]]);
  assert.deepEqual(pattern.intensity, [1, -4, 0, 100, 10000]);
});

test('imported omitted bins keep inferred drawing breaks without deleting measurements', () => {
  const [pattern] = parsePattern('10 1 1\n10.05 2 1\n10.15 3 1\n10.20 4 1', { name: 'gapped.dat' });
  assert.deepEqual(patternSegments(pattern), [[[10, 1], [10.05, 2]], [[10.15, 3], [10.20, 4]]]);
  assert.equal(pattern.angles.length, 4);
  assert.deepEqual(pattern.valid, [true, true, true, true]);
});

test('known pattern wavelengths remain independent of the calculation override on d and Q axes', () => {
  const pattern = { angles: [60], intensity: [10], wavelength: 2 };
  close(patternSegments(pattern, { axis: 'd', wavelength: 1 })[0][0][0], 2);
  close(patternSegments(pattern, { axis: 'q', wavelength: 1 })[0][0][0], Math.PI);
  const unknown = { ...pattern, wavelength: null };
  close(patternSegments(unknown, { axis: 'd', wavelength: 1 })[0][0][0], 1);
  close(patternSegments(unknown, { axis: 'q', wavelength: 1 })[0][0][0], 2 * Math.PI);
});
