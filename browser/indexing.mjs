/** Manual indexing helpers. Peak picks are measured bins, not profile fits.
 * Lattice fitting solves a symmetry-constrained reciprocal metric with pivoted,
 * reorthogonalized QR. The objective is 1/d², not intensity or 2θ residuals.
 * Wavelength is fixed; no zero shift, profile model or parameter ESD is inferred.
 */
import { resolveSpaceGroup, groupSummary, constrainCell, reciprocalMetric,
  reflectionOrbit, isSystematicallyAbsent } from './crystallography.mjs';

const MAX_ASSIGNMENTS = 500;
const RANK_TOLERANCE = 1e-10;
const finitePositive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const norm = values => Math.sqrt(dot(values, values));

/** Find the nearest measured interior local maximum within ±windowDegrees.
 * No smoothing or interpolation is performed. Masked points, missing intervals,
 * and endpoints cannot supply a peak bracket. Intensity ESD is not position ESD.
 */
export function pickNearestPeak(pattern, { twoTheta, windowDegrees = 0.3 } = {}) {
  if (!finitePositive(twoTheta) || twoTheta >= 180 || !finitePositive(windowDegrees) || windowDegrees > 10) {
    throw new Error('Pick a finite 2θ between 0° and 180° with a search half-width greater than 0° and at most 10°.');
  }
  const x = pattern?.angles, y = pattern?.intensity;
  if (!x || !y || x.length !== y.length || x.length < 3) throw new Error('Peak picking needs at least three measured pattern points.');
  const usable = i => Number.isFinite(x[i]) && x[i] > 0 && x[i] < 180 && Number.isFinite(y[i])
    && pattern.valid?.[i] !== false && pattern.valid?.[i] !== 0
    && (!pattern.sigma || Number.isFinite(pattern.sigma[i]) && pattern.sigma[i] > 0);
  let chosen = -1, distance = Infinity;
  for (let i = 1; i < x.length - 1; i++) {
    const delta = Math.abs(x[i] - twoTheta);
    if (delta > windowDegrees || !usable(i - 1) || !usable(i) || !usable(i + 1)
      || !(x[i - 1] < x[i] && x[i] < x[i + 1]) || pattern.breakBefore?.[i] || pattern.breakBefore?.[i + 1]) continue;
    if (y[i] >= y[i - 1] && y[i] >= y[i + 1] && (y[i] > y[i - 1] || y[i] > y[i + 1])
      && (delta < distance || delta === distance && y[i] > y[chosen])) {
      chosen = i; distance = delta;
    }
  }
  if (chosen < 0) throw new Error('No bracketed measured local maximum was found in this window. Avoid gaps/edges, widen the search or enter a peak position manually.');
  const warnings = ['The picked position is a measured bin maximum, not a fitted peak centre; no position uncertainty is estimated.'];
  if (y[chosen] === y[chosen - 1] || y[chosen] === y[chosen + 1]) warnings.push('The maximum is flat-topped; review its position manually.');
  return { index: chosen, twoTheta: x[chosen], intensity: y[chosen],
    sigmaIntensity: Number.isFinite(pattern.sigma?.[chosen]) ? pattern.sigma[chosen] : null,
    method: 'measured-local-maximum', searchHalfWidthDegrees: windowDegrees, warnings };
}

// Reciprocal metric components: [g11,g22,g33,g12,g13,g23]. Each basis column
// expresses the allowed metric, including the requested monoclinic/R setting.
function metricBasis(group) {
  const diagonal = [[1,0,0,0,0,0], [0,1,0,0,0,0], [0,0,1,0,0,0]];
  if (group.crystalSystem === 'cubic') return [[1,1,1,0,0,0]];
  if (group.crystalSystem === 'tetragonal') return [[1,1,0,0,0,0], diagonal[2]];
  if (group.crystalSystem === 'hexagonal' || group.crystalSystem === 'trigonal' && group.choice !== 'R') return [[1,1,0,0.5,0,0], diagonal[2]];
  if (group.crystalSystem === 'trigonal') return [[1,1,1,0,0,0], [0,0,0,1,1,1]];
  if (group.crystalSystem === 'orthorhombic') return diagonal;
  if (group.crystalSystem === 'monoclinic') {
    const cross = [0,0,0,0,0,0]; cross[{ a: 5, b: 4, c: 3 }[group.uniqueAxis]] = 1;
    return [...diagonal, cross];
  }
  return [...diagonal, [0,0,0,1,0,0], [0,0,0,0,1,0], [0,0,0,0,0,1]];
}

export function latticeParameterCount(spaceGroup) { return metricBasis(resolveSpaceGroup(spaceGroup)).length; }

function solveQR(design, target) {
  const n = design.length, p = design[0].length;
  const columns = Array.from({ length: p }, (_, j) => design.map(row => row[j]));
  const scales = columns.map(norm);
  if (scales.some(value => !(value > 0) || !Number.isFinite(value))) throw new Error('Assignments do not determine every independent cell parameter. Add different HKL directions.');
  for (let j = 0; j < p; j++) for (let i = 0; i < n; i++) columns[j][i] /= scales[j];
  const permutation = Array.from({ length: p }, (_, j) => j);
  const R = Array.from({ length: p }, () => Array(p).fill(0)), projection = [];
  let minimumDiagonal = Infinity;
  for (let j = 0; j < p; j++) {
    let pivot = j;
    for (let k = j + 1; k < p; k++) if (norm(columns[k]) > norm(columns[pivot])) pivot = k;
    [columns[j], columns[pivot]] = [columns[pivot], columns[j]];
    [permutation[j], permutation[pivot]] = [permutation[pivot], permutation[j]];
    for (let i = 0; i < j; i++) [R[i][j], R[i][pivot]] = [R[i][pivot], R[i][j]];
    R[j][j] = norm(columns[j]);
    minimumDiagonal = Math.min(minimumDiagonal, R[j][j]);
    if (!(R[j][j] > RANK_TOLERANCE)) throw new Error('Assignments are rank-deficient or ill-conditioned; they do not independently determine this cell. Add peaks with different HKL directions.');
    const q = columns[j].map(value => value / R[j][j]);
    projection[j] = dot(q, target);
    for (let k = j + 1; k < p; k++) {
      let coefficient = dot(q, columns[k]);
      for (let i = 0; i < n; i++) columns[k][i] -= coefficient * q[i];
      // A second orthogonalization pass limits cancellation with near-collinear
      // columns. Pivoting and column normalization give an explicit rank test.
      const correction = dot(q, columns[k]); coefficient += correction;
      for (let i = 0; i < n; i++) columns[k][i] -= correction * q[i];
      R[j][k] = coefficient;
    }
  }
  const pivoted = Array(p).fill(0);
  for (let j = p - 1; j >= 0; j--) {
    let rhs = projection[j];
    for (let k = j + 1; k < p; k++) rhs -= R[j][k] * pivoted[k];
    pivoted[j] = rhs / R[j][j];
  }
  const solution = Array(p);
  for (let j = 0; j < p; j++) solution[permutation[j]] = pivoted[j] / scales[permutation[j]];
  if (solution.some(value => !Number.isFinite(value))) throw new Error('Fitted reciprocal metric is outside the supported numerical range.');
  return { solution, rank: p, minimumNormalizedQRDiagonal: minimumDiagonal };
}

function cellFromReciprocal([A, B, C, D, E, F]) {
  const scale = Math.max(A, B, C);
  if (!(scale > 0) || !Number.isFinite(scale)) throw new Error('Assigned peaks produce a nonphysical reciprocal metric. Review the HKLs and positions.');
  [A,B,C,D,E,F] = [A,B,C,D,E,F].map(value => value / scale);
  const det = A*B*C + 2*D*E*F - A*F*F - B*E*E - C*D*D;
  if (!(A > 0 && A*B-D*D > 1e-12 && det > 1e-12)) throw new Error('Assigned peaks produce a nonpositive or nearly singular metric. Review the HKLs and positions.');
  const inverse = [(B*C-F*F), (E*F-D*C), (D*F-B*E),
    (E*F-D*C), (A*C-E*E), (D*E-A*F),
    (D*F-B*E), (D*E-A*F), (A*B-D*D)].map(value => value / (det * scale));
  const [a,b,c] = [inverse[0],inverse[4],inverse[8]].map(Math.sqrt);
  const angle = cosine => Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI;
  return [a,b,c,angle(inverse[5]/(b*c)),angle(inverse[2]/(a*c)),angle(inverse[1]/(a*b))];
}

function predictedTwoTheta(cell, wavelength, { h,k,l }) {
  const m = reciprocalMetric(cell);
  const inverseD2 = h*h*m[0]+k*k*m[4]+l*l*m[8]+2*h*k*m[1]+2*h*l*m[2]+2*k*l*m[5];
  const sine = wavelength * Math.sqrt(inverseD2) / 2;
  return sine > 0 && sine < 1 ? Math.asin(sine) * 360 / Math.PI : null;
}

/** Return a candidate unit cell; callers must explicitly apply it.
 * If position uncertainties are supplied they must be positive for EVERY row.
 * They are propagated to 1/d² by first-order Bragg geometry; intensity ESDs must
 * never be passed here. With no position ESDs, the objective is equal-weight
 * inverse-d-squared residuals. RMS in degrees is descriptive, not a fit ESD.
 */
export function fitLattice({ spaceGroup, cell, wavelength, assignments, refineZero = false } = {}) {
  if (refineZero !== false) throw new Error('Zero shift is not fitted; calibrate it separately. Wavelength and angle zero are fixed.');
  const group = resolveSpaceGroup(spaceGroup), initialCell = constrainCell(cell, group);
  if (!finitePositive(wavelength) || wavelength > 1000) throw new Error('Fit wavelength must be positive and at most 1,000 Å.');
  const basis = metricBasis(group), parameterCount = basis.length;
  if (!Array.isArray(assignments) || assignments.length < parameterCount) throw new Error(`At least ${parameterCount} independent assigned peaks are needed for this setting.`);
  if (assignments.length > MAX_ASSIGNMENTS) throw new Error(`Use at most ${MAX_ASSIGNMENTS} assigned peaks in one fit.`);
  const usedFamilies = new Set(), usedDesigns = new Set(), usedAngles = [];
  const rows = assignments.map((row, i) => {
    const hkl = [row?.h, row?.k, row?.l];
    if (hkl.some(value => !Number.isInteger(value) || Math.abs(value) > 10000) || hkl.every(value => value === 0)) throw new Error(`Assignment ${i+1}: HKL must be nonzero integer indices with magnitude at most 10,000.`);
    if (!finitePositive(row.twoTheta) || row.twoTheta >= 180) throw new Error(`Assignment ${i+1}: observed 2θ must lie strictly between 0° and 180°.`);
    if (isSystematicallyAbsent(hkl, group)) throw new Error(`Assignment ${i+1}: (${hkl.join(' ')}) is systematically absent in this space-group setting.`);
    const family = reflectionOrbit(hkl, group)[0].join(',');
    if (usedFamilies.has(family)) throw new Error(`Assignment ${i+1}: this symmetry-equivalent reflection family is already assigned. Count each observed peak once.`);
    usedFamilies.add(family);
    const [h,k,l] = hkl, components = [h*h,k*k,l*l,2*h*k,2*h*l,2*k*l];
    const designKey = basis.map(vector => dot(vector,components)).join(',');
    if (usedDesigns.has(designKey)) throw new Error(`Assignment ${i+1}: these HKLs are always coincident with another assigned family under the selected cell symmetry. Count that peak once.`);
    usedDesigns.add(designKey);
    if (usedAngles.some(value => Math.abs(value-row.twoTheta) < 1e-9)) throw new Error(`Assignment ${i+1}: the same observed peak position is assigned more than once. Coincident HKLs do not supply independent observations.`);
    usedAngles.push(row.twoTheta);
    const sigma = row.sigmaTwoTheta;
    if (sigma !== undefined && sigma !== null && !finitePositive(sigma)) throw new Error(`Assignment ${i+1}: position uncertainty must be positive and finite, or omitted for every row.`);
    const inverseD2 = (2*Math.sin(row.twoTheta*Math.PI/360)/wavelength)**2;
    const sigmaInverseD2 = sigma === undefined || sigma === null ? null : Math.PI/90/wavelength**2 * Math.sin(row.twoTheta*Math.PI/180) * sigma;
    if (sigmaInverseD2 !== null && !finitePositive(sigmaInverseD2)) throw new Error(`Assignment ${i+1}: propagated position uncertainty is outside the supported numerical range.`);
    return { h: hkl[0], k: hkl[1], l: hkl[2], twoTheta: row.twoTheta, sigmaTwoTheta: sigma ?? null, inverseD2, sigmaInverseD2 };
  });
  const weighted = rows.every(row => row.sigmaInverseD2 !== null);
  if (!weighted && rows.some(row => row.sigmaInverseD2 !== null)) throw new Error('Supply a position uncertainty for every assignment, or leave all position uncertainties blank. Intensity ESD is not peak-position uncertainty.');
  const minimumSigma = weighted ? Math.min(...rows.map(row => row.sigmaInverseD2)) : 1;
  const design = [], target = [];
  for (const row of rows) {
    const {h,k,l} = row, components = [h*h,k*k,l*l,2*h*k,2*h*l,2*k*l];
    const weight = weighted ? minimumSigma / row.sigmaInverseD2 : 1;
    design.push(basis.map(vector => dot(vector, components)*weight));
    target.push(row.inverseD2*weight);
  }
  const solved = solveQR(design, target);
  const metric = Array(6).fill(0);
  for (let j = 0; j < parameterCount; j++) for (let i = 0; i < 6; i++) metric[i] += solved.solution[j]*basis[j][i];
  const candidate = constrainCell(cellFromReciprocal(metric), group);
  const residuals = rows.map(row => {
    const calculatedTwoTheta = predictedTwoTheta(candidate,wavelength,row);
    if (calculatedTwoTheta === null) throw new Error('The fitted cell places an assigned reflection outside the physical Bragg range. Review the assignments.');
    return { h:row.h,k:row.k,l:row.l,twoTheta:row.twoTheta,sigmaTwoTheta:row.sigmaTwoTheta,
      calculatedTwoTheta,residualDegrees:row.twoTheta-calculatedTwoTheta,
      initialCalculatedTwoTheta:predictedTwoTheta(initialCell,wavelength,row) };
  });
  const rms = values => Math.sqrt(values.reduce((sum,value)=>sum+value*value,0)/values.length);
  const degreesOfFreedom = rows.length-parameterCount;
  const warnings = [weighted
    ? 'Weights use supplied peak-position uncertainties propagated to 1/d² by a first-order approximation; these must not be intensity ESDs.'
    : 'Equal weights are used in 1/d²; no peak-position uncertainties were supplied.',
    'Wavelength and angle zero are fixed. RMS in degrees is descriptive; no cell uncertainty, profile fit or phase identification is claimed.'];
  if (!degreesOfFreedom) warnings.push('Exactly determined cell: no redundant peaks remain to assess the residual fit.');
  if (solved.minimumNormalizedQRDiagonal < 1e-5) warnings.push('The assignments weakly constrain some cell directions; add more independent HKLs and inspect sensitivity.');
  const initialRmsDegrees = residuals.every(row=>row.initialCalculatedTwoTheta!==null) ? rms(residuals.map(row=>row.twoTheta-row.initialCalculatedTwoTheta)) : null;
  return { cell:candidate,initialCell,group:groupSummary(group),wavelength,residuals,
    rmsDegrees:rms(residuals.map(row=>row.residualDegrees)),initialRmsDegrees,
    rank:solved.rank,parameterCount,degreesOfFreedom,weighted,
    objective:weighted?'weighted-inverse-d-squared':'equal-weight-inverse-d-squared',
    minimumNormalizedQRDiagonal:solved.minimumNormalizedQRDiagonal,warnings };
}
