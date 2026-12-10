import test from 'node:test';
import assert from 'node:assert/strict';
import { fitLattice, pickNearestPeak, latticeParameterCount } from './indexing.mjs';
import { calculateReflections } from './crystallography.mjs';

const near = (actual, expected, tolerance=1e-9) => assert.ok(Math.abs(actual-expected)<=tolerance*Math.max(1,Math.abs(expected)), `${actual} != ${expected}`);
function assignments(spaceGroup,cell,wavelength=1.2,count=25) {
  const rows=calculateReflections({spaceGroup,cell,wavelength,minTwoTheta:5,maxTwoTheta:150}).rows;
  const chosen=[];
  for(const row of rows) if(!chosen.some(p=>Math.abs(p.twoTheta-row.twoTheta)<1e-8)) {
    chosen.push({h:row.h,k:row.k,l:row.l,twoTheta:row.twoTheta});
    if(chosen.length===count)break;
  }
  return chosen;
}

const cases=[
  ['F m -3 m',[3.615,3.615,3.615,90,90,90],1],
  ['P 4/m m m',[4.1,4.1,6.3,90,90,90],2],
  ['P m m m',[4.1,5.2,6.3,90,90,90],3],
  ['P 21/c',[4.1,5.2,6.3,90,104,90],4],
  ['14:a1',[4.1,5.2,6.3,104,90,90],4],
  ['P 1 1 21/a',[4.1,5.2,6.3,90,90,104],4],
  ['P 63/m m c',[7,7,4.8,90,90,120],2],
  ['R -3 m:H',[4.7,4.7,12.1,90,90,120],2],
  ['R -3 m:R',[4.3,4.3,4.3,73,73,73],2],
  ['P 1',[4.3,5.4,6.5,71,82,76],6],
];
for(const [spaceGroup,cell,parameterCount] of cases) test(`recovers ${spaceGroup} cell with correct parameter count and redundant observations`,()=>{
  const observed=assignments(spaceGroup,cell);
  const initial=cell.map((x,i)=>i<3?x*1.04:x);
  const fit=fitLattice({spaceGroup,cell:initial,wavelength:1.2,assignments:observed});
  fit.cell.forEach((x,i)=>near(x,cell[i]));
  near(fit.rmsDegrees,0);
  assert.ok(fit.initialRmsDegrees>0.01);
  assert.equal(fit.parameterCount,parameterCount);
  assert.equal(latticeParameterCount(spaceGroup),parameterCount);
  assert.equal(fit.rank,parameterCount);
  assert.equal(fit.degreesOfFreedom,observed.length-parameterCount);
  assert.equal(fit.objective,'equal-weight-inverse-d-squared');
  assert.deepEqual(initial,cell.map((x,i)=>i<3?x*1.04:x));
});

test('FCC fit from known synthetic peak positions is independent of starting cell',()=>{
  const a=3.615,wavelength=1.5406;
  const hkls=[[1,1,1],[2,0,0],[2,2,0],[3,1,1],[2,2,2],[4,0,0]];
  const observed=hkls.map(([h,k,l])=>({h,k,l,twoTheta:2*Math.asin(wavelength*Math.sqrt(h*h+k*k+l*l)/(2*a))*180/Math.PI}));
  for(const initial of [3,4,5]){
    const fit=fitLattice({spaceGroup:225,cell:[initial,initial,initial,90,90,90],wavelength,assignments:observed});
    near(fit.cell[0],a);near(fit.rmsDegrees,0);
  }
});

test('weighted inverse-d-squared objective agrees with independently evaluated scalar LS',()=>{
  const wavelength=1.5,hkls=[[1,0,0],[1,1,0],[1,1,1],[2,0,0]],target=4.2;
  const observed=hkls.map(([h,k,l],i)=>({h,k,l,twoTheta:2*Math.asin(wavelength*Math.sqrt(h*h+k*k+l*l)/(2*target))*180/Math.PI+[.02,-.03,.01,.04][i],sigmaTwoTheta:[.01,.02,.03,.04][i]}));
  let numerator=0,denominator=0;
  for(const row of observed){const x=row.h**2+row.k**2+row.l**2;const y=(2*Math.sin(row.twoTheta*Math.PI/360)/wavelength)**2;const sigma=Math.PI/90/wavelength**2*Math.sin(row.twoTheta*Math.PI/180)*row.sigmaTwoTheta; numerator+=x*y/sigma**2;denominator+=x*x/sigma**2;}
  const expected=1/Math.sqrt(numerator/denominator);
  const fit=fitLattice({spaceGroup:'P m -3 m',cell:[4,4,4,90,90,90],wavelength,assignments:observed});
  near(fit.cell[0],expected);assert.equal(fit.weighted,true);assert.equal(fit.objective,'weighted-inverse-d-squared');
  assert.ok(fit.rmsDegrees>0);assert.equal(fit.residuals.length,4);
  assert.match(fit.warnings.join(' '),/not.*intensity ESD|must not be intensity ESD/);
});

test('exactly determined fit warns that there are no redundant observations',()=>{
  const fit=fitLattice({spaceGroup:221,cell:[4,4,4,90,90,90],wavelength:1.2,assignments:[{h:1,k:0,l:0,twoTheta:20}]});
  assert.equal(fit.degreesOfFreedom,0);assert.match(fit.warnings.join(' '),/no redundant peaks/);
  assert.equal(fit.cellESD,undefined);
});

test('rank-deficient HKLs cannot claim a complete lattice fit',()=>{
  const common={spaceGroup:'P m m m',cell:[4,5,6,90,90,90],wavelength:1.2};
  assert.throws(()=>fitLattice({...common,assignments:[{h:1,k:0,l:0,twoTheta:20},{h:2,k:0,l:0,twoTheta:40},{h:3,k:0,l:0,twoTheta:60}]}),/do not determine|rank-deficient/);
  assert.throws(()=>fitLattice({...common,assignments:[{h:1,k:0,l:0,twoTheta:20}]}),/At least 3/);
});

test('nonsymmorphic absences, repeated families and repeated observed peaks are rejected',()=>{
  const common={spaceGroup:'F m -3 m',cell:[4,4,4,90,90,90],wavelength:1.2};
  assert.throws(()=>fitLattice({...common,assignments:[{h:1,k:0,l:0,twoTheta:20}]}),/systematically absent/);
  assert.throws(()=>fitLattice({...common,assignments:[{h:1,k:1,l:1,twoTheta:20},{h:-1,k:1,l:1,twoTheta:21}]}),/already assigned/);
  assert.throws(()=>fitLattice({...common,assignments:[{h:1,k:1,l:1,twoTheta:20},{h:2,k:0,l:0,twoTheta:20}]}),/same observed peak/);
  assert.throws(()=>fitLattice({...common,assignments:[{h:3,k:3,l:3,twoTheta:130},{h:5,k:1,l:1,twoTheta:131}]}),/always coincident/);
});

test('malformed values and mixed uncertainty policies are rejected explicitly',()=>{
  const common={spaceGroup:'P m -3 m',cell:[4,4,4,90,90,90],wavelength:1.2};
  const observed=[{h:1,k:0,l:0,twoTheta:20},{h:1,k:1,l:0,twoTheta:30}];
  for(const twoTheta of [0,180,NaN,Infinity,'20'])assert.throws(()=>fitLattice({...common,assignments:[{...observed[0],twoTheta}]}));
  for(const h of [0.5,NaN,10001])assert.throws(()=>fitLattice({...common,assignments:[{...observed[0],h}]}));
  assert.throws(()=>fitLattice({...common,assignments:[{h:0,k:0,l:0,twoTheta:20}]}));
  assert.throws(()=>fitLattice({...common,assignments:[{...observed[0],sigmaTwoTheta:.01},observed[1]]}),/every assignment/);
  assert.throws(()=>fitLattice({...common,assignments:[{...observed[0],sigmaTwoTheta:0}]}),/uncertainty/);
  assert.throws(()=>fitLattice({...common,assignments:observed,refineZero:true}),/Zero shift/);
});

test('nonphysical fitted metric is rejected rather than repairing an incorrect indexing',()=>{
  const common={spaceGroup:'P 1',cell:[4,5,6,90,90,90],wavelength:1.2};
  const hkls=[[1,0,0],[0,1,0],[0,0,1],[1,1,0],[1,0,1],[0,1,1]];
  const angles=[20,21,22,100,110,120];
  assert.throws(()=>fitLattice({...common,assignments:hkls.map(([h,k,l],i)=>({h,k,l,twoTheta:angles[i]}))}),/nonpositive|nonphysical/);
});

test('manual picking retains measured maximum and never invents position uncertainty',()=>{
  const pattern={angles:[10,10.1,10.2,10.3,10.4,10.5,10.6],intensity:[1,5,2,1,8,2,1],sigma:[1,2,1,1,3,1,1],valid:Array(7).fill(true)};
  const peak=pickNearestPeak(pattern,{twoTheta:10.35,windowDegrees:.3});
  assert.equal(peak.index,4);assert.equal(peak.twoTheta,10.4);assert.equal(peak.intensity,8);assert.equal(peak.sigmaIntensity,3);
  assert.equal(peak.sigmaTwoTheta,undefined);assert.match(peak.warnings[0],/not a fitted peak centre/);
  const nearby=pickNearestPeak(pattern,{twoTheta:10.12,windowDegrees:.4});assert.equal(nearby.index,1);
});

test('peak picking does not cross missing observations, inferred gaps or endpoints',()=>{
  const pattern={angles:[10,10.1,10.2,10.3,10.4],intensity:[9,3,8,2,10],valid:[true,true,false,true,true]};
  assert.throws(()=>pickNearestPeak(pattern,{twoTheta:10.2,windowDegrees:.4}),/No bracketed/);
  assert.throws(()=>pickNearestPeak({...pattern,valid:Array(5).fill(true),breakBefore:[false,false,true,false,false]},{twoTheta:10.2,windowDegrees:.4}),/No bracketed/);
  assert.throws(()=>pickNearestPeak({...pattern,valid:undefined,sigma:[1,1,0,1,1]},{twoTheta:10.2,windowDegrees:.4}),/No bracketed/);
  assert.throws(()=>pickNearestPeak(pattern,{twoTheta:10.2,windowDegrees:0}));
});

test('flat-topped peaks are identified without inventing a sub-bin centre',()=>{
  const peak=pickNearestPeak({angles:[10,10.1,10.2,10.3],intensity:[1,5,5,1]},{twoTheta:10.19,windowDegrees:.3});
  assert.equal(peak.twoTheta,10.2);assert.match(peak.warnings.join(' '),/flat-topped/);
});
