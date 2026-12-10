import { SPACE_GROUPS, resolveSpaceGroup, constrainCell } from './crystallography.mjs';
import { parsePattern } from './pattern-data.mjs';

const SVG = 'http://www.w3.org/2000/svg';
const COLORS = ['#12666a', '#b45337', '#5f58a3', '#9a6a00'];
const PREFS = 'bt1-pattern-explorer-v1';
const PARAMETERS = ['a', 'b', 'c', 'α', 'β', 'γ'];
const DEFAULTS = { spaceGroup: 'P 1', cell: [5, 5, 5, 90, 90, 90], wavelength: 2.0777,
  minTwoTheta: 5, maxTwoTheta: 160, axis: 'twoTheta', scale: 'linear', includeForbidden: false };

export function axisValue(twoTheta, wavelength, axis = 'twoTheta') {
  if (!Number.isFinite(twoTheta) || !Number.isFinite(wavelength) || wavelength <= 0) return NaN;
  if (axis === 'twoTheta') return twoTheta;
  const sine = Math.sin(twoTheta * Math.PI / 360);
  if (twoTheta <= 0 || twoTheta >= 180 || sine <= 0) return NaN;
  if (axis === 'd') return wavelength / (2 * sine);
  if (axis === 'q') return 4 * Math.PI * sine / wavelength;
  return NaN;
}

export function inverseAxis(value, wavelength, axis = 'twoTheta') {
  if (!Number.isFinite(value) || !Number.isFinite(wavelength) || wavelength <= 0) return NaN;
  if (axis === 'twoTheta') return value;
  const sine = axis === 'd' ? wavelength / (2 * value) : axis === 'q' ? value * wavelength / (4 * Math.PI) : NaN;
  return sine > 0 && sine <= 1 ? Math.asin(sine) * 360 / Math.PI : NaN;
}

export function intensityValue(value, scale = 'linear') {
  if (!Number.isFinite(value)) return NaN;
  if (scale === 'linear') return value;
  if (scale === 'sqrt') return value >= 0 ? Math.sqrt(value) : NaN;
  if (scale === 'log') return value > 0 ? Math.log10(value) : NaN;
  return NaN;
}

// A missing observation or undefined transform always ends the drawn segment.
export function patternSegments(pattern, { axis = 'twoTheta', scale = 'linear', wavelength = 1 } = {}) {
  const segments = [];
  let segment = [];
  for (let i = 0; i < pattern.angles.length; i++) {
    if (pattern.breakBefore?.[i] && segment.length) { segments.push(segment); segment = []; }
    const x = axisValue(pattern.angles[i], pattern.wavelength || wavelength, axis);
    const y = intensityValue(pattern.intensity[i], scale);
    if (pattern.valid?.[i] === false || pattern.valid?.[i] === 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
      if (segment.length) segments.push(segment);
      segment = [];
    } else segment.push([x, y]);
  }
  if (segment.length) segments.push(segment);
  return segments;
}

function node(tag, attributes = {}, content) {
  const element = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  if (content !== undefined) element.textContent = content;
  return element;
}
function fmt(value, digits = 4) { return Number.isFinite(value) ? Number(value.toPrecision(digits)).toString() : '—'; }
function csvCell(value) { return `"${String(value).replaceAll('"', '""')}"`; }
function hklKey(row) { return `${row.h},${row.k},${row.l}`; }
function hklName(row) { return `(${row.h} ${row.k} ${row.l})`; }
function freeParameters(group) {
  const system = String(group.crystalSystem).toLowerCase();
  if (system === 'cubic') return [0];
  if (system === 'tetragonal' || system === 'hexagonal') return [0, 2];
  if (system === 'trigonal') return group.choice === 'R' ? [0, 3] : [0, 2];
  if (system === 'orthorhombic') return [0, 1, 2];
  if (system === 'monoclinic') return [0, 1, 2, { a: 3, b: 4, c: 5 }[group.uniqueAxis] ?? 4];
  return [0, 1, 2, 3, 4, 5];
}

export function createExplorer(root, { getPatterns = () => [] } = {}) {
  if (!root) throw new Error('An Explore pattern panel is required.');
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(PREFS) || '{}'); } catch { /* Preferences are optional. */ }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
  const state = { ...DEFAULTS, ...saved, cell: Array.isArray(saved.cell) && saved.cell.length === 6 ? [...saved.cell] : [...DEFAULTS.cell] };
  if (!['twoTheta', 'd', 'q'].includes(state.axis)) state.axis = 'twoTheta';
  if (!['linear', 'sqrt', 'log'].includes(state.scale)) state.scale = 'linear';
  state.includeForbidden = state.includeForbidden === true;
  let group;
  try { group = resolveSpaceGroup(state.spaceGroup); state.cell = constrainCell(state.cell, group); }
  catch { Object.assign(state, DEFAULTS, { cell: [...DEFAULTS.cell] }); group = resolveSpaceGroup('P 1'); }
  let patterns = [], imported = [], selected = new Set(), reflectionResult = null;
  let selectedPeak = null, requestId = 0, debounce, worker, workerFailed = false, workerBusy = false, pendingCalculation = null, refreshId = 0;
  let view = null, ranges = [], geometry = null, drag = null, importedSequence = 0, patternWarnings = [];
  const downloads = new Map();

  root.innerHTML = `
    <div class="explore-intro"><div><span class="step">PATTERN EXPLORER</span><h2>Explore a unit cell against your pattern</h2>
      <p class="helper">Adjust the lattice and symmetry to move calculated reflection positions over measured data.</p></div>
      <span class="badge">All calculations stay in this browser</span></div>
    <div class="explore-layout">
      <aside class="explore-controls" aria-label="Pattern and unit-cell controls">
        <section class="panel explore-card"><h3>Measured patterns</h3>
          <p class="helper">Converted results appear here automatically. Select up to four patterns to compare.</p>
          <div id="explore-patterns" class="explore-patterns"></div>
          <div class="explore-actions"><label class="file-button explore-upload">Add pattern files<input id="explore-files" type="file" multiple accept=".csv,.dat,.xy,.xye,.gsas,.gsa,.gss,.txt"></label><button id="explore-refresh" type="button">Refresh results</button></div>
          <p class="helper">CSV, XY/XYE, FullProf XYDATA or GSAS CONST ESD. Convert raw BT-1 files in Workspace first. Imports stay in this tab until it closes.</p>
          <p id="explore-import-status" class="helper" role="status"></p>
        </section>
        <section class="panel explore-card"><h3>Symmetry &amp; lattice</h3>
          <p class="helper">Starting cell only—enter your sample parameters. No phase identity is inferred.</p>
          <label class="field">Space group<input id="explore-space-group" type="text" list="explore-space-groups" autocomplete="off" spellcheck="false" placeholder="e.g. F m -3 m or 225" aria-describedby="explore-group-description"></label>
          <datalist id="explore-space-groups"></datalist>
          <label class="field explore-setting-label">Setting<select id="explore-setting"></select></label>
          <p id="explore-group-description" class="helper"></p>
          <div id="explore-cell" class="explore-cell"></div>
          <button id="explore-recenter" type="button" class="ghost">Recenter slider ranges</button>
          <p class="helper">Sliders span ±10% in lengths and ±5° in angles. Symmetry-linked values move together; fixed angles are locked.</p>
          <label class="field">Calculation wavelength (Å)<input id="explore-wavelength" type="number" min="0.01" step="0.0001" inputmode="decimal"></label>
          <p id="explore-wavelength-note" class="helper">Use the wavelength of the pattern you want to index.</p>
          <div class="explore-range"><label class="field">Minimum 2θ (°)<input id="explore-min" type="number" min="0.01" max="179.9" step="1"></label><label class="field">Maximum 2θ (°)<input id="explore-max" type="number" min="0.01" max="179.9" step="1"></label></div>
          <label class="check"><input id="explore-forbidden" type="checkbox"><span>Show systematically absent reflections <small>Dashed orange markers identify forbidden reflections for this space-group setting.</small></span></label>
          <button id="explore-calculate" class="primary" type="button">Update reflections</button>
        </section>
      </aside>
      <div class="explore-main">
        <section class="panel explore-plot-card" aria-labelledby="explore-plot-heading"><div class="panel-head"><div><h3 id="explore-plot-heading">Pattern &amp; reflection positions</h3><p class="helper">Tick positions show geometry and systematic absences; tick heights do not predict intensity.</p></div></div>
          <div class="explore-plot-toolbar"><label class="field">Horizontal axis<select id="explore-axis"><option value="twoTheta">2θ (degrees)</option><option value="d">d spacing (Å)</option><option value="q">Q (Å⁻¹)</option></select></label><label class="field">Intensity scale<select id="explore-scale"><option value="linear">Linear</option><option value="sqrt">Square root</option><option value="log">Log₁₀</option></select></label><div class="explore-zoom"><button id="explore-zoom-in" type="button" aria-label="Zoom in on pattern">＋</button><button id="explore-zoom-out" type="button" aria-label="Zoom out of pattern">−</button><button id="explore-pan-left" type="button" aria-label="Pan pattern left">←</button><button id="explore-pan-right" type="button" aria-label="Pan pattern right">→</button><button id="explore-reset-view" type="button">Reset view</button></div></div>
          <div id="explore-status" class="explore-status" role="status" aria-live="polite">Preparing reflection calculations…</div>
          <div class="explore-svg-wrap"><svg id="explore-plot" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 440" role="img" aria-label="Measured patterns and calculated reflection positions" tabindex="0"></svg></div>
          <div class="explore-plot-foot"><p id="explore-cursor" class="helper">Drag to zoom · Shift-drag to pan · Double-click to reset · Click a reflection to label it</p><p id="explore-scale-note" class="helper"></p></div>
          <div id="explore-peak" class="explore-peak">Select a calculated reflection to inspect its HKL, spacing and multiplicity.</div>
          <div id="explore-legend" class="explore-legend"></div>
        </section>
        <section class="panel explore-reflections"><div class="panel-head"><div><h3>Calculated reflections</h3><p id="explore-reflection-summary" class="helper">No reflections calculated yet.</p></div><div class="explore-actions"><button id="explore-reflection-export" type="button" disabled>Reflection CSV</button><button id="explore-plot-export" type="button">Plot SVG</button><button id="explore-session-export" type="button">Save cell settings</button></div></div>
          <div class="table-wrap explore-reflection-table"><table><thead><tr><th scope="col">HKL</th><th scope="col">2θ (°)</th><th scope="col">d (Å)</th><th scope="col">Q (Å⁻¹)</th><th scope="col">Multiplicity</th><th scope="col">Status</th></tr></thead><tbody id="explore-reflection-rows"></tbody></table></div>
          <p class="explore-table-note helper">Symmetry-equivalent reflections and Friedel pairs form one family. Different families can share a peak position. This tool supports manual indexing; it does not refine a structure, calculate intensities, or predict magnetic or atom-dependent absences.</p>
        </section>
      </div>
    </div>`;

  const byId = id => root.querySelector(`#explore-${id}`);
  const plot = byId('plot');
  for (const g of SPACE_GROUPS.filter((g, i, all) => i === all.findIndex(other => other.number === g.number))) {
    const option = document.createElement('option'); option.value = g.symbol; option.label = `${g.number} · ${g.fullSymbol || g.symbol}`; byId('space-groups').append(option);
  }
  PARAMETERS.forEach((label, i) => {
    const row = document.createElement('div'); row.className = 'explore-cell-row';
    const field = document.createElement('label'); field.className = 'field'; field.htmlFor = `explore-cell-${i}`; field.textContent = `${label} (${i < 3 ? 'Å' : '°'})`;
    const number = document.createElement('input'); Object.assign(number, { id: `explore-cell-${i}`, type: 'number', step: i < 3 ? '0.001' : '0.01', min: i < 3 ? '0.01' : '0.1', max: i < 3 ? '1000' : '179.9' });
    number.setAttribute('aria-label', `Lattice ${label} ${i < 3 ? 'angstroms' : 'degrees'}`);
    const slider = document.createElement('input'); slider.type = 'range'; slider.id = `explore-slider-${i}`; slider.setAttribute('aria-label', `Adjust lattice ${label}`);
    row.append(field, number, slider); byId('cell').append(row);
    number.addEventListener('input', () => updateCell(i, Number(number.value), false));
    number.addEventListener('change', () => { try { state.cell = readCell(); recenter(); queueCalculation(0); } catch (error) { clearReflections(error.message); } });
    slider.addEventListener('input', () => updateCell(i, Number(slider.value), true));
  });

  function save() {
    try { localStorage.setItem(PREFS, JSON.stringify({ ...state, cell: [...state.cell] })); } catch { /* Export is still available. */ }
  }
  function showStatus(message, error = false) { byId('status').textContent = message; byId('status').classList.toggle('error', error); }
  function clearReflections(message) {
    clearTimeout(debounce);
    pendingCalculation = null;
    requestId++;
    reflectionResult = null; selectedPeak = null;
    byId('reflection-export').disabled = true;
    byId('reflection-summary').textContent = 'No current calculation. Correct the inputs to update reflections.';
    byId('reflection-rows').replaceChildren();
    byId('peak').textContent = 'No current calculated reflection selected.';
    showStatus(message, true); renderPlot();
  }
  function recenter() {
    ranges = state.cell.map((value, i) => i < 3 ? [Math.max(0.01, value * .9), value * 1.1] : [Math.max(.1, value - 5), Math.min(179.9, value + 5)]);
    syncCell();
  }
  function syncCell(preserveInput = -1) {
    const free = freeParameters(group);
    for (let i = 0; i < 6; i++) {
      const number = byId(`cell-${i}`), slider = byId(`slider-${i}`);
      if (i !== preserveInput) number.value = fmt(state.cell[i], 9);
      number.disabled = !free.includes(i); slider.disabled = number.disabled;
      number.setAttribute('aria-invalid', 'false');
      number.title = number.disabled ? 'Fixed or linked by the selected crystal symmetry.' : 'Enter a value or adjust the slider.';
      if (ranges[i]) { slider.min = ranges[i][0]; slider.max = ranges[i][1]; slider.step = (ranges[i][1] - ranges[i][0]) / 500; }
      slider.value = state.cell[i];
    }
  }
  function syncGroup() {
    const selector = byId('setting'); selector.replaceChildren();
    for (const candidate of SPACE_GROUPS.filter(g => g.number === group.number)) {
      const option = document.createElement('option'); option.value = candidate.id;
      option.textContent = `${candidate.fullSymbol || candidate.symbol}${candidate.choice ? ` · ${candidate.choice}` : ''} · ${candidate.id}`;
      selector.append(option);
    }
    selector.value = group.id;
    selector.disabled = selector.options.length < 2;
    byId('group-description').textContent = `No. ${group.number} · ${group.fullSymbol || group.symbol} · ${group.crystalSystem}${group.choice ? ` · setting ${group.choice}` : ''}. Hall symbol: ${group.hallSymbol}.`;
    byId('space-group').setAttribute('aria-invalid', 'false');
    recenter();
  }
  function changeGroup(input) {
    try {
      group = resolveSpaceGroup(input);
      state.spaceGroup = group.id;
      state.cell = constrainCell(state.cell, group);
      syncGroup(); queueCalculation(0);
    } catch (error) { byId('space-group').setAttribute('aria-invalid', 'true'); clearReflections(error.message); }
  }
  function readCell(overrideIndex = -1, overrideValue) {
    const candidate = PARAMETERS.map((_, i) => {
      const input = byId(`cell-${i}`), value = i === overrideIndex ? overrideValue : Number(input.value);
      const valid = (i === overrideIndex || input.value.trim()) && Number.isFinite(value) && value > 0 && (i < 3 || value < 180);
      input.setAttribute('aria-invalid', valid ? 'false' : 'true');
      if (!valid) throw new Error('Enter all six lattice parameters: lengths must be positive and angles between 0° and 180°.');
      return value;
    });
    return constrainCell(candidate, group);
  }
  function updateCell(index, value, fromSlider = false) {
    try { state.cell = readCell(fromSlider ? index : -1, value); syncCell(fromSlider ? -1 : index); queueCalculation(); }
    catch (error) { clearReflections(error.message); }
  }
  function optionsFromControls() {
    const wavelength = Number(byId('wavelength').value), minTwoTheta = Number(byId('min').value), maxTwoTheta = Number(byId('max').value);
    if (!(wavelength > 0) || !Number.isFinite(wavelength)) throw new Error('Enter a positive, finite wavelength.');
    if (!(minTwoTheta > 0 && minTwoTheta < maxTwoTheta && maxTwoTheta < 180)) throw new Error('Calculated range must satisfy 0° < minimum < maximum < 180°.');
    const cell = readCell();
    if (byId('space-group').getAttribute('aria-invalid') === 'true') throw new Error('Enter a recognized space group or number.');
    Object.assign(state, { cell, wavelength, minTwoTheta, maxTwoTheta, includeForbidden: byId('forbidden').checked });
    return { spaceGroup: group.id, cell: [...state.cell], wavelength, minTwoTheta, maxTwoTheta, includeForbidden: state.includeForbidden };
  }
  function queueCalculation(delay = 100) {
    clearTimeout(debounce);
    pendingCalculation = null;
    requestId++;
    reflectionResult = null; selectedPeak = null;
    byId('reflection-export').disabled = true;
    byId('reflection-rows').replaceChildren();
    byId('reflection-summary').textContent = 'Updating reflection positions…';
    byId('peak').textContent = 'Select a calculated reflection to inspect it after the update.';
    renderPlot();
    debounce = setTimeout(calculate, delay);
  }
  function calculate() {
    if (workerFailed) { clearReflections('Reflection worker is unavailable. Reload the page to restart it.'); return; }
    try {
      const options = optionsFromControls(); save();
      showStatus('Calculating allowed reflection families…');
      const message = { id: ++requestId, options };
      if (workerBusy) pendingCalculation = message;
      else { workerBusy = true; worker.postMessage(message); }
    } catch (error) { clearReflections(error.message); }
  }

  function selectedPatterns() { return patterns.filter(pattern => selected.has(pattern.id)); }
  function populatePatterns() {
    const container = byId('patterns'); container.replaceChildren();
    if (!patterns.length) {
      const note = document.createElement('p'); note.className = 'explore-empty'; note.textContent = 'Convert a scan in Workspace or add a reduced pattern file. You can explore calculated reflections while no pattern is loaded.'; container.append(note);
    }
    for (const pattern of patterns) {
      const label = document.createElement('label'); label.className = 'explore-pattern';
      const input = document.createElement('input'); input.type = 'checkbox'; input.checked = selected.has(pattern.id); input.setAttribute('aria-label', `Plot ${pattern.name}`);
      const text = document.createElement('span'); text.textContent = pattern.name;
      const small = document.createElement('small'); small.textContent = `${pattern.angles.length.toLocaleString()} points${pattern.wavelength ? ` · λ ${fmt(pattern.wavelength, 6)} Å` : ' · wavelength not recorded'}${pattern.description ? ` · ${pattern.description}` : ''}`; text.append(small);
      label.append(input, text); container.append(label);
      input.addEventListener('change', () => {
        if (input.checked && selected.size >= 4) { input.checked = false; byId('import-status').textContent = 'Select at most four patterns; uncheck one to add another.'; return; }
        if (input.checked) selected.add(pattern.id); else selected.delete(pattern.id);
        if (selected.size === 1) adoptPattern(selectedPatterns()[0]);
        view = null; renderPlot();
      });
    }
    renderPlot();
  }
  function adoptPattern(pattern) {
    if (Number.isFinite(pattern.wavelength) && pattern.wavelength > 0) {
      state.wavelength = pattern.wavelength; byId('wavelength').value = pattern.wavelength;
    }
    let min = Infinity, max = -Infinity;
    for (const angle of pattern.angles) if (Number.isFinite(angle) && angle > 0 && angle < 180) { min = Math.min(min, angle); max = Math.max(max, angle); }
    if (Number.isFinite(min)) {
      state.minTwoTheta = Math.min(179.8, Math.max(.01, min)); state.maxTwoTheta = Math.min(179.9, max);
      if (state.maxTwoTheta <= state.minTwoTheta) state.maxTwoTheta = Math.min(179.9, state.minTwoTheta + 1);
      byId('min').value = fmt(state.minTwoTheta, 8); byId('max').value = fmt(state.maxTwoTheta, 8);
    }
    queueCalculation(0);
  }
  async function refreshPatterns({ resultId } = {}) {
    const id = ++refreshId;
    try {
      const incoming = await getPatterns();
      if (id !== refreshId) return;
      patternWarnings = Array.isArray(incoming.warnings) ? incoming.warnings : [];
      const previous = new Set(patterns.map(p => p.id));
      patterns = [...incoming, ...imported];
      const available = new Set(patterns.map(p => p.id));
      selected = new Set([...selected].filter(key => available.has(key)));
      if (resultId !== undefined) {
        const matches = patterns.filter(pattern => String(pattern.id).startsWith(`${resultId}:`));
        if (matches.length) { selected = new Set(matches.slice(0, 4).map(pattern => pattern.id)); adoptPattern(matches[0]); view = null; }
      }
      if (!selected.size && patterns.length) { selected.add(patterns[0].id); adoptPattern(patterns[0]); }
      populatePatterns();
      const note = incoming.some(p => !previous.has(p.id)) ? 'Workspace patterns updated.' : '';
      byId('import-status').textContent = [note, ...patternWarnings].filter(Boolean).join(' ');
    } catch (error) { byId('import-status').textContent = `Unable to load workspace patterns: ${error.message}`; }
  }

  function renderPlot() {
    const width = 900, height = 440, left = 76, right = 22, top = 24, bottom = 330, tickBottom = 379;
    const shown = selectedPatterns();
    const knownWavelengths = [...new Set(shown.map(pattern => pattern.wavelength).filter(value => Number.isFinite(value) && value > 0))];
    byId('wavelength-note').textContent = !shown.length ? 'Use the wavelength of the pattern you want to index.' :
      shown.some(pattern => !pattern.wavelength) ? 'Some patterns have no wavelength metadata. Confirm the calculation wavelength; d/Q axes use it for those patterns.' :
      knownWavelengths.length > 1 ? `Selected patterns use different wavelengths (${knownWavelengths.map(value => fmt(value, 6)).join(', ')} Å). The 2θ overlay uses only the calculation wavelength; d/Q axes use each pattern’s own wavelength.` :
      Math.abs(knownWavelengths[0] - state.wavelength) > 1e-8 ? `Pattern wavelength is ${fmt(knownWavelengths[0], 6)} Å; the reflection overlay uses your override, ${fmt(state.wavelength, 6)} Å.` :
      `Wavelength matches pattern metadata (${fmt(knownWavelengths[0], 6)} Å). You can override it for the calculated reflections.`;
    const series = shown.map((pattern, index) => ({ pattern, color: COLORS[index], segments: patternSegments(pattern, state) }));
    const domainValues = [axisValue(state.minTwoTheta, state.wavelength, state.axis), axisValue(state.maxTwoTheta, state.wavelength, state.axis)].filter(Number.isFinite);
    let defaultMin = domainValues.length ? Math.min(...domainValues) : 0, defaultMax = domainValues.length ? Math.max(...domainValues) : 180;
    for (const { segments } of series) for (const segment of segments) for (const [x] of segment) { defaultMin = Math.min(defaultMin, x); defaultMax = Math.max(defaultMax, x); }
    if (!(defaultMax > defaultMin)) defaultMax = defaultMin + 1;
    const domain = view || [defaultMin, defaultMax];
    let low = Infinity, high = -Infinity;
    for (const { segments } of series) for (const segment of segments) for (const [x, y] of segment) if (x >= domain[0] && x <= domain[1]) { low = Math.min(low, y); high = Math.max(high, y); }
    if (!Number.isFinite(low)) { low = 0; high = 1; }
    if (low === high) { low -= Math.abs(low) * .05 || 1; high += Math.abs(high) * .05 || 1; }
    const padding = (high - low) * .06; low -= padding; high += padding;
    const xPixel = x => left + (x - domain[0]) * (width - left - right) / (domain[1] - domain[0]);
    const yPixel = y => bottom - (y - low) * (bottom - top) / (high - low);
    geometry = { width, height, left, right, top, bottom, tickBottom, domain, defaultDomain: [defaultMin, defaultMax], xPixel, yPixel };
    plot.replaceChildren();
    plot.append(node('title', {}, 'Measured diffraction patterns with calculated reflection positions'));
    plot.append(node('desc', {}, 'Plot tick positions are determined by the unit cell and space group. They are not calculated intensities. Missing observations break the measured curve.'));
    plot.append(node('rect', { width, height, fill: '#fff' }));
    const defs = node('defs'); const clip = node('clipPath', { id: 'explore-plot-clip' }); clip.append(node('rect', { x: left, y: top, width: width-left-right, height: bottom-top })); defs.append(clip); plot.append(defs);
    for (let i = 0; i <= 5; i++) {
      const y = low + (high-low)*i/5, pixel = yPixel(y);
      plot.append(node('line', { x1: left, x2: width-right, y1: pixel, y2: pixel, stroke: '#e4ecef', 'stroke-width': 1 }));
      plot.append(node('text', { x: left-9, y: pixel+4, 'text-anchor': 'end', fill: '#526775', 'font-size': 11 }, fmt(y)));
    }
    for (let i = 0; i <= 8; i++) {
      const x = domain[0] + (domain[1]-domain[0])*i/8, pixel = xPixel(x);
      plot.append(node('line', { x1: pixel, x2: pixel, y1: bottom, y2: tickBottom+5, stroke: '#e9eef0', 'stroke-width': 1 }));
      plot.append(node('text', { x: pixel, y: tickBottom+20, 'text-anchor': 'middle', fill: '#526775', 'font-size': 11 }, fmt(x, 5)));
    }
    const traces = node('g', { 'clip-path': 'url(#explore-plot-clip)' });
    for (const { segments, color } of series) {
      let path = '';
      for (const segment of segments) {
        // Preserve all original points and gaps; the SVG clip handles the viewport.
        if (segment.length === 1) traces.append(node('circle', { cx: xPixel(segment[0][0]), cy: yPixel(segment[0][1]), r: 2, fill: color }));
        path += segment.map(([x,y], i) => `${i ? 'L' : 'M'}${xPixel(x).toFixed(2)},${yPixel(y).toFixed(2)}`).join('');
      }
      traces.append(node('path', { d: path, fill: 'none', stroke: color, 'stroke-width': 1.4, 'vector-effect': 'non-scaling-stroke' }));
    }
    plot.append(traces);
    if (!shown.length) plot.append(node('text', { x: (left+width-right)/2, y: (top+bottom)/2, 'text-anchor': 'middle', fill: '#6c7d85', 'font-size': 14 }, 'Add a measured pattern to compare with the calculated reflections below.'));
    plot.append(node('line', { x1: left, x2: width-right, y1: bottom, y2: bottom, stroke: '#8197a2' }));
    plot.append(node('text', { x: left, y: bottom+17, fill: '#526775', 'font-size': 10 }, 'REFLECTION POSITIONS'));
    const peakRows = (reflectionResult?.rows || []).filter(row => {
      const x = axisValue(row.twoTheta, state.wavelength, state.axis); return x >= domain[0] && x <= domain[1];
    });
    for (const row of peakRows.slice(0, 4000)) {
      const x = xPixel(axisValue(row.twoTheta, state.wavelength, state.axis)), active = selectedPeak === hklKey(row);
      const peak = node('g', { class: 'explore-reflection-mark', role: 'button', tabindex: peakRows.length <= 100 ? 0 : -1,
        'aria-label': `${hklName(row)}, ${row.twoTheta.toFixed(4)} degrees, ${row.allowed ? 'allowed' : 'systematically absent'}` });
      peak.append(node('title', {}, `${hklName(row)} · d ${row.d.toFixed(5)} Å · ${row.twoTheta.toFixed(4)}° · multiplicity ${row.multiplicity}${row.allowed ? '' : ' · absent'}`));
      peak.append(node('line', { x1: x, x2: x, y1: bottom+23, y2: tickBottom, stroke: row.allowed ? '#12666a' : '#ae6a22', 'stroke-width': active ? 3 : 1.3, ...(row.allowed ? {} : { 'stroke-dasharray': '3 3' }) }));
      peak.append(node('line', { x1: x, x2: x, y1: bottom+20, y2: tickBottom, stroke: 'transparent', 'stroke-width': 8 }));
      if (active) peak.append(node('text', { x: Math.min(width-right-35, Math.max(left+35, x)), y: bottom-8, fill: '#12666a', 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700 }, hklName(row)));
      peak.addEventListener('click', event => { event.stopPropagation(); selectReflection(row); });
      peak.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectReflection(row); } });
      plot.append(peak);
    }
    plot.append(node('text', { x: (left+width-right)/2, y: height-9, 'text-anchor': 'middle', fill: '#16313f', 'font-size': 13 }, { twoTheta: '2θ (degrees)', d: 'd spacing (Å)', q: 'Q (Å⁻¹)' }[state.axis]));
    plot.append(node('text', { x: 18, y: (top+bottom)/2, transform: `rotate(-90 18 ${(top+bottom)/2})`, 'text-anchor': 'middle', fill: '#16313f', 'font-size': 12 }, { linear: 'Intensity', sqrt: '√Intensity', log: 'log₁₀(Intensity)' }[state.scale]));
    const legend = byId('legend'); legend.replaceChildren();
    series.forEach(({pattern,color}) => { const item = document.createElement('span'); const swatch = document.createElement('i'); swatch.style.background = color; item.append(swatch, document.createTextNode(pattern.name)); legend.append(item); });
    const note = document.createElement('span'); note.textContent = `${peakRows.length.toLocaleString()} reflection families in view${peakRows.length > 4000 ? ' · first 4,000 drawn; export contains all' : ''}`; legend.append(note);
    byId('scale-note').textContent = state.scale === 'linear' ? 'Gaps remain gaps; negative intensities are retained.' : `${state.scale === 'log' ? 'Nonpositive' : 'Negative'} intensities are omitted only from this display; source data are unchanged.`;
    if (state.axis !== 'twoTheta' && shown.some(p => !p.wavelength)) byId('scale-note').textContent += ' Patterns without wavelength metadata use the calculation wavelength for this axis.';
  }

  function selectReflection(row) {
    selectedPeak = hklKey(row);
    byId('peak').textContent = `${hklName(row)} · 2θ ${row.twoTheta.toFixed(5)}° · d ${row.d.toFixed(6)} Å · Q ${row.q.toFixed(6)} Å⁻¹ · multiplicity ${row.multiplicity} · ${row.allowed ? 'allowed by space-group symmetry' : 'systematically absent'}`;
    renderPlot();
    for (const tr of byId('reflection-rows').children) tr.classList.toggle('selected', tr.dataset.hkl === selectedPeak);
  }
  function renderReflections() {
    const rows = reflectionResult?.rows || [], table = byId('reflection-rows'); table.replaceChildren();
    const allowed = rows.filter(r => r.allowed).length;
    byId('reflection-summary').textContent = `${rows.length.toLocaleString()} families (${allowed.toLocaleString()} allowed${rows.length > allowed ? `, ${(rows.length-allowed).toLocaleString()} absent` : ''}) · ${state.minTwoTheta}–${state.maxTwoTheta}° · λ ${state.wavelength} Å.${rows.length > 500 ? ' Table shows the first 500; CSV includes all.' : ''}`;
    for (const row of rows.slice(0,500)) {
      const tr = document.createElement('tr'); tr.dataset.hkl = hklKey(row); if (!row.allowed) tr.classList.add('absent');
      const hkl = document.createElement('td'), button = document.createElement('button'); button.type = 'button'; button.className = 'ghost'; button.textContent = hklName(row); button.title = 'Label this reflection on the plot'; button.addEventListener('click',()=>selectReflection(row)); hkl.append(button); tr.append(hkl);
      for (const value of [row.twoTheta.toFixed(5),row.d.toFixed(6),row.q.toFixed(6),row.multiplicity,row.allowed ? 'Allowed' : 'Absent']) { const td = document.createElement('td'); td.textContent = value; tr.append(td); }
      table.append(tr);
    }
    byId('reflection-export').disabled = !rows.length;
    renderPlot();
  }

  function download(name, text, type) {
    if (downloads.has(name)) URL.revokeObjectURL(downloads.get(name));
    const url = URL.createObjectURL(new Blob([text], {type})); downloads.set(name,url);
    const a = document.createElement('a'); a.href = url; a.download = name; a.hidden = true; root.append(a); a.click(); a.remove();
  }
  function zoom(factor) {
    const [a,b] = geometry.domain, center = (a+b)/2, half=(b-a)*factor/2;
    view=[center-half,center+half]; renderPlot();
  }
  function pan(fraction) { const [a,b]=geometry.domain, delta=(b-a)*fraction; view=[a+delta,b+delta]; renderPlot(); }
  function pointer(event) {
    const box=plot.getBoundingClientRect(); return { x:(event.clientX-box.left)*900/box.width, y:(event.clientY-box.top)*440/box.height };
  }
  plot.addEventListener('pointerdown', event => {
    if (event.target.closest('.explore-reflection-mark')) return;
    const point=pointer(event); if (point.x<geometry.left || point.x>900-geometry.right || point.y>geometry.bottom) return;
    drag={start:point.x,current:point.x,domain:[...geometry.domain],pan:event.shiftKey}; plot.setPointerCapture(event.pointerId); event.preventDefault();
  });
  plot.addEventListener('pointermove', event => {
    const point=pointer(event), fraction=(point.x-geometry.left)/(900-geometry.left-geometry.right);
    const value=geometry.domain[0]+fraction*(geometry.domain[1]-geometry.domain[0]);
    const angle=inverseAxis(value,state.wavelength,state.axis);
    if (point.x>=geometry.left && point.x<=900-geometry.right) byId('cursor').textContent = `Cursor: 2θ ${fmt(angle,6)}° · d ${fmt(axisValue(angle,state.wavelength,'d'),6)} Å · Q ${fmt(axisValue(angle,state.wavelength,'q'),6)} Å⁻¹`;
    if (!drag) return;
    drag.current=Math.max(geometry.left,Math.min(900-geometry.right,point.x));
    plot.querySelector('.explore-selection')?.remove();
    if (!drag.pan) plot.append(node('rect',{class:'explore-selection',x:Math.min(drag.start,drag.current),y:geometry.top,width:Math.abs(drag.current-drag.start),height:geometry.bottom-geometry.top,fill:'#12666a22',stroke:'#12666a','pointer-events':'none'}));
  });
  plot.addEventListener('pointerup',event=>{
    if (!drag) return; const current=drag; drag=null; plot.releasePointerCapture(event.pointerId);
    const scale=(current.domain[1]-current.domain[0])/(900-geometry.left-geometry.right);
    if (Math.abs(current.current-current.start)>4) {
      if(current.pan){const delta=(current.start-current.current)*scale;view=[current.domain[0]+delta,current.domain[1]+delta];}
      else view=[current.domain[0]+(Math.min(current.start,current.current)-geometry.left)*scale,current.domain[0]+(Math.max(current.start,current.current)-geometry.left)*scale];
    }
    renderPlot();
  });
  plot.addEventListener('pointercancel',()=>{drag=null;renderPlot();});
  plot.addEventListener('dblclick',()=>{view=null;renderPlot();});
  plot.addEventListener('keydown',event=>{if(['+','=','-','ArrowLeft','ArrowRight','Home'].includes(event.key)){event.preventDefault();if(event.key==='+'||event.key==='=')zoom(.7);else if(event.key==='-')zoom(1.4);else if(event.key==='ArrowLeft')pan(-.2);else if(event.key==='ArrowRight')pan(.2);else{view=null;renderPlot();}}});
  byId('zoom-in').onclick=()=>zoom(.7); byId('zoom-out').onclick=()=>zoom(1.4); byId('pan-left').onclick=()=>pan(-.2); byId('pan-right').onclick=()=>pan(.2); byId('reset-view').onclick=()=>{view=null;renderPlot();};
  byId('axis').value=state.axis; byId('scale').value=state.scale;
  byId('axis').onchange=()=>{state.axis=byId('axis').value;view=null;save();renderPlot();};
  byId('scale').onchange=()=>{state.scale=byId('scale').value;save();renderPlot();};
  byId('space-group').value=group.symbol;
  byId('space-group').addEventListener('input',()=>changeGroup(byId('space-group').value));
  byId('space-group').addEventListener('change',()=>changeGroup(byId('space-group').value));
  byId('space-group').addEventListener('keydown',event=>{if(event.key==='Enter')changeGroup(byId('space-group').value);});
  byId('setting').onchange=()=>{changeGroup(byId('setting').value);byId('space-group').value=group.symbol;};
  byId('recenter').onclick=()=>{try{state.cell=readCell();recenter();}catch(error){clearReflections(error.message);}};
  byId('wavelength').value=state.wavelength; byId('min').value=state.minTwoTheta; byId('max').value=state.maxTwoTheta; byId('forbidden').checked=state.includeForbidden;
  for(const name of ['wavelength','min','max'])byId(name).addEventListener('input',()=>{view=null;queueCalculation(160);});
  byId('forbidden').onchange=()=>queueCalculation(0);
  byId('calculate').onclick=()=>{if(byId('space-group').getAttribute('aria-invalid')==='true')changeGroup(byId('space-group').value);else queueCalculation(0);};
  byId('refresh').onclick=()=>refreshPatterns();
  byId('files').addEventListener('change',async()=>{
    const files=Array.from(byId('files').files||[]);byId('files').value='';
    let count=0;const errors=[];
    for(const file of files){try{if(file.size>20*1024*1024)throw new Error('Pattern files must be 20 MiB or smaller.');const parsed=parsePattern(await file.text(),{name:file.name});for(const item of parsed){item.id=`imported:${++importedSequence}`;imported.push(item);if(selected.size<4)selected.add(item.id);count++;}}catch(error){errors.push(`${file.name}: ${error.message}`);}}
    await refreshPatterns();
    if(count&&selectedPatterns().length===1)adoptPattern(selectedPatterns()[0]);
    byId('import-status').textContent=[`${count} pattern${count===1?'':'s'} imported.`,...errors,...patternWarnings].join(' ');
  });
  byId('reflection-export').onclick=()=>{
    if(!reflectionResult)return;
    const lines=[['h','k','l','two_theta_deg','d_angstrom','Q_inverse_angstrom','multiplicity','allowed','space_group','setting','wavelength_angstrom'].join(',')];
    for(const row of reflectionResult.rows)lines.push([row.h,row.k,row.l,row.twoTheta.toPrecision(15),row.d.toPrecision(15),row.q.toPrecision(15),row.multiplicity,row.allowed?1:0,csvCell(group.fullSymbol||group.symbol),csvCell(group.id),state.wavelength].join(','));
    download('calculated-reflections.csv',lines.join('\n')+'\n','text/csv');
  };
  byId('plot-export').onclick=()=>{
    const exported=plot.cloneNode(true);
    exported.querySelector('.explore-selection')?.remove();
    exported.setAttribute('viewBox','0 0 900 570');
    exported.setAttribute('font-family','system-ui, sans-serif');
    exported.append(node('rect',{x:0,y:440,width:900,height:130,fill:'#fff'}));
    const caption=reflectionResult ? `${group.fullSymbol||group.symbol} (${group.id}) · calculation λ ${state.wavelength} Å · positions only, not intensities` : 'No current calculated overlay';
    exported.append(node('text',{x:76,y:459,'font-size':12,fill:'#16313f'},caption));
    if(reflectionResult)exported.append(node('text',{x:76,y:478,'font-size':11,fill:'#526775'},`Cell (Å, °): ${reflectionResult.cell.map(v=>fmt(v,8)).join(', ')}`));
    selectedPatterns().forEach((pattern,index)=>{
      const y=499+index*18;
      exported.append(node('line',{x1:76,x2:96,y1:y-4,y2:y-4,stroke:COLORS[index],'stroke-width':2}));
      exported.append(node('text',{x:104,y,'font-size':11,fill:'#16313f'},`${pattern.name.slice(0,100)} · measured λ ${pattern.wavelength||state.wavelength} Å${pattern.wavelength?'':' (assumed)'}`));
    });
    download('pattern-explorer.svg',new XMLSerializer().serializeToString(exported),'image/svg+xml');
  };
  byId('session-export').onclick=()=>download('unit-cell-settings.json',JSON.stringify({schema:'bt1-pattern-explorer-v1',...state,resolvedSpaceGroup:{id:group.id,number:group.number,symbol:group.symbol,fullSymbol:group.fullSymbol,choice:group.choice},patterns:selectedPatterns().map(p=>({name:p.name,wavelength:p.wavelength||null})),note:'Calculated reflection positions only; no atomic structure factors or refinement.'},null,2)+'\n','application/json');
  try {
    worker=new Worker(new URL('./explorer-worker.mjs',import.meta.url),{type:'module'});
    worker.onmessage=({data})=>{
      workerBusy=false;
      if(pendingCalculation){const next=pendingCalculation;pendingCalculation=null;workerBusy=true;worker.postMessage(next);}
      if(data.id!==requestId)return;
      if(data.error){clearReflections(data.error);return;}
      reflectionResult=data.result;
      showStatus(`${group.fullSymbol||group.symbol}: calculated ${reflectionResult.rows.length.toLocaleString()} reflection families. Adjust the lattice to move the overlay.`);
      renderReflections();
    };
    worker.onerror=event=>{workerFailed=true;clearReflections(`Reflection calculation failed: ${event.message || 'worker error'}. Reload to restart.`);};
  }catch(error){workerFailed=true;showStatus(`Reflection worker could not start: ${error.message}`,true);}
  syncGroup();renderPlot();queueCalculation(0);
  return {
    refreshPatterns,
    async activate(options){await refreshPatterns(options);renderPlot();},
    destroy(){clearTimeout(debounce);worker?.terminate();for(const url of downloads.values())URL.revokeObjectURL(url);},
  };
}
