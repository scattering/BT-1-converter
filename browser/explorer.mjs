import { SPACE_GROUPS, resolveSpaceGroup, constrainCell, reciprocalMetric, isSystematicallyAbsent } from './crystallography.mjs';
import { parsePattern } from './pattern-data.mjs';
import { importCIF } from './cif.mjs';
import { pickNearestPeak, fitLattice } from './indexing.mjs';
import { createSeriesTools, validateSeriesState } from './series-ui.mjs';

const SVG = 'http://www.w3.org/2000/svg';
const COLORS = ['#12666a', '#b45337', '#5f58a3', '#9a6a00'];
const PREFS = 'bt1-pattern-explorer-v2';
const OLD_PREFS = 'bt1-pattern-explorer-v1';
const PHASE_COLORS = ['#12666a','#b45337','#5f58a3','#9a6a00','#276fba','#ad3b83','#5b7934','#6f6355'];
const MAX_PHASES = 8, MAX_ASSIGNMENTS = 256;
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


/** Validate cell/assignment workspaces without trusting imported settings or IDs. */
export function validateExplorerWorkspace(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an explorer workspace object.');
  if (input.schema !== 'bt1-pattern-explorer-v2' && input.schema !== 'bt1-pattern-explorer-v1') throw new Error('Unsupported explorer workspace version.');
  const legacy = input.schema === 'bt1-pattern-explorer-v1';
  const rawPhases = legacy ? [{id:'phase-1',name:'Phase 1',spaceGroup:input.spaceGroup,cell:input.cell,visible:true,color:PHASE_COLORS[0]}] : input.phases;
  if (!Array.isArray(rawPhases) || !rawPhases.length || rawPhases.length > MAX_PHASES) throw new Error('A workspace requires 1–8 phases.');
  const ids = new Set();
  const phases = rawPhases.map((raw,index) => {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || raw.id.length > 100 || ids.has(raw.id)) throw new Error('Phase identifiers must be unique, nonempty strings.');
    ids.add(raw.id);
    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 100) throw new Error('Phase names must contain 1–100 characters.');
    const group = resolveSpaceGroup(raw.spaceGroup), cell = constrainCell(raw.cell,group);
    if (cell.some((v,i)=>Math.abs(v-raw.cell[i])>1e-7*Math.max(1,Math.abs(v)))) throw new Error(`${raw.name}: cell does not obey its space-group setting.`);
    if(raw.visible!==undefined && typeof raw.visible!=='boolean')throw new Error('Phase visibility must be true or false.');
    const color = raw.color ?? PHASE_COLORS[index];
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Phase colors must be six-digit hex colors.');
    const warnings = Array.isArray(raw.warnings) ? raw.warnings.slice(0,20).filter(v=>typeof v==='string').map(v=>v.slice(0,500)) : [];
    const source = raw.source && typeof raw.source==='object' ? Object.fromEntries(['file','block','spaceGroupResolution'].filter(key=>typeof raw.source[key]==='string').map(key=>[key,raw.source[key].slice(0,500)])) : undefined;
    if(source&&raw.source.originalCell!==undefined){if(!Array.isArray(raw.source.originalCell)||raw.source.originalCell.length!==6||raw.source.originalCell.some(v=>!Number.isFinite(v)))throw new Error('Invalid original CIF cell provenance.');source.originalCell=[...raw.source.originalCell];}
    if(source&&raw.source.cellTokens!==undefined){if(!Array.isArray(raw.source.cellTokens)||raw.source.cellTokens.length!==6||raw.source.cellTokens.some(v=>typeof v!=='string'||v.length>100))throw new Error('Invalid original CIF cell tokens.');source.cellTokens=[...raw.source.cellTokens];}
    return {id:raw.id,name:raw.name.trim(),spaceGroup:group.id,cell,color,visible:raw.visible!==false,warnings,...(source?{source}:{})};
  });
  const rawAssignments = legacy ? [] : input.assignments ?? [];
  if (!Array.isArray(rawAssignments) || rawAssignments.length > MAX_ASSIGNMENTS) throw new Error('A workspace supports at most 256 peak assignments.');
  const rowIds = new Set();
  const assignments = rawAssignments.map(raw=>{
    if (!raw || typeof raw!=='object' || typeof raw.id!=='string' || !raw.id || raw.id.length>100 || rowIds.has(raw.id)) throw new Error('Peak identifiers must be unique strings.');
    rowIds.add(raw.id);
    if (!ids.has(raw.phaseId)) throw new Error('A peak references an unknown phase.');
    if (!Number.isFinite(raw.twoTheta)||raw.twoTheta<=0||raw.twoTheta>=180) throw new Error('Observed peak positions must lie between 0° and 180°.');
    if (!Number.isFinite(raw.wavelength)||raw.wavelength<=0||raw.wavelength>1000) throw new Error('Each peak needs its finite positive measurement wavelength.');
    if (typeof raw.patternId!=='string'||!raw.patternId||raw.patternId.length>300||typeof raw.patternName!=='string'||raw.patternName.length>300) throw new Error('Each peak must identify its measured pattern.');
    if(raw.use!==undefined&&typeof raw.use!=='boolean')throw new Error('Peak use flags must be true or false.');
    if(raw.assumedWavelength!==undefined&&typeof raw.assumedWavelength!=='boolean')throw new Error('Wavelength assumption flags must be true or false.');
    const hkl = raw.hkl === null ? null : raw.hkl;
    if (hkl!==null && (!Array.isArray(hkl)||hkl.length!==3||hkl.some(v=>!Number.isSafeInteger(v)||Math.abs(v)>1000)||!hkl.some(Boolean))) throw new Error('HKL must be three integers, not all zero.');
    const sigmaTwoTheta = raw.sigmaTwoTheta ?? null;
    if (sigmaTwoTheta!==null && (!Number.isFinite(sigmaTwoTheta)||sigmaTwoTheta<=0||sigmaTwoTheta>=180)) throw new Error('Peak-position sigma must be positive or left blank.');
    return {id:raw.id,phaseId:raw.phaseId,twoTheta:raw.twoTheta,hkl:hkl===null?null:[...hkl],sigmaTwoTheta,wavelength:raw.wavelength,patternId:raw.patternId,patternName:raw.patternName,use:raw.use!==false,method:typeof raw.method==='string'?raw.method.slice(0,100):'manual position',assumedWavelength:raw.assumedWavelength===true};
  });
  const settings = legacy ? input : input.settings ?? {};
  if(!settings||typeof settings!=='object'||Array.isArray(settings))throw new Error('Workspace settings must be an object.');
  if(settings.includeForbidden!==undefined&&typeof settings.includeForbidden!=='boolean')throw new Error('Absence visibility must be true or false.');
  const output = {...DEFAULTS};
  for (const name of ['wavelength','minTwoTheta','maxTwoTheta']) if (settings[name]!==undefined) output[name]=settings[name];
  if (!Number.isFinite(output.wavelength)||output.wavelength<=0||output.wavelength>1000 || !Number.isFinite(output.minTwoTheta)||!Number.isFinite(output.maxTwoTheta)||output.minTwoTheta<=0||output.maxTwoTheta>=180||output.minTwoTheta>=output.maxTwoTheta) throw new Error('Invalid wavelength or calculated angle range.');
  if (settings.axis!==undefined && !['twoTheta','d','q'].includes(settings.axis)) throw new Error('Unknown plot axis.');
  if (settings.scale!==undefined && !['linear','sqrt','log'].includes(settings.scale)) throw new Error('Unknown intensity scale.');
  output.axis=settings.axis??'twoTheta';output.scale=settings.scale??'linear';output.includeForbidden=settings.includeForbidden===true;
  const activePhaseId = ids.has(input.activePhaseId)?input.activePhaseId:phases[0].id;
  return {schema:'bt1-pattern-explorer-v2',phases,assignments,activePhaseId,settings:output,analysis:validateSeriesState(legacy?undefined:input.analysis)};
}

export function createExplorer(root, { getPatterns = () => [] } = {}) {
  if (!root) throw new Error('An Explore pattern panel is required.');
  let restored, restoreWarning='';
  try {
    const stored=localStorage.getItem(PREFS), old=localStorage.getItem(OLD_PREFS);
    if(stored)restored=validateExplorerWorkspace(JSON.parse(stored));
    else if(old)restored=validateExplorerWorkspace({schema:OLD_PREFS,...JSON.parse(old)});
  } catch(error){restoreWarning=`Saved explorer settings could not be restored: ${error.message}`;}
  let preserveRestoredView=Boolean(restored);
  if(!restored)restored=validateExplorerWorkspace({schema:PREFS,phases:[{id:'phase-1',name:'Phase 1',spaceGroup:'P 1',cell:[...DEFAULTS.cell],color:PHASE_COLORS[0],visible:true}],assignments:[],settings:DEFAULTS});
  let phases=restored.phases, assignments=restored.assignments, activePhaseId=restored.activePhaseId;
  const activePhase=()=>phases.find(phase=>phase.id===activePhaseId);
  const state={...restored.settings,spaceGroup:activePhase().spaceGroup,cell:[...activePhase().cell]};
  let group=resolveSpaceGroup(state.spaceGroup);
  let patterns = [], imported = [], selected = new Set(), reflectionResult = null, phaseResults=new Map();
  let selectedPeak = null, requestId = 0, debounce, worker, workerFailed = false, workerBusy = false, pendingCalculation = null, refreshId = 0;
  let view = null, ranges = [], geometry = null, drag = null, patternWarnings = [];
  let chosenAssignment=null, fitPreview=null, pickPatternId='', pickMode=false;
  const downloads = new Map();
  let seriesTools = null;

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
        <section class="panel explore-card"><h3>Phases &amp; CIF</h3>
          <p class="helper">Select a phase to edit its cell. Colored rows identify separate position overlays, not phase fractions.</p>
          <div id="explore-phases" class="explore-phases"></div>
          <label class="field">Active phase name<input id="explore-phase-name" type="text" maxlength="100"></label>
          <div class="explore-actions"><button id="explore-phase-add" type="button">Add phase</button><button id="explore-phase-copy" type="button">Duplicate</button><button id="explore-phase-remove" type="button">Remove phase</button></div>
          <div class="explore-actions"><label class="file-button explore-upload">Import CIF<input id="explore-cif-files" type="file" multiple accept=".cif,.mcif,.txt"></label><label class="file-button explore-upload">Load workspace<input id="explore-session-import" type="file" accept=".json"></label></div>
          <p class="helper">Workspace JSON saves phases and picked positions, not pattern arrays. Loading replaces phases and assignments. Reimport the same pattern file to reconnect saved picks.</p><details id="explore-phase-provenance"><summary>Active phase provenance</summary><p id="explore-phase-source" class="helper"></p></details><p id="explore-phase-status" class="helper" role="status"></p>
        </section>
        <section class="panel explore-card"><h3>Symmetry &amp; lattice</h3>
          <p class="helper">Editing the active phase. Enter sample parameters or import a CIF; no phase identity is inferred.</p>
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
          <label class="check"><input id="explore-forbidden" type="checkbox"><span>Show systematically absent reflections <small>Dashed, lighter markers identify forbidden reflections for each phase setting.</small></span></label>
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
        <div id="explore-series-tools"></div>
        <section class="panel explore-indexing"><div class="panel-head"><div><h3>Picked peaks &amp; lattice fit</h3><p class="helper">Pick measured maxima, assign HKLs to the active phase, then preview a cell fit. This does not fit peak profiles or intensities.</p></div></div>
          <div class="explore-index-body"><div class="explore-index-controls">
            <label class="field">Peak source pattern<select id="explore-pick-pattern"></select></label>
            <label class="field">Pick half-window (°)<input id="explore-pick-window" type="number" min="0.001" max="5" step="0.05" value="0.3"></label>
            <label class="check"><input id="explore-pick-mode" type="checkbox"><span>Pick peaks on plot</span></label>
            <label class="field">Observed 2θ (°)<input id="explore-pick-angle" type="number" min="0.001" max="179.999" step="0.001" placeholder="Enter an observed position"></label>
            <button id="explore-pick-near" type="button">Pick nearby maximum</button><button id="explore-pick-manual" type="button">Add typed position</button>
          </div><p id="explore-pick-note" class="helper"></p><p id="explore-assignment-status" class="helper" role="status">Choose a peak row, then click a calculated HKL to assign it. Each row retains its measurement wavelength.</p></div>
          <div class="table-wrap explore-assignment-table"><table><thead><tr><th>Use</th><th>Peak / source</th><th>Observed 2θ (°)</th><th>HKL</th><th>σ(2θ), optional</th><th>Δ2θ (obs−calc)</th><th>Actions</th></tr></thead><tbody id="explore-assignment-rows"></tbody></table></div>
          <div class="explore-index-body"><div class="explore-actions"><button id="explore-fit" type="button" class="primary">Preview lattice fit</button><button id="explore-fit-apply" type="button" disabled>Apply fitted cell</button><button id="explore-assignment-export" type="button">Assignment CSV</button></div><p id="explore-fit-summary" class="helper" role="status">Fit uses this phase’s checked, assigned peaks from one measured pattern and one fixed wavelength. No zero-shift refinement.</p><pre id="explore-fit-details" class="explore-fit-details" hidden></pre></div>
        </section>
        <section class="panel explore-reflections"><div class="panel-head"><div><h3>Calculated reflections</h3><p id="explore-reflection-summary" class="helper">No reflections calculated yet.</p></div><div class="explore-actions"><button id="explore-reflection-export" type="button" disabled>All phases reflection CSV</button><button id="explore-plot-export" type="button">Plot SVG</button><button id="explore-session-export" type="button">Save workspace</button></div></div>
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

  function workspace() {
    return {schema:PREFS,phases:phases.map(phase=>({...phase,cell:[...phase.cell]})),assignments:assignments.map(row=>({...row,hkl:row.hkl?[...row.hkl]:null})),activePhaseId,
      settings:{wavelength:state.wavelength,minTwoTheta:state.minTwoTheta,maxTwoTheta:state.maxTwoTheta,axis:state.axis,scale:state.scale,includeForbidden:state.includeForbidden},analysis:seriesTools?.getState()??restored.analysis};
  }
  function save() { try { localStorage.setItem(PREFS,JSON.stringify(workspace())); } catch { /* Workspace export remains available. */ } }
  function syncActivePhase() { Object.assign(activePhase(),{spaceGroup:group.id,cell:[...state.cell]}); }
  function invalidateFit(message='Assignments or cell changed. Preview a new fit before applying.') {
    fitPreview=null;byId('fit-apply').disabled=true;byId('fit-details').hidden=true;
    byId('fit-summary').textContent=message;
  }
  function renderPhases() {
    const container=byId('phases');container.replaceChildren();
    for(const phase of phases){
      const row=document.createElement('div');row.className='explore-phase-row';
      const visible=document.createElement('input');visible.type='checkbox';visible.checked=phase.visible;visible.setAttribute('aria-label',`Show phase ${phase.name}`);
      visible.onchange=()=>{phase.visible=visible.checked;save();renderPlot();};
      const color=document.createElement('input');color.type='color';color.value=phase.color;color.setAttribute('aria-label',`Color for phase ${phase.name}`);
      color.oninput=()=>{phase.color=color.value;save();renderPlot();};
      const button=document.createElement('button');button.type='button';button.textContent=phase.name;button.setAttribute('aria-pressed',String(phase.id===activePhaseId));
      button.onclick=()=>activatePhase(phase.id);row.append(visible,color,button);container.append(row);
    }
    byId('phase-name').value=activePhase().name;
    byId('phase-source').textContent=activePhase().source ? [activePhase().source.file,activePhase().source.block,activePhase().source.spaceGroupResolution,...activePhase().warnings].filter(Boolean).join(' · ') : 'Manually entered cell and symmetry. Peak assignments are user hypotheses.';
    byId('phase-add').disabled=phases.length>=MAX_PHASES;byId('phase-copy').disabled=phases.length>=MAX_PHASES;byId('phase-remove').disabled=phases.length<=1;
  }
  function activatePhase(id) {
    activePhaseId=id;const phase=activePhase();group=resolveSpaceGroup(phase.spaceGroup);state.spaceGroup=group.id;state.cell=[...phase.cell];
    byId('space-group').value=group.symbol;syncGroup();chosenAssignment=null;selectedPeak=null;
    invalidateFit('Active phase changed. Preview a fit for this phase’s assigned peaks.');
    renderPhases();renderAssignments();queueCalculation(0);save();
  }
  function appendPhase(data) {
    if(phases.length>=MAX_PHASES)throw new Error('At most eight phases can be loaded. Remove a phase first.');
    const candidate={id:crypto.randomUUID(),name:String(data.name||`Phase ${phases.length+1}`).slice(0,100),spaceGroup:data.spaceGroup||'P 1',cell:data.cell||[...DEFAULTS.cell],visible:true,color:PHASE_COLORS[phases.length],warnings:data.warnings||[],source:data.source};
    const checked=validateExplorerWorkspace({schema:PREFS,phases:[candidate],assignments:[],settings:workspace().settings}).phases[0];
    phases.push(checked);return checked;
  }
  const assignmentDrafts=new Map();
  function fitStatus(message,error=false){byId('assignment-status').textContent=message;byId('assignment-status').classList.toggle('error',error);}
  function pickedSource() { return patterns.find(pattern=>pattern.id===pickPatternId); }
  function refreshPickSources() {
    const selector=byId('pick-pattern'),shown=selectedPatterns();selector.replaceChildren();
    for(const pattern of shown){const option=document.createElement('option');option.value=pattern.id;option.textContent=pattern.name;selector.append(option);}
    if(!shown.some(pattern=>pattern.id===pickPatternId))pickPatternId=shown[0]?.id||'';
    selector.value=pickPatternId;
    const pattern=pickedSource();
    byId('pick-note').textContent=pattern ? `Picking ${pattern.name}; wavelength ${fmt(pattern.wavelength||state.wavelength,7)} Å${pattern.wavelength?' from metadata.':' assumed from the calculation field; confirm it first.'} Maximum picking uses recorded points, not a fitted peak center. Intensity sigma is not position sigma.` : 'Select a measured pattern above before adding observed positions.';
    for(const name of ['pick-near','pick-manual','pick-mode','pick-pattern'])byId(name).disabled=!pattern;
  }
  function addObserved(twoTheta,nearest=false) {
    try{
      if(assignments.length>=MAX_ASSIGNMENTS)throw new Error('At most 256 picked peaks can be stored.');
      const pattern=pickedSource();if(!pattern)throw new Error('Choose a measured peak source pattern.');
      const wavelength=pattern.wavelength||Number(byId('wavelength').value);
      if(!Number.isFinite(wavelength)||wavelength<=0||wavelength>1000)throw new Error('Confirm a positive measurement wavelength of at most 1,000 Å first.');
      let pick;
      if(nearest){const windowDegrees=Number(byId('pick-window').value);if(!Number.isFinite(windowDegrees)||windowDegrees<=0||windowDegrees>5)throw new Error('Pick half-window must lie between 0 and 5 degrees.');pick=pickNearestPeak(pattern,{twoTheta,windowDegrees});twoTheta=pick.twoTheta;}
      if(!Number.isFinite(twoTheta)||twoTheta<=0||twoTheta>=180)throw new Error('Observed position must lie between 0° and 180°.');
      if(assignments.some(row=>row.phaseId===activePhaseId&&row.patternId===pattern.id&&Math.abs(row.twoTheta-twoTheta)<1e-8))throw new Error('This observed position is already listed for the phase and pattern.');
      const row={id:crypto.randomUUID(),phaseId:activePhaseId,twoTheta,hkl:null,sigmaTwoTheta:null,wavelength,patternId:pattern.id,patternName:pattern.name,use:true,method:nearest?'recorded local maximum':'manual position',assumedWavelength:!pattern.wavelength};
      assignments.push(row);chosenAssignment=row.id;byId('pick-angle').value=fmt(twoTheta,12);invalidateFit();renderAssignments();renderPlot();save();
      fitStatus(`Added ${twoTheta.toFixed(6)}° to ${activePhase().name}. Click a calculated HKL or enter indices in the selected row.${pick?.warnings?.length?' '+pick.warnings.join(' '):''}`);
    }catch(error){fitStatus(error.message,true);}
  }
  function parseHkl(value) {
    if(!value.trim())return null;
    const tokens=value.trim().replace(/^\(/,'').replace(/\)$/,'').replaceAll(',',' ').split(/\s+/);
    if(tokens.length!==3||tokens.some(token=>!/^[-+]?\d+$/.test(token)))throw new Error('Enter three integer HKL indices, for example 1 1 1.');
    const hkl=tokens.map(Number);if(hkl.some(v=>!Number.isSafeInteger(v)||Math.abs(v)>1000)||!hkl.some(Boolean))throw new Error('HKL indices must be bounded integers, not all zero.');
    return hkl;
  }
  function commitAssignment(row) {
    const draft=assignmentDrafts.get(row.id);if(!draft)return;
    const twoTheta=Number(draft.twoTheta),sigmaTwoTheta=draft.sigma.trim()?Number(draft.sigma):null,hkl=parseHkl(draft.hkl);
    if(!draft.twoTheta.trim()||!Number.isFinite(twoTheta)||twoTheta<=0||twoTheta>=180)throw new Error('Observed positions must lie between 0° and 180°.');
    if(sigmaTwoTheta!==null&&(!Number.isFinite(sigmaTwoTheta)||sigmaTwoTheta<=0||sigmaTwoTheta>=180))throw new Error('Position sigma must be positive or left blank.');
    Object.assign(row,{twoTheta,sigmaTwoTheta,hkl});
  }
  function positionFor(row,cell=activePhase().cell) {
    if(!row.hkl)return NaN;
    try{
      const metric=reciprocalMetric(cell),[h,k,l]=row.hkl;
      const inverseD2=h*h*metric[0]+k*k*metric[4]+l*l*metric[8]+2*h*k*metric[1]+2*h*l*metric[2]+2*k*l*metric[5];
      const sine=row.wavelength*Math.sqrt(inverseD2)/2;
      return sine>0&&sine<1?360/Math.PI*Math.asin(sine):NaN;
    }catch{return NaN;}
  }
  function renderAssignments() {
    const body=byId('assignment-rows');body.replaceChildren();
    const rows=assignments.filter(row=>row.phaseId===activePhaseId);
    if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=7;td.textContent='No observed peaks assigned to this phase yet.';tr.append(td);body.append(tr);}
    rows.forEach((row,index)=>{
      const tr=document.createElement('tr');tr.dataset.peak=row.id;tr.classList.toggle('selected',row.id===chosenAssignment);
      const use=document.createElement('input');use.type='checkbox';use.checked=row.use;use.setAttribute('aria-label',`Use peak ${index+1} in fit`);use.onchange=()=>{row.use=use.checked;invalidateFit();save();};
      const useCell=document.createElement('td');useCell.append(use);tr.append(useCell);
      const source=document.createElement('td'),choose=document.createElement('button');choose.type='button';choose.className='ghost';choose.textContent=`Peak ${index+1}`;choose.setAttribute('aria-pressed',String(row.id===chosenAssignment));choose.onclick=()=>{chosenAssignment=row.id;renderAssignments();renderPlot();};
      const label=document.createElement('small');label.textContent=`${row.patternName} · λ ${fmt(row.wavelength,7)} Å${row.assumedWavelength?' (assumed)':''} · ${row.method}${patterns.some(pattern=>pattern.id===row.patternId)?'':' · source not loaded'}`;source.append(choose,label);tr.append(source);
      let draft=assignmentDrafts.get(row.id);if(!draft){draft={twoTheta:String(row.twoTheta),hkl:row.hkl?.join(' ')||'',sigma:row.sigmaTwoTheta===null?'':String(row.sigmaTwoTheta)};assignmentDrafts.set(row.id,draft);}
      for(const [field,description] of [['twoTheta','Observed angle'],['hkl','HKL'],['sigma','Position sigma']]){
        const td=document.createElement('td'),input=document.createElement('input');input.type=field==='hkl'?'text':'number';input.step='any';input.value=draft[field];input.setAttribute('aria-label',`${description} for peak ${index+1}`);if(field==='hkl')input.placeholder='h k l';
        input.oninput=()=>{draft[field]=input.value;invalidateFit();try{commitAssignment(row);input.setAttribute('aria-invalid','false');save();renderPlot();}catch(error){input.setAttribute('aria-invalid','true');fitStatus(error.message,true);}};
        input.onchange=()=>{try{commitAssignment(row);renderAssignments();save();}catch(error){fitStatus(error.message,true);}};
        td.append(input);tr.append(td);
      }
      const residual=document.createElement('td');
      const predicted=positionFor(row,fitPreview?.cell||activePhase().cell);
      residual.textContent=Number.isFinite(predicted)?(row.twoTheta-predicted).toFixed(6):'—';
      if(row.hkl&&isSystematicallyAbsent(row.hkl,activePhase().spaceGroup))residual.textContent='Forbidden HKL';
      tr.append(residual);
      const actions=document.createElement('td'),clear=document.createElement('button'),remove=document.createElement('button');
      clear.type=remove.type='button';clear.className=remove.className='ghost';clear.textContent='Unassign';remove.textContent='Delete';
      clear.onclick=()=>{row.hkl=null;assignmentDrafts.delete(row.id);invalidateFit();renderAssignments();save();};
      remove.onclick=()=>{assignments=assignments.filter(item=>item.id!==row.id);assignmentDrafts.delete(row.id);if(chosenAssignment===row.id)chosenAssignment=null;invalidateFit();renderAssignments();renderPlot();save();};
      actions.append(clear,remove);tr.append(actions);body.append(tr);
    });
  }
  function previewFit() {
    try{
      optionsFromControls();syncActivePhase();
      const all=assignments.filter(row=>row.phaseId===activePhaseId&&row.use);
      for(const row of all)commitAssignment(row);
      const rows=all.filter(row=>row.use&&row.hkl);
      if(!rows.length)throw new Error('Assign at least one checked peak to an HKL first.');
      if(new Set(rows.map(row=>row.patternId)).size!==1)throw new Error('Fit one measured pattern at a time. Uncheck peaks from the other source patterns.');
      const wavelength=rows[0].wavelength;
      if(rows.some(row=>Math.abs(row.wavelength-wavelength)>1e-8*Math.max(1,wavelength)))throw new Error('Selected peak wavelengths differ. Fit rows with one measurement wavelength.');
      const result=fitLattice({spaceGroup:activePhase().spaceGroup,cell:[...activePhase().cell],wavelength,assignments:rows.map(row=>({h:row.hkl[0],k:row.hkl[1],l:row.hkl[2],twoTheta:row.twoTheta,...(row.sigmaTwoTheta===null?{}:{sigmaTwoTheta:row.sigmaTwoTheta})}))});
      fitPreview={...result,phaseId:activePhaseId};byId('fit-apply').disabled=false;
      byId('fit-summary').textContent=`Preview only: ${rows.length} assigned peaks; angle RMS ${fmt(result.initialRmsDegrees,7)}° → ${fmt(result.rmsDegrees,7)}°. Rank ${result.rank}/${result.parameterCount}; ${result.degreesOfFreedom} residual degrees of freedom. Wavelength fixed at ${wavelength} Å.`;
      byId('fit-details').textContent=`${result.weighted?'Weighted least squares in 1/d²':'Unweighted least squares in 1/d²'}\nBefore (a b c α β γ): ${result.initialCell.map(value=>fmt(value,10)).join(' ')}\nFitted (Å, °): ${result.cell.map(value=>fmt(value,10)).join(' ')}\n${result.weighted?'Weights use supplied position sigmas.':'Equal weights in inverse d²; no position sigmas supplied.'}\n${result.warnings.join('\n')}\nHKL assignments are user hypotheses; this is not structure or profile refinement.`;
      byId('fit-details').hidden=false;renderAssignments();
    }catch(error){invalidateFit(`Fit unavailable: ${error.message}`);renderAssignments();}
  }
  function showStatus(message, error = false) { byId('status').textContent = message; byId('status').classList.toggle('error', error); }
  function clearReflections(message) {
    clearTimeout(debounce);
    pendingCalculation = null;
    requestId++;
    invalidateFit();
    reflectionResult = null; phaseResults.clear(); selectedPeak = null;
    byId('reflection-export').disabled = true;
    byId('reflection-summary').textContent = 'No current calculation. Correct the inputs to update reflections.';
    byId('reflection-rows').replaceChildren();
    byId('peak').textContent = 'No current calculated reflection selected.';
    invalidateFit(); showStatus(message, true); renderPlot();
  }
  function recenter() {
    ranges = state.cell.map((value, i) => i < 3 ? [Math.max(0.01, value * .9), value * 1.1] : [Math.max(.1, value - 5), Math.min(179.9, value + 5)]);
    syncCell();
  }
  function syncCell(preserveInput = -1) {
    const free = freeParameters(group);
    for (let i = 0; i < 6; i++) {
      const number = byId(`cell-${i}`), slider = byId(`slider-${i}`);
      if (i !== preserveInput) number.value = String(state.cell[i]);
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
      syncGroup(); syncActivePhase(); queueCalculation(0);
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
    try { state.cell = readCell(fromSlider ? index : -1, value); syncActivePhase(); syncCell(fromSlider ? -1 : index); queueCalculation(); }
    catch (error) { clearReflections(error.message); }
  }
  function optionsFromControls() {
    const wavelength = Number(byId('wavelength').value), minTwoTheta = Number(byId('min').value), maxTwoTheta = Number(byId('max').value);
    if (!(wavelength > 0) || wavelength>1000 || !Number.isFinite(wavelength)) throw new Error('Enter a positive, finite wavelength.');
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
    invalidateFit();
    reflectionResult = null; phaseResults.clear(); selectedPeak = null;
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
      const options = optionsFromControls(); syncActivePhase(); save();
      showStatus('Calculating allowed reflection families…');
      const message = { id: ++requestId, options, phases:phases.map(phase=>({id:phase.id,spaceGroup:phase.spaceGroup,cell:phase.cell})) };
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
    refreshPickSources();renderPlot();
  }
  function adoptPattern(pattern) {
    preserveRestoredView=false;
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
      seriesTools?.setPatterns(patterns);
      const available = new Set(patterns.map(p => p.id));
      selected = new Set([...selected].filter(key => available.has(key)));
      if (resultId !== undefined) {
        const matches = patterns.filter(pattern => String(pattern.id).startsWith(`${resultId}:`));
        if (matches.length) { selected = new Set(matches.slice(0, 4).map(pattern => pattern.id)); adoptPattern(matches[0]); view = null; }
      }
      if (!selected.size && patterns.length) {
        selected.add(patterns[0].id);
        // Restoring a saved cell workspace must not silently replace its
        // wavelength/range with those of the newest cached conversion.
        if(preserveRestoredView)preserveRestoredView=false;else adoptPattern(patterns[0]);
      }
      populatePatterns();
      const note = incoming.some(p => !previous.has(p.id)) ? 'Workspace patterns updated.' : '';
      byId('import-status').textContent = [note, ...patternWarnings].filter(Boolean).join(' ');
    } catch (error) { byId('import-status').textContent = `Unable to load workspace patterns: ${error.message}`; }
  }

  function renderPlot() {
    const visiblePhases=phases.filter(phase=>phase.visible);
    const extraHeight=Math.max(0,visiblePhases.length-1)*25;
    const width=900,height=440+extraHeight,left=76,right=22,top=24,bottom=330,tickBottom=379+extraHeight;
    plot.setAttribute('viewBox',`0 0 ${width} ${height}`);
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
    plot.append(node('text', { x: left, y: bottom+15, fill: '#526775', 'font-size': 10 }, 'PHASE REFLECTION POSITIONS'));
    const peakRows = visiblePhases.flatMap((phase,phaseIndex)=>(phaseResults.get(phase.id)?.rows||[]).map(row=>({row,phase,phaseIndex}))).filter(({row})=>{
      const x=axisValue(row.twoTheta,state.wavelength,state.axis);return x>=domain[0]&&x<=domain[1];
    });
    visiblePhases.forEach((phase,index)=>{
      plot.append(node('text',{x:left-7,y:bottom+38+index*25,'text-anchor':'end',fill:phase.color,'font-size':10},phase.name.length>11?phase.name.slice(0,10)+'…':phase.name));
    });
    // One aggregate drawing cap across all phases, with a visible count notice.
    for (const {row,phase,phaseIndex} of peakRows.slice(0,4000)) {
      const x=xPixel(axisValue(row.twoTheta,state.wavelength,state.axis)),active=selectedPeak===`${phase.id}:${hklKey(row)}`,y1=bottom+23+phaseIndex*25,y2=y1+18;
      const peak=node('g',{class:'explore-reflection-mark',role:'button',tabindex:peakRows.length<=100?0:-1,'aria-label':`${phase.name} ${hklName(row)}, ${row.twoTheta.toFixed(4)} degrees, ${row.allowed?'allowed':'systematically absent'}`});
      peak.append(node('title',{},`${phase.name} · ${hklName(row)} · d ${row.d.toFixed(5)} Å · ${row.twoTheta.toFixed(4)}° · multiplicity ${row.multiplicity}${row.allowed?'':' · absent'}`));
      peak.append(node('line',{x1:x,x2:x,y1,y2,stroke:phase.color,'stroke-width':active?3:1.3,...(row.allowed?{}:{'stroke-dasharray':'3 3',opacity:.55})}));
      peak.append(node('line',{x1:x,x2:x,y1:y1-2,y2,stroke:'transparent','stroke-width':8}));
      if(active)peak.append(node('text',{x:Math.min(width-right-35,Math.max(left+35,x)),y:bottom-8,fill:phase.color,'text-anchor':'middle','font-size':12,'font-weight':700},hklName(row)));
      peak.addEventListener('click',event=>{event.stopPropagation();selectReflection(row,phase.id);});
      peak.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();selectReflection(row,phase.id);}});plot.append(peak);
    }
    for(const row of assignments.filter(row=>row.phaseId===activePhaseId&&shown.some(pattern=>pattern.id===row.patternId))){
      const x=xPixel(axisValue(row.twoTheta,row.wavelength,state.axis));if(x<left||x>width-right)continue;
      const marker=node('line',{x1:x,x2:x,y1:top,y2:bottom,stroke:activePhase().color,'stroke-width':row.id===chosenAssignment?1.8:.8,'stroke-dasharray':'2 5',opacity:row.id===chosenAssignment ? .8 : .35});
      marker.append(node('title',{},`Observed ${row.twoTheta.toFixed(6)}°${row.hkl?' · '+row.hkl.join(' '):' · unassigned'}`));plot.append(marker);
    }
    plot.append(node('text', { x: (left+width-right)/2, y: height-9, 'text-anchor': 'middle', fill: '#16313f', 'font-size': 13 }, { twoTheta: '2θ (degrees)', d: 'd spacing (Å)', q: 'Q (Å⁻¹)' }[state.axis]));
    plot.append(node('text', { x: 18, y: (top+bottom)/2, transform: `rotate(-90 18 ${(top+bottom)/2})`, 'text-anchor': 'middle', fill: '#16313f', 'font-size': 12 }, { linear: 'Intensity', sqrt: '√Intensity', log: 'log₁₀(Intensity)' }[state.scale]));
    const legend = byId('legend'); legend.replaceChildren();
    series.forEach(({pattern,color}) => { const item = document.createElement('span'); const swatch = document.createElement('i'); swatch.style.background = color; item.append(swatch, document.createTextNode(pattern.name)); legend.append(item); });
    visiblePhases.forEach(phase=>{const item=document.createElement('span'),swatch=document.createElement('i');swatch.style.background=phase.color;item.append(swatch,document.createTextNode(`Phase: ${phase.name}`));legend.append(item);});
    const note = document.createElement('span'); note.textContent = `${peakRows.length.toLocaleString()} reflection families in view${peakRows.length > 4000 ? ' · first 4,000 drawn across phases; export contains all' : ''}`; legend.append(note);
    byId('scale-note').textContent = state.scale === 'linear' ? 'Gaps remain gaps; negative intensities are retained.' : `${state.scale === 'log' ? 'Nonpositive' : 'Negative'} intensities are omitted only from this display; source data are unchanged.`;
    refreshPickSources();
    if (state.axis !== 'twoTheta' && shown.some(p => !p.wavelength)) byId('scale-note').textContent += ' Patterns without wavelength metadata use the calculation wavelength for this axis.';
  }

  function selectReflection(row,phaseId=activePhaseId) {
    const phase=phases.find(item=>item.id===phaseId);
    selectedPeak=`${phaseId}:${hklKey(row)}`;
    byId('peak').textContent=`${phase.name} · ${hklName(row)} · 2θ ${row.twoTheta.toFixed(5)}° · d ${row.d.toFixed(6)} Å · Q ${row.q.toFixed(6)} Å⁻¹ · multiplicity ${row.multiplicity} · ${row.allowed?'allowed by space-group symmetry':'systematically absent'}`;
    const assignment=assignments.find(item=>item.id===chosenAssignment);
    if(assignment){
      if(phaseId!==assignment.phaseId)fitStatus('This reflection belongs to another phase. Select that phase and a peak row belonging to it before assigning.',true);
      else if(!row.allowed)fitStatus('A systematically absent reflection cannot be used for this phase’s lattice fit.',true);
      else{assignment.hkl=[row.h,row.k,row.l];assignmentDrafts.delete(assignment.id);invalidateFit();renderAssignments();save();fitStatus(`Assigned ${hklName(row)} to the selected observed peak in ${phase.name}.`);}
    }
    renderPlot();
    for(const tr of byId('reflection-rows').children)tr.classList.toggle('selected',`${activePhaseId}:${tr.dataset.hkl}`===selectedPeak);
  }
  function renderReflections() {
    const rows = reflectionResult?.rows || [], table = byId('reflection-rows'); table.replaceChildren();
    const allowed = rows.filter(r => r.allowed).length;
    byId('reflection-summary').textContent = `${activePhase().name}: ${rows.length.toLocaleString()} families (${allowed.toLocaleString()} allowed${rows.length > allowed ? `, ${(rows.length-allowed).toLocaleString()} absent` : ''}) · ${state.minTwoTheta}–${state.maxTwoTheta}° · λ ${state.wavelength} Å.${rows.length > 500 ? ' Table shows the first 500; CSV includes all.' : ''}`;
    for (const row of rows.slice(0,500)) {
      const tr = document.createElement('tr'); tr.dataset.hkl = hklKey(row); if (!row.allowed) tr.classList.add('absent');
      const hkl = document.createElement('td'), button = document.createElement('button'); button.type = 'button'; button.className = 'ghost'; button.textContent = hklName(row); button.title = 'Label this reflection on the plot'; button.addEventListener('click',()=>selectReflection(row)); hkl.append(button); tr.append(hkl);
      for (const value of [row.twoTheta.toFixed(5),row.d.toFixed(6),row.q.toFixed(6),row.multiplicity,row.allowed ? 'Allowed' : 'Absent']) { const td = document.createElement('td'); td.textContent = value; tr.append(td); }
      table.append(tr);
    }
    byId('reflection-export').disabled = ![...phaseResults.values()].some(result=>result.rows.length);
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
    const box=plot.getBoundingClientRect(); return { x:(event.clientX-box.left)*900/box.width, y:(event.clientY-box.top)*geometry.height/box.height };
  }
  plot.addEventListener('pointerdown', event => {
    if (event.target.closest('.explore-reflection-mark')) return;
    const point=pointer(event); if (point.x<geometry.left || point.x>900-geometry.right || point.y<geometry.top || point.y>geometry.bottom) return;
    if(pickMode){const pattern=pickedSource(),fraction=(point.x-geometry.left)/(900-geometry.left-geometry.right),value=geometry.domain[0]+fraction*(geometry.domain[1]-geometry.domain[0]);addObserved(inverseAxis(value,pattern?.wavelength||state.wavelength,state.axis),true);event.preventDefault();return;}
    drag={start:point.x,current:point.x,domain:[...geometry.domain],pan:event.shiftKey}; plot.setPointerCapture(event.pointerId); event.preventDefault();
  });
  plot.addEventListener('pointermove', event => {
    const point=pointer(event), fraction=(point.x-geometry.left)/(900-geometry.left-geometry.right);
    const value=geometry.domain[0]+fraction*(geometry.domain[1]-geometry.domain[0]);
    const angle=inverseAxis(value,state.wavelength,state.axis);
    if (point.x>=geometry.left && point.x<=900-geometry.right) byId('cursor').textContent = `Cursor (calculation λ): 2θ ${fmt(angle,6)}° · d ${fmt(axisValue(angle,state.wavelength,'d'),6)} Å · Q ${fmt(axisValue(angle,state.wavelength,'q'),6)} Å⁻¹`;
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
    for(const file of files){try{if(file.size>20*1024*1024)throw new Error('Pattern files must be 20 MiB or smaller.');const bytes=await file.arrayBuffer();const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');const parsed=parsePattern(new TextDecoder('utf-8',{fatal:true}).decode(bytes),{name:file.name});for(const [bank,item] of parsed.entries()){item.id=`imported:${hash}:${bank}`;item.sourceIds=[`sha256:${hash}`];item.sourceIdentityComplete=false;if(imported.some(pattern=>pattern.id===item.id)){errors.push(`${file.name}: identical pattern already imported.`);continue;}imported.push(item);if(selected.size<4)selected.add(item.id);count++;}}catch(error){errors.push(`${file.name}: ${error.message}`);}}
    await refreshPatterns();
    if(count&&selectedPatterns().length===1)adoptPattern(selectedPatterns()[0]);
    byId('import-status').textContent=[`${count} pattern${count===1?'':'s'} imported.`,...errors,...patternWarnings].join(' ');
  });
  byId('phase-name').onchange=()=>{
    const name=byId('phase-name').value.trim();if(!name){byId('phase-name').value=activePhase().name;return;}
    activePhase().name=name.slice(0,100);renderPhases();renderPlot();renderReflections();save();
  };
  byId('phase-add').onclick=()=>{try{activatePhase(appendPhase({}).id);}catch(error){byId('phase-status').textContent=error.message;}};
  byId('phase-copy').onclick=()=>{try{activatePhase(appendPhase({...activePhase(),name:activePhase().name+' copy'}).id);}catch(error){byId('phase-status').textContent=error.message;}};
  byId('phase-remove').title='Remove this phase and its picked-peak assignments.';
  byId('phase-remove').onclick=()=>{
    if(phases.length<=1)return;
    const removed=activePhaseId;phases=phases.filter(phase=>phase.id!==removed);assignments=assignments.filter(row=>row.phaseId!==removed);activatePhase(phases[0].id);
  };
  byId('pick-pattern').onchange=()=>{pickPatternId=byId('pick-pattern').value;refreshPickSources();};
  byId('pick-mode').onchange=()=>{pickMode=byId('pick-mode').checked;plot.classList.toggle('explore-picking',pickMode);byId('cursor').textContent=pickMode?'Click a measured peak to pick a recorded local maximum.':'Drag to zoom · Shift-drag to pan · Double-click to reset';};
  byId('pick-near').onclick=()=>addObserved(Number(byId('pick-angle').value),true);
  byId('pick-manual').onclick=()=>addObserved(Number(byId('pick-angle').value),false);
  byId('fit').onclick=previewFit;
  byId('fit-apply').onclick=()=>{
    if(!fitPreview||fitPreview.phaseId!==activePhaseId)return;
    const result=fitPreview;state.cell=[...result.cell];state.wavelength=result.wavelength;byId('wavelength').value=result.wavelength;syncActivePhase();syncGroup();
    queueCalculation(0);renderAssignments();save();byId('fit-summary').textContent=`Applied fitted cell for ${activePhase().name}; angle RMS ${fmt(result.rmsDegrees,7)}°. Calculation wavelength set to the fitted peaks’ measurement wavelength ${result.wavelength} Å. Measured data unchanged.`;
  };
  byId('cif-files').onchange=async()=>{
    const files=Array.from(byId('cif-files').files||[]);byId('cif-files').value='';let count=0,last;const messages=[];
    for(const file of files){try{
      if(file.size>4*1024*1024)throw new Error('CIF files must be 4 MiB or smaller.');
      const result=importCIF(await file.text(),{name:file.name});
      for(const phase of result.phases){try{last=appendPhase(phase);count++;messages.push(...last.warnings.map(warning=>`${last.name}: ${warning}`));}catch(error){messages.push(`${phase.name}: ${error.message}`);}}
      messages.push(...result.errors.map(error=>`${file.name}, ${error.block}: ${error.message}`));
    }catch(error){messages.push(`${file.name}: ${error.message}`);}}
    if(last)activatePhase(last.id);byId('phase-status').textContent=`Imported ${count} phase${count===1?'':'s'}. ${messages.join(' ')}`;save();
  };
  byId('session-import').onchange=async()=>{
    const file=byId('session-import').files?.[0];byId('session-import').value='';if(!file)return;
    try{
      if(file.size>1024*1024)throw new Error('Workspace JSON must be 1 MiB or smaller.');
      const loaded=validateExplorerWorkspace(JSON.parse(await file.text()));
      phases=loaded.phases;assignments=loaded.assignments;activePhaseId=loaded.activePhaseId;assignmentDrafts.clear();chosenAssignment=null;Object.assign(state,loaded.settings);
      seriesTools.setState(loaded.analysis);
      for(const name of ['wavelength','min','max'])byId(name).value=state[{wavelength:'wavelength',min:'minTwoTheta',max:'maxTwoTheta'}[name]];
      byId('axis').value=state.axis;byId('scale').value=state.scale;byId('forbidden').checked=state.includeForbidden;view=null;
      activatePhase(activePhaseId);byId('phase-status').textContent=`Loaded ${phases.length} phases and ${assignments.length} observed peaks. This replaced the explorer’s phases and assignments; measured patterns are unchanged.`;
    }catch(error){byId('phase-status').textContent=`Workspace was not changed: ${error.message}`;}
  };
  byId('assignment-export').onclick=()=>{
    try{
      for(const row of assignments)commitAssignment(row);
      const lines=['phase,space_group_setting,pattern,observed_two_theta_deg,h,k,l,sigma_two_theta_deg,wavelength_angstrom,use,method,assumed_wavelength,cell_state,a_angstrom,b_angstrom,c_angstrom,alpha_deg,beta_deg,gamma_deg,calculated_two_theta_deg,residual_obs_minus_calc_deg'];
      for(const row of assignments){
        const phase=phases.find(phase=>phase.id===row.phaseId),preview=fitPreview?.phaseId===phase.id,cell=preview?fitPreview.cell:phase.cell,predicted=positionFor(row,cell);
        lines.push([csvCell(phase.name),csvCell(phase.spaceGroup),csvCell(row.patternName),row.twoTheta,...(row.hkl||['','','']),row.sigmaTwoTheta??'',row.wavelength,row.use?1:0,csvCell(row.method),row.assumedWavelength?1:0,preview?'fit-preview':'current',...cell,Number.isFinite(predicted)?predicted.toPrecision(15):'',Number.isFinite(predicted)?(row.twoTheta-predicted).toPrecision(15):''].join(','));
      }
      download('peak-assignments.csv',lines.join('\n')+'\n','text/csv');
    }catch(error){fitStatus(error.message,true);}
  };
  byId('reflection-export').onclick=()=>{
    if(!phaseResults.size)return;
    const lines=['phase,h,k,l,two_theta_deg,d_angstrom,Q_inverse_angstrom,multiplicity,allowed,space_group,setting,wavelength_angstrom'];
    for(const phase of phases){
      const result=phaseResults.get(phase.id);if(!result)continue;
      for(const row of result.rows)lines.push([csvCell(phase.name),row.h,row.k,row.l,row.twoTheta.toPrecision(15),row.d.toPrecision(15),row.q.toPrecision(15),row.multiplicity,row.allowed?1:0,csvCell(result.group.fullSymbol),csvCell(phase.spaceGroup),result.wavelength].join(','));
    }
    download('calculated-reflections.csv',lines.join('\n')+'\n','text/csv');
  };
  byId('plot-export').onclick=()=>{
    const exported=plot.cloneNode(true),baseHeight=geometry.height,shown=selectedPatterns(),visible=phases.filter(phase=>phase.visible);
    exported.querySelector('.explore-selection')?.remove();
    const extra=40+visible.length*34+shown.length*18;exported.setAttribute('viewBox',`0 0 900 ${baseHeight+extra}`);exported.setAttribute('font-family','system-ui, sans-serif');
    exported.append(node('rect',{x:0,y:baseHeight,width:900,height:extra,fill:'#fff'}));
    exported.append(node('text',{x:76,y:baseHeight+20,'font-size':12,fill:'#16313f'},`Calculation λ ${state.wavelength} Å · reflection positions only, not intensities`));
    visible.forEach((phase,index)=>{
      const y=baseHeight+42+index*34,result=phaseResults.get(phase.id);
      exported.append(node('text',{x:76,y,'font-size':11,fill:phase.color},`${phase.name.slice(0,70)} · ${resolveSpaceGroup(phase.spaceGroup).fullSymbol} (${phase.spaceGroup})${result?'':' · no current overlay'}`));
      exported.append(node('text',{x:76,y:y+14,'font-size':10,fill:'#526775'},`Cell (Å, °): ${phase.cell.map(value=>fmt(value,8)).join(', ')}`));
    });
    shown.forEach((pattern,index)=>{
      const y=baseHeight+42+visible.length*34+index*18;
      exported.append(node('line',{x1:76,x2:96,y1:y-4,y2:y-4,stroke:COLORS[index],'stroke-width':2}));
      exported.append(node('text',{x:104,y,'font-size':11,fill:'#16313f'},`${pattern.name.slice(0,100)} · measured λ ${pattern.wavelength||state.wavelength} Å${pattern.wavelength?'':' (assumed)'}`));
    });
    download('pattern-explorer.svg',new XMLSerializer().serializeToString(exported),'image/svg+xml');
  };
  byId('session-export').onclick=()=>{
    try{optionsFromControls();syncActivePhase();for(const row of assignments)commitAssignment(row);const data=validateExplorerWorkspace(workspace());download('pattern-explorer-workspace.json',JSON.stringify({...data,note:'Observed peaks and user HKL hypotheses with cell-fit settings. No measured pattern arrays, intensities or atomic structure factors.'},null,2)+'\n','application/json');}
    catch(error){byId('phase-status').textContent=`Workspace export unavailable: ${error.message}`;}
  };
  try {
    worker=new Worker(new URL('./explorer-worker.mjs',import.meta.url),{type:'module'});
    worker.onmessage=({data})=>{
      workerBusy=false;
      if(pendingCalculation){const next=pendingCalculation;pendingCalculation=null;workerBusy=true;worker.postMessage(next);}
      if(data.id!==requestId)return;
      if(data.error){clearReflections(data.error);return;}
      phaseResults.clear();const errors=[];
      for(const item of data.result.phases){if(item.result)phaseResults.set(item.id,item.result);else errors.push(`${phases.find(phase=>phase.id===item.id)?.name||'Phase'}: ${item.error}`);}
      reflectionResult=phaseResults.get(activePhaseId)||null;
      const count=[...phaseResults.values()].reduce((total,result)=>total+result.rows.length,0);
      showStatus(`Calculated ${count.toLocaleString()} reflection families across ${phaseResults.size} phase${phaseResults.size===1?'':'s'}.${errors.length?' '+errors.join(' '):' Adjust the active cell to move its overlay.'}`,errors.length>0);
      renderReflections();renderAssignments();
    };
    worker.onerror=event=>{workerFailed=true;clearReflections(`Reflection calculation failed: ${event.message || 'worker error'}. Reload to restart.`);};
  }catch(error){workerFailed=true;showStatus(`Reflection worker could not start: ${error.message}`,true);}
  seriesTools=createSeriesTools(byId('series-tools'),{onChange:save,onDerivedPattern(pattern){
    const existing=imported.findIndex(item=>item.id===pattern.id);
    if(existing>=0)imported[existing]=pattern;else imported.push(pattern);
    selected=new Set([pattern.id,...selected].slice(0,4));
    state.scale='linear';byId('scale').value='linear';view=null;
    refreshPatterns();
  }});
  seriesTools.setState(restored.analysis);
  syncGroup();renderPhases();renderAssignments();renderPlot();queueCalculation(0);
  if(restoreWarning)byId('phase-status').textContent=restoreWarning;
  return {
    refreshPatterns,
    async activate(options){await refreshPatterns(options);renderPlot();},
    destroy(){clearTimeout(debounce);worker?.terminate();seriesTools.destroy();for(const url of downloads.values())URL.revokeObjectURL(url);},
  };
}
