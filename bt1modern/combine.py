"""Pool compatible detector counts before reduction, without changing kernels.

Only observations present at matching angles in every input are pooled. Integer
addition precedes calibration, interpolation and variance estimation. A negative
count in any member masks the pooled observation; it is never added as a number.
"""
from copy import deepcopy
import math

import numpy as np

from .io import Bank, RawDataset, _ANGLE_TOL, _bank_arrays


def validate_sum_compatibility(datasets):
    """Require instrument metadata sufficient to establish raw-count pooling."""
    datasets = list(datasets)
    if not datasets:
        raise ValueError('Count summation requires at least one input')
    for dataset in datasets:
        try:
            monitor = float(dataset.header.get('monitor', float('nan')))
        except (TypeError, ValueError) as exc:
            raise ValueError('Count summation requires finite positive monitor presets') from exc
        if not math.isfinite(monitor) or monitor <= 0:
            raise ValueError('Count summation requires finite positive monitor presets')
        if len(datasets)>1 and [b.detector for b in dataset.banks] != list(range(1, 33)):
            raise ValueError('Count summation requires all 32 ordered detector banks')
    if len(datasets) == 1:
        return
    fields = ('wavelength', 'monochromator', 'collimation_all', 'mosaic',
              'detector_separation', 'experimental_parameters', 'magnetic_field')
    reference = datasets[0]
    for dataset in datasets:
        for field in fields:
            value = dataset.header.get(field)
            if value is None:
                raise ValueError(f'Count summation cannot verify {field} for {dataset.source}; '
                                 'use original BT-1 acquisitions or --combine-method weighted')
            if field in ('collimation_all', 'mosaic', 'experimental_parameters'):
                value = tuple(value)
                length = {'collimation_all': 4, 'mosaic': 3, 'experimental_parameters': 5}[field]
                if len(value) != length:
                    raise ValueError(f'Count summation requires full {field} metadata')
                expected = tuple(reference.header[field])
            else:
                expected = reference.header[field]
            if value != expected:
                raise ValueError(f'Count summation requires matching {field}')
        for bank, ref in zip(dataset.banks, reference.banks):
            if (bank.scale, bank.zero) != (ref.scale, ref.zero):
                raise ValueError(f'Count summation requires identical calibration for detector {bank.detector}')


def sum_datasets(datasets, *, name):
    """Return a pooled dataset and explicit source/common-range metadata.

    Monitors are recorded as total exposure, unlike historical PROPREP -s's
    first-file monitor header. A single pooled reduction uses a normalization
    ratio of one by default, preserving the summed-count intensity scale.
    """
    datasets = list(datasets)
    validate_sum_compatibility(datasets)
    monitors = [float(d.header['monitor']) for d in datasets]
    try:
        monitor = math.fsum(monitors)
    except OverflowError as exc:
        raise ValueError('Summed monitor overflows finite arithmetic') from exc
    if not math.isfinite(monitor) or monitor <= 0:
        raise ValueError('Summed monitor must remain finite and positive')
    metadata = {'method': 'sum', 'input_count': len(datasets),
                'sources': [str(d.source) for d in datasets],
                'input_monitors': monitors, 'monitor': monitor,
                'monitor_policy': 'sum of input monitor presets; total exposure for each retained pooled row',
                'normalization': 'Reduce one pooled dataset; default output monitor equals pooled monitor, so counts are not averaged',
                'prepared_raw_file': None, 'banks': [], 'warnings': [],
                'common_range_policy': 'Intersection of aligned prepared observations in every input; exclude outer rows, never fill missing rows',
                'mask_policy': 'Any negative member count masks the pooled observation as -1',
                'noise_model': 'Independent acquisition counts are summed before variance estimation; covariance columns represent pooled observations',
                'historical_monitor_difference': 'PROPREP -s retains its first input monitor; pooled metadata records total input exposure instead'}
    if len(datasets)==1:
        # A named one-input group is a passthrough, including RAW files that
        # legitimately contain fewer banks or unequal within-bank spacings.
        # Leave representability and reducer-specific validation unchanged.
        dataset = datasets[0]
        banks = []
        for bank in dataset.banks:
            angles, counts = _bank_arrays(bank)
            banks.append(Bank(bank.detector, angles.copy(), counts.copy(), bank.scale, bank.zero))
            differences = np.diff(angles)
            step = (float(differences[0]) if len(differences) and
                    np.allclose(differences, differences[0], rtol=0, atol=_ANGLE_TOL) else
                    dataset.header.get('bank_steps', {}).get(str(bank.detector)))
            preparation = dataset.header.get('preparation', {})
            membership = {'source_index':0, 'source':str(dataset.source),
                'requested_cutoff_m4_degrees':preparation.get('cutoff_m4_degrees'),
                'prepared_first_angle_deg':float(angles[0]), 'prepared_last_angle_deg':float(angles[-1]),
                'prepared_start_index':0, 'prepared_stop_index':len(angles),
                'original_acquisition_start_index':preparation.get('removed_leading_points', {}).get(str(bank.detector)),
                'excluded_leading_points':0, 'excluded_trailing_points':0, 'retained_points':len(angles),
                'retained_first_angle_deg':float(angles[0]), 'retained_last_angle_deg':float(angles[-1]),
                'retained_first_m4_deg':float(angles[0]-(bank.detector-1)*dataset.header.get('detector_separation',5.0))}
            metadata['banks'].append({'detector':bank.detector,'first_angle_deg':float(angles[0]),
                'last_angle_deg':float(angles[-1]),'step_deg':step,'points':len(angles),
                'masked_points':int(np.count_nonzero(counts<0)),'members':[membership]})
        metadata['excluded_source_detector_points'] = 0
        metadata['mask_policy'] = 'Single-input passthrough preserves original negative-count masks'
        header = deepcopy(dataset.header)
        header['combination'] = metadata
        return RawDataset(header,banks,f'pooled:{name}'),metadata
    banks = []
    common_step = None
    for detector in range(1, 33):
        members = [d.banks[detector-1] for d in datasets]
        arrays = [_bank_arrays(b) for b in members]
        steps = []
        for dataset, (angles, _) in zip(datasets, arrays):
            step = (float(angles[1]-angles[0]) if len(angles)>1 else
                    float(dataset.header.get('bank_steps', {}).get(str(detector), dataset.header.get('a4_step', float('nan')))))
            if not math.isfinite(step) or step <= 0:
                raise ValueError(f'Count summation requires a known positive step for detector {detector}')
            if not np.allclose(np.diff(angles), step, rtol=0, atol=_ANGLE_TOL):
                raise ValueError('Count summation requires regular measured grids; no interpolation is performed before summing')
            steps.append(step)
        step = steps[0]
        if common_step is None:
            common_step = step
        if any(not math.isclose(s, common_step, rel_tol=0, abs_tol=1e-8) for s in steps):
            raise ValueError('Count summation requires the same acquisition step in all banks and inputs')
        anchor = float(arrays[0][0][0])
        offsets = [int(round((float(x[0])-anchor)/step)) for x, _ in arrays]
        if any(abs(float(x[0])-(anchor+offset*step))>_ANGLE_TOL
               for (x,_),offset in zip(arrays,offsets)):
            raise ValueError(f'Count summation requires aligned angle grids for detector {detector}')
        first = max(offsets)
        last = min(offset+len(x)-1 for (x,_),offset in zip(arrays,offsets))
        if last < first:
            raise ValueError(f'No common measured angle range for detector {detector}')
        angles = arrays[0][0][first:last+1].copy()
        segments = []
        membership = []
        for index, (dataset, (x, counts), offset) in enumerate(zip(datasets, arrays, offsets)):
            start, stop = first-offset, last-offset+1
            if not np.allclose(x[start:stop], angles, rtol=0, atol=_ANGLE_TOL):
                raise ValueError(f'Count summation requires matching measured angles for detector {detector}')
            segments.append(counts[start:stop])
            preparation = dataset.header.get('preparation', {})
            removed = preparation.get('removed_leading_points', {}).get(str(detector))
            membership.append({'source_index': index, 'source': str(dataset.source),
                'requested_cutoff_m4_degrees': preparation.get('cutoff_m4_degrees'),
                'prepared_first_angle_deg': float(x[0]), 'prepared_last_angle_deg': float(x[-1]),
                'prepared_start_index': start, 'prepared_stop_index': stop,
                'original_acquisition_start_index': removed+start if removed is not None else None,
                'excluded_leading_points': start, 'excluded_trailing_points': len(x)-stop,
                'retained_points': len(angles), 'retained_first_angle_deg': float(angles[0]),
                'retained_first_m4_deg': float(angles[0]-(detector-1)*dataset.header.get('detector_separation', 5.0)),
                'retained_last_angle_deg': float(angles[-1])})
        valid = np.logical_and.reduce([counts>=0 for counts in segments])
        total = np.zeros(len(angles), dtype=np.int64)
        for counts in segments:
            values = np.where(valid, counts, 0)
            if np.any(total > np.iinfo(np.int64).max-values):
                raise ValueError(f'Integer count sum overflows int64 in detector {detector}')
            total += values
        total[~valid] = -1
        ref = members[0]
        banks.append(Bank(detector, angles, total, ref.scale, ref.zero))
        metadata['banks'].append({'detector': detector, 'first_angle_deg': float(angles[0]),
            'last_angle_deg': float(angles[-1]), 'step_deg': step, 'points': len(angles),
            'masked_points': int(np.count_nonzero(~valid)), 'members': membership})
    exclusions = sum(m['excluded_leading_points']+m['excluded_trailing_points']
                     for bank in metadata['banks'] for m in bank['members'])
    metadata['excluded_source_detector_points'] = exclusions
    if exclusions:
        metadata['warnings'].append(f'Count summation retained only common measured ranges; excluded {exclusions} source detector points outside those ranges. See per-detector source slices.')
    if any(bank['masked_points'] for bank in metadata['banks']):
        metadata['warnings'].append('Some pooled observations were masked because at least one source count was masked; missing counts were not added or filled.')
    header = deepcopy(datasets[0].header)
    for key in ('raw_header_lines', 'raw_numeric_fields', 'preparation', 'temperatures', 'temp_summary',
                'a4_start', 'a4_end', 'monitor_base', 'monitor_prefactor'):
        header.pop(key, None)
    complete = [d.header.get('complete') for d in datasets]
    header.update(format='pooled-raw-counts', monitor=monitor, a4_step=common_step,
                  planned_points=None, recorded_points=None,
                  complete=False if False in complete else (True if all(x is True for x in complete) else None),
                  bank_points={str(b.detector):len(b.counts) for b in banks},
                  bank_steps={str(b.detector):common_step for b in banks}, combination=metadata)
    return RawDataset(header, banks, f'pooled:{name}'), metadata
