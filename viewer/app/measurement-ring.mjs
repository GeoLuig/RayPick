export function selectedRing(record,green,yellow){
    const method=record.primary,point=record.results[method];
    const neutral=(reason)=>({source:method,status:'UNAVAILABLE',Q:null,color:null,reason});
    if(!point?.xyz)return neutral('Select a completed measurement');
    const diagnostics=record.precisionClick?.methods?.[point.precisionKey]?.diagnostics;
    let Q=null,reason='';
    if(Number.isFinite(diagnostics?.indicator_m)){
        Q=diagnostics.indicator_m;reason=diagnostics.fallback?'Local stability at retained R18 depth':'Local fitted-surface dispersion';
    }else if(method==='AT' && point.sigma?.length===3 && point.sigma.every(Number.isFinite)){
        Q=Math.hypot(...point.sigma);reason='Combined coordinate standard deviation of the adjustment';
    }else return neutral('No independent precision estimate for this method');
    if(!Number.isFinite(green)||!Number.isFinite(yellow)||green<0||yellow<green||Q<0)return neutral('Check Ring thresholds and estimate');
    const color=Q<=green?'green':Q<=yellow?'yellow':'red';
    return {source:method,status:'VALID',Q,color,reason,candidateDepth:point.depth};
}
