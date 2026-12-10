/** Bounded CIF 1.x cell/symmetry reader for position overlays, not structures.
 * Syntax follows IUCr CIF 1.1: quoted values, column-one semicolon text and
 * flat loops. Never executes CIF contents. Atoms/intensities are not imported.
 * https://www.iucr.org/what-we-do/digital-standards/cif/cif1/file-syntax
 */
import { SPACE_GROUPS, constrainCell, reciprocalMetric } from './crystallography.mjs';
export const CIF_LIMITS = Object.freeze({ characters: 4 * 1024 * 1024, tokens: 250000, blocks: 16, operations: 192 });
const tagKey = value => value.toLowerCase().replaceAll('.', '_');
const hmKey = value => value.trim().replace(/[−–]/g, '-').replace(/[\s_]/g, '').toLowerCase();
const hallKey = value => value.trim().replace(/[−–]/g, '-').replace(/[_\s]+/g, ' ').toLowerCase();
const missing = value => value === undefined || value === '?' || value === '.';
const reserved = token => !token.quoted && (/^(data_|save_)/i.test(token.value) || /^(loop_|stop_|global_)$/i.test(token.value) || token.value.startsWith('_'));

function tokenize(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('CIF file is empty.');
  if (text.length > CIF_LIMITS.characters) throw new Error('CIF files must be 4 MiB or smaller.');
  if (/\x00/.test(text)) throw new Error('Binary data are not CIF text.');
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^#\\#CIF_2\.0/.test(text)) throw new Error('CIF 2.0 containers are not supported; export a CIF 1.x file.');
  const tokens = []; let i = 0, line = 1, column = 0;
  const step = () => { const c = text[i++]; if (c === '\n') { line++; column = 0; } else column++; return c; };
  const add = (value, quoted, startLine) => {
    if (tokens.length >= CIF_LIMITS.tokens) throw new Error(`CIF exceeds the ${CIF_LIMITS.tokens.toLocaleString('en-US')} token limit.`);
    tokens.push({ value, quoted, line: startLine });
  };
  while (i < text.length) {
    if (/\s/.test(text[i])) { step(); continue; }
    if (text[i] === '#') { while (i < text.length && text[i] !== '\n') step(); continue; }
    const startLine = line;
    if (text[i] === ';' && column === 0) {
      step(); let value = '', closed = false;
      while (i < text.length) {
        if (text[i] === ';' && column === 0) { step(); closed = true; break; }
        value += step();
      }
      if (!closed) throw new Error(`CIF line ${startLine}: unterminated semicolon text field.`);
      if (i < text.length && !/\s/.test(text[i])) throw new Error(`CIF line ${line}: text-field terminator needs trailing whitespace.`);
      add(value.replace(/\n$/, ''), true, startLine); continue;
    }
    if (text[i] === '"' || text[i] === "'") {
      const quote = step(); let value = '', closed = false;
      while (i < text.length) {
        if (text[i] === '\n') throw new Error(`CIF line ${startLine}: quoted values cannot cross a line; use a semicolon text field.`);
        const c = step();
        if (c === quote && (i === text.length || /\s/.test(text[i]))) { closed = true; break; }
        value += c;
      }
      if (!closed) throw new Error(`CIF line ${startLine}: unterminated quoted value.`);
      add(value, true, startLine); continue;
    }
    let value = '';
    while (i < text.length && !/\s/.test(text[i])) value += step();
    if (/^[\[\]{}]/.test(value)) throw new Error(`CIF line ${startLine}: CIF 2.0 list/table syntax is unsupported.`);
    add(value, false, startLine);
  }
  return tokens;
}

function parseBlocks(text) {
  const tokens = tokenize(text), blocks = [], names = new Set(); let i = 0, block;
  const fail = (token, message) => { throw new Error(`CIF line ${token?.line || 1}: ${message}`); };
  const set = (tag, values) => {
    const key = tagKey(tag.value);
    if (block.tags.has(key)) fail(tag, `duplicate tag ${tag.value}.`);
    block.tags.set(key, values);
  };
  while (i < tokens.length) {
    const token = tokens[i++], lower = token.value.toLowerCase();
    if (!token.quoted && lower.startsWith('data_')) {
      const name = token.value.slice(5);
      if (!name) fail(token, 'data_ must have a block name.');
      if (names.has(name.toLowerCase())) fail(token, `duplicate data block ${name}.`);
      if (blocks.length >= CIF_LIMITS.blocks) fail(token, `at most ${CIF_LIMITS.blocks} data blocks are supported.`);
      names.add(name.toLowerCase()); block = { name, tags: new Map() }; blocks.push(block); continue;
    }
    if (!block) fail(token, 'expected data_<name> before tags or values.');
    if (!token.quoted && lower === 'loop_') {
      const tags = [];
      while (i < tokens.length && !tokens[i].quoted && tokens[i].value.startsWith('_')) tags.push(tokens[i++]);
      if (!tags.length) fail(token, 'loop_ requires column tags.');
      const values = [];
      while (i < tokens.length && !reserved(tokens[i])) values.push(tokens[i++].value);
      if (!values.length || values.length % tags.length) fail(token, 'loop values must form complete, nonempty rows.');
      const columns = tags.map(() => []);
      values.forEach((value, index) => columns[index % tags.length].push(value));
      tags.forEach((tag, column) => set(tag, columns[column]));
    } else if (!token.quoted && token.value.startsWith('_')) {
      if (!tokens[i] || reserved(tokens[i])) fail(token, `${token.value} requires a value.`);
      set(token, [tokens[i++].value]);
    } else if (!token.quoted && /^(save_|stop_|global_)/i.test(lower)) fail(token, 'save frames, global blocks and stop_ constructs are unsupported in this CIF 1.x phase reader.');
    else fail(token, `unexpected value “${token.value.slice(0,80)}”.`);
  }
  if (!blocks.length) throw new Error('CIF contains no data blocks.');
  return blocks;
}

function valuesFor(block, names) {
  return names.flatMap(name => (block.tags.get(name) || []).filter(value => !missing(value)));
}
function one(block, names, label) {
  const values = valuesFor(block, names);
  if (values.length > 1 && new Set(values).size !== 1) throw new Error(`${label} has multiple or conflicting values; each phase needs its own data block.`);
  return values[0];
}
function cifNumber(text, label) {
  if (missing(text)) throw new Error(`${label} is missing or unknown.`);
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\((\d+)\))?([eE][+-]?\d+)?(?:\((\d+)\))?$/.exec(text.trim());
  if (!match || match[2] && match[4]) throw new Error(`${label} must be a finite CIF number, optionally with a standard uncertainty.`);
  const value = Number(match[1] + (match[3] || ''));
  if (!Number.isFinite(value)) throw new Error(`${label} must be finite.`);
  return value;
}
function cellFor(block) {
  const names = ['length_a','length_b','length_c','angle_alpha','angle_beta','angle_gamma'];
  const raw = names.map(name => one(block, [`_cell_${name}`], `_cell_${name}`));
  const cell = raw.map((value, i) => cifNumber(value, `_cell_${names[i]}`));
  reciprocalMetric(cell);
  return { cell, raw };
}
function compatibleCell(cell, group) {
  try {
    const constrained = constrainCell(cell, group);
    return cell.every((value, i) => Math.abs(value - constrained[i]) <= (i < 3 ? Math.max(1, Math.abs(value)) * 1e-6 : 1e-4));
  } catch { return false; }
}

/** Only affine crystallographic x,y,z expressions; no eval or executable syntax. */
export function parseSymmetryOperation(text) {
  if (typeof text !== 'string' || text.length > 200) throw new Error('Invalid or excessive CIF symmetry operation.');
  const parts = text.toLowerCase().replace(/\s/g, '').split(',');
  if (parts.length !== 3) throw new Error(`Symmetry operation “${text}” needs three x,y,z expressions.`);
  const rotation = [], translation = [];
  for (const part of parts) {
    if (!part || !/^[+\-xyz0-9./*]+$/.test(part)) throw new Error(`Unsupported symmetry expression “${part}”.`);
    const terms = part.match(/[+-]?[^+-]+/g) || [];
    if (terms.join('') !== part) throw new Error(`Malformed symmetry expression “${part}”.`);
    const row = [0,0,0]; let shift = 0;
    for (const term of terms) {
      const variable = /^([+-]?)(\d{0,2})\*?([xyz])$/.exec(term);
      if (variable) { row['xyz'.indexOf(variable[3])] += (variable[1] === '-' ? -1 : 1) * (variable[2] ? Number(variable[2]) : 1); continue; }
      const rational = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\/(\d+))?$/.exec(term);
      if (!rational || Number(rational[2]) === 0) throw new Error(`Unsupported symmetry term “${term}”.`);
      const value = Number(rational[1]) / Number(rational[2] || 1);
      if (!Number.isFinite(value) || Math.abs(value) > 100) throw new Error('Symmetry translation is outside the supported range.');
      shift += value;
    }
    const fraction = ((shift % 1) + 1) % 1, scaled = Math.round(fraction * 24) % 24;
    if (Math.abs(fraction * 24 - Math.round(fraction * 24)) > 1e-7) throw new Error('Symmetry translations must be integral multiples of 1/24.');
    rotation.push(...row); translation.push(scaled);
  }
  const r = rotation, det = r[0]*(r[4]*r[8]-r[5]*r[7])-r[1]*(r[3]*r[8]-r[5]*r[6])+r[2]*(r[3]*r[7]-r[4]*r[6]);
  if (Math.abs(det) !== 1) throw new Error('Symmetry rotation must be an invertible integer matrix with determinant ±1.');
  return [...rotation, ...translation];
}
const operationKey = operations => operations.map(op => op.join(',')).sort().join(';');
const operationGroups = new Map();
for (const group of SPACE_GROUPS) {
  const key = operationKey(group.operations);
  if (!operationGroups.has(key)) operationGroups.set(key, []);
  operationGroups.get(key).push(group);
}
const NUMBER_TAGS = ['_space_group_it_number','_symmetry_int_tables_number'];
const HALL_TAGS = ['_space_group_name_hall','_symmetry_space_group_name_hall'];
const HM_TAGS = ['_space_group_name_h-m_alt','_symmetry_space_group_name_h-m'];
const OP_TAGS = ['_space_group_symop_operation_xyz','_symmetry_equiv_pos_as_xyz'];

function hmCandidates(value) {
  const key = hmKey(value), separator = key.lastIndexOf(':');
  const base = separator < 0 ? key : key.slice(0,separator), choice = separator < 0 ? null : key.slice(separator+1);
  let candidates = SPACE_GROUPS.filter(group => hmKey(group.fullSymbol) === base);
  let exact = candidates.length > 0;
  if (!candidates.length) {
    // Conventional short monoclinic notation omits the two identity directions.
    candidates = SPACE_GROUPS.filter(group => group.crystalSystem === 'monoclinic' && group.uniqueAxis === 'b' && hmKey(group.fullSymbol.split(/\s+/).filter(word => word !== '1').join(' ')) === base);
    exact = candidates.length > 0;
  }
  if (!candidates.length) candidates = SPACE_GROUPS.filter(group => hmKey(group.symbol) === base || group.aliases.some(alias => hmKey(alias) === base));
  if (choice !== null) { candidates = candidates.filter(group => group.choice.toLowerCase() === choice); exact = true; }
  if (!candidates.length) throw new Error(`Unrecognized H–M space group “${value}”. Supply a standard Hall symbol or complete symmetry operations.`);
  return { candidates, exact, input: value };
}
function resolveGroup(block, cell, warnings) {
  let candidates = SPACE_GROUPS, strong = false; const resolution = [];
  const restrict = (allowed, description) => {
    const ids = new Set(allowed.map(group => group.id));
    candidates = candidates.filter(group => ids.has(group.id));
    if (!candidates.length) throw new Error(`Conflicting or unsupported space-group metadata (${description}).`);
  };
  const numberValues = valuesFor(block, NUMBER_TAGS);
  for (const rawNumber of numberValues) {
    const value = rawNumber.trim();
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 230) throw new Error('Space-group IT number must be an integer from 1 to 230.');
    restrict(SPACE_GROUPS.filter(group => group.number === Number(value)), 'IT number');
  }
  const hallValues = valuesFor(block, HALL_TAGS);
  for (const value of hallValues) {
    const found = SPACE_GROUPS.filter(group => hallKey(group.hallSymbol) === hallKey(value));
    if (!found.length) throw new Error(`Unsupported Hall symbol “${value}”. Custom basis/origin transformations need conversion to a supported setting first.`);
    restrict(found, 'Hall symbol'); strong = true; resolution.push('Hall symbol');
  }
  const declarations = valuesFor(block, HM_TAGS).map(hmCandidates);
  for (const { candidates: found, exact } of declarations) {
    // An exact full/axis-specific H–M symbol constrains the setting, not only type.
    restrict(exact ? found : SPACE_GROUPS.filter(group => found.some(other => other.number === group.number)), 'H–M symbol');
  }
  const operationLists = OP_TAGS.map(tag => block.tags.get(tag)).filter(Boolean);
  for (const values of operationLists) {
    if (!values.length || values.length > CIF_LIMITS.operations) throw new Error('A symmetry loop needs 1–192 complete operations, not generators.');
    const operations = values.map(parseSymmetryOperation), key = operationKey(operations);
    if (new Set(operations.map(op => op.join(','))).size !== operations.length) throw new Error('Symmetry loop contains duplicate operations.');
    const found = operationGroups.get(key);
    if (!found) throw new Error('Symmetry operations do not match a complete supported Hall setting. A custom basis/origin or an incomplete operation list needs conversion before import.');
    restrict(found, 'complete symmetry operations'); strong = true; resolution.push('complete symmetry operations');
  }
  const codes = valuesFor(block, ['_space_group_it_coordinate_system_code']);
  for (const value of codes) {
    const code = value.toLowerCase();
    restrict(SPACE_GROUPS.filter(group => group.choice.toLowerCase() === code || code === 'abc' && group.choice === ''), 'coordinate-system code');
    strong = true; resolution.push('coordinate-system code');
  }
  if (!numberValues.length && !hallValues.length && !declarations.length && !operationLists.length) throw new Error('No space group is supplied. Provide an H–M symbol, Hall symbol, IT number or complete symmetry operations.');
  const beforeMetric = candidates;
  candidates = candidates.filter(group => compatibleCell(cell, group));
  if (!candidates.length) throw new Error('The cell parameters conflict with the stated space-group setting; the importer will not silently change the cell or swap axes.');
  if (candidates.length < beforeMetric.length && !strong) resolution.push('cell metric distinguishes axes');
  if (!strong && declarations.length) {
    for (const declaration of declarations) {
      const preferred = candidates.filter(group => declaration.candidates.some(other => other.id === group.id));
      if (preferred.length) candidates = preferred;
    }
    resolution.push('H–M symbol');
  }
  if (candidates.length > 1) {
    const sameAxes = new Set(candidates.map(group => group.fullSymbol)).size === 1 && candidates.every(group => /^[12]$/.test(group.choice));
    const sameOperations = new Set(candidates.map(group => operationKey(group.operations))).size === 1;
    if (!sameAxes && !sameOperations) throw new Error(`The space-group setting is ambiguous (${candidates.length} possibilities). Add a full H–M symbol, Hall symbol, coordinate-system code or complete symmetry operations.`);
    warnings.push(sameAxes ? `Origin choice is unspecified; ${candidates[0].id} (origin ${candidates[0].choice}) is used. Origin choice does not affect these positions or general absences; atomic coordinates are not imported.` : `Equivalent operation sets identify several setting labels; ${candidates[0].id} is used.`);
  }
  const group = candidates[0];
  if (!resolution.length) resolution.push('unique IT-number setting');
  return { group, resolution: [...new Set(resolution)].join(' + ') };
}

/** Parse all blocks; syntax errors throw, scientifically unusable blocks report errors.
 * CIF imports cell + nuclear space-group symmetry only. Wavelength stays with the
 * measured pattern; standard uncertainties do not become lattice-fit weights.
 */
export function importCIF(text, { name = 'Imported CIF' } = {}) {
  const blocks = parseBlocks(text), phases = [], errors = [];
  for (const block of blocks) {
    try {
      if ([...block.tags.keys()].some(tag => /(?:_magn_|_magnetic_|_moment_|_ssg_|_modulation_|_cell_modulation)/.test(tag))) throw new Error('Magnetic or modulated CIF data are unsupported; import an ordinary nuclear cell/space-group CIF.');
      const { cell, raw } = cellFor(block), warnings = ['Cell and nuclear symmetry only: atomic coordinates, occupancies and intensities are not imported.'];
      if (raw.some(value => /\(\d+\)/.test(value))) warnings.push('CIF standard uncertainties are retained in provenance; central cell values are used. They are not measurement weights for peak fitting.');
      const { group, resolution } = resolveGroup(block, cell, warnings);
      const constrained = constrainCell(cell, group);
      if (cell.some((value,i) => Math.abs(value-constrained[i]) > 1e-10)) warnings.push('Cell values were adjusted within rounding tolerance to satisfy exact symmetry constraints; original values are retained in provenance.');
      const title = one(block, ['_chemical_name_common'], 'Phase name') || one(block, ['_chemical_name_mineral'], 'Phase name');
      const phaseName = (title || block.name).trim().replace(/\s+/g,' ').slice(0,120);
      phases.push({ name: phaseName, spaceGroup: group.id, cell: constrained,
        source: { file: String(name), block: block.name, spaceGroupResolution: resolution, originalCell: cell, cellTokens: raw }, warnings });
    } catch (error) { errors.push({ block: block.name, message: error.message || String(error) }); }
  }
  return { phases, errors };
}
