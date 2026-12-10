"""Pooling, masks, instrument checks and publication contracts."""
from copy import deepcopy
import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest

import numpy as np

from bt1modern import cli
from bt1modern.combine import sum_datasets
from bt1modern.io import parse_bt1, prepare_bt1, read_raw, write_raw
from bt1modern.reduce import covariance_entry

if __package__:
    from .test_io import synthetic_bt1
else:
    from test_io import synthetic_bt1


class CountSummationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='bt1-sum-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.paths = [self.root/'a.bt1', self.root/'b.bt1']
        for path in self.paths:
            path.write_text(synthetic_bt1(planned=8), encoding='ascii')
        self.datasets = [prepare_bt1(parse_bt1(path), cutoff=1) for path in self.paths]

    def invoke(self, *arguments):
        stdout, stderr = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            code = cli.main(list(map(str, arguments)))
        return code, stdout.getvalue(), stderr.getvalue()

    def convert(self, name, *options, paths=None):
        output = self.root/name
        code, _, error = self.invoke('convert', *(paths or self.paths), '--out-dir', output, *options)
        self.assertEqual(code, 0, error)
        return output

    def test_integer_sum_uses_total_monitor_and_preserves_inputs(self):
        a, b = self.datasets
        b.header['monitor'] = 7000
        b.banks[0].counts *= 3
        before = [deepcopy(d) for d in self.datasets]
        pooled, metadata = sum_datasets(self.datasets, name='sum')
        self.assertEqual(pooled.header['monitor'], 9000)
        np.testing.assert_array_equal(pooled.banks[0].counts, before[0].banks[0].counts*4)
        self.assertEqual(metadata['input_monitors'], [2000, 7000])
        self.assertEqual(metadata['excluded_source_detector_points'], 0)
        for old, current in zip(before, self.datasets):
            self.assertEqual(old.header, current.header)
            for x, y in zip(old.banks, current.banks):
                np.testing.assert_array_equal(x.angles, y.angles)
                np.testing.assert_array_equal(x.counts, y.counts)

    def test_common_cut_and_tail_are_cropped_and_recorded(self):
        self.paths[1].write_text(synthetic_bt1(planned=8, recorded=6, footer=False))
        a = prepare_bt1(parse_bt1(self.paths[0]), cutoff=1.35)
        b = prepare_bt1(parse_bt1(self.paths[1], allow_partial=True), cutoff=1.45)
        pooled, metadata = sum_datasets([a, b], name='sum')
        self.assertEqual(len(pooled.banks[0].counts), 3)
        self.assertEqual(len(pooled.banks[3].counts), 6)
        np.testing.assert_array_equal(pooled.banks[0].counts, a.banks[0].counts[2:5]+b.banks[0].counts)
        first = metadata['banks'][0]
        self.assertEqual(first['members'][0]['excluded_leading_points'], 2)
        self.assertEqual(first['members'][0]['excluded_trailing_points'], 2)
        self.assertEqual(first['members'][1]['requested_cutoff_m4_degrees'], 1.45)
        self.assertEqual(first['members'][0]['original_acquisition_start_index'], 3)
        self.assertTrue(metadata['warnings'])
        self.assertFalse(pooled.header['complete'])

    def test_any_mask_masks_sum_and_masked_overflow_is_not_added(self):
        a, b = self.datasets
        a.banks[0].counts[1] = -999
        b.banks[0].counts[1] = np.iinfo(np.int64).max
        pooled, metadata = sum_datasets([a, b], name='sum')
        self.assertEqual(pooled.banks[0].counts[1], -1)
        self.assertEqual(metadata['banks'][0]['masked_points'], 1)
        self.assertEqual(a.banks[0].counts[1], -999)

    def test_int64_and_monitor_overflow_are_rejected(self):
        a, b = deepcopy(self.datasets)
        a.banks[0].counts[0] = np.iinfo(np.int64).max
        with self.assertRaisesRegex(ValueError, 'overflows int64'):
            sum_datasets([a, b], name='sum')
        for value in (0, -1, float('nan'), float('inf')):
            with self.subTest(monitor=value):
                a, b = deepcopy(self.datasets)
                a.header['monitor'] = value
                with self.assertRaisesRegex(ValueError, 'monitor'):
                    sum_datasets([a, b], name='sum')
        a, b = deepcopy(self.datasets)
        a.header['monitor'] = b.header['monitor'] = 1e308
        with self.assertRaisesRegex(ValueError, 'monitor'):
            sum_datasets([a, b], name='sum')

    def test_full_instrument_and_each_bank_calibration_must_match(self):
        edits = [lambda d:d.header.update(collimation_all=(60,20,15,20)),
                 lambda d:d.header.update(mosaic=(0,0,1)),
                 lambda d:d.header.update(wavelength=2.0778),
                 lambda d:d.header.update(monochromator='GE733'),
                 lambda d:d.header.update(magnetic_field=1),
                 lambda d:setattr(d.banks[-1], 'scale', 2),
                 lambda d:setattr(d.banks[-1], 'zero', .1)]
        for edit in edits:
            a, b = deepcopy(self.datasets)
            edit(b)
            with self.assertRaisesRegex(ValueError, 'matching|calibration'):
                sum_datasets([a, b], name='sum')

    def test_unaligned_or_different_step_and_empty_overlap_rejected(self):
        for shift, multiplier, expected in ((.025,1,'aligned'),(0,2,'step'),(20,1,'common')):
            a, b = deepcopy(self.datasets)
            for bank in b.banks:
                bank.angles = bank.angles[0]+shift+(bank.angles-bank.angles[0])*multiplier
            with self.assertRaisesRegex(ValueError, expected):
                sum_datasets([a, b], name='sum')

    def test_unverifiable_raw_pool_is_rejected_but_one_input_can_pass(self):
        raw_paths = [self.root/f'{i}.raw' for i in (1,2)]
        for d, p in zip(self.datasets, raw_paths):
            write_raw(d, p)
        raw = [read_raw(p) for p in raw_paths]
        with self.assertRaisesRegex(ValueError, 'cannot verify collimation_all'):
            sum_datasets(raw, name='sum')
        pooled, metadata = sum_datasets(raw[:1], name='one')
        np.testing.assert_array_equal(pooled.banks[0].counts, raw[0].banks[0].counts)
        self.assertEqual(metadata['input_count'], 1)

    def test_single_raw_with_one_bank_passes_through_named_combine(self):
        dataset=deepcopy(self.datasets[0])
        dataset.banks=dataset.banks[:1]
        raw=self.root/'one.raw'
        write_raw(dataset,raw)
        separate=self.convert('raw-alone',paths=[raw])
        grouped=self.convert('raw-grouped','--combine','one',paths=[raw])
        self.assertEqual((separate/'one.csv').read_bytes(),(grouped/'one.csv').read_bytes())
        np.testing.assert_array_equal(read_raw(grouped/'one.raw').banks[0].counts,dataset.banks[0].counts)

    def test_default_sum_and_explicit_weighted_have_distinct_count_scale(self):
        summed = self.convert('summed', '--combine', 'combined')
        weighted = self.convert('weighted', '--combine', 'combined', '--combine-method', 'weighted')
        a=np.genfromtxt(summed/'combined.csv',delimiter=',',names=True)
        b=np.genfromtxt(weighted/'combined.csv',delimiter=',',names=True)
        valid=(a['valid']>0)&(b['valid']>0)
        np.testing.assert_allclose(a['intensity'][valid],2*b['intensity'][valid],rtol=1e-12)
        np.testing.assert_allclose(a['sigma'][valid],2*b['sigma'][valid],rtol=1e-12)
        record=json.loads((summed/'combined.json').read_text())
        self.assertEqual(record['combination']['method'],'sum')
        self.assertEqual(record['combination'],record['reduction']['combination'])
        self.assertEqual(record['outputs']['combined.raw']['sha256'],hashlib.sha256((summed/'combined.raw').read_bytes()).hexdigest())
        self.assertTrue((summed/'a.raw').is_file() and (summed/'b.raw').is_file())
        self.assertEqual(len(record['inputs']),2)
        weighted_record=json.loads((weighted/'combined.json').read_text())
        self.assertEqual(weighted_record['combination']['method'],'weighted')
        self.assertIsNone(weighted_record['combination']['prepared_raw_file'])
        self.assertFalse((weighted/'combined.raw').exists())

    def test_pooled_covariance_columns_map_to_both_original_sources(self):
        output=self.convert('covariance','--combine','combined','--covariance',
            '--input-cutoff',str(self.paths[1])+'=1.4')
        with np.load(output/'combined.covariance.npz',allow_pickle=False) as archive:
            metadata=json.loads(str(archive['metadata_json']))
            factor={key:archive[key] for key in ('indptr','indices','data','shape')}
            self.assertIn('pooled',metadata['column_index_definition'])
            block=metadata['column_blocks'][0]
            self.assertEqual(block['observation_kind'],'pooled_count_sum')
            self.assertEqual(len(block['source_membership']),2)
            self.assertEqual(block['source_membership'][0]['original_acquisition_start_index'],2)
            csv=np.genfromtxt(output/'combined.csv',delimiter=',',names=True)
            for index in np.flatnonzero(csv['valid'])[:8]:
                self.assertAlmostEqual(covariance_entry(factor,int(index),int(index)),csv['sigma'][index]**2,places=9)

    def test_single_same_name_is_safe_and_multi_source_name_collision_rejected(self):
        output=self.convert('single','--combine','a',paths=self.paths[:1])
        np.testing.assert_array_equal(read_raw(output/'a.raw').banks[0].counts,self.datasets[0].banks[0].counts)
        code,_,error=self.invoke('convert',*self.paths,'--combine','a','--out-dir',self.root/'collision')
        self.assertEqual(code,2,error)
        self.assertIn('collide',error)
        self.assertFalse((self.root/'collision').exists())

    def test_no_raw_suppresses_both_individual_and_pooled_outputs(self):
        output=self.convert('no-raw','--combine','combined','--no-raw')
        self.assertEqual(list(output.glob('*.raw')),[])
        record=json.loads((output/'combined.json').read_text())
        self.assertIsNone(record['combination']['prepared_raw_file'])
        self.assertFalse(any(name.endswith('.raw') for name in record['outputs']))

    def test_partial_default_both_modes_and_strict_option_preserve_source(self):
        source=self.paths[0]
        source.write_text(synthetic_bt1(planned=8,recorded=5,footer=False))
        original=source.read_bytes()
        with self.assertRaisesRegex(ValueError,'Incomplete'):
            parse_bt1(source)
        for mode in ('correct','legacy'):
            output=self.convert(mode+'-partial','--mode',mode,paths=[source])
            record=json.loads((output/'a.json').read_text())
            self.assertEqual(record['inputs'][0]['header']['recorded_points'],5)
            self.assertFalse(record['inputs'][0]['header']['complete'])
            self.assertTrue(any('incomplete' in x for x in record['warnings']))
            code,_,error=self.invoke('convert',source,'--mode',mode,'--require-complete','--out-dir',self.root/(mode+'-strict'))
            self.assertEqual(code,2,error)
            self.assertIn('Incomplete',error)
            self.assertFalse((self.root/(mode+'-strict')).exists())
        self.assertEqual(source.read_bytes(),original)

    def test_interior_gap_rejected_even_with_default_partial_acceptance(self):
        self.paths[0].write_text(synthetic_bt1(planned=8).replace('M4= 1.350','M4= 1.375'))
        code,_,error=self.invoke('convert',self.paths[0],'--out-dir',self.root/'bad')
        self.assertEqual(code,2,error)
        self.assertIn('irregular angle',error)

    def test_combine_method_without_combine_and_conflicting_partial_flags_rejected(self):
        code,_,error=self.invoke('convert',self.paths[0],'--combine-method','weighted','--out-dir',self.root/'bad')
        self.assertEqual(code,2,error)
        self.assertIn('requires --combine',error)
        with self.assertRaises(SystemExit),contextlib.redirect_stderr(io.StringIO()):
            cli.main(['convert',str(self.paths[0]),'--allow-partial','--require-complete','--out-dir',str(self.root/'bad')])


if __name__=='__main__':unittest.main()
