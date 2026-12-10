"""Independent official-Fortran checks for count summation and partial inputs.

These optional tests never change the archived oracle or acquisition files.
PROPREP -s pools integer detector counts; GFORMAT -s instead combines
monitor-normalized estimates. Both workflows have explicit regression checks.
Set BT1_COMBINATION_EVIDENCE_DIR to a fresh directory to retain commands,
outputs and comparison reports instead of deleting temporary test artifacts.
"""
from __future__ import annotations

import contextlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

import numpy as np

from bt1modern import cli
from validate_python_legacy import build_oracle, declared_gsas


def fixed_raw(raw):
    """Decode native RAW fields independently of bt1modern.io.read_raw.

    PROPREP writes explicit decimal calibration/monitor fields. Reject anything
    outside that expected oracle output instead of sharing the product parser.
    Integer centidegrees and counts stay integers throughout the comparison.
    """
    lines = raw.decode('ascii').splitlines()
    header = lines[0]
    monitor = header[70:84].strip().replace('D', 'E')
    if '.' not in monitor.split('E')[0]:
        raise AssertionError('Oracle monitor must have an explicit decimal')
    result = {
        'wavelength': float(header[50:58]),
        'collimation': (int(header[58:61]), int(header[61:64])),
        'monochromator': header[65:70].strip(),
        'monitor': float(monitor),
        'experimental': tuple(int(lines[1][i:i+6]) for i in range(0, 30, 6)),
        'banks': [],
    }
    position = 2
    while position < len(lines):
        row = lines[position]
        position += 1
        start, step, end = (int(row[i:i+8]) for i in (0, 8, 16))
        scale, zero = float(row[24:32]), float(row[32:40])
        detector, count = int(row[40:45]), int(row[45:50])
        if count <= 0 or end != start + (count-1)*step:
            raise AssertionError('Invalid independently decoded RAW grid')
        counts = []
        while len(counts) < count:
            data = lines[position]
            position += 1
            width = min(12, count-len(counts))*6
            if data[width:].strip():
                raise AssertionError('Extra native RAW count fields')
            counts.extend(int(data[i:i+6]) for i in range(0, width, 6))
        result['banks'].append({
            'detector': detector, 'angles_cdeg': start + step*np.arange(count),
            'scale': scale, 'zero_cdeg': zero,
            'counts': np.asarray(counts, dtype=np.int64),
        })
    if len(result['banks']) != 32:
        raise AssertionError('Expected all 32 native detector banks')
    return result


class CombinationDifferentialTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        compiler = os.environ.get('FC', 'gfortran')
        if shutil.which(compiler) is None:
            raise unittest.SkipTest('Fortran compiler unavailable for independent oracle')
        repo = Path(__file__).resolve().parents[1]
        audit = Path(os.environ.get('BT1_AUDIT_ROOT', str(repo.parent/'bt1_audit')))
        if not (audit/'official-downloads/source/proprep.f').exists():
            raise unittest.SkipTest('Set BT1_AUDIT_ROOT to the pinned original sources')
        fixture = Path(os.environ.get('BT1_REAL_FIXTURE_DIR', str(audit/'retrieval')))
        cls.sources = [fixture/f'Mn5Si00{i}.bt1' for i in (1, 2)]
        if not all(path.exists() for path in cls.sources):
            raise unittest.SkipTest('Set BT1_REAL_FIXTURE_DIR to the real complete scan fixtures')
        evidence = os.environ.get('BT1_COMBINATION_EVIDENCE_DIR')
        if evidence:
            cls.root = Path(evidence).resolve()
            cls.root.mkdir(parents=True, exist_ok=False)
        else:
            temporary = tempfile.TemporaryDirectory(prefix='bt1-combination-oracle-')
            cls.addClassCleanup(temporary.cleanup)
            cls.root = Path(temporary.name)
        cls.oracle = build_oracle(audit, cls.root/'oracle-build', compiler=compiler)
        (cls.root/'oracle-provenance.json').write_text(json.dumps(cls.oracle.metadata, indent=2)+'\n')
        cls.partial = Path(os.environ.get('BT1_PARTIAL_FIXTURE',
            str(repo/'data/craig-20261210/ALFBA002.bt1')))
        cls.partial_full = repo/'data/recent100-20261210/downloads/202610/SoonHyeong/ALF-NH3/ALFBA002.bt1'

    def setUp(self):
        self.originals = {path: path.read_bytes() for path in self.sources}
        self.addCleanup(self.assert_sources_unchanged)

    def assert_sources_unchanged(self):
        for path, original in self.originals.items():
            self.assertEqual(path.read_bytes(), original)

    def stage(self, label, sources):
        directory = self.root/label
        directory.mkdir()
        inputs = directory/'inputs'
        inputs.mkdir()
        paths = []
        for index, source in enumerate(sources, 1):
            path = inputs/f'input{index:03d}.bt1'
            path.write_bytes(source.read_bytes() if isinstance(source, Path) else source)
            paths.append(path)
        return directory, paths

    def native(self, directory, paths, *, cutoff, sum_counts=True):
        directory.mkdir()
        stems = []
        for index, path in enumerate(paths, 1):
            stem = f'input{index:03d}'
            stems.append(stem)
            shutil.copyfile(path, directory/(stem+'.bt1'))
        commands = [
            [str(self.oracle.executables['proprep']), *(['-s'] if sum_counts and len(paths)>1 else []),
             f'-c{cutoff:g}', *stems],
            [str(self.oracle.executables['legacy-linear']),
             '-sor' if not sum_counts and len(paths)>1 else '-or',
             *(stems if not sum_counts else stems[:1])],
        ]
        for index, command in enumerate(commands):
            completed = subprocess.run(command, cwd=directory, capture_output=True, text=True, timeout=60)
            record = {'command': command, 'cwd': str(directory), 'returncode': completed.returncode,
                      'stdout': completed.stdout, 'stderr': completed.stderr}
            (directory/f'command{index}.json').write_text(json.dumps(record, indent=2)+'\n')
            self.assertEqual(completed.returncode, 0, json.dumps(record, indent=2))
        return directory/'input001.raw', directory/'input001.gsas'

    def python(self, directory, paths, *options, expected=0):
        output = directory/'python'
        arguments = ['convert', *map(str, paths), '--mode', 'legacy', '--uncertainty',
                     'legacy-linear', '--no-legacy-background', '--no-legacy-rescale',
                     '--out-dir', str(output), *map(str, options)]
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            result = cli.main(arguments)
        (directory/'python-command.json').write_text(json.dumps({
            'entrypoint': 'bt1modern.cli.main', 'arguments': arguments, 'returncode': result,
            'stdout': stdout.getvalue(), 'stderr': stderr.getvalue()}, indent=2)+'\n')
        self.assertEqual(result, expected, stderr.getvalue())
        return output, stderr.getvalue()

    def compare(self, directory, native_raw, native_gsas, output, *, name, combined):
        expected, actual = fixed_raw(native_raw.read_bytes()), fixed_raw((output/(name+'.raw')).read_bytes())
        for key in ('wavelength', 'collimation', 'monochromator', 'experimental'):
            self.assertEqual(actual[key], expected[key], key)
        for a, b in zip(actual['banks'], expected['banks']):
            for key in ('detector', 'scale', 'zero_cdeg'):
                self.assertEqual(a[key], b[key], key)
            np.testing.assert_array_equal(a['angles_cdeg'], b['angles_cdeg'])
            np.testing.assert_array_equal(a['counts'], b['counts'])
        reference, got = declared_gsas(native_gsas.read_bytes()), declared_gsas((output/(name+'.gsas')).read_bytes())
        np.testing.assert_array_equal(got['angles'], reference['angles'])
        np.testing.assert_array_equal(got['pairs'], reference['pairs'])
        metadata = json.loads((output/(name+'.json')).read_text())
        if combined:
            pooled_monitor = sum(source['header']['monitor'] for source in metadata['inputs'])
            self.assertEqual(actual['monitor'], pooled_monitor)
            self.assertEqual(metadata['combination']['method'], 'sum')
            self.assertEqual(metadata['combination']['input_count'], len(metadata['inputs']))
            self.assertEqual(metadata['combination']['monitor'], pooled_monitor)
        else:
            self.assertEqual(actual['monitor'], expected['monitor'])
        report = {
            'raw_grid_counts_calibration_exact': True, 'declared_gsas_exact': True,
            'declared_points': got['count'], 'native_raw_monitor': expected['monitor'],
            'python_raw_monitor': actual['monitor'],
            'monitor_note': 'Summed RAW intentionally stores the total input monitor; original PROPREP -s retains the first. Single-file GFORMAT does not renormalize by this header.' if combined else 'Single input monitor unchanged.',
            'numeric_tolerance': 0,
        }
        (directory/'comparison.json').write_text(json.dumps(report, indent=2)+'\n')
        return metadata

    def partial_pair(self):
        if self.partial.exists() and self.partial_full.exists():
            self.originals[self.partial] = self.partial.read_bytes()
            self.originals[self.partial_full] = self.partial_full.read_bytes()
            return self.partial, self.partial_full
        lines = self.sources[0].read_text(encoding='ascii').splitlines()
        points = [i for i, line in enumerate(lines) if re.match(r'^\s*\$\s*M4\s*=', line)]
        # A public-fixture fallback preserves Craig's precise whole-record shape
        # and CRLF line endings without committing an email attachment.
        return ('\r\n'.join(lines[:points[121]])+'\r\n').encode('ascii'), self.sources[0]

    def test_default_sum_both_cutoffs_and_reversed_order_match_original_proprep(self):
        for cutoff in (1.0, 1.9):
            for reverse in (False, True):
                with self.subTest(cutoff=cutoff, reverse=reverse):
                    sources = list(reversed(self.sources)) if reverse else self.sources
                    directory, paths = self.stage(f'pair-{cutoff}-{reverse}', sources)
                    raw, gsas = self.native(directory/'native', paths, cutoff=cutoff)
                    output, _ = self.python(directory, paths, '--cutoff', cutoff, '--combine', 'combined')
                    self.compare(directory, raw, gsas, output, name='combined', combined=True)

    def test_three_compatible_inputs_match_original_integer_summation(self):
        lines = self.sources[0].read_text(encoding='ascii').splitlines()
        lines[2] = 'Synthetic third scan: real fixture counts plus one'
        for index in range(17, len(lines)):
            if lines[index].strip() and not lines[index].lstrip().startswith('$'):
                trailing = ',' if lines[index].rstrip().endswith(',') else ''
                lines[index] = ','.join(str(int(value)+1) for value in lines[index].replace(',', ' ').split())+trailing
        synthetic = ('\n'.join(lines)+'\n').encode('ascii')
        directory, paths = self.stage('three-compatible-synthetic', [*self.sources, synthetic])
        raw, gsas = self.native(directory/'native', paths, cutoff=1.9)
        output, _ = self.python(directory, paths, '--cutoff', '1.9', '--combine', 'combined')
        self.compare(directory, raw, gsas, output, name='combined', combined=True)

    def test_unequal_cuts_crop_to_common_points_and_match_original_later_cut(self):
        directory, paths = self.stage('unequal-cut-common-range', self.sources)
        # For these identical complete grids, common(1.9,2.0) is precisely the
        # untouched PROPREP -s -c2.0 result; no reference-side crop code is needed.
        raw, gsas = self.native(directory/'native', paths, cutoff=2.0)
        output, _ = self.python(directory, paths, '--cutoff', '1.9',
            '--input-cutoff', str(paths[1])+'=2.0', '--combine', 'combined')
        metadata = self.compare(directory, raw, gsas, output, name='combined', combined=True)
        self.assertEqual([source['header']['preparation']['cutoff_m4_degrees']
                          for source in metadata['inputs']], [1.9, 2.0])

    def test_partial_single_default_matches_original_and_strict_opt_in_refuses(self):
        partial, _ = self.partial_pair()
        for cutoff in (1.0, 1.9):
            with self.subTest(cutoff=cutoff):
                directory, paths = self.stage(f'partial-single-{cutoff}', [partial])
                raw, gsas = self.native(directory/'native', paths, cutoff=cutoff)
                output, _ = self.python(directory, paths, '--cutoff', cutoff)
                metadata = self.compare(directory, raw, gsas, output, name='input001', combined=False)
                self.assertFalse(metadata['inputs'][0]['header']['complete'])
                self.assertEqual(metadata['inputs'][0]['header']['recorded_points'], 121)
                self.assertTrue(any('incomplete' in warning.lower() for warning in metadata['warnings']))
                strict = directory/'strict'
                strict.mkdir()
                output, error = self.python(strict, paths, '--require-complete', expected=2)
                self.assertIn('Incomplete', error)
                self.assertFalse(output.exists())

    def test_partial_and_full_overlap_diagnostic_matches_native_common_prefix(self):
        # Same-acquisition overlap is deliberately diagnostic only: it tests
        # common-prefix mechanics, not the independence of these observations.
        partial, full = self.partial_pair()
        for sources, label in (([partial, full], 'prefix-first'), ([full, partial], 'full-first')):
            with self.subTest(order=label):
                directory, paths = self.stage('overlap-diagnostic-'+label, sources)
                raw, gsas = self.native(directory/'native', paths, cutoff=1.9)
                output, _ = self.python(directory, paths, '--cutoff', '1.9', '--combine', 'combined')
                metadata = self.compare(directory, raw, gsas, output, name='combined', combined=True)
                self.assertEqual(sorted(source['header']['recorded_points'] for source in metadata['inputs']), [121, 201])

    def test_explicit_weighted_preserves_original_gformat_combination(self):
        directory, paths = self.stage('weighted-compatibility', self.sources)
        _, reference = self.native(directory/'native', paths, cutoff=1.9, sum_counts=False)
        output, _ = self.python(directory, paths, '--cutoff', '1.9', '--combine', 'combined',
                                 '--combine-method', 'weighted')
        actual = declared_gsas((output/'combined.gsas').read_bytes())
        expected = declared_gsas(reference.read_bytes())
        np.testing.assert_array_equal(actual['angles'], expected['angles'])
        np.testing.assert_array_equal(actual['pairs'], expected['pairs'])
        (directory/'comparison.json').write_text(json.dumps({
            'declared_gsas_exact': True, 'declared_points': actual['count'],
            'workflow': 'Separate original PROPREP, then original GFORMAT -sor',
            'numeric_tolerance': 0}, indent=2)+'\n')


if __name__ == '__main__':
    unittest.main()
