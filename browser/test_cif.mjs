import test from 'node:test';
import assert from 'node:assert/strict';
import { importCIF, parseSymmetryOperation, CIF_LIMITS } from './cif.mjs';
const cell = (values = [5,5,5,90,90,90], dotted = false) => ['length_a','length_b','length_c','angle_alpha','angle_beta','angle_gamma'].map((tag,i)=>`_cell${dotted?'.':'_'}${tag} ${values[i]}`).join('\n');
const cif = (extra = "_space_group_name_H-M_alt 'P 1'", values, name='sample') => `data_${name}\n${cell(values)}\n${extra}\n`;
const phase = source => { const result=importCIF(source); assert.deepEqual(result.errors,[]); assert.equal(result.phases.length,1); return result.phases[0]; };
const rejected = (source, pattern) => { const result=importCIF(source); assert.equal(result.phases.length,0); assert.equal(result.errors.length,1); assert.match(result.errors[0].message,pattern); };

test('ordinary CIF imports central cell values, provenance and an explicit positions-only warning',()=>{
  const source=cif("_chemical_name_common 'Test material'\n_space_group_name_H-M_alt 'F m -3 m'", ['3.6000(12)','3.6000(12)','3.6000(12)',90,90,90]);
  const result=importCIF(source,{name:'sample.cif'}), p=result.phases[0];
  assert.deepEqual(result.errors,[]); assert.equal(p.name,'Test material'); assert.equal(p.spaceGroup,'hall:523');
  assert.deepEqual(p.cell,[3.6,3.6,3.6,90,90,90]); assert.equal(p.source.file,'sample.cif');
  assert.equal(p.source.cellTokens[0],'3.6000(12)'); assert.match(p.warnings.join(' '),/uncertainties.*provenance/); assert.match(p.warnings[0],/intensities are not imported/);
});

test('multiple data blocks preserve successful phases and per-block scientific errors',()=>{
  const result=importCIF(cif("_space_group_IT_number 225",undefined,'first')+cif("_space_group_IT_number 231",undefined,'bad')+cif("_space_group_name_H-M_alt 'P -1'",[4,5,6,70,80,90],'third'));
  assert.deepEqual(result.phases.map(p=>p.name),['first','third']); assert.equal(result.errors[0].block,'bad');
});

test('case-insensitive and dotted tags, comments, quoted embedded quotes and semicolon text are parsed',()=>{
  const source=`# header\r\ndata_test\r\n${cell([5,5,5,90,90,90],true)}\n_SPACE_GROUP.NAME_H-M_ALT 'P 1'\n_chemical_name_common\n;A material\nwith several lines\n;\n_note 'a dog's crystal # is text'\nloop_\n_atom_site.label\n_atom_site.type_symbol\n'A one' C # ignored\nB N\n`;
  const p=phase(source); assert.equal(p.name,'A material with several lines'); assert.equal(p.spaceGroup,'hall:1');
});

test('CIF exponents and standard uncertainties are central values, not uncertainty weights',()=>{
  const p=phase(cif(undefined,['5.0(2)e0','5.0e0(2)','+5.0E+0',90,90,90])); assert.equal(p.cell[0],5); assert.equal(p.cell[1],5);
  rejected(cif(undefined,['5(1)e0(2)',5,5,90,90,90]),/finite CIF number/);
});

test('complete nonstandard-axis operations resolve the explicit Hall setting without axis guessing',()=>{
  const operations=`_space_group_IT_number 14\n_space_group_name_H-M_alt 'P 1 1 21/a'\nloop_\n_space_group_symop_id\n_space_group_symop_operation_xyz\n1 'x,y,z'\n2 '-x+1/2,-y,z+1/2'\n3 '-x,-y,-z'\n4 'x+1/2,y,-z+1/2'`;
  const p=phase(cif(operations,[4,5,6,90,90,110])); assert.equal(p.spaceGroup,'hall:84'); assert.match(p.source.spaceGroupResolution,/complete symmetry operations/);
});

test('conventional short monoclinic symbols and explicit full symbols keep their axes',()=>{
  assert.equal(phase(cif("_symmetry_space_group_name_H-M 'P 21/c'",[4,5,6,90,110,90])).spaceGroup,'hall:81');
  assert.equal(phase(cif("_space_group_name_H-M_alt 'P 21/n'",[4,5,6,90,110,90])).spaceGroup,'hall:82');
  assert.equal(phase(cif("_space_group_name_H-M_alt 'P 1 1 21/a'",[4,5,6,90,90,110])).spaceGroup,'hall:84');
  rejected(cif("_space_group_name_H-M_alt 'P 21/c'",[4,5,6,90,90,110]),/cell parameters conflict/);
});

test('Hall symbols distinguish origin choices; unspecified origin is disclosed',()=>{
  assert.equal(phase(cif("_space_group_name_H-M_alt 'F d -3 m'\n_space_group_name_Hall '-F 4vw 2vw 3'")).spaceGroup,'hall:526');
  const p=phase(cif("_space_group_name_H-M_alt 'F d -3 m'")); assert.equal(p.spaceGroup,'hall:525'); assert.match(p.warnings.join(' '),/Origin choice is unspecified/);
  assert.equal(phase(cif("_space_group_IT_number 227\n_space_group_IT_coordinate_system_code 2")).spaceGroup,'hall:526');
});

test('rhombohedral metric distinguishes H/R axes and explicit contradictory axes reject',()=>{
  const h=phase(cif("_space_group_name_H-M_alt 'R -3 m'",[5,5,12,90,90,120])); assert.equal(h.spaceGroup,'hall:458');
  const r=phase(cif("_space_group_name_H-M_alt 'R -3 m'",[5,5,5,75,75,75])); assert.equal(r.spaceGroup,'hall:459'); assert.match(r.source.spaceGroupResolution,/metric/);
  rejected(cif("_space_group_name_H-M_alt 'R -3 m:H'",[5,5,5,75,75,75]),/cell parameters conflict/);
});

test('ambiguous IT-only settings and unsupported custom origins fail explicitly',()=>{
  rejected(cif('_space_group_IT_number 14',[4,5,6,90,110,90]),/setting is ambiguous/);
  rejected(cif("_space_group_IT_number 1\n_space_group_name_Hall 'P 1 (0 0 1)'"),/Unsupported Hall symbol/);
  rejected(cif("loop_\n_space_group_symop_operation_xyz\n'x,y,z'\n'-x+1/4,-y,-z'"),/custom basis\/origin/);
});

test('conflicting declarations, incomplete operations and duplicate operations are refused',()=>{
  rejected(cif("_space_group_IT_number 225\n_space_group_name_H-M_alt 'P 1'"),/Conflicting/);
  rejected(cif("_space_group_name_Hall '-P 1'\nloop_\n_space_group_symop_operation_xyz\n'x,y,z'"),/Conflicting/);
  rejected(cif("loop_\n_space_group_symop_operation_xyz\n'x,y,z'\n'x,y,z'"),/duplicate operations/);
  rejected(cif("_space_group_name_H-M_alt 'P 1'\n_space_group_symop_operation_xyz '?'"),/needs three|Unsupported/);
});

test('materially inconsistent cells are not silently projected into a space group',()=>{
  rejected(cif("_space_group_name_H-M_alt 'F m -3 m'",[4,5,6,90,90,90]),/cell parameters conflict/);
  const p=phase(cif("_space_group_name_H-M_alt 'F m -3 m'",[5,5.000001,5,90,90,90])); assert.equal(p.cell[1],5); assert.match(p.warnings.join(' '),/rounding tolerance/); assert.equal(p.source.originalCell[1],5.000001);
  rejected(cif(undefined,[5,5,5,10,10,170]),/impossible/);
  rejected(cif(undefined,['?',5,5,90,90,90]),/missing or unknown/);
});

test('syntax errors never expose partially parsed phases',()=>{
  for(const source of [cif()+"_tag 'unterminated",cif()+"_tag\n;unterminated\n",cif()+"loop_\n_a\n_b\n1 2 3",cif()+"_tag\n_other value",cif()+"_cell_length_a 5",cif()+"data_sample\n_note x",cif()+"save_example\n_tag x\nsave_",cif()+"loop_\n_a\nstop_"]) assert.throws(()=>importCIF(source),/CIF/);
  assert.throws(()=>importCIF("_tag before_data"),/expected data_/);
});

test('magnetic/modulated CIF and CIF2 containers do not masquerade as ordinary nuclear phases',()=>{
  rejected(cif("_space_group_name_H-M_alt 'P 1'\n_space_group_magn.name_BNS 'P 1'"),/Magnetic or modulated/);
  rejected(cif("_space_group_name_H-M_alt 'P 1'\n_atom_site_moment.crystalaxis_x 1"),/Magnetic or modulated/);
  assert.throws(()=>importCIF('#\\#CIF_2.0\n'+cif()),/CIF 2.0/);
  assert.throws(()=>importCIF(cif()+"_list [1 2]"),/CIF 2.0/);
});

test('symmetry-operation parser handles rational shifts safely and rejects executable/nonintegral transforms',()=>{
  assert.deepEqual(parseSymmetryOperation('-x+1/2,x-y+1/3,z-1/4'),[-1,0,0,1,-1,0,0,0,1,12,8,18]);
  assert.deepEqual(parseSymmetryOperation('x+1,y-.5,z+2/3'),[1,0,0,0,1,0,0,0,1,0,12,16]);
  for(const bad of ['x,y,alert(1)','x/2,y,z','x+1/5,y,z','x+1/0,y,z','x,x,z','x++1/2,y,z']) assert.throws(()=>parseSymmetryOperation(bad));
  const result=phase(cif("_chemical_name_common '<script>alert(1)</script>'\n_space_group_name_H-M_alt 'P 1'")); assert.equal(result.name,'<script>alert(1)</script>');
});

test('size, block and operation limits are explicit',()=>{
  assert.throws(()=>importCIF('x'.repeat(CIF_LIMITS.characters+1)),/4 MiB/);
  assert.throws(()=>importCIF(Array.from({length:17},(_,i)=>cif(undefined,undefined,`b${i}`)).join('')),/16 data blocks/);
  rejected(cif('loop_\n_space_group_symop_operation_xyz\n'+Array(193).fill("'x,y,z'").join('\n')),/1–192/);
});
