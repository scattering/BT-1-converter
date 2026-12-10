import test from 'node:test';
import assert from 'node:assert/strict';

const messages=[];
globalThis.self={postMessage:message=>messages.push(message)};
await import('./explorer-worker.mjs');
const dispatch=data=>{messages.length=0;self.onmessage({data});assert.equal(messages.length,1);return messages[0];};
const options={spaceGroup:'F m -3 m',cell:[3.6,3.6,3.6,90,90,90],wavelength:2,minTwoTheta:5,maxTwoTheta:150};

test('reflection worker retains its single-phase response contract',()=>{
  const result=dispatch({id:42,options});
  assert.equal(result.id,42);assert.equal(result.error,undefined);
  assert.equal(result.result.group.number,225);assert.deepEqual(result.result.rows[0].hkl,[1,1,1]);
});

test('multi-phase worker retains IDs, independent cells and phase-specific errors',()=>{
  const result=dispatch({id:43,options,phases:[
    {id:'fcc',spaceGroup:225,cell:[3.6,3.6,3.6,90,90,90]},
    {id:'bcc',spaceGroup:229,cell:[2.86,2.86,2.86,90,90,90]},
    {id:'bad',spaceGroup:'Unknown',cell:[4,4,4,90,90,90]},
  ]});
  assert.equal(result.id,43);assert.equal(result.error,undefined);
  const [fcc,bcc,bad]=result.result.phases;
  assert.equal(fcc.id,'fcc');assert.equal(bcc.id,'bcc');assert.equal(bad.id,'bad');
  assert.deepEqual(fcc.result.cell,[3.6,3.6,3.6,90,90,90]);
  assert.deepEqual(bcc.result.cell,[2.86,2.86,2.86,90,90,90]);
  assert.deepEqual(bcc.result.rows[0].hkl,[1,1,0]);
  assert.match(bad.error,/Unknown space group/);
});

test('multi-phase worker rejects malformed and excessive batches',()=>{
  for(const phases of [[],{},Array.from({length:9},()=>({id:'x',...options}))]){
    const result=dispatch({id:44,options,phases});assert.equal(result.id,44);assert.match(result.error,/one and eight phases/);
  }
});
