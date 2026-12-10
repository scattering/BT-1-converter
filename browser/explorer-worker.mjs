import { calculateReflections } from './crystallography.mjs';
self.onmessage = ({ data }) => {
  try { self.postMessage({ id: data.id, result: calculateReflections(data.options) }); }
  catch (error) { self.postMessage({ id: data?.id, error: error instanceof Error ? error.message : String(error) }); }
};
