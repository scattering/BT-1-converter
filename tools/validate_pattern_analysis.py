#!/usr/bin/env python3
"""Independent NumPy matrix checks for browser pattern differences and ROI integrals."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess

import numpy as np

ROOT = Path(__file__).resolve().parents[1]


def pattern(rng, x, name):
    n = len(x)
    valid = rng.random(n) > 0.12
    breaks = rng.random(n) < 0.08
    breaks[0] = False
    return dict(id=name, name=name, angles=x.tolist(), intensity=rng.normal(20, 50, n).tolist(),
                sigma=rng.uniform(0.5, 10, n).tolist(), valid=valid.tolist(),
                breakBefore=breaks.tolist(), wavelength=2.0777,
                sourceIds=[name], sourceIdentityComplete=True)


def reference(a, b, scale, alignment):
    x, z = np.array(a['angles']), np.array(b['angles'])
    # Each row of W is an explicit linear combination of original B observations.
    w = np.zeros((len(x), len(z)))
    available = np.zeros(len(x), dtype=bool)
    for i, angle in enumerate(x):
        exact = np.flatnonzero(np.abs(z - angle) <= 1e-7)
        if len(exact):
            j = int(exact[0])
            if b['valid'][j]:
                w[i, j] = 1
                available[i] = True
        elif alignment == 'linear':
            right = int(np.searchsorted(z, angle))
            if 0 < right < len(z) and all(b['valid'][right-1:right+1]) and not b['breakBefore'][right]:
                fraction = (angle-z[right-1])/(z[right]-z[right-1])
                w[i, right-1:right+1] = [1-fraction, fraction]
                available[i] = True
    valid = np.array(a['valid']) & available
    y = np.array(a['intensity']) - scale * w @ np.array(b['intensity'])
    covariance = np.diag(np.square(a['sigma'])) + scale**2 * (w * np.square(b['sigma'])) @ w.T
    return valid, y, np.sqrt(np.diag(covariance))


def region_reference(a):
    x = np.array(a['angles'])
    weights = np.zeros(len(x))
    covered = 0.0
    for i, width in enumerate(np.diff(x)):
        if a['valid'][i] and a['valid'][i+1] and not a['breakBefore'][i+1]:
            weights[i:i+2] += width/2
            covered += width
    return float(weights @ a['intensity']), float(np.linalg.norm(weights*np.array(a['sigma']))), covered


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--cases', type=int, default=100)
    args = parser.parse_args()
    if not 1 <= args.cases <= 1000:
        parser.error('--cases must be 1–1000')
    rng = np.random.default_rng(20261210)
    cases = []
    for index in range(args.cases):
        x = np.cumsum(rng.uniform(0.03, 0.2, int(rng.integers(30, 80))))+20
        z = x.copy() if index % 3 == 0 else x + 0.017
        a, b = pattern(rng, x, f'a-{index}'), pattern(rng, z, f'b-{index}')
        cases.append(dict(a=a, b=b, scale=float(rng.uniform(0.1, 3))))
    javascript = """
import fs from 'node:fs';
import {differencePattern,summarizeRegion} from './browser/pattern-analysis.mjs';
const cases=JSON.parse(fs.readFileSync(0,'utf8'));
console.log(JSON.stringify(cases.map(({a,b,scale})=>({
  differences:Object.fromEntries(['exact','linear'].map(alignment=>{
    try{return [alignment,differencePattern(a,b,{scale,alignment})];}
    catch(error){return [alignment,{error:error.message}];}
  })),
  region:summarizeRegion(a,{minTwoTheta:a.angles[0],maxTwoTheta:a.angles.at(-1)})
}))));
"""
    result = subprocess.run(['node', '--input-type=module', '-e', javascript], input=json.dumps(cases),
                            text=True, capture_output=True, cwd=ROOT, check=True)
    actual = json.loads(result.stdout)
    max_y = max_sigma = max_integral = 0.0
    comparisons = masks = 0
    for case, got in zip(cases, actual, strict=True):
        for alignment in ['exact', 'linear']:
            valid, y, sigma = reference(**case, alignment=alignment)
            value = got['differences'][alignment]
            if not valid.any() and 'error' in value:
                continue
            assert 'error' not in value, value
            np.testing.assert_array_equal(value['valid'], valid)
            ys, ss = np.array(value['intensity'])[valid], np.array(value['sigma'])[valid]
            np.testing.assert_allclose(ys, y[valid], rtol=2e-13, atol=2e-12)
            np.testing.assert_allclose(ss, sigma[valid], rtol=2e-13, atol=2e-12)
            max_y = max(max_y, float(np.max(np.abs(ys-y[valid]), initial=0)))
            max_sigma = max(max_sigma, float(np.max(np.abs(ss-sigma[valid]), initial=0)))
            comparisons += int(valid.sum())
            masks += len(valid)
        integral, sigma_integral, covered = region_reference(case['a'])
        region = got['region']
        np.testing.assert_allclose([region['integral'], region['sigmaIntegral'], region['coveredDegrees']],
                                   [integral, sigma_integral, covered], rtol=2e-13, atol=2e-12)
        max_integral = max(max_integral, abs(region['integral']-integral))
    report = dict(cases=args.cases, differenceComparisons=comparisons, validityChecks=masks,
                  regionComparisons=args.cases, maxIntensityError=max_y, maxSigmaError=max_sigma,
                  maxIntegralError=max_integral,
                  reference='NumPy explicit interpolation matrices and covariance; trapezoid weight vectors',
                  seed=20261210)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2)+'\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
