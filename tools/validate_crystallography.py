#!/usr/bin/env python3
"""Differentially check the actual browser JS implementation against Gemmi.

Development only: PYTHONPATH=artifacts/cmpr-crystallography-deps .venv/bin/python
  tools/validate_crystallography.py [--output artifacts/explorer-science.json]
Requires Gemmi 0.7.4 and Node; neither is a deployed runtime dependency.
"""
import argparse
import itertools
import json
import math
from pathlib import Path
import subprocess
import time

import gemmi

ROOT = Path(__file__).resolve().parents[1]
JS = """
import { performance } from 'node:perf_hooks';
import { SPACE_GROUPS, calculateReflections, isSystematicallyAbsent } from './browser/crystallography.mjs';
const hkls=[];
for(let h=-4;h<=4;h++) for(let k=-4;k<=4;k++) for(let l=-4;l<=4;l++) if(h||k||l) hkls.push([h,k,l]);
const groups=SPACE_GROUPS.map(group=>{
  const cell = group.choice==='R' ? [4.3,4.3,4.3,73,73,73] : [4.3,5.4,6.5,71,82,76];
  const start=performance.now();
  const result=calculateReflections({spaceGroup:group.id,cell,wavelength:2,minTwoTheta:5,maxTwoTheta:150,includeForbidden:true});
  return {hall:group.hall,hallSymbol:group.hallSymbol,absences:hkls.map(h=>Number(isSystematicallyAbsent(h,group))).join(''),result,milliseconds:performance.now()-start};
});
const start=performance.now();
const stress=calculateReflections({spaceGroup:1,cell:[21,21,21,90,90,90],wavelength:2,minTwoTheta:0,maxTwoTheta:150});
console.log(JSON.stringify({groups,stress:{milliseconds:performance.now()-start,rows:stress.rows.length,candidates:stress.limits.candidates}}));
"""


def close(actual, expected, where):
    if not math.isclose(actual, expected, rel_tol=1e-11, abs_tol=1e-11):
        raise AssertionError(f'{where}: {actual} != {expected}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if gemmi.__version__ != '0.7.4':
        raise RuntimeError('Use pinned Gemmi 0.7.4')
    started = time.monotonic()
    actual = json.loads(subprocess.run(['node', '--input-type=module', '-e', JS], cwd=ROOT,
                                      check=True, capture_output=True, text=True).stdout)
    hkls = [h for h in itertools.product(range(-4, 5), repeat=3) if any(h)]
    # Intentionally enumerate a larger, fixed independent cube for these small
    # cells instead of reusing the browser's calculated reciprocal-space bounds.
    candidates = [h for h in itertools.product(range(-8, 9), repeat=3) if any(h)]
    absence_checks = reflection_checks = 0
    for item in actual['groups']:
        ops = gemmi.symops_from_hall(item['hallSymbol'])
        oracle_absences = ''.join(str(int(ops.is_systematically_absent(h))) for h in hkls)
        if item['absences'] != oracle_absences:
            failures = [h for h, a, b in zip(hkls, item['absences'], oracle_absences) if a != b]
            raise AssertionError(f'JS/Gemmi absences differ for Hall {item["hall"]}: {failures[:5]}')
        absence_checks += len(hkls)
        result = item['result']
        cell = gemmi.UnitCell(*result['cell'])
        wavelength = result['wavelength']
        assert all(edge*2/wavelength < 8 for edge in result['cell'][:3])
        qmin = 2*math.sin(math.radians(5/2))/wavelength
        qmax = 2*math.sin(math.radians(150/2))/wavelength
        expected = {}
        visited = set()
        for hkl in candidates:
            if hkl in visited:
                continue
            d = cell.calculate_d(hkl)
            if not qmin <= 1/d <= qmax:
                continue
            orbit = set()
            for op in ops:
                transformed = tuple(op.apply_to_hkl(hkl))
                orbit.add(transformed)
                orbit.add(tuple(-h for h in transformed))
            visited.update(orbit)
            representative = max(orbit)
            # Check that constraints produce a metric compatible with the
            # actual selected setting, including all alternative monoclinic axes.
            for equivalent in orbit:
                close(cell.calculate_d(equivalent), d, f'metric invariant Hall {item["hall"]}')
            expected[representative] = {'d': d, 'multiplicity': len(orbit),
                                       'allowed': not ops.is_systematically_absent(hkl)}
        rows = {tuple(row['hkl']): row for row in result['rows']}
        if rows.keys() != expected.keys():
            raise AssertionError(f'Incomplete/extra families for Hall {item["hall"]}: missing {expected.keys()-rows.keys()}, extra {rows.keys()-expected.keys()}')
        for hkl, expected_row in expected.items():
            row = rows[hkl]
            where = f'Hall {item["hall"]}, {hkl}'
            close(row['d'], expected_row['d'], where+' d')
            close(row['q'], 2*math.pi/expected_row['d'], where+' Q')
            close(row['twoTheta'], math.degrees(2*math.asin(wavelength/(2*expected_row['d']))), where+' angle')
            assert row['allowed'] == expected_row['allowed'], where+' absence'
            assert row['multiplicity'] == expected_row['multiplicity'], where+' multiplicity'
            reflection_checks += 1
    stress = actual['stress']
    assert stress['rows'] > 15000 and stress['candidates'] < 300000
    assert stress['milliseconds'] < 5000, 'Bounded stress case should remain comfortably below 5 seconds'
    report = {'status': 'passed', 'oracle': f'Gemmi {gemmi.__version__}',
              'hallSettings': len(actual['groups']), 'absenceComparisons': absence_checks,
              'reflectionFamilyComparisons': reflection_checks,
              'checked': ['full-operation systematic absences', 'complete reflection families',
                          'Friedel-inclusive multiplicity', 'metric compatibility with every setting',
                          'd spacing', 'Q', 'Bragg 2theta', 'bounded stress calculation'],
              'maximumPerSettingMilliseconds': max(item['milliseconds'] for item in actual['groups']),
              'stress': stress, 'elapsedSeconds': time.monotonic()-started}
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2)+'\n')
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
