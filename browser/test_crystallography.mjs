import assert from 'node:assert/strict';
import test from 'node:test';
import { SPACE_GROUPS, resolveSpaceGroup, constrainCell, reciprocalMetric,
  isSystematicallyAbsent, reflectionOrbit, calculateReflections } from './crystallography.mjs';

const near = (actual, expected, tolerance = 1e-11) => assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);
const calculate = (overrides = {}) => calculateReflections({ spaceGroup: 'P 1', cell: [5,5,5,90,90,90], wavelength: 2, minTwoTheta: 0, maxTwoTheta: 150, ...overrides });
const rowFor = (result, hkl) => result.rows.find(row => row.hkl.join(',') === hkl.join(','));

test('all 230 types and 530 Hall settings have complete rational operations', () => {
  assert.equal(SPACE_GROUPS.length, 530);
  assert.equal(new Set(SPACE_GROUPS.map(g => g.number)).size, 230);
  for (const group of SPACE_GROUPS) {
    assert.equal(resolveSpaceGroup(group.id), group);
    assert.ok(group.operations.some(op => op.join(',') === '1,0,0,0,1,0,0,0,1,0,0,0'));
    assert.ok(group.operations.every(op => op.length === 12 && op.every(Number.isInteger)));
  }
  assert.equal(resolveSpaceGroup(225).operations.length, 192);
});

test('symbols, explicit settings and defaults resolve unambiguously', () => {
  assert.equal(resolveSpaceGroup('P 2_1/c').id, 'hall:81');
  assert.equal(resolveSpaceGroup('P 1 1 21/a').id, 'hall:84');
  assert.equal(resolveSpaceGroup(227).choice, '1');
  assert.equal(resolveSpaceGroup('227:2').id, 'hall:526');
  assert.equal(resolveSpaceGroup('R −3 m').choice, 'H');
  assert.equal(resolveSpaceGroup('R -3 m:R').id, 'hall:459');
  assert.equal(resolveSpaceGroup('P 63/m c m').number, 193);
  for (const invalid of ['', 0, 231, 'hall:531', 'P banana', '225:R', '1:']) assert.throws(() => resolveSpaceGroup(invalid));
});

test('conventional cell constraints follow selected axes and crystal system', () => {
  const initial = [4,5,6,70,80,100];
  assert.deepEqual(constrainCell(initial, 'P 1'), initial);
  assert.deepEqual(constrainCell(initial, 'P 21/c'), [4,5,6,90,80,90]);
  assert.deepEqual(constrainCell(initial, 'P 1 1 21/a'), [4,5,6,90,90,100]);
  assert.deepEqual(constrainCell(initial, '14:a1'), [4,5,6,70,90,90]);
  assert.deepEqual(constrainCell(initial, 'P n m a'), [4,5,6,90,90,90]);
  assert.deepEqual(constrainCell(initial, 'P 4/m m m'), [4,4,6,90,90,90]);
  assert.deepEqual(constrainCell(initial, 'P 63/m m c'), [4,4,6,90,90,120]);
  assert.deepEqual(constrainCell(initial, 'R -3 m:H'), [4,4,6,90,90,120]);
  assert.deepEqual(constrainCell(initial, 'R -3 m:R'), [4,4,4,70,70,70]);
  assert.deepEqual(constrainCell(initial, 'F m -3 m'), [4,4,4,90,90,90]);
  assert.deepEqual(initial, [4,5,6,70,80,100]);
});

test('FCC positions and powder multiplicities agree with analytic cubic values', () => {
  const result = calculate({ spaceGroup: 'F m -3 m' });
  assert.deepEqual(result.rows.slice(0,5).map(r => r.hkl), [[1,1,1],[2,0,0],[2,2,0],[3,1,1],[2,2,2]]);
  assert.deepEqual(result.rows.slice(0,5).map(r => r.multiplicity), [8,6,12,24,8]);
  for (const row of result.rows) {
    const n = row.h**2 + row.k**2 + row.l**2;
    near(row.d, 5 / Math.sqrt(n));
    near(row.q, 2*Math.PI/row.d);
    near(row.twoTheta, 360/Math.PI * Math.asin(1/row.d));
    assert.equal(Math.abs(row.h % 2), Math.abs(row.k % 2));
    assert.equal(Math.abs(row.k % 2), Math.abs(row.l % 2));
  }
  assert.ok(!rowFor(result, [1,0,0]));
  const all = calculate({ spaceGroup: 225, includeForbidden: true });
  assert.equal(rowFor(all, [1,0,0]).allowed, false);
  assert.equal(all.limits.allowedFamilies, result.rows.length);
  assert.equal(all.rows.length, all.limits.allowedFamilies + all.limits.forbiddenFamilies);
});

test('screw, glide and diamond-space-group absences use full symmetry', () => {
  for (const hkl of [[0,1,0],[1,0,1],[2,0,1]]) assert.equal(isSystematicallyAbsent(hkl, 'P 21/c'), true);
  for (const hkl of [[0,2,0],[1,0,0],[1,0,2]]) assert.equal(isSystematicallyAbsent(hkl, 'P 21/c'), false);
  for (const hkl of [[0,0,1],[1,1,1]]) assert.equal(isSystematicallyAbsent(hkl, 'P 63/m m c'), true);
  for (const hkl of [[0,0,2],[1,0,1],[1,1,2]]) assert.equal(isSystematicallyAbsent(hkl, 'P 63/m m c'), false);
  assert.equal(isSystematicallyAbsent([2,0,0], 'F d -3 m'), true);
  for (const hkl of [[1,1,1],[2,2,0],[4,0,0],[2,2,2]]) assert.equal(isSystematicallyAbsent(hkl, 'F d -3 m'), false);
  // Diamond's 222 cancellation requires its atomic motif. It is not an Fd-3m
  // general-position absence and must remain visible in a positions-only tool.
  assert.ok(rowFor(calculate({ spaceGroup: 'F d -3 m' }), [2,2,2]));
});

test('rhombohedral settings have distinct indices but equivalent physical lines', () => {
  const aR = 4.3, alphaR = 73, cosine = Math.cos(alphaR*Math.PI/180);
  const aH = aR*Math.sqrt(2*(1-cosine)), cH = aR*Math.sqrt(3*(1+2*cosine));
  const hex = calculate({spaceGroup:'R -3 m:H', cell:[aH,aH,cH,90,90,120]});
  const rhom = calculate({spaceGroup:'R -3 m:R', cell:[aR,aR,aR,alphaR,alphaR,alphaR]});
  assert.equal(hex.rows.length, rhom.rows.length);
  for (let index = 0; index < hex.rows.length; index++) {
    near(hex.rows[index].d, rhom.rows[index].d);
    assert.equal(hex.rows[index].multiplicity, rhom.rows[index].multiplicity);
  }
  assert.equal(isSystematicallyAbsent([0,0,1], 'R -3 m:H'), true);
  assert.equal(isSystematicallyAbsent([0,0,1], 'R -3 m:R'), false);
  assert.ok(hex.rows.every(({h,k,l}) => (-h+k+l)%3 === 0));
});

test('triclinic metric agrees with independently calculated Gemmi reference values', () => {
  const result = calculate({cell:[4.3,5.4,6.5,71,82,76], maxTwoTheta:170});
  // Gemmi 0.7.4 UnitCell.calculate_d, independent of the JS metric inversion.
  near(rowFor(result,[1,2,3]).d, 1.881274955351799);
  near(rowFor(result,[2,-1,1]).d, 1.6965077895157596);
  near(rowFor(result,[0,0,1]).d, 6.132532174808595);
});

test('powder coincidences preserve inequivalent families without double counting Friedel pairs', () => {
  const result = calculate({maxTwoTheta:25});
  assert.equal(result.rows.length, 3);
  assert.deepEqual(result.rows.map(r => r.hkl), [[1,0,0],[0,1,0],[0,0,1]]);
  for (const row of result.rows) { near(row.d,5); assert.equal(row.multiplicity,2); }
  assert.equal(reflectionOrbit([1,2,3],225).length,48);
  assert.equal(reflectionOrbit([1,0,0],225).length,6);
});

test('skew cells retain reflections with cancellation between reciprocal components', () => {
  const result = calculate({cell:[10,10,10,90,90,10],wavelength:2,maxTwoTheta:40});
  const row = rowFor(result,[3,3,0]);
  assert.ok(row, 'A fixed orthogonal reciprocal-axis cutoff would miss 330');
  near(row.d, 10*Math.cos(5*Math.PI/180)/3);
  assert.deepEqual(result.limits.hklBounds,[3,3,3]);
  assert.equal(result.limits.truncated,false);
});

test('angle filtering includes boundaries and excludes the zero reflection', () => {
  const angle = 360/Math.PI*Math.asin(0.2);
  const result = calculate({minTwoTheta:angle,maxTwoTheta:angle+0.01});
  assert.equal(result.rows.length,3);
  assert.ok(result.rows.every(r => r.h || r.k || r.l));
});

test('invalid input and costly searches fail explicitly instead of truncating', () => {
  for (const cell of [[0,5,5,90,90,90],[4,5,6,20,20,100],[4,5,6,0,90,90],[4,5,6,1e-6,90,90],[NaN,5,5,90,90,90]]) assert.throws(() => calculate({cell}));
  assert.throws(() => reciprocalMetric([1,2,3]), /six finite/);
  for (const wavelength of [0,-1,NaN,Infinity,'1.5']) assert.throws(() => calculate({wavelength}));
  for (const limits of [{minTwoTheta:-1},{maxTwoTheta:180},{minTwoTheta:100,maxTwoTheta:90},{minTwoTheta:NaN}]) assert.throws(() => calculate(limits));
  assert.throws(() => calculate({includeForbidden:'yes'}));
  assert.throws(() => calculate({cell:[100,100,100,90,90,90]}), /HKL candidates/);
  assert.throws(() => isSystematicallyAbsent([0,0,0.1],1), /integers/);
});
