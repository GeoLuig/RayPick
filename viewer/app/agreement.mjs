// Agreement of the other methods with the LRP. No DOM: it also runs in Node.
// Definition of Table 4 of the article: number of the other methods whose depth along the clicked ray is within epsilon of the
// depth of the LRP. The reference is not used and no point changes.
export const AGREE_METHODS=['S','SE','MedianDepth','Centres','AT'];
export const MIN_METHODS=3;
// methods: {key:{status,depth,failure}} of one click (the LRP included, key "Nuovo picker"); returns null when there is nothing to say.
//  - not run or still waiting: not counted;  - error of the program or interrupted: not counted;  - no point: counted, does not agree.
export function agreement(methods,epsilon){
  const lrp=methods?.['Nuovo picker'];
  if(lrp?.status!=='VALID'||!Number.isFinite(lrp.depth)||!(epsilon>0))return null;
  let agree=0,computed=0;
  for(const k of AGREE_METHODS){
    const q=methods[k];if(!q||['NOT_RUN','QUEUED','PENDING'].includes(q.status)||['program','interrupted'].includes(q.failure))continue;
    computed++;if(q.status==='VALID'&&Number.isFinite(q.depth)&&Math.abs(q.depth-lrp.depth)<=epsilon)agree++;
  }
  return {agree,computed,shown:computed>=MIN_METHODS};
}
