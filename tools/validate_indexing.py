#!/usr/bin/env python3
"""Compare the browser's lattice fitter with independent NumPy/Gemmi fits.

Development only; requires Gemmi 0.7.4, NumPy and Node. Example:
PYTHONPATH=artifacts/cmpr-crystallography-deps .venv/bin/python \
  tools/validate_indexing.py --output artifacts/indexing-oracle.json

The reference derives invariant reciprocal metric bases from Gemmi symmetry
operations by SVD; it does not copy the browser's crystal-system basis table.
"""
import argparse
import json
from pathlib import Path
import subprocess
import time

import gemmi
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
JS = r"""
import { SPACE_GROUPS, constrainCell, calculateReflections } from './browser/crystallography.mjs';
import { fitLattice } from './browser/indexing.mjs';
const cases=[];
for(const group of SPACE_GROUPS){
  const trueCell=constrainCell(group.choice==='R'?[4.3,4.3,4.3,73,73,73]:[4.3,5.4,6.5,71,82,76],group);
  const wavelength=1.2;
  const rows=calculateReflections({spaceGroup:group.id,cell:trueCell,wavelength,minTwoTheta:8,maxTwoTheta:140}).rows;
  const assignments=[];
  for(const row of rows){
    if(assignments.some(other=>Math.abs(other.trueAngle-row.twoTheta)<1e-8))continue;
    const i=assignments.length;
    assignments.push({h:row.h,k:row.k,l:row.l,trueAngle:row.twoTheta,
      twoTheta:row.twoTheta+0.004*Math.sin(i*1.71+group.hall),
      ...(group.hall%2===0?{sigmaTwoTheta:0.005+0.002*(i%4)}:{})});
    if(assignments.length===30)break;
  }
  const initialCell=trueCell.map((value,i)=>i<3?value*1.03:value);
  cases.push({hall:group.hall,hallSymbol:group.hallSymbol,trueCell,
    input:{spaceGroup:group.id,cell:initialCell,wavelength,assignments},
    fit:fitLattice({spaceGroup:group.id,cell:initialCell,wavelength,assignments})});
}
console.log(JSON.stringify(cases));
"""


def components(matrix):
    return np.array([matrix[0, 0], matrix[1, 1], matrix[2, 2], matrix[0, 1], matrix[0, 2], matrix[1, 2]])


def matrix_from_components(values):
    a, b, c, d, e, f = values
    return np.array([[a, d, e], [d, b, f], [e, f, c]])


def invariant_basis(operations):
    coordinates = [matrix_from_components(e) for e in np.eye(6)]
    transformations = []
    for operation in operations:
        rotation = np.asarray(operation.rot) / 24
        transformed = np.column_stack([components(rotation @ basis @ rotation.T) for basis in coordinates])
        transformations.append(transformed - np.eye(6))
    constraints = np.concatenate(transformations)
    _, singular, vectors = np.linalg.svd(constraints, full_matrices=False)
    return vectors[singular < 1e-9].T


def to_cell(metric):
    direct = np.linalg.inv(metric)
    lengths = np.sqrt(np.diag(direct))
    alpha = np.degrees(np.arccos(direct[1, 2] / (lengths[1] * lengths[2])))
    beta = np.degrees(np.arccos(direct[0, 2] / (lengths[0] * lengths[2])))
    gamma = np.degrees(np.arccos(direct[0, 1] / (lengths[0] * lengths[1])))
    return np.r_[lengths, alpha, beta, gamma]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if gemmi.__version__ != '0.7.4':
        raise RuntimeError('Use pinned Gemmi 0.7.4')
    started = time.monotonic()
    cases = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', JS], cwd=ROOT, text=True))
    maxima = dict(cellAbsolute=0.0, rmsDegreesAbsolute=0.0)
    observed_count = weighted_count = 0
    for case in cases:
        inputs, fit = case['input'], case['fit']
        ops = gemmi.symops_from_hall(case['hallSymbol'])
        basis = invariant_basis(ops)
        assert basis.shape[1] == fit['parameterCount'], case['hall']
        observations = inputs['assignments']
        hkls = np.array([[p['h'], p['k'], p['l']] for p in observations])
        h, k, l = hkls.T
        design = np.column_stack([h*h, k*k, l*l, 2*h*k, 2*h*l, 2*k*l]) @ basis
        angles = np.array([p['twoTheta'] for p in observations])
        wavelength = inputs['wavelength']
        inverse_d2 = (2*np.sin(np.radians(angles/2))/wavelength)**2
        original_cell = gemmi.UnitCell(*case['trueCell'])
        for observation in observations:
            d = original_cell.calculate_d([observation['h'], observation['k'], observation['l']])
            np.testing.assert_allclose(observation['trueAngle'], np.degrees(2*np.arcsin(wavelength/(2*d))), atol=1e-10, rtol=1e-11)
        if fit['weighted']:
            sigmas = np.array([p['sigmaTwoTheta'] for p in observations])
            propagated = 2*np.pi/180/wavelength**2*np.sin(np.radians(angles))*sigmas
            weights = 1/propagated
            weighted_count += 1
        else:
            weights = np.ones(len(observations))
        parameters, _, rank, _ = np.linalg.lstsq(design*weights[:, None], inverse_d2*weights, rcond=None)
        assert rank == fit['rank'] == basis.shape[1], case['hall']
        metric = matrix_from_components(basis @ parameters)
        expected_cell = to_cell(metric)
        np.testing.assert_allclose(fit['cell'], expected_cell, rtol=1e-10, atol=1e-9, err_msg=f'Hall {case["hall"]}')
        expected_inv_d2 = np.einsum('ij,jk,ik->i', hkls, metric, hkls)
        expected_angles = np.degrees(2*np.arcsin(wavelength*np.sqrt(expected_inv_d2)/2))
        expected_rms = np.sqrt(np.mean((angles-expected_angles)**2))
        np.testing.assert_allclose(fit['rmsDegrees'], expected_rms, atol=1e-9, rtol=1e-8)
        maxima['cellAbsolute'] = max(maxima['cellAbsolute'], float(np.max(np.abs(expected_cell-fit['cell']))))
        maxima['rmsDegreesAbsolute'] = max(maxima['rmsDegreesAbsolute'], abs(float(expected_rms)-fit['rmsDegrees']))
        observed_count += len(observations)
    report = {'status': 'passed', 'spaceGroupSettings': len(cases), 'observations': observed_count,
              'weightedCases': weighted_count, 'unweightedCases': len(cases)-weighted_count,
              'reference': f'NumPy {np.__version__} SVD/lstsq and Gemmi {gemmi.__version__}',
              'basis': 'Independent symmetry-invariant reciprocal metrics derived from full Gemmi operations',
              'objectives': ['equal weights in inverse d squared', 'supplied angular sigmas propagated to inverse d squared'],
              'maximumDifferences': maxima, 'elapsedSeconds': time.monotonic()-started}
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2)+'\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
