"""Public legacy CLI defaults and disabling flags vs the original GFORMAT.

The source archive is read only and the compiler is a test oracle only. This
fixture has detector background differences and overlap rescaling, so checking
all four profiles detects a silently ignored flag as well as changed defaults.
"""
from pathlib import Path
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np

from validate_python_legacy import build_oracle, declared_gsas, oracle_reduce, synthetic_raw


class LegacyDefaultDifferentialTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        compiler = os.environ.get('FC', 'gfortran')
        if shutil.which(compiler) is None:
            raise unittest.SkipTest('Fortran compiler unavailable for independent test oracle')
        cls.repo = Path(__file__).resolve().parents[1]
        audit = Path(os.environ.get('BT1_AUDIT_ROOT', str(cls.repo.parent / 'bt1_audit')))
        if not (audit / 'official-downloads/source/gformat.f').exists():
            raise unittest.SkipTest('Set BT1_AUDIT_ROOT to independent pinned audit sources')
        cls.temp = tempfile.TemporaryDirectory(prefix='bt1-legacy-cli-defaults-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.root = Path(cls.temp.name)
        cls.oracle = build_oracle(audit, cls.root / 'oracle', compiler=compiler)

    def test_default_and_each_disabled_operation_match_original_fortran(self):
        source = self.root / 'background.raw'
        before = synthetic_raw(source, variant='background')
        profiles = (
            ('bare', [], True, True),
            ('o', ['--no-legacy-background'], False, True),
            ('r', ['--no-legacy-rescale'], True, False),
            ('or', ['--no-legacy-background', '--no-legacy-rescale'], False, False),
        )
        outputs = {}
        for name, flags, background, rescale in profiles:
            with self.subTest(profile=name):
                output = self.root / f'python-{name}'
                command = [sys.executable, str(self.repo / 'bt1convert.py'), 'convert',
                           str(source), '--mode', 'legacy', '--out-dir', str(output), *flags]
                run = subprocess.run(command, capture_output=True, text=True, timeout=60)
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                expected, execution = oracle_reduce(
                    [before], self.root / f'fortran-{name}', self.oracle,
                    uncertainty='legacy-linear', background=background, rescale=rescale)
                self.assertEqual(execution['command_flags'],
                                 ([] if name == 'bare' else ['-' + name]) + ['oracle01'])
                actual = declared_gsas((output / 'background.gsas').read_bytes())
                reference = declared_gsas(expected)
                np.testing.assert_array_equal(actual['angles'], reference['angles'])
                np.testing.assert_array_equal(actual['pairs'], reference['pairs'])
                self.assertEqual(actual['padding_pairs'], 0)
                metadata = json.loads((output / 'background.json').read_text())['reduction']
                self.assertEqual(metadata['background'], background)
                self.assertEqual(metadata['rescale'], rescale)
                outputs[name] = actual['pairs']
        self.assertEqual(source.read_bytes(), before)
        if len(outputs) == len(profiles):
            self.assertFalse(np.array_equal(outputs['or'], outputs['r']),
                             'Fixture must distinguish background matching')
            self.assertFalse(np.array_equal(outputs['or'], outputs['o']),
                             'Fixture must distinguish count rescaling')


if __name__ == '__main__':
    unittest.main()
