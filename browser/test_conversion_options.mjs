import assert from 'node:assert/strict';
import test from 'node:test';
import { conversionPreferences, conversionPolicyArgs, legacyFlagsForConversion, savedLegacyFlags, savedCombinationMethod, validateCombinationSelection, downloadGroups, latestScanForConversion, partialScanDescription } from './conversion-options.mjs';

test('old preferences migrate new work to partial and sum without changing saved choices', () => {
  const old = { mode: 'legacy', method: 'nearest' };
  assert.deepEqual(conversionPreferences(old), { ...old, partial: true, 'combine-method': 'sum', 'legacy-background': true, 'legacy-rescale': true });
  assert.deepEqual(old, { mode: 'legacy', method: 'nearest' });
  assert.equal(conversionPreferences({ partial: false, 'combine-method': 'weighted' }).partial, false);
  assert.equal(conversionPreferences({ partial: false, 'combine-method': 'weighted' })['combine-method'], 'weighted');
  assert.equal(conversionPreferences(null).partial, true);
});

test('both calculation modes send explicit partial policy without changing mode', () => {
  for (const mode of ['correct', 'legacy']) {
    const options = { mode, partial: true };
    const legacyArgs = mode === 'legacy' ? ['--legacy-background', '--legacy-rescale'] : [];
    assert.deepEqual(conversionPolicyArgs(options), ['--allow-partial', ...legacyArgs]);
    assert.deepEqual(conversionPolicyArgs({ mode, partial: false }), ['--require-complete', ...legacyArgs]);
    assert.equal(options.mode, mode);
  }
  assert.deepEqual(conversionPolicyArgs(), ['--allow-partial']);
  assert.throws(() => conversionPolicyArgs({ partial: 'false' }), /on or off/);
});

test('new legacy preferences enable both defaults while retaining each explicit off choice', () => {
  for (const saved of [undefined, null, {}, { mode: 'legacy' }, { mode: 'correct' }]) {
    const migrated = conversionPreferences(saved);
    assert.equal(migrated['legacy-background'], true);
    assert.equal(migrated['legacy-rescale'], true);
  }
  for (const background of [false, true]) for (const rescale of [false, true]) {
    const saved = { mode: 'legacy', 'legacy-background': background, 'legacy-rescale': rescale };
    const migrated = conversionPreferences(saved);
    assert.equal(migrated['legacy-background'], background);
    assert.equal(migrated['legacy-rescale'], rescale);
    assert.deepEqual(saved, { mode: 'legacy', 'legacy-background': background, 'legacy-rescale': rescale });
    // A round trip through correct mode must retain the independent legacy choices.
    const restored = conversionPreferences({ ...migrated, mode: 'correct' });
    assert.equal(restored['legacy-background'], background);
    assert.equal(restored['legacy-rescale'], rescale);
  }
  assert.equal(conversionPreferences({ 'legacy-background': false })['legacy-rescale'], true);
  assert.equal(conversionPreferences({ 'legacy-rescale': false })['legacy-background'], true);
});

test('legacy conversion defaults match bare Fortran and both toggles are forwarded independently', () => {
  assert.deepEqual(legacyFlagsForConversion({ mode: 'legacy' }), { background: true, rescale: true });
  for (const background of [false, true]) for (const rescale of [false, true]) {
    const options = { mode: 'legacy', legacyBackground: background, legacyRescale: rescale };
    assert.deepEqual(legacyFlagsForConversion(options), { background, rescale });
    assert.deepEqual(conversionPolicyArgs(options), ['--allow-partial', background ? '--legacy-background' : '--no-legacy-background', rescale ? '--legacy-rescale' : '--no-legacy-rescale']);
    assert.deepEqual(options, { mode: 'legacy', legacyBackground: background, legacyRescale: rescale });
  }
  assert.deepEqual(legacyFlagsForConversion({ mode: 'legacy', legacyBackground: false }), { background: false, rescale: true });
  assert.deepEqual(legacyFlagsForConversion({ mode: 'legacy', legacyRescale: false }), { background: true, rescale: false });
  for (const key of ['legacyBackground', 'legacyRescale']) {
    for (const value of ['false', null, 0]) assert.throws(() => conversionPolicyArgs({ mode: 'legacy', [key]: value }), /on or off/);
  }
});

test('correct mode never forwards or applies legacy background and rescaling choices', () => {
  for (const mode of [undefined, 'correct']) {
    for (const background of [false, true]) for (const rescale of [false, true]) {
      const options = { mode, legacyBackground: background, legacyRescale: rescale };
      assert.equal(legacyFlagsForConversion(options), null);
      assert.deepEqual(conversionPolicyArgs(options), ['--allow-partial']);
    }
  }
});

test('historical cached legacy results remain off while new result states stay explicit', () => {
  const historical = { options: { mode: 'legacy' } };
  assert.deepEqual(savedLegacyFlags(historical), { background: false, rescale: false });
  assert.deepEqual(historical, { options: { mode: 'legacy' } });
  for (const background of [false, true]) for (const rescale of [false, true]) {
    assert.deepEqual(savedLegacyFlags({ options: { mode: 'legacy', legacyBackground: background, legacyRescale: rescale } }), { background, rescale });
  }
  assert.deepEqual(savedLegacyFlags({ options: { mode: 'legacy', legacyBackground: true } }), { background: true, rescale: false });
  assert.deepEqual(savedLegacyFlags({ options: { mode: 'legacy', legacyBackground: 'future' } }), { background: null, rescale: false });
  assert.equal(savedLegacyFlags({ options: { mode: 'correct', legacyBackground: true, legacyRescale: true } }), null);
  assert.equal(savedLegacyFlags({}), null);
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
