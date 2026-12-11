import test from 'node:test';
import assert from 'node:assert/strict';
import { differencePattern, summarizeRegion, temperatureSeries, ANGLE_MATCH_TOLERANCE } from './pattern-analysis.mjs';

const pattern=(id,angles,intensity,sigma=intensity.map(()=>1),extra={})=>({id,name:id,angles,intensity,sigma,valid:intensity.map(()=>true),breakBefore:intensity.map(()=>false),wavelength:2.0777,sourceIds:[`source:${id}`],sourceIdentityComplete:true,...extra});
const close=(actual,expected,tolerance=1e-12)=>assert.ok(Math.abs(actual-expected)<=tolerance*Math.max(1,Math.abs(expected)),`${actual} != ${expected}`);

test('exact differences retain signed values, A grid, and independent marginal sigmas without mutation',()=>{
  const a=pattern('A',[10,11,12],[5,-3,20],[2,3,4]);
  const b=pattern('B',[10,11,12],[7,2,4],[1,2,3]);
  const originals=structuredClone([a,b]);const d=differencePattern(a,b,{scale:2});
  assert.deepEqual(d.intensity,[-9,-7,12]);assert.deepEqual(d.valid,[true,true,true]);
  d.sigma.forEach((s,i)=>close(s,Math.hypot(a.sigma[i],2*b.sigma[i])));
  assert.deepEqual(d.angles,a.angles);assert.notEqual(d.angles,a.angles);
  assert.deepEqual([a,b],originals);assert.equal(d.analysis.matchedPoints,3);assert.equal(d.analysis.interpolatedPoints,0);
  assert.match(d.analysis.warnings.join(' '),/fixed reference scale/);
});

test('exact alignment accepts serialization roundoff but preserves unmatched A bins as gaps',()=>{
  const a=pattern('A',[9,10,11,12,13],[1,2,3,4,5]);
  const b=pattern('B',[10+ANGLE_MATCH_TOLERANCE/2,12],[1,2]);
  const d=differencePattern(a,b);
  assert.deepEqual(d.valid,[false,true,false,true,false]);assert.deepEqual(d.intensity,[0,1,0,2,0]);
  assert.deepEqual(d.sigma,[0,Math.SQRT2,0,Math.SQRT2,0]);assert.equal(d.analysis.unmatchedPoints,3);
  assert.throws(()=>differencePattern(a,pattern('offset',[9.01,10.01],[1,1])),/No valid common/);
});

test('linear reference interpolation is opt-in and uses squared endpoint weights',()=>{
  const a=pattern('A',[9,10,10.5,11,12,13],[20,20,20,20,20,20],[3,3,3,3,3,3]);
  const b=pattern('B',[10,12],[2,6],[4,8]);
  const d=differencePattern(a,b,{alignment:'linear',scale:2});
  assert.deepEqual(d.valid,[false,true,true,true,true,false]);assert.deepEqual(d.intensity,[0,16,14,12,8,0]);
  close(d.sigma[2],Math.sqrt(9+4*(.75**2*16+.25**2*64)));
  close(d.sigma[3],Math.sqrt(9+4*(.5**2*16+.5**2*64)));
  assert.equal(d.analysis.interpolatedPoints,2);assert.equal(d.analysis.unmatchedPoints,2);
  assert.match(d.analysis.warnings.join(' '),/correlations between output bins/);
});

test('reference invalid observations and declared gaps cannot be bridged by interpolation',()=>{
  const a=pattern('A',[10,10.5,11,11.5,12],[5,5,5,5,5]);
  const masked=pattern('B',[10,11,12],[1,NaN,1],[1,NaN,1],{valid:[true,false,true]});
  assert.deepEqual(differencePattern(a,masked,{alignment:'linear'}).valid,[true,false,false,false,true]);
  const broken=pattern('B',[10,12],[1,1],[1,1],{breakBefore:[false,true]});
  assert.deepEqual(differencePattern(a,broken,{alignment:'linear'}).valid,[true,false,false,false,true]);
  const endpoints=pattern('C',[10,12],[5,5]);
  assert.deepEqual(differencePattern(endpoints,masked).breakBefore,[false,true]);
  assert.deepEqual(differencePattern(endpoints,broken).breakBefore,[false,true]);
});

test('A invalid observations stay invalid and A display gaps survive',()=>{
  const a=pattern('A',[10,11,12],[2,NaN,4],[1,NaN,1],{valid:[true,false,true],breakBefore:[false,false,true]});
  const d=differencePattern(a,pattern('B',[10,11,12],[1,1,1]));
  assert.deepEqual(d.valid,[true,false,true]);assert.deepEqual(d.breakBefore,[false,false,true]);assert.equal(d.analysis.maskedPoints,1);
});

test('same measured pattern uses covariance exactly, including zero sigma for A-A',()=>{
  const a=pattern('A',[10,11],[8,-2],[3,4]);
  const zero=differencePattern(a,structuredClone(a));
  assert.deepEqual(zero.intensity,[0,-0]);assert.deepEqual(zero.sigma,[0,0]);assert.deepEqual(zero.valid,[true,true]);
  const scaled=differencePattern(a,a,{scale:3});assert.deepEqual(scaled.intensity,[-16,4]);assert.deepEqual(scaled.sigma,[6,8]);
  assert.equal(scaled.analysis.uncertaintyModel,'same-pattern covariance');
  assert.throws(()=>differencePattern(a,{...a,intensity:[9,-2]}),/same identity/);
});

test('shared raw inputs and derived lineage suppress invalid independent-error claims',()=>{
  const a=pattern('A',[10,11],[4,6],[2,2]);
  const b=pattern('B',[10,11],[1,2],[1,1],{sourceIds:['source:A','source:C']});
  const d=differencePattern(a,b);assert.equal(d.sigma,null);assert.equal(d.analysis.uncertaintyModel,'unavailable');
  assert.match(d.analysis.warnings.join(' '),/share source data/);
  const noRawA={...a,sourceIds:[],sourceIdentityComplete:false};const noRawB={...b,sourceIds:[],sourceIdentityComplete:false};
  const first=differencePattern(noRawA,noRawB);
  const second=differencePattern(first,noRawA);assert.equal(second.sigma,null);assert.match(second.analysis.warnings.join(' '),/share source data/);
});

test('missing uncertainties are retained as unknown and incomplete source identity is disclosed',()=>{
  const a=pattern('A',[10,11],[2,4],null,{sourceIdentityComplete:false,sourceIds:[]});
  const d=differencePattern(a,pattern('B',[10,11],[1,1]));
  assert.equal(d.sigma,null);assert.deepEqual(d.intensity,[1,3]);
  assert.match(d.analysis.warnings.join(' '),/no difference uncertainties were invented/);
  assert.match(d.analysis.warnings.join(' '),/independence.*cannot be verified/);
});

test('zero reference scale retains A without needing B support or uncertainty',()=>{
  const a=pattern('A',[10,11],[2,4],[3,5]);const b=pattern('B',[50],[1],null);
  const d=differencePattern(a,b,{scale:0});assert.deepEqual(d.intensity,a.intensity);assert.deepEqual(d.sigma,a.sigma);assert.deepEqual(d.sourceIds,a.sourceIds);
});

test('known unequal wavelengths reject subtraction; unknown wavelengths require explicit acknowledgement',()=>{
  const a=pattern('A',[10,11],[1,2]);
  assert.throws(()=>differencePattern(a,pattern('B',[10,11],[1,1],undefined,{wavelength:1.5})),/different recorded wavelengths/);
  const unknown=pattern('B',[10,11],[1,1],undefined,{wavelength:null});
  assert.throws(()=>differencePattern(a,unknown),/wavelengths are unknown/);
  const d=differencePattern(a,unknown,{acknowledgeUnknownWavelength:true});assert.equal(d.wavelength,null);assert.match(d.analysis.warnings.join(' '),/confirmed by the user/);
});

test('malformed patterns, ambiguous matches, invalid options and overflow fail clearly',()=>{
  const a=pattern('A',[10,11],[1,2]);const b=pattern('B',[10,11],[2,3]);
  for(const scale of [-1,NaN,Infinity,'2'])assert.throws(()=>differencePattern(a,b,{scale}),/scale/);
  assert.throws(()=>differencePattern(a,b,{alignment:'nearest'}),/Alignment/);
  assert.throws(()=>differencePattern(a,b,{acknowledgeUnknownWavelength:1}),/acknowledgement/);
  assert.throws(()=>differencePattern({...a,angles:[10,10]},b),/strictly increasing/);
  assert.throws(()=>differencePattern({...a,sigma:[1]},b),/same length/);
  assert.throws(()=>differencePattern({...a,valid:[true,'false']},b),/flags/);
  assert.throws(()=>differencePattern({...a,sigma:[-1,1]},b),/nonnegative/);
  assert.throws(()=>differencePattern({...a,intensity:[NaN,1]},b),/finite/);
  assert.throws(()=>differencePattern(a,pattern('B',[10,10+ANGLE_MATCH_TOLERANCE/2],[1,2])),/unambiguous/);
  assert.throws(()=>differencePattern(a,{...b,intensity:[1e308,1e308]},{scale:10}),/overflowed/);
});

test('ROI integral uses aggregated endpoint weights, not independent trapezoid errors',()=>{
  const p=pattern('A',[10,11,12],[2,4,6],[1,2,3]);
  const r=summarizeRegion(p,{minTwoTheta:10,maxTwoTheta:12});
  assert.equal(r.integral,8);close(r.sigmaIntegral,Math.sqrt(.5**2*1+1**2*4+.5**2*9));
  assert.equal(r.peakTwoTheta,12);assert.equal(r.peakIntensity,6);assert.equal(r.coverageFraction,1);assert.equal(r.segments,1);
  assert.match(r.warnings.join(' '),/independent observed bins/);
});

test('ROI uses complete observed intervals only, preserving masks, breaks, and actual coverage',()=>{
  const p=pattern('A',[10,11,12,13,14,15],[1,1,NaN,1,1,1],[1,1,NaN,1,1,1],{valid:[true,true,false,true,true,true],breakBefore:[false,false,false,false,true,false]});
  const r=summarizeRegion(p,{minTwoTheta:9.5,maxTwoTheta:15.5});
  assert.equal(r.integral,2);assert.equal(r.coveredDegrees,2);assert.equal(r.coverageFraction,1/3);assert.equal(r.segments,2);
  assert.equal(r.sigmaIntegral,1);assert.match(r.warnings.join(' '),/Partial coverage/);
  const clipped=summarizeRegion(pattern('B',[10,11,12],[1,1,1]),{minTwoTheta:10.2,maxTwoTheta:11.8});
  assert.equal(clipped.integral,null);assert.equal(clipped.validPoints,1);assert.equal(clipped.coverageFraction,0);
});

test('ROI supports negative maxima and does not invent uncertainty or fit a sub-bin center',()=>{
  const p=pattern('A',[10,11,12],[-5,-2,-3],null);
  const r=summarizeRegion(p,{minTwoTheta:10,maxTwoTheta:12});
  assert.equal(r.peakTwoTheta,11);assert.equal(r.peakIntensity,-2);assert.equal(r.integral,-6);assert.equal(r.sigmaIntegral,null);
  assert.throws(()=>summarizeRegion(p,{minTwoTheta:12,maxTwoTheta:10}),/minimum/);
  const empty=summarizeRegion(p,{minTwoTheta:20,maxTwoTheta:30});assert.equal(empty.peakTwoTheta,null);assert.equal(empty.integral,null);
});

test('ROI suppresses an integral sigma after reference interpolation creates bin correlations',()=>{
  const a=pattern('A',[10,11,12],[5,5,5]);const b=pattern('B',[10,12],[1,1]);
  const r=summarizeRegion(differencePattern(a,b,{alignment:'linear'}),{minTwoTheta:10,maxTwoTheta:12});
  assert.equal(r.integral,8);assert.equal(r.sigmaIntegral,null);assert.match(r.warnings.join(' '),/correlated bins/);
});

test('temperature ordering preserves duplicate scans and distinguishes manual, measured, unknown',()=>{
  const measured=mean=>({mean,unit:'K',source:'measured'});
  const patterns=[{id:'A',temperature:measured(100)},{id:'B',temperature:measured(10)},{id:'C',temperature:measured(100)},{id:'D'},{id:'E',temperature:measured(200)}];
  const {entries,unknown}=temperatureSeries(patterns,{temperatures:{E:0}});
  assert.deepEqual(entries.map(e=>[e.pattern.id,e.temperature,e.temperatureSource]),[['E',0,'manual'],['B',10,'measured'],['A',100,'measured'],['C',100,'measured']]);
  assert.deepEqual(unknown,[patterns[3]]);assert.equal(patterns[4].temperature.mean,200);
  for(const v of [-1,Infinity,'10'])assert.throws(()=>temperatureSeries(patterns,{temperatures:{A:v}}),/Manual temperatures/);
  assert.deepEqual(temperatureSeries([{id:'C',temperature:{mean:10,unit:'C',source:'measured'}}]).entries,[]);
});

test('derived interpolation covariance and historical sigma provenance survive further differences',()=>{
  const a=pattern('A',[10,11,12],[5,5,5],[1,1,1],{conversion:{uncertainty:'legacy-linear'}});
  const b=pattern('B',[10,12],[1,1]);
  const first=differencePattern(a,b,{alignment:'linear'});
  assert.equal(first.analysis.historicalSigma,true);assert.match(first.analysis.warnings.join(' '),/legacy-linear/);
  const second=differencePattern(first,pattern('C',[10,11,12],[1,1,1]));
  assert.equal(second.analysis.interpolatedPoints,0);assert.equal(second.analysis.hasInterBinCovariance,true);
  const summary=summarizeRegion(second,{minTwoTheta:10,maxTwoTheta:12});
  assert.equal(summary.sigmaIntegral,null);assert.match(summary.warnings.join(' '),/legacy-linear/);
  assert.match(summarizeRegion(a,{minTwoTheta:10,maxTwoTheta:12}).warnings.join(' '),/legacy-linear/);
});

test('zero reference scale does not require wavelength agreement or propagate unused source warnings',()=>{
  const a=pattern('A',[10,11],[2,4],[3,5]);
  for(const wavelength of [null,1.2]){
    const b=pattern('B',[50],[1],null,{wavelength,conversion:{uncertainty:'legacy-linear'}});
    const d=differencePattern(a,b,{scale:0});assert.deepEqual(d.intensity,a.intensity);assert.equal(d.wavelength,a.wavelength);
    assert.equal(d.analysis.historicalSigma,false);assert.deepEqual(d.analysis.patternIds,['A']);
  }
});

test('exact matches that reuse a reference bin disclose covariance and suppress ROI sigma',()=>{
  const a=pattern('A',[10,10+ANGLE_MATCH_TOLERANCE/2,11],[4,5,6]);
  const b=pattern('B',[10,11],[1,1]);
  const d=differencePattern(a,b);
  assert.equal(d.analysis.interpolatedPoints,0);assert.equal(d.analysis.reusedReferencePoints,1);assert.equal(d.analysis.hasInterBinCovariance,true);
  assert.equal(summarizeRegion(d,{minTwoTheta:10,maxTwoTheta:11}).sigmaIntegral,null);
});
