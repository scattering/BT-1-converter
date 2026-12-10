import { CONFIG } from './runtime-config.mjs';
import { fetchLatestScans, formatEasternDate, LISTING } from './ncnr.mjs';
import { openStorage, loadPreferences, savePreferences } from './storage.mjs';
import { proposeGroups } from './compatibility.mjs';
import { cutoffGroupWarnings, fileForConversion, formatCutoffM4, isCutoffEligible, parseCutoffM4, planCutoffBatch, withDefaultCutoff } from './cutoffs.mjs';
import { conversionPreferences, downloadGroups, latestScanForConversion, partialScanDescription, savedCombinationMethod, savedLegacyFlags, validateCombinationSelection } from './conversion-options.mjs';
import { createExplorer } from './explorer.mjs';
import { patternsFromResult } from './pattern-data.mjs';

const byId = id => document.getElementById(id);
const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
const pending = new Map();
const scans = new Map();
const results = new Map();
const patternCache = new WeakMap();
const explorer = createExplorer(byId('explore-panel'), { getPatterns: async () => {
  const patterns = [];
  const warnings = [];
  for (const result of [...results.values()].sort((a, b) => b.created.localeCompare(a.created))) {
    if (!patternCache.has(result)) patternCache.set(result, patternsFromResult(result));
    try { patterns.push(...await patternCache.get(result)); }
    catch (error) { warnings.push(`${result.inputs.map(input => input.name).join(', ')}: ${error.message}`); }
  }
  patterns.warnings = warnings;
  return patterns;
} });
let openExplorer = () => {};
const blobURLs = [];
const cutoffDrafts = new Map();
let sequence = 0;
let busy = true;
let runtimeReady = false;
let runtimeProbe;
let storage;
let storageNotice = '';

function status(message, error = false) {
  byId('status').textContent = message;
  byId('status').classList.toggle('error', error);
}
worker.onmessage = ({ data }) => {
  if (data.type === 'status') { status(data.message); return; }
  const task = pending.get(data.id);
  if (!task) return;
  pending.delete(data.id);
  if (data.type === 'error') task.reject(new Error(data.error)); else task.resolve(data.result);
};
worker.onerror = event => {
  status(`Python worker failed: ${event.message}. Reload the page to restart.`, true);
  for (const task of pending.values()) task.reject(new Error(event.message));
  pending.clear();
  runtimeReady = false;
  controls();
};
function request(action, extra = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, action, ...extra });
  });
}
async function evidence(kind, report) {
  if (!CONFIG.evidenceURL) return;
  const response = await fetch(CONFIG.evidenceURL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, userAgent: navigator.userAgent, runtime: runtimeProbe, report }),
  });
  if (!response.ok) throw new Error(`Local evidence could not be saved: HTTP ${response.status}`);
}
function selectedScans() { return [...scans.values()].filter(scan => scan.selected); }
function currentOptions(combine = false) {
  return {
    mode: byId('mode').value, uncertainty: byId('uncertainty').value,
    method: byId('method').value, covariance: byId('covariance').checked,
    partial: byId('partial').checked, combine, combineName: byId('combine-name').value.trim(), combineMethod: byId('combine-method').value,
    ...(byId('mode').value === 'legacy' ? { legacyBackground: byId('legacy-background').checked, legacyRescale: byId('legacy-rescale').checked } : {}),
    allowMixedTemperature: byId('allow-mixed-temperature').checked,
  };
}
function controls() {
  for (const element of byId('workspace-panel').querySelectorAll('button:not([data-navigation]):not([data-help]),input,select')) element.disabled = busy;
  const selected = selectedScans();
  for (const id of ['ncnr-load', 'quick-convert', 'files', 'validate', 'probe', 'diagnostics', 'example']) byId(id).disabled = busy || !runtimeReady;
  byId('convert').disabled = busy || !runtimeReady || !selected.length;
  byId('combine-selected').disabled = busy || !runtimeReady || selected.length < 2;
  byId('remove-selected').disabled = busy || !selected.length;
  byId('select-complete').disabled = busy || !scans.size;
  byId('select-all').disabled = busy || !scans.size;
  byId('clear-storage').disabled = busy || (!scans.size && !results.size && !storageNotice);
  byId('covariance').disabled = busy || byId('mode').value !== 'correct' || byId('uncertainty').value === 'legacy-linear';
  byId('partial').disabled = busy;
  for (const id of ['legacy-background', 'legacy-rescale']) byId(id).disabled = busy || byId('mode').value !== 'legacy';
  byId('validate').disabled ||= !CONFIG.validationURL;
  byId('example').disabled ||= !CONFIG.validationURL;
  byId('diagnostics').disabled ||= !CONFIG.testURL;
  byId('apply-cutoff').disabled = busy || !selected.some(isCutoffEligible);
  for (const input of document.querySelectorAll('input[data-cutoff-eligible]')) input.disabled = busy || input.dataset.cutoffEligible !== 'true';
}
async function run(action) {
  if (busy) return;
  busy = true;
  controls();
  try { return await action(); }
  catch (error) {
    status(error.message || String(error), true);
    if (!byId('developer-tools').hidden) byId('report').textContent = String(error.stack || error);
  } finally { busy = false; controls(); }
}
function byteSize(value) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / 1024 ** 2).toFixed(1)} MiB`;
}
function storageSummary() {
  const inputBytes = [...scans.values()].reduce((sum, scan) => sum + scan.bytes.byteLength, 0);
  const outputBytes = [...results.values()].reduce((sum, result) => sum + result.files.reduce((n, file) => n + file.blob.size, 0), 0);
  const memoryOnly = [...scans.values(), ...results.values()].filter(item => !item.cached).length;
  const text = `${byteSize(inputBytes + outputBytes)} in this workspace · ${scans.size} input(s), ${results.size} conversion(s). `;
  byId('storage-summary').textContent = text + (storageNotice || (memoryOnly ? `${memoryOnly} item(s) are in memory only; download before closing this tab.` : 'Saved in this browser.'));
  byId('storage-summary').classList.toggle('storage-error', Boolean(storageNotice || memoryOnly));
}
function notePersistence(outcome) {
  if (!outcome.persisted) storageNotice = outcome.error || 'Browser storage is unavailable. Files remain in memory for this tab.';
  storageSummary();
  return outcome.persisted;
}
function temperature(scan) {
  const header = scan.record.header || {};
  if (Number.isFinite(header.temp_summary?.mean)) return { value: header.temp_summary.mean, measured: true };
  return { value: null, measured: false };
}
function acquisition(scan) {
  const h = scan.record.header || {};
  return h.complete === true ? 'Complete' : h.complete === false ? 'Partial' : 'Unknown (RAW)';
}
function cutoffDraft(scan) {
  if (!cutoffDrafts.has(scan.id)) {
    if (!isCutoffEligible(scan)) return '';
    try { cutoffDrafts.set(scan.id, formatCutoffM4(withDefaultCutoff(scan).cutoffM4)); }
    catch { cutoffDrafts.set(scan.id, String(scan.cutoffM4 ?? '')); }
  }
  return cutoffDrafts.get(scan.id);
}
function persistCutoff(scan) {
  const value = scan.cutoffM4;
  return storage.putScan({ ...scan, selected: false }).then(outcome => {
    if (scans.get(scan.id) === scan && scan.cutoffM4 === value) scan.cached = notePersistence(outcome);
    else if (!outcome.persisted) notePersistence(outcome);
    return outcome;
  });
}
function cutoffCell(scan) {
  const cell = document.createElement('td'); cell.className = 'cutoff-cell';
  const input = document.createElement('input'); input.type = 'text'; input.inputMode = 'decimal'; input.autocomplete = 'off';
  input.setAttribute('aria-label', `M4 cutoff for ${scan.name}`);
  input.dataset.cutoffEligible = String(isCutoffEligible(scan));
  const message = document.createElement('span'); message.className = 'source-tag';
  message.id = `cutoff-note-${encodeURIComponent(scan.id)}`;
  input.setAttribute('aria-describedby', `cutoff-explanation ${message.id}`);
  if (!isCutoffEligible(scan)) {
    input.value = 'N/A'; input.disabled = true; message.textContent = 'RAW is already prepared';
  } else {
    input.value = cutoffDraft(scan);
    function validateRow() {
      try {
        const value = parseCutoffM4(input.value);
        input.setAttribute('aria-invalid', 'false'); message.classList.remove('cutoff-error');
        message.textContent = 'Detectors 1–3 · M4 degrees';
        return { value };
      } catch (error) {
        input.setAttribute('aria-invalid', 'true'); message.classList.add('cutoff-error');
        message.textContent = `${error.message} Draft not saved; conversion is blocked for this scan.`;
        return { error };
      }
    }
    validateRow();
    input.addEventListener('input', () => {
      cutoffDrafts.set(scan.id, input.value);
      const checked = validateRow();
      if (!checked.error) {
        scan.cutoffM4 = checked.value;
        persistCutoff(scan);
      }
      renderSuggestions(); renderSelection();
    });
  }
  cell.append(input, message); return cell;
}
function renderScans() {
  const body = byId('scan-list');
  body.replaceChildren();
  if (!scans.size) {
    const row = document.createElement('tr');
    const cell = document.createElement('td'); cell.colSpan = 10; cell.className = 'empty';
    cell.textContent = 'Add files or fetch NCNR scans to get started.'; row.append(cell); body.append(row);
  }
  for (const scan of scans.values()) {
    const header = scan.record.header || {};
    const row = document.createElement('tr');
    const selectCell = document.createElement('td');
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = scan.selected;
    checkbox.setAttribute('aria-label', `Select ${scan.name}`); checkbox.dataset.scanId = scan.id;
    checkbox.onchange = () => { scan.selected = checkbox.checked; renderSelection(); };
    selectCell.append(checkbox);
    const nameCell = document.createElement('td'); nameCell.className = 'scan-name';
    const name = document.createElement('span'); name.className = 'file-name'; name.textContent = scan.name;
    const origin = document.createElement(scan.source?.contentUrl ? 'a' : 'span'); origin.className = 'source-tag';
    origin.textContent = scan.source?.contentUrl ? 'NCNR · verified source ↗' : `Local file · ${byteSize(scan.bytes.byteLength)}`;
    if (scan.source?.contentUrl) { origin.href = scan.source.contentUrl; origin.target = '_blank'; origin.rel = 'noopener noreferrer'; }
    nameCell.append(name, origin);
    const sampleCell = document.createElement('td'); sampleCell.className = 'sample'; sampleCell.textContent = header.title || 'No sample description';
    const tempCell = document.createElement('td'); const temp = temperature(scan); tempCell.className = 'temperature-cell';
    tempCell.textContent = temp.measured ? `${temp.value.toFixed(3)} K mean` : 'Unknown';
    if (Number.isFinite(header.temp_summary?.min) && Number.isFinite(header.temp_summary?.max)) {
      const range = document.createElement('span'); range.className = 'source-tag';
      range.textContent = `${header.temp_summary.min.toFixed(3)}–${header.temp_summary.max.toFixed(3)} K recorded`; tempCell.append(range);
    }
    const instrumentCell = document.createElement('td'); instrumentCell.className = 'instrument-cell';
    instrumentCell.textContent = header.monochromator || 'Not recorded';
    if (Number.isFinite(header.wavelength)) {
      const wavelength = document.createElement('span'); wavelength.className = 'source-tag'; wavelength.textContent = `λ ${header.wavelength} Å`; instrumentCell.append(wavelength);
    }
    const collimation = header.collimation_all || header.collimation;
    if (Array.isArray(collimation) && collimation.length) {
      const detail = document.createElement('span'); detail.className = 'source-tag'; detail.textContent = `Collimation ${collimation.join(' / ')} ′`; instrumentCell.append(detail);
    }
    const m4Cell = document.createElement('td'); m4Cell.className = 'm4-cell';
    if (Number.isFinite(header.a4_start) && Number.isFinite(header.a4_end)) {
      m4Cell.textContent = `${header.a4_start.toFixed(3)}° → ${header.a4_end.toFixed(3)}°`;
      const step = document.createElement('span'); step.className = 'source-tag';
      step.textContent = Number.isFinite(header.a4_step) ? `M4 step ${header.a4_step}°` : 'M4 step not recorded'; m4Cell.append(step);
      const label = document.createElement('span'); label.className = 'source-tag'; label.textContent = 'Planned motor range, not full 2θ'; m4Cell.append(label);
    } else { m4Cell.textContent = 'Not recorded'; }
    const dateCell = document.createElement('td'); dateCell.className = 'acquisition-date';
    dateCell.textContent = header.date || 'Acquisition date not recorded';
    const start = document.createElement('span'); start.className = 'source-tag'; start.textContent = 'Start time not recorded'; dateCell.append(start);
    if (header.terminal_timestamp) {
      const end = document.createElement('span'); end.className = 'source-tag'; end.textContent = `End: ${header.terminal_timestamp} (as recorded)`; dateCell.append(end);
    }
    const archiveCell = document.createElement('td'); archiveCell.className = 'archive-date';
    archiveCell.textContent = scan.source?.dateModified ? formatEasternDate(scan.source.dateModified) : 'Local input — no archive timestamp';
    const stateCell = document.createElement('td');
    const badge = document.createElement('span'); badge.className = `badge ${header.complete === false ? 'partial' : header.complete == null ? 'unknown' : ''}`;
    badge.textContent = acquisition(scan); stateCell.append(badge);
    if (header.planned_points != null) {
      const points = document.createElement('span'); points.className = 'source-tag'; points.textContent = `${header.recorded_points} / ${header.planned_points} points`; stateCell.append(points);
    }
    row.append(selectCell, nameCell, sampleCell, tempCell, instrumentCell, m4Cell, cutoffCell(scan), dateCell, archiveCell, stateCell); body.append(row);
  }
  byId('scan-count').textContent = `${scans.size} scan${scans.size === 1 ? '' : 's'}`;
  renderSuggestions(); renderSelection(); storageSummary();
}
function renderSuggestions() {
  const container = byId('combine-suggestions'); const list = byId('suggestion-list');
  container.hidden = scans.size === 0; list.replaceChildren();
  const groups = proposeGroups([...scans.values()]);
  byId('suggestion-empty').textContent = groups.length ? '' : 'No complete scan group currently satisfies the 0.2 K and matching-metadata checks. You can still review and combine compatible inputs manually.';
  for (const group of groups) {
    const card = document.createElement('article'); card.className = 'suggestion-card';
    const heading = document.createElement('h4'); heading.textContent = group.names.join(' + ');
    const temperature = document.createElement('p'); temperature.className = 'helper';
    temperature.textContent = `Measured scan means ${group.temperatureMin.toFixed(4)}–${group.temperatureMax.toFixed(4)} K; spread ${group.temperatureSpread.toFixed(4)} K (≤ 0.2 K).`;
    const review = document.createElement('p'); review.className = 'helper';
    review.textContent = 'Matching settings support this suggestion; confirm these files describe the same sample and measurement state.';
    card.append(heading, temperature, review);
    const cutoffWarnings = cutoffGroupWarnings(group.ids.map(id => scans.get(id)), cutoffDrafts);
    for (const warning of [...(group.warnings || []), ...cutoffWarnings]) { const note = document.createElement('p'); note.className = 'warning'; note.textContent = warning; card.append(note); }
    if (group.reasons?.length) {
      const details = document.createElement('details'); const title = document.createElement('summary'); title.textContent = 'Matched metadata'; details.append(title);
      for (const reason of group.reasons) { const text = document.createElement('p'); text.textContent = reason; details.append(text); }
      card.append(details);
    }
    const toolbar = document.createElement('div'); toolbar.className = 'toolbar';
    const select = document.createElement('button'); select.textContent = 'Select suggested group';
    select.setAttribute('aria-label', `Select suggested group: ${group.names.join(', ')}`);
    select.onclick = () => {
      const ids = new Set(group.ids);
      for (const scan of scans.values()) scan.selected = ids.has(scan.id);
      renderScans();
      status(`Suggested group selected: ${group.names.join(', ')}. Review sample identity and use “Combine selected” when ready. No conversion has run.`);
    };
    toolbar.append(select); card.append(toolbar); list.append(card);
  }
}
function renderSelection() {
  const selected = selectedScans();
  byId('selection-summary').textContent = `${selected.length} of ${scans.size} scan(s) selected`;
  const eligible = selected.filter(isCutoffEligible).length;
  byId('apply-cutoff').textContent = `Apply to ${eligible} selected BT-1 scan${eligible === 1 ? '' : 's'}`;
  byId('convert').textContent = selected.length > 1 ? `Convert ${selected.length} separately` : selected.length === 1 ? 'Convert 1 scan' : 'Convert separately';
  byId('combine-selected').textContent = selected.length > 1 ? `Combine ${selected.length} selected scans` : 'Combine selected';
  byId('combine-selected').classList.toggle('primary', selected.length > 1);
  byId('convert').classList.toggle('primary', selected.length < 2);
  byId('select-all').checked = scans.size > 0 && selected.length === scans.size;
  byId('select-all').indeterminate = selected.length > 0 && selected.length < scans.size;
  byId('conversion-selection').textContent = selected.length ? `${selected.length} selected. ` +
    (byId('combine-method').value === 'sum' ? 'Combination will sum raw counts and monitor exposure on the common aligned range.' :
      `Weighted combination uses ${selected[0].name}’s normalization monitor.`) : 'Select input files above. Combined scans should represent the same sample and measurement state.';
  controls();
}
function renderResults() {
  for (const url of blobURLs.splice(0)) URL.revokeObjectURL(url);
  const container = byId('results'); container.replaceChildren();
  if (!results.size) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = 'Your completed conversions will appear here.'; container.append(p); }
  for (const result of [...results.values()].sort((a, b) => b.created.localeCompare(a.created))) {
    const article = document.createElement('article'); article.className = 'result';
    const head = document.createElement('div'); head.className = 'result-head';
    const titleBlock = document.createElement('div'); const title = document.createElement('h3');
    title.textContent = result.options.combine ? `${result.options.combineName} · combined ${result.inputs.length} scans` : result.inputs.map(input => input.name).join(', ');
    const date = document.createElement('p'); date.className = 'result-summary';
    date.textContent = `${result.options.mode} · ${formatEasternDate(result.created)}${result.cached ? ' · saved locally' : ' · memory only'}`;
    titleBlock.append(title, date);
    if (result.inputs.some(input => input.complete === false)) {
      const partial = document.createElement('span'); partial.className = 'badge partial'; partial.textContent = 'Partial snapshot'; titleBlock.append(partial);
      const explanation = document.createElement('p'); explanation.className = 'warning'; explanation.textContent = `${partialScanDescription(result.inputs)}. Only recorded data were converted; this is not a complete acquisition.`; titleBlock.append(explanation);
    }
    const remove = document.createElement('button'); remove.className = 'ghost danger'; remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove conversion from ${formatEasternDate(result.created)}`);
    remove.onclick = () => run(async () => { const outcome = await storage.removeResult(result.id); if (!outcome.persisted && result.cached) throw new Error(outcome.error); results.delete(result.id); renderResults(); storageSummary(); });
    const explore = document.createElement('button'); explore.textContent = 'Explore pattern'; explore.dataset.navigation = '';
    explore.onclick = () => openExplorer(result.id);
    const actions = document.createElement('div'); actions.className = 'toolbar'; actions.append(explore, remove);
    head.append(titleBlock, actions);
    const summary = document.createElement('p'); summary.className = 'result-summary';
    summary.textContent = result.summaries.map(item => `${item.name}: ${item.valid_points} valid points, ${item.gsas_banks} uniform bank(s)`).join(' · ');
    article.append(head, summary);
    const legacy = savedLegacyFlags(result);
    if (legacy) {
      const settings = document.createElement('p'); settings.className = 'result-summary';
      const state = value => value === null ? 'unknown' : value ? 'on' : 'off';
      const historical = result.options.legacyBackground === undefined || result.options.legacyRescale === undefined;
      settings.textContent = `${historical ? 'Historical legacy result' : 'Legacy settings'}: detector background matching ${state(legacy.background)}; count rescaling ${state(legacy.rescale)}.`;
      if (legacy.background === null || legacy.rescale === null) settings.textContent += ' Consult the JSON metadata for unrecognized saved settings.';
      article.append(settings);
    }
    if (result.options.combine) {
      const provenance = document.createElement('p'); provenance.className = 'result-inputs';
      provenance.textContent = `Combined inputs: ${result.inputs.map(input => input.name).join(' + ')}`;
      const normalization = document.createElement('p'); normalization.className = 'result-summary';
      const first = result.inputs[0];
      const monitor = Number.isFinite(first?.monitor) ? ` (${first.monitor})` : '';
      const combination = savedCombinationMethod(result);
      normalization.textContent = combination === 'sum' ?
        'Sum raw counts: compatible detector counts and monitor exposure were added before reduction. Only common aligned ranges were retained; missing observations, if any, remain masked. See JSON for retained ranges and source slices.' : combination === 'weighted' ?
        `${result.options.combineMethod === undefined ? 'Historical weighted result. ' : 'Weighted combination. '}Normalized to ${first?.name || 'the first input'}’s monitor${monitor}. Detector estimates were combined by inverse variance. Its scale can resemble the first input; uncertainties reflect all contributing scans.` :
        'This saved result has an unrecognized combination method. Consult its JSON metadata before interpreting its intensity scale.';
      article.append(provenance, normalization);
    }
    const cutoffProvenance = document.createElement('p'); cutoffProvenance.className = 'result-cutoffs';
    cutoffProvenance.textContent = 'Requested M4 cutoffs (detectors 1–3): ' + result.inputs.map(input => {
      if (/\.raw$/i.test(input.name)) return `${input.name}: already prepared (not applicable)`;
      if (input.cutoffM4 === undefined) return `${input.name}: not recorded in this cached result`;
      try { return `${input.name}: ${formatCutoffM4(input.cutoffM4)}°`; }
      catch { return `${input.name}: not recorded`; }
    }).join(' · ');
    article.append(cutoffProvenance);
    const priority = name => /\.gsas$/i.test(name) ? 0 : /\.dat$/i.test(name) ? 1 : /\.csv$/i.test(name) ? 2 : /\.json$/i.test(name) ? 3 : /\.npz$/i.test(name) ? 4 : 5;
    const ordered = [...result.files].sort((a, b) => priority(a.name) - priority(b.name) || a.name.localeCompare(b.name));
    const { primary, prepared } = downloadGroups(result, ordered);
    function downloadLinks(files) {
      const downloads = document.createElement('div'); downloads.className = 'downloads';
      for (const file of files) {
        const url = URL.createObjectURL(file.blob); blobURLs.push(url);
        const link = document.createElement('a'); link.href = url; link.download = file.name;
        link.textContent = /\.dat$/i.test(file.name) ? `${file.name} · FullProf` :
          savedCombinationMethod(result) === 'sum' && file.name === `${result.options.combineName}.raw` ? `${file.name} · summed detector counts` : file.name;
        if (/\.(gsas|dat)$/i.test(file.name)) link.className = 'pattern-download';
        link.title = `Download ${file.name} (${byteSize(file.blob.size)})`; downloads.append(link);
      }
      return downloads;
    }
    const primaryHeading = document.createElement('p'); primaryHeading.className = 'download-heading';
    primaryHeading.textContent = result.options.combine ? 'Combined pattern & metadata' : 'Reduced patterns & metadata';
    article.append(primaryHeading, downloadLinks(primary));
    for (const item of result.summaries) {
      const fullprof = item.fullprof;
      if (!fullprof || typeof fullprof !== 'object') continue;
      const note = document.createElement('p'); note.className = 'fullprof-note';
      const format = fullprof.format || 'FullProf';
      const instrument = Number.isFinite(fullprof.instrument_code) ? `INSTRM = ${fullprof.instrument_code}` : 'INSTRM not recorded';
      const interpolation = fullprof.interpolation === 0 ? 'Interpol = 0 (no interpolation; INTER 1 1 0 0)'  : Number.isFinite(fullprof.interpolation) ? `Interpol = ${fullprof.interpolation}` : 'interpolation setting not recorded';
      const points = Number.isSafeInteger(fullprof.points) ? `${fullprof.points} points` : 'point count not recorded';
      const omitted = Number.isSafeInteger(fullprof.omitted_invalid_points) ? `${fullprof.omitted_invalid_points} invalid bins omitted` : 'omitted-bin count not recorded';
      note.textContent = `${fullprof.filename || item.name}: ${format}, ${instrument}. Columns: 2θ (degrees), intensity, sigma. ${points}; ${omitted}. Explicit angles preserve gap positions; ${interpolation}.`;
      article.append(note);
    }
    if (prepared.length) {
      const details = document.createElement('details'); details.className = 'prepared-downloads';
      const heading = document.createElement('summary'); heading.textContent = result.options.combine ? 'Prepared input files (not combined)' : 'Prepared input files';
      const explanation = document.createElement('p'); explanation.className = 'result-summary';
      explanation.textContent = result.options.combine ? 'Each RAW file contains one individual prepared scan. Use the combined pattern files above for the combined result.' : 'Each RAW file contains one prepared input before detector-bank reduction.';
      details.append(heading, explanation, downloadLinks(prepared)); article.append(details);
    }
    const warnings = [...new Set(result.summaries.flatMap(item => item.warnings || []))];
    if (warnings.length) {
      const details = document.createElement('details'); details.className = 'warning';
      const heading = document.createElement('summary'); heading.textContent = `${warnings.length} metadata note(s)`;
      details.append(heading);
      for (const warning of warnings) { const p = document.createElement('p'); p.textContent = warning; details.append(p); }
      article.append(details);
    }
    container.append(article);
  }
  byId('result-count').textContent = `${results.size} conversion${results.size === 1 ? '' : 's'}`;
  explorer.refreshPatterns();
  storageSummary(); controls();
}
function safeName(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\.(bt1|raw)$/i.test(name)) throw new Error(`Unsupported filename: ${name}. Use letters, digits, _, . or - and a .bt1 or .raw extension.`);
  return name.toLowerCase();
}
async function sha256(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
}
async function addInputs(items, kind) {
  const batchNames = new Set();
  for (const item of items) {
    const id = safeName(item.file.name);
    const stem = id.replace(/\.(bt1|raw)$/, '');
    if (batchNames.has(stem)) throw new Error(`Duplicate input basename: ${item.file.name}. Each scan needs a unique basename.`);
    batchNames.add(stem);
    const conflict = [...scans.values()].find(scan => scan.id.replace(/\.(bt1|raw)$/, '') === stem && scan.id !== id);
    if (conflict) throw new Error(`${item.file.name} conflicts with ${conflict.name}. Remove or rename the existing input first.`);
  }
  status('Inspecting acquisition metadata in the browser…');
  const inspected = await request('inspect', { files: items.map(item => item.file) });
  if (!Array.isArray(inspected.records) || inspected.records.length !== items.length) throw new Error('Inspection did not return a record for every input.');
  const records = new Map(inspected.records.map(record => [String(record.path).split('/').pop(), record]));
  const additions = [];
  for (const item of items) {
    const id = safeName(item.file.name); const hash = await sha256(item.file.bytes);
    const record = records.get(item.file.name);
    if (!record || record.sha256 !== hash) throw new Error(`Input hash changed while inspecting ${item.file.name}.`);
    const existing = scans.get(id);
    if (existing && existing.sha256 !== hash && !(kind === 'ncnr' && existing.source?.contentUrl === item.source?.contentUrl)) {
      throw new Error(`${item.file.name} is already loaded with different contents. Remove that input or give the new file a unique name.`);
    }
    additions.push(existing && existing.sha256 === hash ? existing : withDefaultCutoff({
      id, name: item.file.name, bytes: item.file.bytes, sha256: hash, record,
      source: item.source || null, added: new Date().toISOString(), kind,
      selected: kind === 'local', cached: false,
      cutoffM4: existing?.cutoffM4,
    }));
  }
  for (const scan of additions) {
    if (kind === 'local') scan.selected = true;
    scans.set(scan.id, scan);
    scan.cached = notePersistence(await storage.putScan({ ...scan, selected: false }));
  }
  renderScans();
  return additions;
}
async function fetchNCNR() {
  const fetched = await fetchLatestScans({ onStatus: message => { status(message); byId('ncnr-summary').textContent = message; } });
  const added = await addInputs(fetched.items, 'ncnr');
  for (const scan of scans.values()) scan.selected = false;
  const allowPartial = byId('partial').checked;
  const latest = latestScanForConversion(added, allowPartial);
  if (latest) latest.selected = true;
  renderScans();
  const partial = added.filter(scan => scan.record.header.complete === false).length;
  byId('ncnr-summary').textContent = `${added.length} Mn5Si₂ scans loaded directly from NCNR; all source hashes verified. ` +
    (latest ? `${latest.name} is the latest ${allowPartial ? 'available' : 'complete'} scan and is selected. ` : 'No complete scan is available under the current setting. ') +
    (partial ? `${partial} unfinished scan(s) are labelled in the table.` : '');
  status('NCNR scans are ready. Review the selection and conversion settings.');
  return { added, fetched, latest };
}
async function convertSelection(combine = false) {
  const selected = selectedScans();
  if (!selected.length) throw new Error('Select at least one input scan.');
  const selectedFiles = selected.map(scan => {
    try { return fileForConversion(scan, cutoffDraft(scan)); }
    catch (error) { throw new Error(`${scan.name}: ${error.message} Correct the M4 cutoff before converting.`); }
  });
  const options = currentOptions(combine);
  validateCombinationSelection(selectedFiles, options);
  if (selected.some(scan => scan.record.header.complete === false) && !options.partial) {
    throw new Error('The selection includes an unfinished scan. Enable “Convert available data from unfinished scans”, or deselect it to require complete acquisitions.');
  }
  const measured = selected.map(temperature).filter(value => value.measured).map(value => value.value);
  if (combine && measured.length > 1 && Math.max(...measured) - Math.min(...measured) > 1 && !options.allowMixedTemperature) {
    throw new Error('Selected scans differ by more than 1 K. Convert separately, or explicitly acknowledge mixed temperatures under “Combining scans”.');
  }
  status(combine ? 'Preparing each selected scan, then combining in the browser…' : 'Converting each selected scan in the browser…');
  const converted = await request('convert', { files: selectedFiles, options });
  const result = {
    id: crypto.randomUUID(), created: new Date().toISOString(), options,
    inputs: selected.map((scan, index) => ({ name: scan.name, sha256: scan.sha256, source: scan.source, temperature: temperature(scan).value, monitor: scan.record.header.monitor, complete: scan.record.header.complete, recordedPoints: scan.record.header.recorded_points, plannedPoints: scan.record.header.planned_points, cutoffM4: selectedFiles[index].cutoffM4 ?? null })),
    summaries: converted.summaries,
    files: converted.downloads.map(file => ({ name: file.name, blob: new Blob([file.bytes], { type: 'application/octet-stream' }) })), cached: false,
  };
  results.set(result.id, result);
  result.cached = notePersistence(await storage.putResult(result));
  renderResults();
  byId('conversion-summary').textContent = `${selected.length} scan(s) ${combine ? 'combined' : 'converted separately'}; ${result.files.length} downloads ready.`;
  status(`Conversion complete. ${result.files.length} output files are ready${result.cached ? ' and saved in this browser' : ' in memory'}.`);
  await evidence('upload', {
    kind: selected.some(scan => scan.kind === 'ncnr') ? 'ncnr-direct' : 'local-browser',
    listing_url: selected.some(scan => scan.kind === 'ncnr') ? LISTING : null,
    sources: result.inputs, options, inspection: { records: selected.map(scan => scan.record) },
    conversion: result.summaries, output_files: result.files.map(file => ({ name: file.name, bytes: file.blob.size })),
  });
  return converted;
}

// Help stays available while computation runs. Tooltip text is associated with
// a focusable button, supports pointer/touch/keyboard use, and escapes table clipping.
let activeTooltip = null;
let tooltipTimer;
function closeTooltip() {
  clearTimeout(tooltipTimer);
  if (activeTooltip) activeTooltip.tip.hidden = true;
  activeTooltip = null;
}
function showTooltip(button, tip, pinned = false) {
  clearTimeout(tooltipTimer);
  if (activeTooltip?.tip !== tip) closeTooltip();
  activeTooltip = { button, tip, pinned: pinned || Boolean(activeTooltip?.tip === tip && activeTooltip.pinned) };
  tip.hidden = false;
  const bounds = button.getBoundingClientRect();
  const box = tip.getBoundingClientRect();
  const left = Math.max(12, Math.min(bounds.left, innerWidth - box.width - 12));
  const below = bounds.bottom + 8;
  const top = below + box.height <= innerHeight - 12 ? below : Math.max(12, bounds.top - box.height - 8);
  tip.style.left = `${left}px`; tip.style.top = `${top}px`;
}
function helpButton(label, description) {
  const button = document.createElement('button'); button.type = 'button'; button.className = 'help-tip'; button.dataset.help = '';
  button.textContent = '?'; button.setAttribute('aria-label', `About ${label}`);
  const tip = document.createElement('span'); tip.className = 'help-tooltip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true;
  tip.id = `help-${document.querySelectorAll('[role="tooltip"]').length + 1}`;
  tip.textContent = description; button.setAttribute('aria-describedby', tip.id); document.body.append(tip);
  button.addEventListener('focus', () => showTooltip(button, tip));
  button.addEventListener('pointerenter', () => showTooltip(button, tip));
  button.addEventListener('click', event => { event.preventDefault(); showTooltip(button, tip, true); });
  const scheduleClose = () => {
    clearTimeout(tooltipTimer);
    tooltipTimer = setTimeout(() => {
      if (!activeTooltip?.pinned && document.activeElement !== button && !button.matches(':hover') && !tip.matches(':hover') && activeTooltip?.tip === tip) closeTooltip();
    }, 160);
  };
  button.addEventListener('blur', () => { if (activeTooltip?.button === button) activeTooltip.pinned = false; scheduleClose(); }); button.addEventListener('pointerleave', scheduleClose);
  tip.addEventListener('pointerenter', () => clearTimeout(tooltipTimer)); tip.addEventListener('pointerleave', scheduleClose);
  return button;
}
function setupHelpAndTabs() {
  const tabs = [byId('tab-workspace'), byId('tab-explore'), byId('tab-documentation')];
  function selectTab(tab, focus = false, updateURL = true) {
    closeTooltip();
    for (const candidate of tabs) {
      const selected = candidate === tab;
      candidate.setAttribute('aria-selected', String(selected)); candidate.tabIndex = selected ? 0 : -1;
      byId(candidate.getAttribute('aria-controls')).hidden = !selected;
    }
    if (focus) tab.focus();
    if (tab.id === 'tab-explore') explorer.activate();
    if (updateURL) history.replaceState(null, '', `${location.pathname}${location.search}#${tab.id.slice(4)}`);
  }
  openExplorer = resultId => { selectTab(byId('tab-explore')); explorer.activate({ resultId }); };
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', event => {
      let next;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      if (next !== undefined) { event.preventDefault(); selectTab(tabs[next], true); }
    });
  }
  const tabForHash = () => tabs.find(tab => `#${tab.id.slice(4)}` === location.hash) || tabs[0];
  selectTab(tabForHash(), false, false);
  window.addEventListener('hashchange', () => {
    selectTab(tabForHash(), false, false);
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && activeTooltip) { event.preventDefault(); closeTooltip(); } });
  document.addEventListener('pointerdown', event => { if (activeTooltip && !activeTooltip.button.contains(event.target) && !activeTooltip.tip.contains(event.target)) closeTooltip(); });
  window.addEventListener('resize', closeTooltip);
  window.addEventListener('scroll', closeTooltip, true);
  const headers = document.querySelectorAll('#scan-list').item(0).closest('table').querySelectorAll('thead th');
  const columnHelp = [
    [2, 'sample description', 'The original acquisition description is retained. Similar temperatures or matching settings do not prove that scans contain the same sample or measurement state.'],
    [3, 'measured temperature', 'Mean and minimum–maximum of the recorded temperature measurements, in kelvin. These are not the nominal temperature in the sample description or the temperature setpoint.'],
    [4, 'monochromator', 'The recorded monochromator, wavelength λ in ångströms and collimation in arcminutes. Matching detector corrections does not validate an instrument resolution profile.'],
    [5, 'planned M4 range', 'Planned motor start → stop and step, in degrees. M4 is not the full multi-detector 2θ range or the final GSAS range. A partial scan may cover only a prefix of this plan.'],
    [6, 'M4 cutoff', 'Preparation cutoff for detectors 1–3 in M4 motor degrees, not the entire output 2θ pattern. Default: 1.0°. Correct mode keeps recorded M4 at or above the cutoff; legacy uses the historical rounded index. RAW is already prepared.'],
    [7, 'acquisition date and time', 'Header date and terminal end marker are shown as recorded, with no established timezone. These files do not record a precise start time; archive updates are never used to infer one.'],
    [8, 'archive update time', 'When the archive reports this file was last modified, displayed in US Eastern time. This is a separate event from acquisition start or end. Local inputs have no archive timestamp.'],
    [9, 'acquisition completeness', 'Complete means all planned acquisition points are present. Partial means an incomplete recorded prefix. Prepared RAW files cannot establish acquisition completeness.'],
  ];
  for (const [index, label, text] of columnHelp) headers[index].append(helpButton(label, text));
  const controlHelp = [
    ['cutoff-batch', 'batch M4 cutoff', 'Apply one finite nonnegative cutoff to selected BT-1 inputs only, leaving unselected scans unchanged. For example, enter 1.9 for a requested 1.9° direct-beam cutoff. This affects preparation of detectors 1–3. Sum trims to the common aligned range after each cutoff; weighted legacy still requires matching prepared grids.'],
    ['mode', 'calculation mode', 'Correct uses float64 and enclosing measured intervals. Legacy preserves historical float32 arithmetic, snapping, masks and endpoints, then writes integer GSAS values. Both run in Python and NumPy.'],
    ['uncertainty', 'uncertainty policy', 'Independent propagation uses squared interpolation weights for variances. Legacy-linear interpolates sigma. This choice is separate from calculation mode; changing it does not change geometry or the float32/float64 precision.'],
    ['method', 'sampling method', 'Interpolate uses eligible neighbouring observations. Nearest assigns measured observations to nearest grid bins; overlaps can still be combined. Endpoint and mask rules depend on the selected mode.'],
    ['legacy-background', 'legacy detector background matching', 'On by default in legacy mode, matching original GFORMAT: adjusts offsets between overlapping detectors using its historical background-matching procedure. Turn off to match GFORMAT -o. This setting does not apply in correct mode.'],
    ['legacy-rescale', 'legacy count rescaling', 'On by default in legacy mode, matching original GFORMAT: applies the final scaling to both intensity and uncertainty. Turn off to match GFORMAT -r. It is independent of detector background matching and does not apply in correct mode.'],
    ['covariance', 'conditional covariance', 'Correct + independent only. The NPZ factor describes correlations from shared observations with observed variances and averaging weights held fixed. GSAS fitting does not automatically use it; monitor and calibration uncertainties are not included.'],
    ['partial', 'partial acquisition', 'On by default in both modes: convert a valid recorded prefix while retaining its recorded/planned count and Partial snapshot label. Turn off to require complete scans. Missing interior rows are never invented.'],
    ['combine-method', 'combination method', 'Sum raw counts adds compatible counts and monitor exposure on the common aligned range before reduction, and exports a summed RAW. Unmatched starts/tails are trimmed; missing observations are masked. Weighted combines normalized estimates by inverse variance using the first selected monitor. Saved historical results retain weighted semantics.'],
    ['combine-name', 'combined output name', 'Names the combined output files. Start with a letter or digit and use only letters, digits, underscores, dots or hyphens. Inputs are prepared separately before the selected combination method is applied.'],
    ['allow-mixed-temperature', 'mixed-temperature acknowledgement', 'The converter normally refuses mean temperatures differing by more than 1 K. Check this only after reviewing sample/state compatibility. Instrument checks remain active. This is separate from the tighter 0.2 K suggestion rule.'],
  ];
  for (const [id, label, text] of controlHelp) {
    const control = byId(id); const original = control.closest('label');
    const wrapper = document.createElement('div'); wrapper.className = original.classList.contains('check') ? 'help-check' : 'help-field';
    original.parentNode.insertBefore(wrapper, original); wrapper.append(original, helpButton(label, text));
  }
  byId('combine-suggestions').querySelector('h3').append(helpButton('suggested combinations', 'Complete scans with matching recorded settings and detector calibration are grouped only when the full spread of measured scan means is at most 0.2 K. Review sample identity and within-scan drift. Selecting a suggestion never converts.'));
  byId('results-heading').append(helpButton('output files', 'GSAS and FullProf DAT are pattern exports. FullProf XYDATA uses INSTRM = 10; its INTER 1 1 0 0 header sets Interpol = 0 (no interpolation), with explicit angle, intensity and sigma columns; invalid bins are omitted and counted. CSV retains pre-formatting values; JSON records provenance, masks and policies. Summed combinations also provide a combined RAW; individual prepared BT-1 RAW files are listed separately. Correct independent mode can additionally export conditional covariance as NPZ.'));
}
setupHelpAndTabs();

// New work defaults to available prefixes, summed counts and the Fortran legacy settings. Saved result options
// retain their original meaning; the mixed-temperature acknowledgement still resets.
const prefFields = ['mode', 'uncertainty', 'method', 'covariance', 'partial', 'legacy-background', 'legacy-rescale', 'combine-name', 'combine-method'];
function reconcileOptions() {
  if (byId('mode').value !== 'correct') byId('covariance').checked = false;
  if (byId('uncertainty').value === 'legacy-linear') byId('covariance').checked = false;
  byId('legacy-options').hidden = byId('mode').value !== 'legacy';
  byId('mode-description').textContent = byId('mode').value === 'correct' ?
    'Correct mode uses float64 and defaults to independent variance propagation. Fractional GSAS values are retained where representable.' :
    'Legacy mode uses the historical float32 operation order and defaults to linear sigma interpolation. GSAS output uses historical integer rounding. Background matching and count rescaling default to on, as in original GFORMAT; each can be turned off below.';
  byId('combine-description').textContent = byId('combine-method').value === 'sum' ?
    'Sum raw counts adds compatible detector counts and monitor exposure on the common aligned range before reduction. Unmatched starts and tails are trimmed; missing observations are masked. A combined RAW download preserves the summed detector counts.' :
    'Weighted normalized estimates preserves the earlier method: detector estimates are combined by inverse variance and normalized to the first selected scan’s monitor. Legacy requires matching prepared grids. No summed RAW is produced.';
  byId('quick-convert-help').textContent = byId('partial').checked ?
    'Quick action: fetch the latest available NCNR scan and convert its recorded data, including an unfinished prefix. To process your current selection, use the conversion buttons below.' :
    'Complete scans required: the quick action selects and converts the latest complete NCNR scan. Newer unfinished scans remain listed for review.';
  renderSelection();
}
const preferences = conversionPreferences(loadPreferences());
for (const id of prefFields) {
  const element = byId(id); const saved = preferences[id];
  if (element.type === 'checkbox' && typeof saved === 'boolean') element.checked = saved;
  else if (typeof saved === 'string' && (element.tagName !== 'SELECT' || [...element.options].some(option => option.value === saved))) element.value = saved;
  element.addEventListener('change', () => {
    reconcileOptions();
    savePreferences(Object.fromEntries(prefFields.map(key => { const field = byId(key); return [key, field.type === 'checkbox' ? field.checked : field.value]; })));
  });
}
reconcileOptions();
byId('files').onchange = () => run(async () => {
  try {
    const files = [...byId('files').files];
    if (!files.length) return;
    await addInputs(await Promise.all(files.map(async file => ({ file: { name: file.name, bytes: await file.arrayBuffer() } }))), 'local');
    status(`${files.length} local input(s) inspected. Review their metadata before conversion.`);
  } finally { byId('files').value = ''; }
});
byId('apply-cutoff').onclick = () => run(async () => {
  let updates;
  try { updates = planCutoffBatch(scans.values(), byId('cutoff-batch').value); }
  catch (error) {
    byId('cutoff-batch').setAttribute('aria-invalid', 'true');
    byId('cutoff-batch-status').textContent = `${error.message} No scan settings changed.`;
    byId('cutoff-batch-status').classList.add('cutoff-error');
    throw error;
  }
  byId('cutoff-batch').setAttribute('aria-invalid', 'false');
  byId('cutoff-batch-status').classList.remove('cutoff-error');
  for (const update of updates) {
    const scan = scans.get(update.id); scan.cutoffM4 = update.cutoffM4;
    cutoffDrafts.set(scan.id, formatCutoffM4(update.cutoffM4));
  }
  await Promise.all(updates.map(update => persistCutoff(scans.get(update.id))));
  renderScans();
  byId('cutoff-batch-status').textContent = `Applied ${formatCutoffM4(byId('cutoff-batch').value)}° to ${updates.length} selected BT-1 scan(s). Unselected scans and prepared RAW inputs were unchanged.`;
  status('M4 cutoff settings updated. Existing results and original source bytes are unchanged.');
});
byId('ncnr-load').onclick = () => run(fetchNCNR);
byId('quick-convert').onclick = () => run(async () => {
  const count = selectedScans().length;
  if (count > 1) {
    status(`You have ${count} scans selected. Use “Combine ${count} selected scans” or “Convert ${count} separately” below. The quick action converts one latest scan under the unfinished-scan setting; your selection and results have been preserved.`, true);
    return;
  }
  const loaded = await fetchNCNR();
  if (!loaded.latest) throw new Error('No complete scan is available. Enable “Convert available data from unfinished scans” to use the latest recorded prefix.');
  await convertSelection(false);
});
byId('convert').onclick = () => run(() => convertSelection(false));
byId('combine-selected').onclick = () => run(() => convertSelection(true));
byId('select-all').onchange = event => { for (const scan of scans.values()) scan.selected = event.target.checked; renderScans(); };
byId('select-complete').onclick = () => { for (const scan of scans.values()) scan.selected = scan.record.header.complete === true; renderScans(); };
byId('remove-selected').onclick = () => run(async () => {
  const selected = selectedScans(); const outcome = await storage.removeScans(selected.map(scan => scan.id));
  if (!outcome.persisted && selected.some(scan => scan.cached)) throw new Error(outcome.error);
  for (const scan of selected) { scans.delete(scan.id); cutoffDrafts.delete(scan.id); }
  renderScans(); status(`${selected.length} input(s) removed from this browser workspace. Saved conversion results remain available.`);
});
byId('clear-storage').onclick = () => run(async () => {
  const outcome = await storage.clear();
  if (!outcome.persisted && [...scans.values(), ...results.values()].some(item => item.cached)) throw new Error(outcome.error);
  scans.clear(); cutoffDrafts.clear(); results.clear(); storageNotice = outcome.persisted ? '' : outcome.error;
  renderScans(); renderResults(); byId('conversion-summary').textContent = '';
  status(outcome.persisted ? 'Saved inputs and results cleared from this browser workspace. Original source files are unaffected.' : `Inputs and results cleared from this tab, but browser storage could not be cleared: ${outcome.error}`, !outcome.persisted);
});
const developerMode = Boolean(CONFIG.validationURL || CONFIG.testURL || CONFIG.evidenceURL);
byId('developer-tools').hidden = !developerMode;
byId('validate').onclick = () => run(async () => {
  byId('report-summary').textContent = 'Running native/browser comparisons…';
  const report = await request('validate');
  byId('report').textContent = JSON.stringify(report, null, 2);
  byId('report-summary').textContent = report.passed ? 'Browser validation passed.' : 'Validation completed with differences; inspect the report.';
  byId('report-summary').className = report.passed ? 'pass' : 'fail';
  await evidence('validation', report); status('Browser validation completed.');
});
byId('probe').onclick = () => run(async () => { runtimeProbe = await request('probe'); byId('report').textContent = JSON.stringify(runtimeProbe, null, 2); await evidence('filesystem', runtimeProbe); status('Browser filesystem check completed.'); });
byId('diagnostics').onclick = () => run(async () => { const report = await request('diagnostics'); byId('report').textContent = JSON.stringify(report, null, 2); await evidence('portable', report); status('Numerical diagnostics completed.'); });
byId('example').onclick = () => run(async () => {
  const base = new URL(CONFIG.validationURL, location.href);
  const manifest = await (await fetch(new URL('manifest.json', base))).json();
  const item = manifest.inputs.find(input => input.name === 'controlled.raw');
  const bytes = await (await fetch(new URL(item.url, base))).arrayBuffer();
  const added = await addInputs([{ file: { name: item.name, bytes } }], 'local');
  for (const scan of scans.values()) scan.selected = false;
  added[0].selected = true; renderScans(); await convertSelection(false);
});

(async () => {
  try {
    storage = await openStorage();
    const cached = await storage.load();
    storageNotice = storage.error || '';
    for (const previous of cached.scans) {
      const scan = withDefaultCutoff({ ...previous, selected: false, cached: true });
      scans.set(scan.id, scan);
      if (previous.cutoffM4 !== scan.cutoffM4) scan.cached = notePersistence(await storage.putScan(scan));
    }
    for (const result of cached.results) results.set(result.id, { ...result, cached: true });
    const latest = latestScanForConversion(scans.values(), byId('partial').checked);
    if (latest) latest.selected = true;
    renderScans(); renderResults();
    runtimeProbe = await request('probe'); runtimeReady = true;
    status(`Ready. Python and NumPy run in this browser${scans.size ? `; ${scans.size} saved input(s) restored` : ''}.`);
    if (CONFIG.evidenceURL) await evidence('filesystem', runtimeProbe);
  } catch (error) { status(`Startup failed: ${error.message}`, true); }
  finally { busy = false; controls(); }
})();
