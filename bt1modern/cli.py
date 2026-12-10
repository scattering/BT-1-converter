"""Pure-Python BT-1 conversion with explicit correct and legacy modes.

Both paths use NumPy/stdlib only; no compiler, executable discovery, subprocess,
Fortran runtime wrapper or network is involved. Fortran is an independent oracle
in the separate test harness. The legacy path explicitly rounds arithmetic at
historical REAL boundaries and selects historical intervals; the correct path
uses enclosing intervals and independent variance by default.

Mode, uncertainty and serialization are recorded rather than inferred from a
filename. A legacy CSV retains the internal float32 values promoted to float64,
while its GSAS output has historical integer F8.0 quantization. Correct-mode CSV
retains float64 and GSAS preserves fractional values. Both default to one uniform
BANK with explicit zero-weight holes and blank final padding. Staging and source
hash checks protect inputs and prevent publishing a partially computed group.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile

import numpy as np

from . import __version__
from .io import parse_bt1, prepare_bt1, prepare_legacy_bt1, read_raw, write_raw
from .reduce import reduce_datasets
from .gsas import write_gsas, write_legacy_gsas
from .legacy import reduce_legacy
from .combine import sum_datasets, validate_sum_compatibility


def _json_default(value):
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, np.generic):
        return value.item()
    if isinstance(value, Path):
        return str(value)
    raise TypeError(type(value).__name__)


def _digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _name(text):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*', text):
        raise ValueError('Output name must start with a letter/digit and contain only letters, digits, _, ., -')
    return text


def _read(path, allow_partial=False):
    suffix = path.suffix.lower()
    if suffix == '.bt1':
        return parse_bt1(path, allow_partial=allow_partial)
    if suffix == '.raw':
        return read_raw(path)
    raise ValueError(f'Unsupported input extension {suffix!r}; expected .bt1 or .raw')


def _source_record(path, dataset):
    return {'path': str(path), 'bytes': path.stat().st_size, 'sha256': _digest(path),
            'header': dataset.header,
            'banks': [{'detector': b.detector, 'points': len(b.counts),
                       'first_angle_deg': float(b.angles[0]), 'last_angle_deg': float(b.angles[-1]),
                       'scale': b.scale, 'zero_deg': b.zero,
                       'masked_points': int(np.count_nonzero(b.counts < 0))} for b in dataset.banks]}


def _check_temperatures(datasets, allow_mixed=False):
    temperatures = [d.header.get('temp_summary') for d in datasets]
    means = [float(t['mean']) for t in temperatures if t is not None]
    if means and max(means) - min(means) > 1.0 and not allow_mixed:
        raise ValueError('Combined scans differ by over 1 K in measured mean temperature; '
                         'combine separately or explicitly use --allow-mixed-temperature')
    warnings = []
    if len(means) != len(datasets):
        warnings.append('Some input temperatures are unknown; acquisition equivalence cannot be verified.')
    if means and max(means) - min(means) > 1.0:
        warnings.append('Different measured temperatures were combined by explicit request.')
    return warnings


def _resolve_mode_options(args):
    """Resolve statistical defaults without silently overriding an explicit flag.

    Legacy mode fixes geometry and low-count rules to those of the historical
    reduction. Only its uncertainty formula and historically available reduction
    switches are selectable. Correct mode retains the more general modern API.
    None-valued argparse defaults let us distinguish omission from conflicting
    explicit requests, especially inclusive endpoints and alternative zero rules.
    """
    if args.mode == 'legacy':
        conflicts = []
        if args.step is not None: conflicts.append('--step')
        if args.monitor is not None: conflicts.append('--monitor')
        if args.endpoint not in (None, 'fortran'): conflicts.append('--endpoint inclusive')
        if args.zero_count not in (None, 'fortran'): conflicts.append('--zero-count ' + args.zero_count)
        if args.covariance: conflicts.append('--covariance')
        if args.gap_policy != 'uniform': conflicts.append('--gap-policy split')
        if conflicts:
            raise ValueError('Legacy mode cannot honor ' + ', '.join(conflicts) +
                             '; use --mode correct or omit these overrides')
        args.endpoint = 'fortran'
        args.zero_count = 'fortran'
        args.uncertainty = args.uncertainty or 'legacy-linear'
        if args.legacy_background is None:
            args.legacy_background = True
        if args.legacy_rescale is None:
            args.legacy_rescale = True
    else:
        if args.legacy_background is not None or args.legacy_rescale is not None:
            raise ValueError('--[no-]legacy-background and --[no-]legacy-rescale require --mode legacy')
        args.endpoint = args.endpoint or 'inclusive'
        args.zero_count = args.zero_count or 'one'
        args.uncertainty = args.uncertainty or 'independent'
    if args.covariance and args.uncertainty != 'independent':
        raise ValueError('--covariance requires --uncertainty independent')


def _input_cutoffs(specifications, paths):
    """Resolve explicit per-input preparation choices without changing defaults."""
    selected = set(paths)
    cutoffs = {}
    for specification in specifications or ():
        if '=' not in specification:
            raise ValueError('--input-cutoff requires PATH=DEGREES')
        path_text, value_text = specification.rsplit('=', 1)
        if not path_text or not value_text.strip():
            raise ValueError('--input-cutoff requires a nonempty PATH and DEGREES')
        try:
            cutoff = float(value_text)
        except ValueError as error:
            raise ValueError('--input-cutoff degrees must be a finite nonnegative angle') from error
        if not math.isfinite(cutoff) or cutoff < 0:
            raise ValueError('--input-cutoff degrees must be a finite nonnegative angle')
        try:
            path = Path(path_text).expanduser().resolve(strict=True)
        except FileNotFoundError as error:
            raise ValueError(f'--input-cutoff target does not exist: {path_text}') from error
        if path not in selected:
            raise ValueError(f'--input-cutoff target is not a selected input: {path_text}')
        if path in cutoffs:
            raise ValueError(f'Duplicate --input-cutoff target: {path_text}')
        if path.suffix.lower() != '.bt1':
            raise ValueError('--input-cutoff applies only to .bt1 input; .raw is already prepared')
        cutoffs[path] = cutoff
    return cutoffs


def convert(args):
    _resolve_mode_options(args)
    combine_method = getattr(args, 'combine_method', None) or 'sum'
    if getattr(args, 'combine_method', None) and not args.combine:
        raise ValueError('--combine-method requires --combine')
    require_complete = getattr(args, 'require_complete', False)
    if require_complete and getattr(args, 'allow_partial', False):
        raise ValueError('--require-complete and --allow-partial are mutually exclusive')
    paths = [p.expanduser().resolve(strict=True) for p in args.inputs]
    if len(set(paths)) != len(paths):
        raise ValueError('The same input path was supplied more than once')
    if any(paths[i].samefile(paths[j]) for i in range(len(paths)) for j in range(i)):
        raise ValueError('Input paths refer to the same file; duplicate data cannot be treated as independent')
    names = [_name(p.stem) for p in paths]
    if len(set(names)) != len(names):
        raise ValueError('Input basenames collide; use distinct names in a separate input directory')
    input_cutoffs = _input_cutoffs(getattr(args, 'input_cutoff', None), paths)
    before = [_digest(p) for p in paths]
    originals = [_read(p, allow_partial=not require_complete) for p in paths]
    if require_complete and any(d.header.get('complete') is not True for d in originals):
        raise ValueError('--require-complete needs BT-1 acquisition completeness; prepared RAW does not establish it')
    if [_digest(p) for p in paths] != before:
        raise RuntimeError('An input changed while parsing; retry from a stable snapshot')
    if args.combine and combine_method == 'sum':
        # Compare original instrument/calibration metadata before legacy RAW
        # quantization can make distinct source calibrations appear identical.
        validate_sum_compatibility(originals)
    datasets = []
    for path, dataset in zip(paths, originals):
        if dataset.header.get('format') == 'bt1':
            cutoff = input_cutoffs.get(path, args.cutoff)
            if str(dataset.header.get('count_type', '')).upper() != 'NEUT':
                raise ValueError('Only NEUT monitor-preset acquisition is supported; other counting modes need an explicit normalization model')
            if args.mode == 'legacy':
                dataset = prepare_legacy_bt1(dataset, cutoff, args.drop_detector, args.keep_detector1)
            else:
                dataset = prepare_bt1(dataset, cutoff, args.drop_detector, args.keep_detector1)
        elif args.drop_detector or args.keep_detector1:
            raise ValueError('Detector-cut options apply to .bt1 input; .raw is already prepared')
        datasets.append(dataset)
    warnings = []
    combination = None
    pooled = None
    if args.combine:
        warnings.extend(_check_temperatures(datasets, args.allow_mixed_temperature))
        groups = [(_name(args.combine), datasets)]
        if combine_method == 'sum':
            pooled, combination = sum_datasets(datasets, name=args.combine)
            warnings.extend(combination['warnings'])
        else:
            combination = {'method': 'weighted', 'input_count': len(datasets),
                           'sources': [str(d.source) for d in datasets],
                           'input_monitors': [float(d.header['monitor']) for d in datasets],
                           'monitor': float(datasets[0].header['monitor']),
                           'monitor_policy': 'first input monitor; normalize and inverse-variance weight separate scan observations',
                           'prepared_raw_file': None, 'banks': [], 'warnings': []}
    else:
        groups = [(name, [data]) for name, data in zip(names, datasets)]
    if args.covariance and args.uncertainty != 'independent':
        raise ValueError('--covariance requires --uncertainty independent')
    instrument = args.instrument_file.expanduser().resolve(strict=True) if args.instrument_file else None
    instrument_hash = _digest(instrument) if instrument else None
    output = args.out_dir.expanduser().resolve()
    expected = []
    if not args.no_raw:
        expected += [name+'.raw' for name, path in zip(names, paths) if path.suffix.lower() == '.bt1']
    pooled_raw = args.combine+'.raw' if pooled is not None and not args.no_raw else None
    # One input may reuse its identical prepared RAW; multi-input name clashes
    # must never replace one source's preparation with a pooled observation.
    reuse_single_raw = bool(pooled_raw and len(datasets) == 1 and
                            args.combine == names[0] and paths[0].suffix.lower() == '.bt1')
    if pooled_raw and not reuse_single_raw:
        expected.append(pooled_raw)
    if combination is not None:
        combination['prepared_raw_file'] = pooled_raw
    for name, _ in groups:
        expected += [name+'.gsas', name+'.csv', name+'.json']
        if args.covariance:
            expected.append(name+'.covariance.npz')
    if instrument:
        expected.append(instrument.name)
    if len(set(expected)) != len(expected):
        raise ValueError('Requested output filenames collide')
    source_paths = paths + ([instrument] if instrument else [])
    for name in expected:
        destination = output/name
        if any(destination.resolve() == p or (destination.exists() and destination.samefile(p)) for p in source_paths):
            raise ValueError(f'Refusing to overwrite an input file: {destination}')
        if destination.exists() and not args.overwrite:
            raise FileExistsError(f'Output exists: {destination}; use a new output directory or --overwrite')
        if destination.is_dir():
            raise IsADirectoryError(destination)
    output.mkdir(parents=True, exist_ok=True)
    summaries = []
    with tempfile.TemporaryDirectory(prefix='.bt1modern-', dir=output) as temporary:
        stage = Path(temporary)
        if instrument:
            shutil.copyfile(instrument, stage/instrument.name)
            if _digest(stage/instrument.name) != instrument_hash or _digest(instrument) != instrument_hash:
                raise RuntimeError('Instrument file changed while copying; retry from a stable snapshot')
        if not args.no_raw:
            for name, data, path in zip(names, datasets, paths):
                if path.suffix.lower() == '.bt1':
                    write_raw(data, stage/(name+'.raw'))
            if pooled_raw and not reuse_single_raw:
                write_raw(pooled, stage/pooled_raw)
        for name, members in groups:
            reduction_members = [pooled] if pooled is not None else members
            if args.mode == 'legacy':
                try:
                    pattern = reduce_legacy(reduction_members, uncertainty=args.uncertainty,
                        method=args.method, background=args.legacy_background, rescale=args.legacy_rescale)
                except ValueError as error:
                    if input_cutoffs and 'identical per-detector grids and calibrations' in str(error):
                        raise ValueError(f'{error}; per-input cutoffs can produce different prepared grids. '
                                         'Use compatible preparation choices or convert separately; '
                                         'correct mode supports differing prepared grids') from error
                    raise
            else:
                pattern = reduce_datasets(reduction_members, output_step=args.step, monitor=args.monitor,
                    uncertainty=args.uncertainty, endpoint=args.endpoint, zero_count=args.zero_count,
                    covariance=args.covariance, method=args.method)
            pattern.metadata['mode'] = args.mode
            pattern.metadata['engine'] = 'python'
            pattern.metadata['runtime'] = 'Python and NumPy only; no native program execution'
            if combination is not None:
                pattern.metadata['combination'] = combination
                pattern.metadata['sources'] = [str(d.source) for d in members]
                if pooled is not None:
                    pattern.metadata['pooled_source'] = pooled.source
                    if pattern.covariance_factor is not None:
                        factor = pattern.covariance_factor
                        for block in factor['column_blocks']:
                            bank = next(b for b in combination['banks'] if b['detector'] == block['detector'])
                            block['observation_kind'] = 'pooled_count_sum'
                            block['source_membership'] = bank['members']
                        factor['column_index_definition'] = 'Each column is one pooled detector-row observation; source_membership maps its row to every original input after preparation'
                        factor['statistical_interpretation'] += '; independent source counts are pooled before the observed-count variance floor is applied'
            pattern.metadata['csv_precision'] = ('Internal float32 values promoted exactly to float64; GSAS applies historical F8.0 rounding.'
                if args.mode == 'legacy' else 'Internal float64 values; GSAS fixed fields may quantize the CSV values.')
            title = members[0].header.get('title', name)
            if len(members) > 1:
                title = f'{name}: combined {len(members)} scans'
            if args.mode == 'legacy':
                # Legacy F8.0 must never silently erase positive uncertainty in
                # an otherwise positive-I observation: the writer rejects that
                # unimportable case and advises the fractional correct mode.
                gsas = write_legacy_gsas(pattern, stage/(name+'.gsas'), title=title,
                    instrument_reference=instrument.name if instrument else None)
            else:
                gsas = write_gsas(pattern, stage/(name+'.gsas'), title=title,
                    instrument_reference=instrument.name if instrument else None, gap_policy=args.gap_policy)
            gsas['path'] = str(output/(name+'.gsas'))
            np.savetxt(stage/(name+'.csv'), np.column_stack([pattern.angles, pattern.intensity,
                pattern.sigma, pattern.valid.astype(int), pattern.contributions]), delimiter=',',
                fmt=['%.17g', '%.17g', '%.17g', '%d', '%d'],
                header='two_theta_deg,intensity,sigma,valid,contributions', comments='')
            covariance = None
            if pattern.covariance_factor is not None:
                factor = pattern.covariance_factor
                metadata = {k: v for k, v in factor.items() if k not in ('indptr', 'indices', 'data')}
                metadata['row_angles_file'] = name+'.csv'
                metadata['sample_indices'] = 'Input bank indices after preparation; see removed_leading_points in source header'
                if pooled is not None:
                    metadata['sample_indices'] = 'Pooled bank row indices; column_blocks.source_membership records each contributing input slice and original acquisition offset'
                np.savez_compressed(stage/(name+'.covariance.npz'), indptr=factor['indptr'],
                    indices=factor['indices'], data=factor['data'], shape=np.asarray(factor['shape'], dtype=np.int64),
                    metadata_json=np.asarray(json.dumps(metadata, default=_json_default)))
                covariance = {'file': name+'.covariance.npz', 'format': factor['format'],
                              'definition': factor['definition'], 'nonzero_entries': len(factor['data'])}
            members_paths = [Path(d.source).resolve() for d in members]
            record = {'software': {'name': 'bt1modern', 'version': __version__, 'python': sys.version,
                                   'numpy': np.__version__},
                'created_utc': datetime.now(timezone.utc).isoformat(),
                'inputs': [_source_record(p, d) for p, d in zip(members_paths, members)],
                'reduction': pattern.metadata, 'gsas': gsas, 'covariance': covariance,
                'warnings': warnings + gsas['warnings'],
                'limits': ['Absorption correction is not implemented; background offsets/rescaling are explicit legacy switches.',
                          'Calibration and monitor factors are treated as exact; Poisson variances use observed counts.',
                          'A calibrated instrument profile is required for quantitative refinement.',
                          'GSAS stores marginal ESDs only; only correct mode offers a conditional covariance factor.',
                          'Uniform-grid missing bins are explicit zero-weight placeholders, not measured zero intensity.'],
                'instrument_file': {'path': str(instrument), 'sha256': _digest(stage/instrument.name)} if instrument else None}
            if combination is not None:
                record['combination'] = combination
            if any(d.header.get('complete') is False for d in members):
                record['warnings'].append('Converted the observed contiguous prefix of an incomplete scan; no missing acquisition rows were filled. Use --require-complete to reject partial inputs.')
                for member in members:
                    if member.header.get('complete') is False:
                        record['warnings'].append(f"{Path(member.source).name}: {member.header.get('recorded_points')}/{member.header.get('planned_points')} planned acquisition rows were observed.")
                        if member.header.get('trailing_incomplete_record') is not None:
                            record['warnings'].append(f'{Path(member.source).name}: an unfinished final detector record was excluded; only whole observed rows were used.')
            if any(d.header.get('complete') is None for d in members):
                record['warnings'].append('RAW input does not establish acquisition completeness.')
            artifacts = [name+'.gsas', name+'.csv'] + ([name+'.covariance.npz'] if covariance else [])
            if pooled_raw:
                artifacts.append(pooled_raw)
            record['outputs'] = {f: {'sha256': _digest(stage/f), 'bytes': (stage/f).stat().st_size} for f in artifacts}
            (stage/(name+'.json')).write_text(json.dumps(record, indent=2, default=_json_default, allow_nan=False)+'\n')
            summaries.append({'name': name, 'mode': args.mode, 'uncertainty': args.uncertainty, 'valid_points': int(pattern.valid.sum()),
                'gsas_banks': len(gsas['banks']), 'output': str(output/(name+'.gsas')),
                'combination_method': combination['method'] if combination is not None else None,
                'warnings': record['warnings']})
        if [_digest(p) for p in paths] != before:
            raise RuntimeError('An input changed during conversion; no staged outputs were published')
        if instrument and _digest(instrument) != instrument_hash:
            raise RuntimeError('Instrument file changed during conversion; no staged outputs were published')
        for filename in expected:
            target = output/filename
            if args.overwrite:
                os.replace(stage/filename, target)
            else:
                # Exclusive publication also protects against a file appearing
                # after the initial preflight check; stage is on the same disk.
                os.link(stage/filename, target)
    return summaries


def main(argv=None):
    parser = argparse.ArgumentParser(description='Convert BT-1 data to uniform-grid GSAS using entirely Python correct or legacy modes.')
    parser.add_argument('--version', action='version', version=__version__)
    commands = parser.add_subparsers(dest='command', required=True)
    inspect = commands.add_parser('inspect', help='Read metadata and completeness without writing files')
    inspect.add_argument('inputs', nargs='+', type=Path)
    conv = commands.add_parser('convert', help='Write separate reductions unless --combine is supplied')
    conv.add_argument('inputs', nargs='+', type=Path)
    conv.add_argument('--out-dir', required=True, type=Path)
    conv.add_argument('--mode', choices=['correct', 'legacy'], default='correct',
                      help='Both are Python: correct uses strict interpolation (default), legacy reproduces historical arithmetic and grid rules')
    conv.add_argument('--combine', metavar='NAME', help='Combine compatible scans; sum raw counts before reduction by default')
    conv.add_argument('--combine-method', choices=['sum', 'weighted'], default=None,
                      help='With --combine: sum raw counts on common measured ranges (default), or retain previous monitor-normalized inverse-variance weighting')
    conv.add_argument('--allow-mixed-temperature', action='store_true', help='Permit explicit combination of scans differing by over 1 K')
    completeness = conv.add_mutually_exclusive_group()
    completeness.add_argument('--allow-partial', action='store_true', help='Compatibility option: both modes accept and label contiguous acquired prefixes by default')
    completeness.add_argument('--require-complete', action='store_true', help='Reject incomplete BT-1 acquisitions; RAW cannot establish completeness')
    conv.add_argument('--cutoff', type=float, default=1.0, help='M4 cutoff for detectors 1–3 in .bt1 files (default: 1 degree)')
    conv.add_argument('--input-cutoff', action='append', default=[], metavar='PATH=DEGREES',
                      help='Override the M4 cutoff for one selected .bt1 path; repeat for multiple inputs. '
                           'Other inputs use --cutoff. Summation uses the common aligned range; weighted legacy combination requires identical prepared grids')
    conv.add_argument('--keep-detector1', action='store_true')
    conv.add_argument('--drop-detector', action='append', type=int, default=[], metavar='N')
    conv.add_argument('--step', type=float, help='Output step in degrees; default smallest input spacing')
    conv.add_argument('--monitor', type=float, help='Output monitor preset; default pooled total for count summation, first input otherwise')
    conv.add_argument('--method', choices=['interpolate', 'nearest'], default='interpolate')
    conv.add_argument('--uncertainty', choices=['independent', 'legacy-linear'], default=None,
                      help='Default: independent in correct mode, legacy-linear in legacy mode; selectable separately from geometry')
    conv.add_argument('--endpoint', choices=['inclusive', 'fortran'], default=None,
                      help='Default: inclusive for correct mode, historical interval endpoint rule for legacy')
    conv.add_argument('--zero-count', choices=['one', 'fortran', 'exclude'], default=None,
                      help='Default: raw one-count floor for correct mode, historical final sigma=1 for legacy')
    conv.add_argument('--gap-policy', choices=['uniform', 'split'], default='uniform',
                      help='Default: single uniform BANK with zero-weight holes; split is an opt-in correct-mode export')
    background = conv.add_mutually_exclusive_group()
    background.add_argument('--legacy-background', dest='legacy_background', action='store_true', default=None,
                            help='Match detector backgrounds (legacy default; original GFORMAT default)')
    background.add_argument('--no-legacy-background', dest='legacy_background', action='store_false',
                            help='Disable legacy detector-background matching (GFORMAT -o)')
    rescale = conv.add_mutually_exclusive_group()
    rescale.add_argument('--legacy-rescale', dest='legacy_rescale', action='store_true', default=None,
                         help='Rescale final counts (legacy default; original GFORMAT default)')
    rescale.add_argument('--no-legacy-rescale', dest='legacy_rescale', action='store_false',
                         help='Disable legacy final count rescaling (GFORMAT -r)')
    conv.add_argument('--covariance', action='store_true', help='Correct independent mode only: save sparse F with covariance = F @ F.T')
    conv.add_argument('--no-raw', action='store_true', help='Skip legacy RAW export (e.g. when its fixed widths cannot represent the input)')
    conv.add_argument('--instrument-file', type=Path, help='Copy and reference an existing user-supplied calibrated instrument file')
    conv.add_argument('--overwrite', action='store_true', help='Replace only named derived outputs; source paths are always protected')
    args = parser.parse_args(argv)
    try:
        if args.command == 'inspect':
            result = [_source_record(p.resolve(strict=True), _read(p, allow_partial=True)) for p in args.inputs]
        else:
            result = convert(args)
    except (OSError, ValueError, RuntimeError) as error:
        print(f'bt1modern: {error}', file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2, default=_json_default, allow_nan=False))
    return 0
