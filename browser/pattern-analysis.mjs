// Explorer-only calculations. Original measured patterns and reducer settings are never changed.
import { MAX_PATTERN_POINTS } from './pattern-data.mjs';

export const ANGLE_MATCH_TOLERANCE = 1e-7; // Degrees; serialization roundoff, not a rebinning window.
const MAX_SERIES = 200;
const isArray = value => Array.isArray(value) || ArrayBuffer.isView(value) && !(value instanceof DataView);
const present = value => value !== undefined && value !== null;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const usable = (pattern, i) => pattern.valid ? Boolean(pattern.valid[i]) : true;

function validatePattern(pattern) {
  if (!pattern || typeof pattern !== 'object' || !isArray(pattern.angles) || !isArray(pattern.intensity)) throw new Error('A pattern needs angle and intensity arrays.');
  const n = pattern.angles.length;
  if (!n || n > MAX_PATTERN_POINTS || pattern.intensity.length !== n) throw new Error('Pattern arrays must have matching lengths, with 1–200,000 points.');
  for (const key of ['sigma','valid','breakBefore']) if (present(pattern[key]) && (!isArray(pattern[key]) || pattern[key].length !== n)) throw new Error(`Pattern ${key} must have the same length as its angles.`);
  if (present(pattern.wavelength) && (!finite(pattern.wavelength) || pattern.wavelength <= 0)) throw new Error('Pattern wavelength must be positive or unknown.');
  for (let i = 0; i < n; i++) {
    if (!finite(pattern.angles[i]) || i && pattern.angles[i] <= pattern.angles[i-1]) throw new Error('Pattern angles must be finite and strictly increasing.');
    for (const key of ['valid','breakBefore']) if (pattern[key] && ![true,false,0,1].includes(pattern[key][i])) throw new Error(`Pattern ${key} flags must be booleans or 0/1.`);
    if (usable(pattern,i) && !finite(pattern.intensity[i])) throw new Error('Valid pattern intensities must be finite.');
    if (pattern.sigma && usable(pattern,i) && (!finite(pattern.sigma[i]) || pattern.sigma[i] < 0)) throw new Error('Valid pattern sigmas must be finite and nonnegative.');
  }
  if (present(pattern.sourceIds) && (!Array.isArray(pattern.sourceIds) || pattern.sourceIds.length > 1000 || pattern.sourceIds.some(id => typeof id !== 'string' || !id || id.length > 500))) throw new Error('Pattern source identities are invalid.');
  return pattern;
}

const sources = pattern => pattern.sourceIds || [];
const historicalSigma = pattern => pattern.conversion?.uncertainty === 'legacy-linear' || pattern.analysis?.historicalSigma === true;
const lineage = pattern => [...new Set([pattern.id, ...(pattern.analysis?.patternIds || [])].filter(value=>typeof value==='string' && value))];
const intersects = (a,b) => { const set=new Set(a);return b.some(value=>set.has(value)); };
function equalObservations(a,b) {
  for (const key of ['angles','intensity','sigma','valid','breakBefore']) {
    const x=a[key],y=b[key];
    if (!present(x) && !present(y)) continue;
    if (!present(x) || !present(y) || x.length!==y.length) return false;
    for(let i=0;i<x.length;i++) if (!Object.is(x[i],y[i])) return false;
  }
  return (a.wavelength??null)===(b.wavelength??null);
}
function safeValue(value, context) {
  if (!Number.isFinite(value)) throw new Error(`${context} overflowed; reduce the scale or inspect the input values.`);
  return value;
}
function contiguousBetween(pattern, start, end) {
  for(let i=start;i<=end;i++) if(!usable(pattern,i) || i>start && pattern.breakBefore?.[i]) return false;
  return true;
}

/**
 * A - scale*B, on the complete A angle grid. Exact matching is the default.
 * Linear interpolation is opt-in, uses only adjacent usable B points and never
 * extrapolates or crosses a declared/display gap. Returned sigmas are marginal,
 * conditional on fixed scale/weights; inter-bin covariance is not returned.
 */
export function differencePattern(a,b,{scale=1,alignment='exact',acknowledgeUnknownWavelength=false}={}) {
  validatePattern(a);validatePattern(b);
  if(!finite(scale) || scale<0) throw new Error('Reference scale must be finite and nonnegative.');
  if(!['exact','linear'].includes(alignment)) throw new Error('Alignment must be exact or linear.');
  if(typeof acknowledgeUnknownWavelength!=='boolean') throw new Error('Unknown-wavelength acknowledgement must be true or false.');
  const knownA=present(a.wavelength),knownB=present(b.wavelength);
  if(scale!==0 && knownA && knownB && Math.abs(a.wavelength-b.wavelength)>1e-8*Math.max(1,a.wavelength,b.wavelength)) throw new Error('Differences in 2θ require matching wavelengths. These patterns have different recorded wavelengths.');
  if(scale!==0 && (!knownA || !knownB) && !acknowledgeUnknownWavelength) throw new Error('One or both wavelengths are unknown. Confirm that the patterns have the same measurement wavelength before subtracting.');
  const self=a===b || typeof a.id==='string' && a.id && a.id===b.id;
  if(self && !equalObservations(a,b)) throw new Error('Patterns with the same identity have different observations; refresh or reimport the sources.');
  const overlap=!self && (intersects(sources(a),sources(b)) || intersects(lineage(a),lineage(b)));
  const warnings=[];
  if(scale!==0 && (!knownA || !knownB)) warnings.push('Matching measurement wavelengths were confirmed by the user; wavelength metadata is incomplete.');
  const usesHistoricalSigma=historicalSigma(a) || scale!==0 && historicalSigma(b);
  if(usesHistoricalSigma) warnings.push('Supplied legacy-linear sigmas retain the historical uncertainty policy. Quadrature here does not turn them into corrected independent-variance uncertainties.');
  if(overlap && scale!==0) warnings.push('Inputs share source data. Cross-pattern covariance is unavailable, so difference uncertainties are not reported.');
  if(!self && scale!==0 && (!a.sourceIdentityComplete || !b.sourceIdentityComplete)) warnings.push('Complete raw-source identities are unavailable; independence of the two patterns cannot be verified.');
  const hasSigma=Boolean(a.sigma) && (scale===0 || self || Boolean(b.sigma)) && (!overlap || scale===0);
  if(!hasSigma && !overlap) warnings.push('At least one required input has no uncertainties; no difference uncertainties were invented.');
  if(hasSigma && !self && scale!==0) warnings.push('Marginal uncertainties assume independent input patterns and a fixed reference scale. Monitor, calibration, scale uncertainty and inter-bin covariance are not propagated.');
  const angles=Array.from(a.angles), intensity=angles.map(()=>0), valid=angles.map(()=>false), sigma=hasSigma?angles.map(()=>0):null;
  const breakBefore=angles.map((_,i)=>Boolean(a.breakBefore?.[i]));
  const support=angles.map(()=>null);
  let cursor=0,matchedPoints=0,interpolatedPoints=0,unmatchedPoints=0,maskedPoints=0;
  for(let i=0;i<angles.length;i++) {
    const x=angles[i];
    // Zero scale needs only A, so a masked or absent B cannot remove an A observation.
    if(scale===0 || self) {
      if(!usable(a,i)){maskedPoints++;continue;}
      intensity[i]=safeValue((self?1-scale:1)*a.intensity[i],'Difference intensity');
      if(sigma) sigma[i]=safeValue((self?Math.abs(1-scale):1)*a.sigma[i],'Difference sigma');
      valid[i]=true;matchedPoints++;support[i]=[i,i];continue;
    }
    while(cursor<b.angles.length && b.angles[cursor]<x-ANGLE_MATCH_TOLERANCE)cursor++;
    const candidates=[];
    if(cursor<b.angles.length && Math.abs(b.angles[cursor]-x)<=ANGLE_MATCH_TOLERANCE)candidates.push(cursor);
    if(cursor+1<b.angles.length && Math.abs(b.angles[cursor+1]-x)<=ANGLE_MATCH_TOLERANCE)candidates.push(cursor+1);
    if(candidates.length>1) throw new Error('Reference angles are too close for unambiguous exact matching at the 1e-7° tolerance.');
    let lo,hi,t=0,interpolated=false;
    if(candidates.length)lo=hi=candidates[0];
    else if(alignment==='linear' && cursor>0 && cursor<b.angles.length){lo=cursor-1;hi=cursor;t=(x-b.angles[lo])/(b.angles[hi]-b.angles[lo]);interpolated=true;}
    else {unmatchedPoints++;continue;}
    if(!usable(a,i) || !usable(b,lo) || !usable(b,hi) || interpolated && b.breakBefore?.[hi]) {maskedPoints++;continue;}
    const value=interpolated?(1-t)*b.intensity[lo]+t*b.intensity[hi]:b.intensity[lo];
    intensity[i]=safeValue(a.intensity[i]-scale*value,'Difference intensity');
    if(sigma){const refSigma=interpolated?Math.hypot((1-t)*b.sigma[lo],t*b.sigma[hi]):b.sigma[lo];sigma[i]=safeValue(Math.hypot(a.sigma[i],scale*refSigma),'Difference sigma');}
    valid[i]=true;support[i]=[lo,hi];
    if(interpolated)interpolatedPoints++;else matchedPoints++;
  }
  const validPoints=matchedPoints+interpolatedPoints;
  if(!validPoints) throw new Error('No valid common observations remain. Check overlap, masks and alignment; linear interpolation is an explicit option.');
  // Even exact endpoints must not draw across a hole omitted from A but present
  // in B. B's entire intervening span must be connected, not just its endpoints.
  if(!self && scale!==0) for(let i=1;i<angles.length;i++) if(valid[i-1] && valid[i] && !contiguousBetween(b,support[i-1][0],support[i][1])) breakBefore[i]=true;
  const usedReference=new Set(),reusedReference=new Set();
  if(!self && scale!==0) for(let i=0;i<support.length;i++) if(valid[i]) for(let j=support[i][0];j<=support[i][1];j++){if(usedReference.has(j))reusedReference.add(j);usedReference.add(j);}
  const hasInterBinCovariance=!(self && scale===1) && (interpolatedPoints>0 || reusedReference.size>0 || a.analysis?.hasInterBinCovariance===true || scale!==0 && b.analysis?.hasInterBinCovariance===true);
  if(hasInterBinCovariance) warnings.push('Reference alignment in this difference or an input introduces correlations between output bins. Only marginal sigmas are returned; an integrated-intensity uncertainty is unavailable.');
  const uncertaintyModel=!hasSigma?'unavailable':self?'same-pattern covariance':scale===0?'input A unchanged':'independent patterns; marginal only';
  const analysis={kind:'difference',scale,alignment,angleMatchTolerance:ANGLE_MATCH_TOLERANCE,inputA:{id:a.id??null,name:a.name??'A'},inputB:{id:b.id??null,name:b.name??'B'},patternIds:[...new Set([...lineage(a),...(scale===0?[]:lineage(b))])],historicalSigma:usesHistoricalSigma,hasInterBinCovariance,reusedReferencePoints:reusedReference.size,validPoints,matchedPoints,interpolatedPoints,unmatchedPoints,maskedPoints,uncertaintyModel,warnings};
  return {id:`difference:${crypto.randomUUID()}`,name:`${a.name||'A'} − ${scale} × ${b.name||'B'}`,format:'Derived difference',angles,intensity,sigma,valid,breakBefore,wavelength:scale===0?(a.wavelength??null):knownA&&knownB?a.wavelength:null,
    sourceIds:[...new Set([...sources(a),...(scale===0?[]:sources(b))])],sourceIdentityComplete:Boolean(a.sourceIdentityComplete && (scale===0 || b.sourceIdentityComplete)),analysis,
    temperature:null,temperatureNote:'A difference is not a single-temperature measurement.',description:`A − ${scale} × B; ${alignment==='linear'?'reference interpolation enabled':'recorded-angle matches only'}. ${warnings.join(' ')}`};
}

/** Recorded-bin maximum and trapezoidal integral over complete observed intervals.
 * No edge interpolation, background subtraction or peak-profile fitting occurs.
 * The sigma uses summed endpoint weights before quadrature (shared endpoints
 * must not be treated as independent contributions from adjacent trapezoids).
 */
export function summarizeRegion(pattern,{minTwoTheta,maxTwoTheta}={}) {
  validatePattern(pattern);
  if(!finite(minTwoTheta)||!finite(maxTwoTheta)||minTwoTheta>=maxTwoTheta||!finite(maxTwoTheta-minTwoTheta)) throw new Error('The angle region needs finite minimum < maximum.');
  const weights=new Float64Array(pattern.angles.length),warnings=[];
  let peakTwoTheta=null,peakIntensity=null,validPoints=0,coveredDegrees=0,segments=0,previousInterval=-2;
  for(let i=0;i<pattern.angles.length;i++) {
    const x=pattern.angles[i];
    if(x<minTwoTheta || x>maxTwoTheta || !usable(pattern,i))continue;
    validPoints++;
    if(peakIntensity===null || pattern.intensity[i]>peakIntensity){peakIntensity=pattern.intensity[i];peakTwoTheta=x;}
    if(i>0 && pattern.angles[i-1]>=minTwoTheta && usable(pattern,i-1) && !pattern.breakBefore?.[i]) {
      const width=x-pattern.angles[i-1];weights[i-1]+=width/2;weights[i]+=width/2;coveredDegrees=safeValue(coveredDegrees+width,'Angular coverage');
      if(previousInterval!==i-1)segments++;previousInterval=i;
    }
  }
  let integral=null,sigmaIntegral=null;
  if(coveredDegrees>0){
    integral=0;let norm=0;
    for(let i=0;i<weights.length;i++) if(weights[i]) {
      integral=safeValue(integral+weights[i]*pattern.intensity[i],'Integrated intensity');
      if(pattern.sigma)norm=safeValue(Math.hypot(norm,weights[i]*pattern.sigma[i]),'Integrated intensity sigma');
    }
    if(pattern.sigma && !(pattern.analysis?.hasInterBinCovariance || pattern.analysis?.interpolatedPoints>0))sigmaIntegral=norm;
  }
  const coverageFraction=Math.min(1,coveredDegrees/(maxTwoTheta-minTwoTheta));
  if(coverageFraction<1-1e-10)warnings.push('Partial coverage: only complete valid adjacent intervals inside the region were integrated; no missing intervals or window edges were filled.');
  if(sigmaIntegral!==null)warnings.push('Integrated-intensity sigma assumes independent observed bins. Available conversion or interpolation covariances are not consumed.');
  else if(integral!==null)warnings.push(pattern.analysis?.hasInterBinCovariance || pattern.analysis?.interpolatedPoints>0?'Integrated-intensity sigma is unavailable because reference alignment creates correlated bins.':'Integrated-intensity sigma is unavailable because the pattern has no usable uncertainty array.');
  if(historicalSigma(pattern))warnings.push('This summary uses supplied legacy-linear sigmas; it is not corrected independent-variance propagation.');
  return {range:[minTwoTheta,maxTwoTheta],peakTwoTheta,peakIntensity,integral,sigmaIntegral,coveredDegrees,coverageFraction,validPoints,segments,warnings};
}

/** Sort known temperatures numerically, retaining repeated-temperature scans. */
export function temperatureSeries(patterns,{temperatures={}}={}) {
  if(!Array.isArray(patterns)||patterns.length>MAX_SERIES)throw new Error('A temperature series supports at most 200 patterns.');
  if(!temperatures||typeof temperatures!=='object'||Array.isArray(temperatures))throw new Error('Manual temperatures must be an object keyed by pattern identity.');
  const entries=[],unknown=[];
  patterns.forEach((pattern,index)=>{
    const manual=Object.prototype.hasOwnProperty.call(temperatures,pattern.id)?temperatures[pattern.id]:null;
    if(present(manual) && (!finite(manual)||manual<0))throw new Error('Manual temperatures must be finite, nonnegative kelvin values.');
    const measured=pattern.temperature?.unit==='K' && pattern.temperature?.source==='measured'?pattern.temperature.mean:null;
    const temperature=present(manual)?manual:finite(measured)&&measured>=0?measured:null;
    if(temperature===null)unknown.push(pattern);
    else entries.push({pattern,temperature,temperatureSource:present(manual)?'manual':'measured',index});
  });
  entries.sort((a,b)=>a.temperature-b.temperature||a.index-b.index);
  return {entries:entries.map(({index,...entry})=>entry),unknown};
}
