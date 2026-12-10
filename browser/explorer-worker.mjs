import { calculateReflections } from './crystallography.mjs';
self.onmessage = ({ data }) => {
  try {
    if(data.phases){
      if(!Array.isArray(data.phases)||!data.phases.length||data.phases.length>8)throw new Error('Calculate between one and eight phases.');
      const phases=data.phases.map(phase=>{
        try{return {id:phase.id,result:calculateReflections({...data.options,spaceGroup:phase.spaceGroup,cell:phase.cell})};}
        catch(error){return {id:phase.id,error:error instanceof Error?error.message:String(error)};}
      });
      self.postMessage({id:data.id,result:{phases}});
    } else self.postMessage({ id: data.id, result: calculateReflections(data.options) });
  } catch (error) { self.postMessage({ id: data?.id, error: error instanceof Error ? error.message : String(error) }); }
};
