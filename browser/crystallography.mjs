/** Reflection positions for manual powder-pattern exploration, not intensities.
 * Full space-group operations come from pinned spglib data, independently
 * checked against Gemmi offline. No atoms, magnetic order, texture or profile
 * parameters are assumed. Friedel pairs share a powder line.
 */
import { SPACE_GROUP_DATA, SPACE_GROUP_PROVENANCE } from './space-groups.mjs';
export { SPACE_GROUP_PROVENANCE };

const DEN = SPACE_GROUP_PROVENANCE.translationDenominator;
const MAX_CANDIDATES = 300000;
const MAX_FAMILIES = 20000;
const normal = value => String(value).trim().replace(/[−–]/g, '-').replace(/[\s_]/g, '').toLowerCase();
const systemFor = n => n <= 2 ? 'triclinic' : n <= 15 ? 'monoclinic' : n <= 74 ? 'orthorhombic' : n <= 142 ? 'tetragonal' : n <= 167 ? 'trigonal' : n <= 194 ? 'hexagonal' : 'cubic';

export const SPACE_GROUPS = Object.freeze(SPACE_GROUP_DATA.map(source => {
  const crystalSystem = systemFor(source.number);
  const uniqueAxis = crystalSystem === 'monoclinic' ? (source.choice.match(/[abc]/)?.[0] || 'b') : null;
  const uniqueRotations = [...new Map(source.operations.map(op => [op.slice(0, 9).join(','), Object.freeze(op.slice(0, 9))])).values()];
  return Object.freeze({ ...source, id: `hall:${source.hall}`, crystalSystem, uniqueAxis,
    setting: source.choice || 'standard',
    operations: Object.freeze(source.operations.map(op => Object.freeze(op))),
    rotations: Object.freeze(uniqueRotations), aliases: Object.freeze(source.aliases) });
}));
const byHall = new Map(SPACE_GROUPS.map(g => [g.hall, g]));
const byNumber = new Map();
const fullNames = new Map();
const shortNames = new Map();
for (const group of SPACE_GROUPS) {
  if (!byNumber.has(group.number)) byNumber.set(group.number, group);
  for (const name of [group.fullSymbol, ...group.aliases]) {
    const key = normal(name);
    if (!fullNames.has(key)) fullNames.set(key, group);
  }
  const key = normal(group.symbol);
  if (!shortNames.has(key)) shortNames.set(key, group);
}

/** Number selects the first Hall setting. Explicit suffix chooses axes/origin.
 * Examples: P 21/c, P 1 1 21/a, R -3 m:H, R -3 m:R, 227:2, hall:526.
 * Numeric Hall ids are deliberately prefixed to distinguish them from IT numbers.
 */
export function resolveSpaceGroup(input) {
  if (input && typeof input === 'object') input = input.id;
  const text = normal(input ?? '');
  if (!text) throw new Error('Enter a space-group number (1–230) or Hermann–Mauguin symbol.');
  const hallMatch = /^hall:(\d+)$/.exec(text);
  if (hallMatch) {
    const group = byHall.get(Number(hallMatch[1]));
    if (group) return group;
    throw new Error('Hall setting must be between 1 and 530.');
  }
  const separator = text.lastIndexOf(':');
  const name = separator < 0 ? text : text.slice(0, separator);
  const choice = separator < 0 ? null : text.slice(separator + 1);
  if (choice === '') throw new Error('Supply a setting after the colon, or omit the colon to use the default setting.');
  let group = /^\d+$/.test(name) ? byNumber.get(Number(name)) : fullNames.get(name) || shortNames.get(name);
  if (!group) throw new Error(`Unknown space group “${String(input)}”. Use a listed symbol or number 1–230.`);
  if (choice !== null) {
    const candidates = SPACE_GROUPS.filter(g => g.number === group.number && normal(g.choice) === choice);
    if (!candidates.length) throw new Error(`Setting “${choice}” is not available for space group ${group.number}. Select an explicit setting from the list.`);
    // A setting suffix identifies the Hall choice within this group type.
    group = candidates.find(g => normal(g.fullSymbol) === name || normal(g.symbol) === name) || candidates[0];
  }
  return group;
}

export function groupSummary(group) {
  const { id, number, symbol, fullSymbol, hallSymbol, choice, crystalSystem, uniqueAxis, setting, pointGroup } = group;
  return { id, number, symbol, fullSymbol, hallSymbol, choice, crystalSystem, uniqueAxis, setting, pointGroup };
}

function numericCell(cell) {
  if (!Array.isArray(cell) || cell.length !== 6 || cell.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
    throw new Error('Enter six finite lattice parameters: a, b, c, α, β, γ.');
  }
  return [...cell];
}

/** Enforce the selected setting's conventional metric; independent values win.
 * a is the shared edge; alpha is the shared rhombohedral angle. Monoclinic
 * settings retain only the angle on their stated unique axis.
 */
export function constrainCell(cell, groupInput) {
  const group = resolveSpaceGroup(groupInput);
  const result = numericCell(cell);
  switch (group.crystalSystem) {
    case 'monoclinic':
      for (let i = 0; i < 3; i++) if ('abc'[i] !== group.uniqueAxis) result[3 + i] = 90;
      break;
    case 'orthorhombic': result.splice(3, 3, 90, 90, 90); break;
    case 'tetragonal': result[1] = result[0]; result.splice(3, 3, 90, 90, 90); break;
    case 'trigonal':
      if (group.choice === 'R') {
        result[1] = result[2] = result[0]; result[4] = result[5] = result[3]; break;
      }
      // Other trigonal settings and hexagonal-axis R groups use a hexagonal cell.
    case 'hexagonal': result[1] = result[0]; result.splice(3, 3, 90, 90, 120); break;
    case 'cubic': result[1] = result[2] = result[0]; result.splice(3, 3, 90, 90, 90); break;
  }
  reciprocalMetric(result); // Reject impossible or numerically singular cells.
  return result;
}

/** Inverse of the direct metric in Å², in row-major order. */
export function reciprocalMetric(cellInput) {
  const [a, b, c, alpha, beta, gamma] = numericCell(cellInput);
  if ([a, b, c].some(v => v <= 0 || v > 10000)) throw new Error('Cell lengths must be positive and at most 10,000 Å.');
  if ([alpha, beta, gamma].some(v => v <= 0 || v >= 180)) throw new Error('Cell angles must lie strictly between 0° and 180°.');
  const [ca, cb, cg] = [alpha, beta, gamma].map(v => Math.cos(v * Math.PI / 180));
  const volumeFactor = 1 + 2 * ca * cb * cg - ca * ca - cb * cb - cg * cg;
  if (!(volumeFactor > 1e-10)) throw new Error('The lattice angles form an impossible or nearly singular unit cell.');
  const det = a * a * b * b * c * c * volumeFactor;
  const A = a * a, B = b * b, C = c * c, D = a * b * cg, E = a * c * cb, F = b * c * ca;
  const metric = [(B*C-F*F)/det, (E*F-D*C)/det, (D*F-B*E)/det,
    (E*F-D*C)/det, (A*C-E*E)/det, (D*E-A*F)/det,
    (D*F-B*E)/det, (D*E-A*F)/det, (A*B-D*D)/det];
  if (metric.some(v => !Number.isFinite(v))) throw new Error('Cell metric is outside the supported numerical range.');
  return metric;
}

const keyOf = hkl => hkl.join(',');
const transformed = (r, [h,k,l]) => [r[0]*h+r[3]*k+r[6]*l, r[1]*h+r[4]*k+r[7]*l, r[2]*h+r[5]*k+r[8]*l];
const compareHkl = (a,b) => a[0]-b[0] || a[1]-b[1] || a[2]-b[2];

/** General-position systematic absences only: space-group translation phases
 * must be integral for every operation that leaves this reciprocal vector fixed.
 * Integer translations /24 make this test exact (no trig threshold).
 */
export function isSystematicallyAbsent(hkl, groupInput) {
  checkHkl(hkl);
  const group = resolveSpaceGroup(groupInput);
  for (const op of group.operations) {
    const h = transformed(op, hkl);
    if (h[0] === hkl[0] && h[1] === hkl[1] && h[2] === hkl[2]
        && (hkl[0]*op[9] + hkl[1]*op[10] + hkl[2]*op[11]) % DEN !== 0) return true;
  }
  return false;
}

export function reflectionOrbit(hkl, groupInput) {
  checkHkl(hkl);
  const group = resolveSpaceGroup(groupInput);
  const orbit = new Map();
  for (const r of group.rotations) {
    const out = transformed(r, hkl);
    orbit.set(keyOf(out), out);
    const opposite = out.map(v => v === 0 ? 0 : -v);
    orbit.set(keyOf(opposite), opposite);
  }
  return [...orbit.values()].sort((a,b) => -compareHkl(a,b));
}

function checkHkl(hkl) {
  // Bound products with rational translation numerators well inside exact JS
  // integer arithmetic. Enumeration always produces substantially smaller HKL.
  if (!Array.isArray(hkl) || hkl.length !== 3 || hkl.some(v => !Number.isInteger(v) || Math.abs(v) > 1000000)) throw new Error('HKL indices must be three integers of magnitude at most 1,000,000.');
}

export function calculateReflections(options = {}) {
  const group = resolveSpaceGroup(options.spaceGroup);
  const cell = constrainCell(options.cell, group);
  const wavelength = options.wavelength;
  const minTwoTheta = options.minTwoTheta ?? 0;
  const maxTwoTheta = options.maxTwoTheta ?? 160;
  if (typeof wavelength !== 'number' || !Number.isFinite(wavelength) || wavelength <= 0 || wavelength > 1000) throw new Error('Wavelength must be positive and at most 1,000 Å.');
  if (![minTwoTheta, maxTwoTheta].every(v => typeof v === 'number' && Number.isFinite(v))
      || minTwoTheta < 0 || maxTwoTheta >= 180 || minTwoTheta >= maxTwoTheta) throw new Error('Use a 2θ range with 0 ≤ minimum < maximum < 180°.');
  if (options.includeForbidden !== undefined && typeof options.includeForbidden !== 'boolean') throw new Error('The forbidden-reflection setting must be on or off.');
  const reciprocal = reciprocalMetric(cell);
  const gmax = 2 * Math.sin(maxTwoTheta * Math.PI / 360) / wavelength;
  const gmin = 2 * Math.sin(minTwoTheta * Math.PI / 360) / wavelength;
  // Cauchy–Schwarz: |h|=|g·a| ≤ |g|a. This bound is valid even for skew cells.
  const bounds = cell.slice(0, 3).map(a => Math.floor(a * gmax + 1e-10));
  const candidates = bounds.reduce((product, bound) => product * (2 * bound + 1), 1) - 1;
  if (!Number.isSafeInteger(candidates) || candidates > MAX_CANDIDATES) throw new Error(`This cell/range needs ${candidates.toLocaleString('en-US')} HKL candidates. Reduce the upper 2θ limit or cell size, or increase wavelength (limit ${MAX_CANDIDATES.toLocaleString('en-US')}).`);
  const seen = new Set(), rows = [];
  let forbiddenFamilies = 0, allowedFamilies = 0;
  const q2max = gmax*gmax, q2min = gmin*gmin;
  for (let h = -bounds[0]; h <= bounds[0]; h++) {
    for (let k = -bounds[1]; k <= bounds[1]; k++) {
      for (let l = -bounds[2]; l <= bounds[2]; l++) {
        if ((!h && !k && !l) || seen.has(`${h},${k},${l}`)) continue;
        const dstar2 = h*h*reciprocal[0] + k*k*reciprocal[4] + l*l*reciprocal[8]
          + 2*h*k*reciprocal[1] + 2*h*l*reciprocal[2] + 2*k*l*reciprocal[5];
        if (!(dstar2 > 0) || dstar2 > q2max * (1 + 1e-12) || dstar2 < q2min * (1 - 1e-12)) continue;
        const orbit = reflectionOrbit([h,k,l], group);
        for (const equivalent of orbit) seen.add(keyOf(equivalent));
        const representative = orbit[0];
        const allowed = !isSystematicallyAbsent(representative, group);
        if (allowed) allowedFamilies++; else forbiddenFamilies++;
        if (!allowed && !options.includeForbidden) continue;
        const d = 1 / Math.sqrt(dstar2);
        const twoTheta = 360 / Math.PI * Math.asin(Math.min(1, wavelength / (2*d)));
        rows.push({ h: representative[0], k: representative[1], l: representative[2], hkl: representative,
          multiplicity: orbit.length, d, q: 2*Math.PI/d, twoTheta, allowed });
        if (rows.length > MAX_FAMILIES) throw new Error(`More than ${MAX_FAMILIES} reflection families. Reduce the angle range or cell size.`);
      }
    }
  }
  rows.sort((a,b) => a.twoTheta-b.twoTheta || -compareHkl(a.hkl,b.hkl));
  return { group: groupSummary(group), cell, wavelength, rows,
    limits: { minTwoTheta, maxTwoTheta, hklBounds: bounds, candidates, maxCandidates: MAX_CANDIDATES,
      maxFamilies: MAX_FAMILIES, allowedFamilies, forbiddenFamilies, truncated: false },
    interpretation: 'Peak positions and general-position systematic absences only. Stick heights do not predict intensity. Multiplicity includes Friedel pairs; coincident inequivalent families are retained separately. Magnetic and atom-dependent extinctions are not modeled.' };
}
