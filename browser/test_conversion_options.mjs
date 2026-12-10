import assert from 'node:assert/strict';
import test from 'node:test';
import { conversionPreferences, conversionPolicyArgs, savedCombinationMethod, validateCombinationSelection, downloadGroups, latestScanForConversion, partialScanDescription } from './conversion-options.mjs';

test('old preferences migrate new work to partial and sum without changing saved choices', () => {
  const old = { mode: 'legacy', method: 'nearest' };
  assert.deepEqual(conversionPreferences(old), { ...old, partial: true, 'combine-method': 'sum' });
  assert.deepEqual(old, { mode: 'legacy', method: 'nearest' });
  assert.equal(conversionPreferences({ partial: false, 'combine-method': 'weighted' }).partial, false);
  assert.equal(conversionPreferences({ partial: false, 'combine-method': 'weighted' })['combine-method'], 'weighted');
  assert.equal(conversionPreferences(null).partial, true);
});

test('both calculation modes send explicit partial policy without changing mode', () => {
  for (const mode of ['correct', 'legacy']) {
    const options = { mode, partial: true };
    assert.deepEqual(conversionPolicyArgs(options), ['--allow-partial']);
    assert.deepEqual(conversionPolicyArgs({ mode, partial: false }), ['--require-complete']);
    assert.equal(options.mode, mode);
  }
  assert.deepEqual(conversionPolicyArgs(), ['--allow-partial']);
  assert.throws(() => conversionPolicyArgs({ partial: 'false' }), /on or off/);
});

test('new combine requests send sum by default and weighted only when selected', () => {
  assert.deepEqual(conversionPolicyArgs({ combine: true, combineName: 'pair' }), ['--allow-partial', '--combine', 'pair', '--combine-method', 'sum']);
  assert.deepEqual(conversionPolicyArgs({ combine: true, combineName: 'pair', combineMethod: 'weighted', partial: false }), ['--require-complete', '--combine', 'pair', '--combine-method', 'weighted']);
  assert.deepEqual(conversionPolicyArgs({ combine: false, combineMethod: 'weighted' }), ['--allow-partial']);
  assert.throws(() => conversionPolicyArgs({ combine: true, combineMethod: 'unknown' }), /combination/);
});

test('cached historical combinations remain weighted despite new-work sum default', () => {
  const old = { options: { combine: true, combineName: 'old' } };
  assert.equal(savedCombinationMethod(old), 'weighted');
  assert.equal(savedCombinationMethod({ options: { combine: true, combineMethod: 'sum' } }), 'sum');
  assert.equal(savedCombinationMethod({ options: { combine: true, combineMethod: 'weighted' } }), 'weighted');
  assert.equal(savedCombinationMethod({ options: { combine: true, combineMethod: 'future' } }), 'unknown');
  assert.equal(savedCombinationMethod({ options: { combine: false } }), null);
  assert.equal(old.options.combineMethod, undefined);
});

test('sum naming protects individual prepared RAW without changing weighted naming', () => {
  const files = [{ name: 'Mn5Si001.bt1' }, { name: 'Mn5Si002.bt1' }];
  const options = { combine: true, combineMethod: 'sum', combineName: 'mn5si001' };
  assert.throws(() => validateCombinationSelection(files, options), /individual prepared RAW/);
  assert.doesNotThrow(() => validateCombinationSelection(files, { ...options, combineMethod: 'weighted' }));
  assert.doesNotThrow(() => validateCombinationSelection(files, { ...options, combineName: 'pair' }));
  assert.doesNotThrow(() => validateCombinationSelection([{ name: 'one.raw' }, { name: 'two.raw' }], { ...options, combineName: 'one' }));
  assert.throws(() => validateCombinationSelection(files.slice(0, 1), options), /at least two/);
  assert.throws(() => validateCombinationSelection(files, { ...options, combineName: '../pair' }), /combined name/);
  assert.doesNotThrow(() => validateCombinationSelection(files.slice(0, 1), { combine: false }));
  assert.equal(options.combineName, 'mn5si001');
});

test('only the actual summed RAW joins primary downloads, never individual or old RAW files', () => {
  const files = ['pair.gsas', 'pair.dat', 'pair.raw', 'one.raw', 'two.raw'].map(name => ({ name }));
  const sum = { options: { combine: true, combineName: 'pair', combineMethod: 'sum' }, files };
  assert.deepEqual(downloadGroups(sum).primary.map(f => f.name), ['pair.gsas', 'pair.dat', 'pair.raw']);
  assert.deepEqual(downloadGroups(sum).prepared.map(f => f.name), ['one.raw', 'two.raw']);
  const old = { options: { combine: true, combineName: 'pair' }, files };
  assert.deepEqual(downloadGroups(old).prepared.map(f => f.name), ['pair.raw', 'one.raw', 'two.raw']);
  assert.equal(files.length, 5);
});

test('latest defaults to newest partial instead of silently substituting older complete', () => {
  const complete = { name: 'old.bt1', source: { dateModified: '2026-12-09T15:00:00Z' }, record: { header: { complete: true } } };
  const partial = { name: 'current.bt1', source: { dateModified: '2026-12-10T15:00:00Z' }, record: { header: { complete: false, recorded_points: 1 } } };
  assert.equal(latestScanForConversion([complete, partial]), partial);
  assert.equal(latestScanForConversion([partial, complete], false), complete);
  assert.equal(latestScanForConversion([partial], false), null);
  assert.equal(latestScanForConversion([partial]), partial); // let the converter report insufficient observations
});

test('partial result warnings retain point counts without inventing counts for older caches', () => {
  assert.equal(partialScanDescription([{ name: 'ALFBA002.bt1', complete: false, recordedPoints: 121, plannedPoints: 201 }]), 'ALFBA002.bt1: 121/201 points');
  assert.equal(partialScanDescription([{ name: 'old.bt1', complete: false }]), 'old.bt1: unfinished scan');
  assert.equal(partialScanDescription([{ name: 'complete.bt1', complete: true }]), '');
});
