#!/usr/bin/env python3
"""Offline CIF import differential check using Gemmi 0.7.4, never a runtime dependency.

PYTHONPATH=artifacts/cmpr-crystallography-deps .venv/bin/python tools/validate_cif.py
"""
import argparse
import json
from pathlib import Path
import subprocess
import gemmi

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT/'artifacts/explorer-cif-validation.json')
    args = parser.parse_args()
    if gemmi.__version__ != '0.7.4':
        raise RuntimeError('Use pinned Gemmi 0.7.4')
    text = (ROOT/'browser/space-groups.mjs').read_text()
    groups = json.loads(text.split('export const SPACE_GROUP_DATA = ', 1)[1].rstrip().rstrip(';'))
    fixtures = []
    for group in groups:
        n, choice = group['number'], group['choice']
        if n <= 2:
            cell = [4.3, 5.4, 6.5, 71, 82, 76]
        elif n <= 15:
            axis = next(c for c in choice if c in 'abc')
            cell = [4.3, 5.4, 6.5, 90, 90, 90]
            cell[3+'abc'.index(axis)] = 107
        elif n <= 74:
            cell = [4.3, 5.4, 6.5, 90, 90, 90]
        elif n <= 142:
            cell = [4.3, 4.3, 6.5, 90, 90, 90]
        elif n <= 194:
            cell = [4.3, 4.3, 4.3, 73, 73, 73] if choice == 'R' else [4.3, 4.3, 6.5, 90, 90, 120]
        else:
            cell = [4.3, 4.3, 4.3, 90, 90, 90]
        block = gemmi.cif.Block(f'hall_{group["hall"]}')
        for suffix, value in zip(['length_a','length_b','length_c','angle_alpha','angle_beta','angle_gamma'],cell):
            block.set_pair('_cell_'+suffix, str(value))
        block.set_pair('_space_group_IT_number', str(n))
        block.set_pair('_space_group_name_H-M_alt', gemmi.cif.quote(group['fullSymbol']))
        block.set_pair('_space_group_name_Hall', gemmi.cif.quote(group['hallSymbol']))
        ops = gemmi.symops_from_hall(group['hallSymbol'])
        loop = block.init_loop('_space_group_symop_', ['id','operation_xyz'])
        for i, op in enumerate(ops):
            loop.add_row([str(i+1),gemmi.cif.quote(op.triplet())])
        source = block.as_string()
        roundtrip = gemmi.cif.read_string(source).sole_block()
        assert all(gemmi.cif.as_number(roundtrip.find_value('_cell_'+suffix)) == value
                   for suffix,value in zip(['length_a','length_b','length_c','angle_alpha','angle_beta','angle_gamma'],cell))
        fixtures.append({'hall':group['hall'],'number':n,'cell':cell,'cif':source})
    js = """
import {importCIF} from './browser/cif.mjs';
import {SPACE_GROUPS} from './browser/crystallography.mjs';
let text='';for await(const chunk of process.stdin)text+=chunk;
const result=JSON.parse(text).map(item=>{
 const parsed=importCIF(item.cif,{name:`gemmi-hall-${item.hall}.cif`});
 if(parsed.errors.length||parsed.phases.length!==1)throw Error(JSON.stringify({hall:item.hall,parsed}));
 const phase=parsed.phases[0],resolved=SPACE_GROUPS.find(g=>g.id===phase.spaceGroup);
 return {inputHall:item.hall,outputHall:resolved.hall,number:resolved.number,cell:phase.cell,operations:resolved.operations,warnings:phase.warnings};
});console.log(JSON.stringify(result));
"""
    process = subprocess.run(['node','--input-type=module','-e',js],cwd=ROOT,input=json.dumps(fixtures),text=True,capture_output=True)
    if process.returncode:
        raise RuntimeError(process.stderr)
    actual = json.loads(process.stdout)
    equivalent_labels = []
    operations_checked = 0
    for fixture,result in zip(fixtures,actual):
        assert result['number'] == fixture['number']
        assert result['cell'] == fixture['cell']
        group=groups[fixture['hall']-1]
        oracle=gemmi.symops_from_hall(group['hallSymbol'])
        oracle_keys={tuple(value//24 for row in op.rot for value in row)+tuple(op.tran) for op in oracle}
        assert {tuple(op) for op in result['operations']} == oracle_keys
        operations_checked += len(oracle_keys)
        if result['outputHall'] != fixture['hall']:
            equivalent_labels.append([fixture['hall'],result['outputHall']])
    report={'status':'passed','oracle':'Gemmi 0.7.4','cifBlocks':len(actual),'spaceGroupTypes':len(set(x['number'] for x in actual)),
            'symmetryOperationsCompared':operations_checked,'equivalentSettingLabels':equivalent_labels,
            'checks':['Gemmi CIF writer/readback','actual JavaScript CIF parsing','full symmetry-operation sets','cell preservation','IT-number consistency']}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report,indent=2))


if __name__ == '__main__':
    main()
