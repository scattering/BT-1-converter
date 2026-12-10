import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePattern, patternsFromResult, MAX_PATTERN_POINTS } from './pattern-data.mjs';

const csv = 'two_theta_deg,intensity,sigma,valid,contributions\n10,-12.5,2.5,1,2\n10.05,0,0,0,0\n10.1,nan,nan,0,0\n10.15,30,3,1,1\n';
const esdRecord = pairs => pairs.flatMap(pair => pair.map(value => String(value).padStart(8))).join('').padEnd(80);
const bank = (number, start, step, pairs, extraPadding = '') => [
  `BANK ${number} ${pairs.length} ${Math.ceil(pairs.length / 5)} CONST ${start} ${step} 0 0 ESD`,
  ...Array.from({ length: Math.ceil(pairs.length / 5) }, (_, i) => {
    const row = esdRecord(pairs.slice(i * 5, i * 5 + 5));
    return extraPadding && i === Math.ceil(pairs.length / 5) - 1 ? row.slice(0, pairs.slice(i * 5).length * 16) + extraPadding : row;
  }),
].join('\n');
const savedFile = (name, text) => ({ name, blob: new Blob([text]) });
const metadata = wavelengths => JSON.stringify({ inputs: wavelengths.map(wavelength => ({ header: { wavelength } })) });

test('converter CSV retains original precision, negative intensities, masks and zero-weight gaps', () => {
  const [pattern] = parsePattern(csv, { name: 'scan.csv', wavelength: 1.5403 });
  assert.equal(pattern.name, 'scan.csv');
  assert.equal(pattern.wavelength, 1.5403);
  assert.deepEqual(pattern.angles, [10, 10.05, 10.1, 10.15]);
  assert.deepEqual(pattern.intensity, [-12.5, 0, NaN, 30]);
  assert.deepEqual(pattern.sigma, [2.5, 0, NaN, 3]);
  assert.deepEqual(pattern.valid, [true, false, false, true]);
  assert.equal(pattern.format, 'CSV');
});

test('numeric and quoted-header CSV support finite D exponents and reordered columns', () => {
  const [numeric] = parsePattern('10,-2D1,2\n10.1,3,0');
  assert.deepEqual(numeric.intensity, [-20, 3]);
  assert.deepEqual(numeric.valid, [true, false]);
  const [named] = parsePattern('"sigma","intensity","two_theta_deg"\n"2","-3","10"\n1,4,11');
  assert.deepEqual(named.angles, [10, 11]);
  assert.deepEqual(named.intensity, [-3, 4]);
});

test('plain XY imports no invented uncertainty; XYE preserves signed observations and sigma-zero gaps', () => {
  const [xy] = parsePattern('\uFEFF# header\r\n2theta intensity\r\n10 -3\r\n11 4\r\n');
  assert.equal(xy.sigma, null);
  assert.equal(xy.wavelength, null);
  assert.deepEqual(xy.valid, [true, true]);
  assert.equal(xy.format, 'XY');
  const [xye] = parsePattern('! comment\n10 -3 2\n11 0 0\n12 4 3\n');
  assert.deepEqual(xye.valid, [true, false, true]);
  assert.deepEqual(xye.sigma, [2, 0, 3]);
  assert.equal(xye.format, 'XYE');
});

test('FullProf XYDATA recognizes exporter headers and retains irregular coordinates', () => {
  const text = 'XYDATA BT1 converter, FullProf Ins=10\n! two_theta_deg intensity sigma\nINTER 1 1 0 0\n! Invalid CSV bins omitted: 2\n10 -3 2\n10.05 4 2\n10.2 6 3\n';
  const [pattern] = parsePattern(text, { name: 'scan.dat' });
  assert.equal(pattern.format, 'FullProf XYDATA');
  assert.deepEqual(pattern.angles, [10, 10.05, 10.2]);
  assert.deepEqual(pattern.intensity, [-3, 4, 6]);
  assert.deepEqual(pattern.breakBefore, [false, false, true]);
  assert.deepEqual(pattern.valid, [true, true, true]);
  assert.match(pattern.description, /inferred for drawing only/);
});

test('coordinate gap inference neither inserts data nor alters the input validity mask', () => {
  const [pattern] = parsePattern('10 1\n10.05 2\n10.25 3\n10.30 4');
  assert.deepEqual(pattern.breakBefore, [false, false, true, false]);
  assert.deepEqual(pattern.valid, [true, true, true, true]);
  assert.equal(pattern.angles.length, 4);
  assert.deepEqual(parsePattern('10 1\n10.05 2\n10.1 3')[0].breakBefore, [false, false, false]);
});

test('unsupported FullProf scaling, absent INTER and malformed data fail explicitly', () => {
  for (const text of [
    'XYDATA title\nINTER 2 1 0 0\n10 2 1',
    'XYDATA title\n10 2 1',
    'XYDATA title\nINTER 1 1 0 0\nINTER 1 1 0 0\n10 2 1',
    'XYDATA title\nINTER 1 1 0 0\n10 2',
    'XYDATA title\nINTER 1 1 0 0\n10 2 1\n11 wrong 1',
  ]) assert.throws(() => parsePattern(text), /INTER|three columns|finite number/);
});

test('GSAS CONST ESD uses centidegrees and declared point count, retaining zero-weight endpoints', () => {
  const pairs = [[0, 0], [-4, 2], [6, 3], [8, 4], [9, 5], [0, 0]];
  const text = 'BT1 title\nInstrument parameter file: bt1.prm\n# note\n' + bank(1, 1000, 5, pairs);
  const [pattern] = parsePattern(text, { name: 'scan.gsas', wavelength: 2.0787 });
  assert.deepEqual(pattern.angles, [10, 10.05, 10.1, 10.15, 10.2, 10.25]);
  assert.deepEqual(pattern.intensity, [0, -4, 6, 8, 9, 0]);
  assert.deepEqual(pattern.valid, [false, true, true, true, true, false]);
  assert.equal(pattern.bank, 1);
  assert.equal(pattern.wavelength, 2.0787);
  const [legacyPadding] = parsePattern(bank(1, 1000, 5, [[3, 2]], '       0'.repeat(8)));
  assert.deepEqual(legacyPadding.angles, [10]);
});

test('multi-bank GSAS returns separate labeled patterns and never joins angle grids', () => {
  const patterns = parsePattern('title\n' + bank(1, 1000, 5, [[2, 1], [3, 2]]) + '\n' + bank(7, 2000, 10, [[4, 2]]), { name: 'many.gsas' });
  assert.equal(patterns.length, 2);
  assert.deepEqual(patterns.map(p => p.name), ['many.gsas · bank 1', 'many.gsas · bank 7']);
  assert.deepEqual(patterns.map(p => p.angles), [[10, 10.05], [20]]);
});

test('GSAS rejects unsupported bank types, inconsistent records, missing data and malformed widths', () => {
  const good = bank(1, 1000, 5, [[3, 2]]);
  const bad = [
    good.replace('CONST', 'TOF'), good.replace('ESD', 'STD'),
    good.replace('BANK 1 1 1', 'BANK 1 1 2'),
    good.replace('1000 5 0 0', '1000 0 0 0'),
    good.replace('1000 5 0 0', '1000 5 1 0'),
    'BANK 1 1 1 CONST 1000 5 0 0 ESD',
    good.replace('       3', '********'), good + 'bad',
    good + '\n' + good,
    `BANK 1 ${MAX_PATTERN_POINTS + 1} 40001 CONST 1000 5 0 0 ESD`,
    bank(1, 1000, 5, [[3, -2]]),
  ];
  for (const text of bad) assert.throws(() => parsePattern(text), /GSAS|sigma/);
  assert.throws(() => parsePattern('title only', { name: 'scan.gsas' }), /BANK/);
});

test('nonfinite, out-of-order, duplicate and malformed observations do not get silently repaired', () => {
  const cases = [
    ['10 1\n10 2', /strictly increasing/], ['11 1\n10 2', /strictly increasing/],
    ['10 1\nInfinity 2', /finite number/], ['10 NaN', /finite number/],
    ['10 2 -1', /sigma/], ['10 2 0', /no valid/],
    ['10 2\n11 3 2', /inconsistent/], ['10 2 1 extra', /columns/],
    ['two_theta_deg,intensity,sigma,valid\n10,2,0,1', /positive sigma/],
    ['two_theta_deg,intensity,sigma,valid\n10,2,1,true', /valid must/],
    ['two_theta_deg,intensity,sigma,valid\n10,NaN,1,1', /finite number/],
    ['two_theta_deg,intensity,sigma,valid\n10,2,Infinity,0', /finite number/],
    ['two_theta_deg,intensity,valid\n10,2,1', /requires a sigma/],
    ['x,x,intensity\n1,2,3', /unique/], ['x,two_theta_deg,intensity\n1,2,3', /ambiguous/],
    ['x,y\n1,2,3', /inconsistent/], ['"x",y\n"1"bad,2', /quoted field/],
    ['"x,y\n1,2', /unterminated/], ['', /empty/], ['# only comment', /no data/],
    ['10\u00002', /Binary/],
  ];
  for (const [text, expected] of cases) assert.throws(() => parsePattern(text), expected, text);
  assert.throws(() => parsePattern('10 2', { wavelength: 0 }), /Wavelength/);
  assert.throws(() => parsePattern('10 2', { wavelength: Infinity }), /Wavelength/);
});

test('saved results prefer full-precision CSV, use corresponding sidecar wavelengths and retain stable IDs', async () => {
  const result = { id: 'result-1', created: '2026-12-10', options: { mode: 'correct' }, files: [
    savedFile('scan.csv', csv), savedFile('scan.json', metadata([1.5403, 1.5403])),
    savedFile('scan.gsas', 'ignored'), savedFile('scan.dat', 'ignored'),
    savedFile('other.csv', '10,2\n11,3'), savedFile('other.json', metadata([2.0787])),
  ] };
  const patterns = await patternsFromResult(result);
  assert.equal(patterns.length, 2);
  assert.deepEqual(patterns.map(p => p.wavelength), [1.5403, 2.0787]);
  assert.deepEqual(patterns.map(p => p.id), ['result-1:scan.csv', 'result-1:other.csv']);
  assert.equal(patterns[0].resultId, 'result-1');
  assert.match(patterns[0].description, /correct conversion/);
  patterns[0].intensity[0] = 999;
  assert.equal((await patternsFromResult(result))[0].intensity[0], -12.5);
  assert.equal(await result.files[0].blob.text(), csv);
});

test('saved result import supports worker byte arrays, absent and incomplete metadata without inventing wavelength', async () => {
  const bytes = new TextEncoder().encode('10,2\n11,3');
  assert.equal((await patternsFromResult({ id: 'x', files: [{ name: 'scan.csv', bytes }] }))[0].wavelength, null);
  assert.equal((await patternsFromResult({ id: 'x', files: [savedFile('scan.csv', csv), savedFile('scan.json', metadata([1.5403, undefined]))] }))[0].wavelength, null);
  assert.deepEqual(await patternsFromResult({ files: [savedFile('only.gsas', 'ignored')] }), []);
});

test('saved results reject contradictory or malformed metadata and ambiguous output names', async () => {
  const base = { id: 'x', files: [savedFile('scan.csv', csv)] };
  for (const badMeta of [metadata([1.5403, 2.0787]), metadata([-1]), '{broken', '{"inputs":{}}']) {
    await assert.rejects(() => patternsFromResult({ ...base, files: [...base.files, savedFile('scan.json', badMeta)] }), /wavelength|Wavelength|metadata/);
  }
  await assert.rejects(() => patternsFromResult({ files: [savedFile('scan.csv', csv), savedFile('SCAN.CSV', csv)] }), /duplicate/);
  await assert.rejects(() => patternsFromResult({ files: [{ name: 'scan.csv' }] }), /unavailable/);
  await assert.rejects(() => patternsFromResult(null), /file list/);
});
