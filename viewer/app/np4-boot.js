// Start of the page: the incomplete base page is never shown silently.
// Until the interface is fully installed (class np4-ready on the body, set by metrology.mjs) the base page
// (DRAWING, NURBS, «Tolerance») stays hidden and only the start box (#np4Boot) is visible.
// If a module does not load or the start stops, the box says what is wrong in a readable way, and the details go to the
// host log (host-errors.log, route /api/client-log). The base page is shown only with ?debug.
// Classic script (not a module): it runs even if an ES module does not load.
(function(){
  'use strict';
  var body=document.body,debug=new URLSearchParams(location.search).has('debug');
  if(debug)body.classList.add('np-debug');
  var failed=false;
  function log(detail){
    try{fetch('/api/client-log',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(detail)})
      .then(function(r){return r.json();}).then(function(j){var p=document.getElementById('np4BootLog');if(p&&j&&j.log)p.textContent='Details: '+j.log;}).catch(function(){});}catch(e){}
  }
  function fail(text,detail){
    if(body.classList.contains('np4-ready'))return;
    failed=true;body.classList.add('np4-boot-failed');
    var t=document.getElementById('np4BootText');if(t)t.textContent=text;
    var h=document.getElementById('np4BootHint');if(h)h.hidden=false;
    try{console.error('RayPick start:',text,detail||'');}catch(e){}
    log({what:'interface start failed',text:text,detail:detail==null?null:String(detail&&detail.stack||detail),url:location.pathname+location.search,when:new Date().toISOString()});
  }
  window.np4BootFail=fail;
  // a script file (module) that does not load: the error event of the script element is seen only in the capture phase
  window.addEventListener('error',function(e){
    var el=e.target;
    if(el&&el.tagName==='SCRIPT'&&!body.classList.contains('np4-ready'))
      fail('A part of the interface could not be loaded ('+(el.getAttribute('src')||'script')+').','script load error: '+(el.src||''));
    else if(e.error&&!body.classList.contains('np4-ready')&&/\.mjs/.test(String(e.filename||'')))
      fail('The interface could not start: '+(e.message||'script error')+'.',e.error);
  },true);
  // a module with a syntax error or a missing import does not give the event above in all browsers: timed check
  setTimeout(function(){if(!failed&&!body.classList.contains('np4-ready')&&!debug)fail('The interface did not finish loading.','timeout 90 s without np4-ready');},90000);
})();
