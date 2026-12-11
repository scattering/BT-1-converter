// Read pattern exports for viewing only. No reduction, normalization or invented ESDs.
// GSAS support is deliberately limited to constant-step, fixed-width ESD banks.
export const MAX_PATTERN_POINTS = 200000;
export const MAX_PATTERN_TEXT = 32 * 1024 * 1024;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eEdD][+-]?\d+)?$/;
const comment = line => /^\s*(?:#|!|;|\/\/)/.test(line);

function number(token, context, allowMissing = false) {
  const value = String(token).trim();
  if (allowMissing && /^nan$/i.test(value)) return NaN;
  if (!NUMBER.test(value)) throw new Error(`${context}: expected a finite number, received “${value}”.`);
  const parsed = Number(value.replace(/[dD]/, 'e'));
  if (!Number.isFinite(parsed)) throw new Error(`${context}: values must be finite.`);
  return parsed;
}

function wavelengthValue(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error('Wavelength must be a finite positive value in ångströms.');
  return value;
}

function finish({ name, format, wavelength, rows, description, bank }) {
  if (!rows.length) throw new Error(`${name}: no pattern observations found.`);
  if (rows.length > MAX_PATTERN_POINTS) throw new Error(`${name}: limit is ${MAX_PATTERN_POINTS.toLocaleString('en-US')} points per pattern.`);
  const angles = [], intensity = [], valid = [], sigma = rows[0].length >= 3 ? [] : null;
  let previous = -Infinity;
  for (let i = 0; i < rows.length; i++) {
    const [x, y, uncertainty, explicitValid] = rows[i];
    if (!Number.isFinite(x) || x <= previous) throw new Error(`${name}: angles must be finite and strictly increasing (point ${i + 1}). Data are not sorted or merged automatically.`);
    previous = x;
    const usable = explicitValid ?? (sigma ? uncertainty > 0 : true);
    if (usable && !Number.isFinite(y)) throw new Error(`${name}: valid intensity must be finite (point ${i + 1}).`);
    if (sigma && (Number.isFinite(uncertainty) ? uncertainty < 0 : usable)) throw new Error(`${name}: sigma must be nonnegative, and finite for valid observations (point ${i + 1}).`);
    if (sigma && usable && uncertainty <= 0) throw new Error(`${name}: a valid observation requires positive sigma (point ${i + 1}).`);
    angles.push(x); intensity.push(y); valid.push(Boolean(usable));
    if (sigma) sigma.push(uncertainty);
  }
  if (!valid.some(Boolean)) throw new Error(`${name}: the pattern has no valid observations.`);
  // XYDATA omits invalid bins, so its original mask cannot be recovered. A wider
  // interval is a conservative drawing break, never an inferred observation or
  // a change to the statistical validity mask. This also handles plain XY/XYE.
  let smallestStep = Infinity;
  for (let i = 1; i < angles.length; i++) smallestStep = Math.min(smallestStep, angles[i] - angles[i - 1]);
  const breakBefore = angles.map((angle, i) => i > 0 && angle - angles[i - 1] > smallestStep * 1.5);
  const inferredBreaks = breakBefore.filter(Boolean).length;
  if (inferredBreaks) description += ` Display breaks at ${inferredBreaks} interval${inferredBreaks === 1 ? '' : 's'} wider than 1.5× the smallest observed step; gaps are inferred for drawing only, not restored data or validity.`;
  return { name, format, wavelength: wavelengthValue(wavelength), angles, intensity, sigma, valid,
    breakBefore, description, temperature: null, temperatureRange: null,
    temperatureNote: 'Measured temperature not recorded.', sourceIds: [], sourceIdentityComplete: false,
    conversion: { mode: null, uncertainty: null }, ...(bank === undefined ? {} : { bank }) };
}

function csvFields(line, lineNumber) {
  // Numeric CSV needs no multiline fields, but quoted column names and values work.
  const fields = []; let field = '', quoted = false, closed = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
    } else if (c === ',') { fields.push(field.trim()); field = ''; closed = false; }
    else if (c === '"' && !field.trim() && !closed) quoted = true;
    else if (closed && !/\s/.test(c)) throw new Error(`CSV line ${lineNumber}: unexpected text after a quoted field.`);
    else if (c === '"') throw new Error(`CSV line ${lineNumber}: unexpected quote.`);
    else field += c;
  }
  if (quoted) throw new Error(`CSV line ${lineNumber}: unterminated quote; multiline fields are not supported.`);
  fields.push(field.trim());
  return fields;
}

const normalizeHeader = value => value.toLowerCase().trim().replace(/[\s-]+/g, '_');
const X_HEADERS = ['two_theta_deg', 'two_theta', '2theta', '2theta_deg', '2_theta', 'x'];
const Y_HEADERS = ['intensity', 'counts', 'y'];
const S_HEADERS = ['sigma', 'esd', 'error', 'e'];

function csvPattern(lines, options) {
  const records = lines.map((line, i) => ({ line, n: i + 1 })).filter(({ line }) => line.trim() && !comment(line));
  const first = csvFields(records[0].line, records[0].n);
  const numeric = first.every(v => NUMBER.test(v));
  let xi = 0, yi = 1, si = first.length === 3 ? 2 : -1, vi = -1, width = first.length;
  if (numeric) {
    if (![2, 3].includes(width)) throw new Error('Numeric CSV requires two or three columns: 2θ, intensity, optional sigma.');
  } else {
    const headers = first.map(normalizeHeader);
    if (new Set(headers).size !== headers.length) throw new Error('CSV column names must be unique.');
    for (const aliases of [X_HEADERS, Y_HEADERS, S_HEADERS]) {
      if (headers.filter(header => aliases.includes(header)).length > 1) throw new Error('CSV has ambiguous aliases for the same pattern column.');
    }
    xi = headers.findIndex(h => X_HEADERS.includes(h));
    yi = headers.findIndex(h => Y_HEADERS.includes(h));
    si = headers.findIndex(h => S_HEADERS.includes(h));
    vi = headers.indexOf('valid');
    if (xi < 0 || yi < 0) throw new Error('CSV requires two_theta_deg (or x) and intensity (or y) columns.');
    if (vi >= 0 && si < 0) throw new Error('CSV with a valid mask requires a sigma column.');
    records.shift();
  }
  if (records.length > MAX_PATTERN_POINTS) throw new Error(`CSV exceeds ${MAX_PATTERN_POINTS.toLocaleString('en-US')} points.`);
  const rows = records.map(({ line, n }) => {
    const fields = csvFields(line, n);
    if (fields.length !== width) throw new Error(`CSV line ${n}: inconsistent number of columns.`);
    let usable;
    if (vi >= 0) {
      if (!['0', '1'].includes(fields[vi])) throw new Error(`CSV line ${n}: valid must be 0 or 1.`);
      usable = fields[vi] === '1';
    }
    const x = number(fields[xi], `CSV line ${n}, angle`);
    const y = number(fields[yi], `CSV line ${n}, intensity`, usable === false);
    if (si < 0) return [x, y];
    const s = number(fields[si], `CSV line ${n}, sigma`, usable === false);
    return [x, y, s, usable ?? s > 0];
  });
  return [finish({ ...options, format: 'CSV', rows,
    description: 'CSV pattern; x is 2θ in degrees. Explicit validity and zero-sigma gaps are retained.' })];
}

function xyPattern(lines, options) {
  const records = lines.map((line, i) => ({ line, n: i + 1 })).filter(({ line }) => line.trim() && !comment(line));
  let fullprof = /^\s*XYDATA(?:\s|$)/i.test(records[0].line), interSeen = false;
  if (fullprof) {
    records.shift();
    while (records.length && !NUMBER.test(records[0].line.trim().split(/\s+/)[0])) {
      const { line, n } = records.shift();
      if (/^\s*INTER\b/i.test(line)) {
        if (interSeen || !/^\s*INTER\s+1\s+1\s+0\s+0\s*$/i.test(line)) throw new Error(`FullProf line ${n}: only INTER 1 1 0 0 is supported; scaling/interpolation headers must not be ignored.`);
        interSeen = true;
      } else if (interSeen) throw new Error(`FullProf line ${n}: unexpected text after INTER header.`);
    }
    if (!interSeen) throw new Error('FullProf XYDATA import requires INTER 1 1 0 0.');
  } else {
    const header = records[0].line.trim().split(/\s+/).map(normalizeHeader);
    if (X_HEADERS.includes(header[0]) && Y_HEADERS.includes(header[1]) &&
        (header.length === 2 || header.length === 3 && S_HEADERS.includes(header[2]))) records.shift();
  }
  if (records.length > MAX_PATTERN_POINTS) throw new Error(`XY data exceed ${MAX_PATTERN_POINTS.toLocaleString('en-US')} points.`);
  let width;
  const rows = records.map(({ line, n }) => {
    const fields = line.trim().split(/\s+/);
    if (![2, 3].includes(fields.length) || fullprof && fields.length !== 3) throw new Error(`Line ${n}: expected ${fullprof ? 'three' : 'two or three'} columns: 2θ, intensity${fullprof ? ', sigma' : ', optional sigma'}.`);
    width ??= fields.length;
    if (fields.length !== width) throw new Error(`Line ${n}: inconsistent number of columns.`);
    return fields.map((field, i) => number(field, `Line ${n}, column ${i + 1}`));
  });
  return [finish({ ...options, format: fullprof ? 'FullProf XYDATA' : width === 3 ? 'XYE' : 'XY', rows,
    description: fullprof ? 'FullProf XYDATA, INTER 1 1 0 0; original angles retained.' : 'Imported XY/XYE pattern; x values are interpreted as 2θ in degrees.' })];
}

function integer(token, context) {
  if (!/^\d+$/.test(token) || !Number.isSafeInteger(Number(token)) || Number(token) < 1) throw new Error(`${context}: expected a positive integer.`);
  return Number(token);
}

function gsasPatterns(lines, options) {
  const banks = [], bankNumbers = new Set(); let index = 0, titleSeen = false, total = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim() || comment(line) || /^\s*Instrument parameter file:/i.test(line)) { index++; continue; }
    if (!/^\s*BANK\b/i.test(line)) {
      if (!titleSeen && !banks.length) { titleSeen = true; index++; continue; }
      throw new Error(`GSAS line ${index + 1}: expected a BANK header, not extra data or text.`);
    }
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 10 || fields[4].toUpperCase() !== 'CONST' || fields[9].toUpperCase() !== 'ESD') throw new Error('Only GSAS CONST ESD banks are supported here; FXYE, STD, TOF and other formats need an explicit reader.');
    const bank = integer(fields[1], 'GSAS bank number'), count = integer(fields[2], 'GSAS channel count'), records = integer(fields[3], 'GSAS record count');
    total += count;
    if (total > MAX_PATTERN_POINTS) throw new Error(`GSAS file exceeds ${MAX_PATTERN_POINTS.toLocaleString('en-US')} total points.`);
    if (bankNumbers.has(bank)) throw new Error(`GSAS bank ${bank}: duplicate bank number.`);
    bankNumbers.add(bank);
    if (records !== Math.ceil(count / 5)) throw new Error(`GSAS bank ${bank}: ESD record count disagrees with channel count.`);
    const start = number(fields[5], 'GSAS start') / 100, step = number(fields[6], 'GSAS step') / 100;
    if (step <= 0 || number(fields[7], 'GSAS coefficient 3') !== 0 || number(fields[8], 'GSAS coefficient 4') !== 0) throw new Error(`GSAS bank ${bank}: requires a positive constant step and zero unused coefficients.`);
    const rows = [];
    for (let record = 0; record < records; record++) {
      const data = lines[++index];
      if (data === undefined || data.length > 80 && data.slice(80).trim()) throw new Error(`GSAS bank ${bank}: missing record or data beyond 80 columns.`);
      const padded = data.slice(0, 80).padEnd(80, ' ');
      for (let pair = 0; pair < 5 && rows.length < count; pair++) {
        const context = `GSAS bank ${bank}, point ${rows.length + 1}`;
        const y = number(padded.slice(pair * 16, pair * 16 + 8), `${context} intensity`);
        const s = number(padded.slice(pair * 16 + 8, pair * 16 + 16), `${context} sigma`);
        rows.push([start + rows.length * step, y, s]);
      }
    }
    banks.push(finish({ ...options, bank, format: 'GSAS CONST ESD', rows,
      description: `GSAS CONST ESD bank ${bank}; centidegrees converted to degrees. Zero ESD remains zero weight; undeclared record padding is ignored.` }));
    index++;
  }
  if (!banks.length) throw new Error('GSAS file contains no supported BANK header.');
  if (banks.length > 1) for (const pattern of banks) pattern.name = `${options.name} · bank ${pattern.bank}`;
  return banks;
}

/** Return one pattern per GSAS bank; other formats return a one-element array. */
export function parsePattern(text, { name = 'Imported pattern', wavelength = null } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Pattern file is empty.');
  if (text.length > MAX_PATTERN_TEXT) throw new Error('Pattern text exceeds the 32 MiB import limit.');
  if (/\u0000/.test(text)) throw new Error('Binary pattern files are not supported.');
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const meaningful = lines.find(line => line.trim() && !comment(line));
  if (!meaningful) throw new Error('Pattern file has no data.');
  const options = { name: String(name), wavelength: wavelengthValue(wavelength) };
  if (lines.some(line => /^\s*BANK\b/i.test(line)) || /\.(gsas|gsa)$/i.test(name)) return gsasPatterns(lines, options);
  if (/^\s*XYDATA(?:\s|$)/i.test(meaningful)) return xyPattern(lines, options);
  if (meaningful.includes(',')) return csvPattern(lines, options);
  return xyPattern(lines, options);
}

async function fileText(file) {
  if (file.blob && typeof file.blob.text === 'function') return file.blob.text();
  if (typeof file.text === 'string') return file.text;
  if (file.bytes instanceof ArrayBuffer || ArrayBuffer.isView(file.bytes)) return new TextDecoder('utf-8', { fatal: true }).decode(file.bytes);
  throw new Error(`${file.name}: saved pattern contents are unavailable.`);
}

function sourceWavelength(metadata, name) {
  if (metadata?.inputs !== undefined && !Array.isArray(metadata.inputs)) throw new Error(`${name}: conversion metadata inputs must be an array.`);
  const values = (metadata?.inputs || []).map(input => input?.header?.wavelength);
  const wavelengths = values.filter(value => value !== undefined && value !== null);
  wavelengths.forEach(wavelengthValue);
  if (!wavelengths.length) return null;
  if (wavelengths.some(value => Math.abs(value - wavelengths[0]) > 1e-8 * Math.max(1, Math.abs(wavelengths[0])))) throw new Error(`${name}: source metadata contains different wavelengths; import the CSV separately and specify the wavelength explicitly.`);
  // An incomplete combined-source record cannot establish one known wavelength.
  if (wavelengths.length !== values.length) return null;
  return wavelengths[0];
}

function measuredTemperature(input) {
  const summary = input?.header?.temp_summary;
  if (summary === undefined || summary === null) return { value: null, invalid: false };
  // A nominal setpoint or a number in the title is not a measured temperature.
  // Invalid temperature provenance does not invalidate the pattern itself.
  const valid = typeof summary === 'object' && !Array.isArray(summary) && summary.unit === 'K' &&
    ['mean', 'min', 'max'].every(key => typeof summary[key] === 'number' && Number.isFinite(summary[key]) && summary[key] >= 0) &&
    summary.min <= summary.mean && summary.mean <= summary.max &&
    (summary.count === undefined || Number.isSafeInteger(summary.count) && summary.count > 0);
  if (!valid) return { value: null, invalid: true };
  return { value: { mean: summary.mean, min: summary.min, max: summary.max,
    count: summary.count ?? null, unit: 'K', source: 'measured' }, invalid: false };
}

function sourceMetadata(metadata) {
  // The matching per-output sidecar establishes membership. A saved conversion
  // can contain several separately converted scans, so result-wide input lists
  // must never be attached indiscriminately to each output pattern.
  const inputs = metadata?.inputs || [];
  const temperatures = inputs.map(measuredTemperature), measured = temperatures.map(item => item.value).filter(Boolean);
  const invalidCount = temperatures.filter(item => item.invalid).length;
  let temperature = null, temperatureRange = null, temperatureNote = 'Measured temperature not recorded.';
  if (inputs.length === 1 && measured.length === 1) {
    temperature = measured[0];
    temperatureNote = 'Measured scan temperature in kelvin; range describes readings during acquisition.';
  } else if (inputs.length > 1) {
    if (measured.length) temperatureRange = {
      min: measured.reduce((value, item) => Math.min(value, item.min), Infinity),
      max: measured.reduce((value, item) => Math.max(value, item.max), -Infinity),
      sourceCount: inputs.length, measuredSourceCount: measured.length, complete: measured.length === inputs.length,
    };
    temperatureNote = `Combined pattern from ${inputs.length} scans; no single measured temperature is assigned. Enter a representative temperature explicitly to include it in a temperature series.`;
    if (measured.length !== inputs.length) temperatureNote += ` Measured temperature is available for ${measured.length} of ${inputs.length} sources; any displayed range is incomplete.`;
  }
  if (invalidCount) temperatureNote += ` Invalid measured-temperature metadata ignored for ${invalidCount} source${invalidCount === 1 ? '' : 's'}.`;
  const hashes = inputs.map(input => typeof input?.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(input.sha256) ? input.sha256.toLowerCase() : null);
  const sourceIds = [...new Set(hashes.filter(Boolean).map(hash => `sha256:${hash}`))];
  const mode = ['correct', 'legacy'].includes(metadata?.reduction?.mode) ? metadata.reduction.mode : null;
  const uncertainty = ['independent', 'legacy-linear'].includes(metadata?.reduction?.uncertainty) ? metadata.reduction.uncertainty : null;
  return { temperature, temperatureRange, temperatureNote, sourceIds,
    // Complete hashes identify acquisition file snapshots, not proof that two
    // different hashes represent statistically independent measurements.
    sourceIdentityComplete: inputs.length > 0 && hashes.every(Boolean), conversion: { mode, uncertainty } };
}

/** Prefer full-precision CSV over quantized GSAS/DAT copies of the same result. */
export async function patternsFromResult(result) {
  if (!result || !Array.isArray(result.files)) throw new Error('Saved conversion has no file list.');
  const patterns = [], files = new Map();
  for (const file of result.files) {
    const key = String(file.name).toLowerCase();
    if (files.has(key)) throw new Error(`Saved conversion has duplicate output ${file.name}.`);
    files.set(key, file);
  }
  for (const [key, file] of files) {
    if (!key.endsWith('.csv')) continue;
    const metadataFile = files.get(key.slice(0, -4) + '.json');
    let metadata = null;
    if (metadataFile) {
      try { metadata = JSON.parse(await fileText(metadataFile)); }
      catch (error) { throw new Error(`${metadataFile.name}: cannot read conversion metadata: ${error.message}`); }
    }
    const parsed = parsePattern(await fileText(file), { name: file.name, wavelength: sourceWavelength(metadata, file.name) });
    const provenance = sourceMetadata(metadata);
    for (const pattern of parsed) patterns.push({ ...pattern, ...provenance, id: `${result.id}:${file.name}`, resultId: result.id,
      description: [result.options?.mode ? `${result.options.mode} conversion` : 'Saved conversion', result.created, pattern.description].filter(Boolean).join(' · ') });
  }
  return patterns;
}
