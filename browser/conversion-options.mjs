// Conversion choices for new work are separate from the meaning of saved results.
export const DEFAULT_COMBINE_METHOD = 'sum';

export function conversionPreferences(saved = {}) {
  const previous = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  return { ...previous,
    partial: typeof previous.partial === 'boolean' ? previous.partial : true,
    'combine-method': ['sum', 'weighted'].includes(previous['combine-method']) ? previous['combine-method'] : DEFAULT_COMBINE_METHOD,
  };
}

export function conversionPolicyArgs(options = {}) {
  if (options.partial !== undefined && typeof options.partial !== 'boolean') throw new Error('The unfinished-scan setting must be on or off.');
  const args = [options.partial === false ? '--require-complete' : '--allow-partial'];
  if (options.combine) {
    const method = options.combineMethod ?? DEFAULT_COMBINE_METHOD;
    if (!['sum', 'weighted'].includes(method)) throw new Error('Choose sum raw counts or weighted combination.');
    args.push('--combine', options.combineName || 'combined', '--combine-method', method);
  }
  return args;
}

export function savedCombinationMethod(result) {
  if (!result.options?.combine) return null;
  // Before the selector existed, every combined result used weighted reduction.
  if (result.options.combineMethod === undefined) return 'weighted';
  return ['sum', 'weighted'].includes(result.options.combineMethod) ? result.options.combineMethod : 'unknown';
}

export function validateCombinationSelection(files, options) {
  if (!options.combine) return;
  if (files.length < 2) throw new Error('Select at least two scans to combine.');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(options.combineName || '')) {
    throw new Error('The combined name must start with a letter or digit and contain only letters, digits, _, . or -.');
  }
  const method = options.combineMethod ?? DEFAULT_COMBINE_METHOD;
  if (!['sum', 'weighted'].includes(method)) throw new Error('Choose sum raw counts or weighted combination.');
  if (method === 'sum') {
    const conflict = files.find(file => /\.bt1$/i.test(file.name) && file.name.replace(/\.bt1$/i, '').toLowerCase() === options.combineName.toLowerCase());
    if (conflict) throw new Error(`Choose a different combined name: ${options.combineName}.raw would conflict with the individual prepared RAW for ${conflict.name}.`);
  }
}

export function downloadGroups(result, ordered = result.files) {
  const combinedRaw = savedCombinationMethod(result) === 'sum' ? `${result.options.combineName}.raw` : null;
  const individualRaw = file => /\.raw$/i.test(file.name) && file.name !== combinedRaw;
  return { primary: ordered.filter(file => !individualRaw(file)), prepared: ordered.filter(individualRaw) };
}

export function latestScanForConversion(scans, allowPartial = true) {
  const timestamp = scan => Date.parse(scan.source?.dateModified || scan.added) || 0;
  return Array.from(scans).filter(scan => allowPartial || scan.record?.header?.complete === true)
    .sort((a, b) => timestamp(b) - timestamp(a) || String(b.name).localeCompare(String(a.name)))[0] || null;
}

export function partialScanDescription(inputs) {
  return inputs.filter(input => input.complete === false).map(input => {
    const points = Number.isSafeInteger(input.recordedPoints) && Number.isSafeInteger(input.plannedPoints) ?
      `${input.recordedPoints}/${input.plannedPoints} points` : 'unfinished scan';
    return `${input.name}: ${points}`;
  }).join(' · ');
}
