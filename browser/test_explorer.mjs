import test from 'node:test';
import assert from 'node:assert/strict';
import { axisValue, inverseAxis, intensityValue, patternSegments, validateExplorerWorkspace } from './explorer.mjs';
import { parsePattern } from './pattern-data.mjs';
import { validateSeriesState } from './series-ui.mjs';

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

const workspace = () => ({
  schema: 'bt1-pattern-explorer-v2', activePhaseId: 'fcc',
  phases: [{ id: 'fcc', name: 'Candidate FCC', spaceGroup: 'F m -3 m', cell: [3.6,3.6,3.6,90,90,90], color: '#12666a', visible: true }],
  assignments: [{ id: 'peak-1', phaseId: 'fcc', twoTheta: 43.32, hkl: [1,1,1], sigmaTwoTheta: null,
    wavelength: 1.5406, patternId: 'result:pattern.csv', patternName: 'pattern.csv', use: true,
    method: 'measured-local-maximum', assumedWavelength: false }],
  settings: { wavelength: 1.5406, minTwoTheta: 10, maxTwoTheta: 160, axis: 'q', scale: 'log', includeForbidden: false },
});

test('workspace round-trip retains phase, peak, wavelength and fit-selection provenance', () => {
  const source = workspace();
  source.phases.push({id:'bcc',name:'Second phase',spaceGroup:229,cell:[2.86,2.86,2.86,90,90,90],color:'#b45337',visible:false});
  source.phases[0].source={file:'cell.cif',block:'fcc',spaceGroupResolution:'operations',
    originalCell:[3.6,3.6,3.6,90,90,90],cellTokens:['3.60(2)','3.60(2)','3.60(2)','90','90','90'],untrustedField:'ignored'};
  const restored=validateExplorerWorkspace(JSON.parse(JSON.stringify(source)));
  assert.equal(restored.phases[0].spaceGroup,'hall:523');
  assert.equal(restored.activePhaseId,'fcc');
  assert.equal(restored.phases[1].visible,false);
  assert.deepEqual(restored.assignments,source.assignments);
  assert.equal(restored.settings.axis,'q');
  assert.equal(restored.settings.wavelength,1.5406);
  assert.equal(restored.phases[0].source.untrustedField,undefined);
  assert.deepEqual(restored.phases[0].source.originalCell,source.phases[0].source.originalCell);
  assert.deepEqual(restored.phases[0].source.cellTokens,source.phases[0].source.cellTokens);
  assert.deepEqual(validateExplorerWorkspace(restored),restored);
});

test('workspace validation neither mutates nor retains mutable cell/HKL input references', () => {
  const source=workspace(), before=JSON.stringify(source);
  const restored=validateExplorerWorkspace(source);
  assert.equal(JSON.stringify(source),before);
  restored.phases[0].cell[0]=4;
  restored.assignments[0].hkl[0]=3;
  assert.equal(source.phases[0].cell[0],3.6);
  assert.deepEqual(source.assignments[0].hkl,[1,1,1]);
});

test('old single-cell exports migrate to an explicit phase without inventing peak assignments', () => {
  const restored=validateExplorerWorkspace({schema:'bt1-pattern-explorer-v1',spaceGroup:'R -3 m:R',
    cell:[4.3,4.3,4.3,73,73,73],wavelength:2.0777,minTwoTheta:5,maxTwoTheta:160,axis:'d',scale:'sqrt',includeForbidden:true});
  assert.equal(restored.schema,'bt1-pattern-explorer-v2');
  assert.equal(restored.phases[0].spaceGroup,'hall:459');
  assert.deepEqual(restored.phases[0].cell,[4.3,4.3,4.3,73,73,73]);
  assert.deepEqual(restored.assignments,[]);
  assert.equal(restored.settings.includeForbidden,true);
});

test('workspace import rejects incompatible cells, dangling references and duplicate identifiers', () => {
  for(const mutate of [
    x=>{x.phases[0].cell[1]=3.7;},
    x=>{x.phases[0].spaceGroup='not a space group';},
    x=>{x.phases.push({...x.phases[0]});},
    x=>{x.assignments[0].phaseId='missing';},
    x=>{x.assignments.push({...x.assignments[0]});},
    x=>{x.assignments[0].hkl=[0,0,0];},
    x=>{x.assignments[0].hkl=[1.2,1,1];},
    x=>{x.assignments[0].twoTheta=180;},
    x=>{x.assignments[0].wavelength=0;},
    x=>{x.assignments[0].sigmaTwoTheta=-1;},
    x=>{x.assignments[0].patternId='';},
  ]) {const source=workspace();mutate(source);assert.throws(()=>validateExplorerWorkspace(source));}
});

test('workspace import enforces bounds, finite settings and typed fit-selection flags', () => {
  for(const mutate of [
    x=>{x.schema='unknown';},
    x=>{x.phases=[];},
    x=>{x.phases=Array.from({length:9},(_,i)=>({...x.phases[0],id:`phase-${i}`}));},
    x=>{x.assignments=Array.from({length:257},(_,i)=>({...x.assignments[0],id:`peak-${i}`}));},
    x=>{x.phases[0].color='url(https://invalid.example)';},
    x=>{x.settings.wavelength=NaN;},
    x=>{x.settings.minTwoTheta=170;},
    x=>{x.settings.axis='tof';},
    x=>{x.settings='invalid';},
    x=>{x.settings=[];},
    x=>{x.settings.includeForbidden='false';},
    x=>{x.assignments[0].use='false';},
    x=>{x.phases[0].visible='false';},
  ]) {const source=workspace();mutate(source);assert.throws(()=>validateExplorerWorkspace(source));}
});

test('analysis workspace preserves unloaded source identities and explicit temperatures without sharing objects', () => {
  const source=workspace();
  source.analysis={...validateSeriesState(),selectedIds:['imported:source:0'],temperatures:{'imported:source:0':0},
    difference:{a:'imported:source:0',b:'saved:reference.csv',scale:1.2,alignment:'linear',acknowledgeUnknownWavelength:true}};
  const restored=validateExplorerWorkspace(JSON.parse(JSON.stringify(source)));
  assert.deepEqual(restored.analysis,source.analysis);
  restored.analysis.temperatures['imported:source:0']=80;
  restored.analysis.selectedIds.push('other');
  assert.equal(source.analysis.temperatures['imported:source:0'],0);
  assert.equal(source.analysis.selectedIds.length,1);
  assert.equal(validateExplorerWorkspace(workspace()).analysis.selectedIds,null);
});

test('analysis workspace rejects invalid temperatures, unbounded selections and unsafe difference settings', () => {
  for(const mutate of [
    x=>{x.temperatures={scan:-1};},x=>{x.temperatures={scan:'80'};},x=>{x.temperatures={scan:Infinity};},
    x=>{x.selectedIds=['scan','scan'];},x=>{x.selectedIds=Array.from({length:101},(_,i)=>`scan${i}`);},
    x=>{x.difference.scale=-1;},x=>{x.difference.scale=NaN;},x=>{x.difference.acknowledgeUnknownWavelength='true';},
    x=>{x.difference.alignment='nearest';},x=>{x.regionMin=x.regionMax;},x=>{x.normalize='false';},
  ]) {const source=workspace();source.analysis=validateSeriesState();mutate(source.analysis);assert.throws(()=>validateExplorerWorkspace(source));}
});
