// Self-contained, read-only evidence views. The report is data, never markup.
const style = `
*{box-sizing:border-box}
:root{--canvas:#f6f5ed;--paper:#fffef8;--ink:#202c29;--muted:#5c6660;--line:#dedfd5;--accent:#006b57;--tint:#d5ede1;--bar:#288777;--warm:#b54b23}
body{margin:0;background:var(--canvas);color:var(--ink);font:15px/1.52 system-ui,-apple-system,sans-serif;font-variant-numeric:tabular-nums}
.workflow{--accent:#54459e;--tint:#e6e2fb;--bar:#7663ca}
h1,h2,h3,p,pre,figure{margin:0}
h1,h2,h3{line-height:1.06;font-weight:500;letter-spacing:-.04em}
h1,h2,.big{font-family:Georgia,'Times New Roman',serif}
h1{font-size:clamp(40px,6vw,76px);margin:.16em 0 .18em}
h2{font-size:clamp(28px,3vw,39px)}
h3{font-size:21px}
p,small{color:var(--muted)}
small,.hint{font-size:13px}
a{color:var(--accent);text-underline-offset:4px}
a:hover{text-decoration:underline}
button,a,input{touch-action:manipulation}
button{display:inline-flex;gap:7px;align-items:center;justify-content:center;font:inherit;font-weight:550;font-size:14px;padding:9px 16px;border:1px solid var(--line);background:var(--paper);color:var(--ink);border-radius:30px;cursor:pointer}
button:hover:not(:disabled),.nav a:hover{background:var(--tint);color:var(--accent)}
button:disabled{opacity:.45;cursor:default}
button[aria-pressed=true],button.primary{background:var(--accent);border-color:var(--accent);color:white}
:focus-visible{outline:3px solid var(--warm);outline-offset:3px}
header{border-bottom:1px solid var(--line)}
.wrap{width:min(1120px,92%);margin:auto}
.row,.nav,.brand,.controls,.switches,.ledger,.legend{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.row{justify-content:space-between}
.brand{font-weight:680;color:var(--ink);letter-spacing:-.04em;font-size:20px;text-decoration:none;gap:9px}
.brand svg{height:28px;width:36px;color:var(--accent)}
.nav{gap:5px}
.nav a{padding:9px 16px;color:var(--muted);font-size:14px;font-weight:550;text-decoration:none;border-radius:24px}
.nav a[aria-current]{color:var(--accent);background:var(--tint)}
header .wrap{min-height:74px}
.hero{padding:42px 0 32px}
.hero p{max-width:710px;font-size:17px}
.kicker,code,.mono,pre,.metric span,.legend{font-family:ui-monospace,'SFMono-Regular',Consolas,monospace}
.kicker,.metric span,.legend{font-size:11px;font-weight:600;letter-spacing:.085em;text-transform:uppercase;color:var(--accent)}
.kicker{display:flex;gap:10px;align-items:center}
.kicker:before{content:'';display:inline-block;width:26px;height:2px;background:currentColor}
.panel{padding:26px 30px;border:1px solid var(--line);border-radius:20px;background:var(--paper);margin-bottom:20px;box-shadow:0 5px 14px #1e382c04;min-width:0}
.switches{gap:5px;border-radius:30px;background:var(--canvas);padding:4px}
.switches button{border:0;background:transparent;font-size:13px;padding:8px 14px}
.switches button[aria-pressed=true]{background:var(--accent);color:white}
.controls{gap:8px}
.rule{margin:22px 0;height:1px;background:var(--line)}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:16px}
.metric{border-left:1px solid var(--line);padding-left:20px}
.metric:first-child{padding-left:0;border:0}
.metric span{display:block;color:var(--muted);letter-spacing:.04em}
.metric strong,.big{display:block;font-size:clamp(27px,3.1vw,42px);font-weight:500;letter-spacing:-.05em;line-height:1.17;margin:6px 0 2px}
.metric:first-child strong,.big{color:var(--accent)}
.chart{display:block;width:100%;height:235px;overflow:visible;margin-top:9px}
.chart text{font:11px ui-monospace,monospace;fill:var(--muted)}
.legend{font-size:11px;font-weight:500;letter-spacing:.02em;color:var(--muted);gap:18px}
.legend span{display:inline-flex;gap:7px;align-items:center}
.legend i{width:10px;height:10px;background:var(--bar);border-radius:3px}
.legend span+span i{background:var(--warm)}
#hist{margin:24px 0 14px}
.range{display:flex;gap:18px;align-items:center;padding:15px 18px;border-radius:14px;background:var(--canvas)}
.range input{min-width:50px;flex:1;accent-color:var(--accent);cursor:pointer}
.range label{font-size:13px}
.range output{font-weight:650;font-size:15px;color:var(--accent)}
.range button{padding:5px 12px;font-size:13px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}
.grid .panel{display:flex;flex-direction:column;gap:16px}
.ledger{padding:9px 0;border-bottom:1px solid var(--line);font-size:14px;justify-content:space-between;color:var(--muted);gap:6px}
.ledger b{font-weight:580;color:var(--ink)}
.ledger:last-child{border-bottom:0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#202c29;color:#f2f4e9;padding:18px;border-radius:12px;font-size:13px;line-height:1.62}
pre::selection{color:var(--ink);background:#e2efa6}
pre.sql{color:#d8f5d0;margin-top:16px;min-height:122px}
#command{margin:15px 0 10px}
.timeline{display:grid;grid-template-columns:repeat(5,1fr);gap:7px;margin:22px 0}
.timeline button{flex-direction:column;padding:14px 6px;gap:4px;font-size:14px;border-radius:12px}
.timeline button span{font:12px ui-monospace,monospace}
.timeline button[aria-pressed=true]{background:var(--tint);color:var(--accent);border-color:var(--accent)}
.timeline button[data-step="2"][aria-pressed=true]{color:#923919;background:#fbe9db;border-color:var(--warm)}
.detail{display:grid;grid-template-columns:1fr 1.2fr;gap:30px}
.detail p{margin-top:15px}
.detail .kicker{margin-bottom:10px}
.trace{background:var(--canvas);padding:16px 22px;border-radius:14px}
.trace small{display:block;margin-top:12px}
.trace .ledger b{font-family:ui-monospace,monospace;color:var(--accent)}
.note{padding:15px 19px;border-radius:12px;background:var(--tint);color:var(--accent);font-size:14px}
footer{padding:8px 0 42px}
[hidden]{display:none!important}
@media(max-width:850px){.hero{padding:30px 0 23px}.panel{padding:22px}.stats{grid-template-columns:1fr 1fr}.metric:nth-child(odd){border:0;padding-left:0}.grid,.detail{grid-template-columns:1fr;gap:0}.detail{gap:20px}.chart{height:205px}.range{flex-wrap:wrap;gap:10px}.range .controls{width:100%}.row{gap:13px}.timeline button{font-size:12px}}
@media(max-width:560px){header .wrap{min-height:64px}.brand{font-size:17px;gap:4px}.brand svg{width:24px}.nav a{font-size:13px;padding:7px 9px}.nav{gap:0}.hero p{font-size:15px}.panel{padding:17px;border-radius:16px}.metric span,.kicker{font-size:10px}.metric small,.hint{font-size:12px}.metric{padding-left:10px}.stats{gap:15px 6px}.switches{gap:2px}.switches button{font-size:12px;padding:8px 11px}.range{padding:12px}.chart{height:188px}.legend{font-size:10px;gap:12px}.timeline{gap:3px}.timeline button{font-size:11px;padding:9px 1px;border-radius:8px}.ledger{font-size:13px}.trace{padding:15px}.rule{margin:17px 0}.controls button{padding:8px 11px}.big{font-size:32px}}
`;

const metrics = (entries) => '<div class="stats">' + entries.map(([label, id]) =>
  `<div class="metric"><span id="${id}Label">${label}</span><strong id="${id}">—</strong><small id="${id}Hint"></small></div>`
).join('') + '</div>';
const ledger = (entries) => '<div>' + entries.map(([label,id]) =>
  `<div class="ledger"><span>${label}</span><b id="${id}">—</b></div>`
).join('') + '</div>';
const empty = `<div class="panel" id="empty"><h2>Waiting for a benchmark</h2>
<p>There’s no complete local run to display. Use the commands below to collect one.</p></div>`;
const gateway = `
${empty}
<section class="panel" hidden id="summary">
  <div class="row">
    <div class="switches" role="group" aria-label="Workload">
      <button data-mode="direct">Direct</button><button data-mode="proxy">Uncached</button><button data-mode="mixed">Mixed cache</button>
    </div>
    <div class="switches" role="group" aria-label="Latency measurement">
      <button data-time="0">First text</button><button data-time="1">Full response</button>
    </div>
  </div>
  <div class="rule"></div>
  ${metrics([['Latency','quantile'],['Requests / sec','speed'],['Cache hit rate','hits'],['Token cost model','cost']])}
  <figure id="hist">
    <figcaption class="row">
      <div class="legend"><span><i></i>Requests</span><span><i></i>Above percentile</span></div>
      <small class="mono" id="sampleSize"></small>
    </figcaption>
    <svg class="chart" id="chart" role="img" aria-label="Latency histogram"></svg>
    <p class="hint mono" id="binInfo"></p>
  </figure>
  <div class="range">
    <label for="pct">Percentile</label><output id="rank" for="pct"></output>
    <input type="range" id="pct" min="1" max="100" value="99">
    <div class="controls" role="group" aria-label="Set percentile">
      <button data-pct="50">P50</button><button data-pct="95">P95</button><button data-pct="99">P99</button>
    </div>
  </div>
</section>
<div class="grid">
  <article class="panel">
    <div class="kicker">Interpretation</div><h2>What changed?</h2>
    <p id="insight" aria-live="polite">Switch between workloads to compare latency with the direct fixture.</p>
    <p class="hint">Each trial used a separate closed loop on the same machine. Differences between percentiles include scheduling noise. The mixed workload repeats prompts by design.</p>
    <p class="hint">Token costs assume 32 input and 8 output tokens per provider call at $0.50 and $1.50 per million. Priming, retries, embeddings and infrastructure are excluded. No provider fees were paid.</p>
  </article>
  <article class="panel">
    <div class="kicker">Independent k6 run</div><h2>Traffic ramp</h2>
    <div id="ramp" hidden>${ledger([['HTTP requests','kcount'],['Requests / sec','krate'],['HTTP duration · P99','ktime'],['Failed checks','kfail']])}</div>
    <p id="rampNote">No k6 summary is available.</p>
  </article>
</div>
`;
const workflow = `
<section class="panel">
  <div class="row"><h2>Follow one lease</h2><span class="kicker">Illustrative walkthrough</span></div>
  <div class="timeline" role="group" aria-label="Recovery step">
    ${['Submit','Lease','Kill','Reclaim','Commit'].map((title,i)=>`<button data-step="${i}"><span>0${i+1}</span>${title}</button>`).join('')}
  </div>
  <div class="detail">
    <div aria-live="polite"><div id="phase" class="kicker"></div><h2 id="headline"></h2><p id="why"></p></div>
    <div class="trace">
      <div class="kicker">Workflow 1 · trim</div>
      ${ledger([['Step state','state'],['Lease owner','owner'],['Generation','generation'],['Terminal receipts','receipts']])}
      <small>Worker names are illustrative. The final receipt follows the downstream lowercase step.</small>
    </div>
  </div>
  <pre class="sql"><code id="sql"></code></pre>
  <div class="row" style="margin-top:15px">
    <small>Selected SQL fragments from store.go and bench.go</small>
    <div class="controls"><button id="previous">← Back</button><button class="primary" id="next">Next step →</button></div>
  </div>
</section>
${empty}
<section class="panel" id="summary" hidden>
  <div class="row"><h2>Measured recovery</h2><span class="kicker">GitHub Actions</span></div>
  <div class="rule"></div>
  ${metrics([['Kill → reclaim','recovery'],['Workflows / sec','speed'],['Dispatch · P99','dispatch'],['Verified receipts','verified']])}
  <div class="rule"></div>
  <p id="run"></p>
  <div style="margin-top:12px">${ledger([['Dropped workflows','dropped'],['Duplicate terminal receipts','duplicates'],['Dead workflows','dead'],['Lost attempts retried','retried'],['Heartbeats on recovered attempt','beats']])}</div>
</section>
<div class="grid">
  <article class="panel"><div class="kicker">Scheduling</div><h2>Why wait for expiry?</h2>
    <p>Postgres cannot distinguish a dead worker from a slow one. Short leases reduce recovery time but increase duplicate work during stalls. Heartbeats give healthy workers more time.</p>
    <p class="hint">Dispatch measures availability to first claim for load steps. Recovery measures the database timestamp just before SIGKILL to the next claim of the victim. The benchmark records one kill.</p>
  </article>
  <article class="panel"><div class="kicker">Correctness</div><h2>What can repeat?</h2>
    <p>Execution is at least once. The completion transaction checks the current lease owner, generation and expiry before advancing children or writing a terminal receipt.</p>
    <p class="hint">A single database receipt cannot guarantee an external side effect happened just once. A payment or email integration still needs its own durable idempotency key.</p>
  </article>
</div>
`;


const common = `
'use strict';
const $ = id => document.getElementById(id);
const {report:r, k6} = JSON.parse($('data').textContent);
const set = (id,v) => { $(id).textContent = v };
const fmt = (v,d=0) => v.toLocaleString('en-US',{maximumFractionDigits:d,minimumFractionDigits:d});
const metric = (id,v,hint) => {set(id,v);set(id+'Hint',hint)};
const ready = () => { $('empty').hidden=true; $('summary').hidden=false };
const buttons = (key,fn) => {
  const nodes = Array.from(document.querySelectorAll('[data-'+key+']'));
  nodes.forEach(b=>b.onclick=()=>fn(b.dataset[key]));
  return value => nodes.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset[key]===String(value))));
};
$('copy').onclick=async()=>{
  try {
    await navigator.clipboard.writeText($('command').textContent);
    set('copy','Copied ✓');
  } catch {
    const selection = window.getSelection();
    selection.selectAllChildren($('command'));
    set('copy','Selected · copy manually');
  }
};
`;
const chartCode = `
if(k6){
  $('ramp').hidden=false;
  set('kcount',fmt(k6.count));set('krate',fmt(k6.rate,2));
  set('ktime',fmt(k6.p99,3)+' ms');set('kfail',fmt(k6.fails));
  set('rampNote','The ramp reached 24 virtual users. The rate averages over that ramp. A saturation test would need a separate load sweep.');
}
if(r){
  ready();
  let mode='proxy', time=1;
  const markMode = buttons('mode',v=>{mode=v;draw()});
  const markTime = buttons('time',v=>{time=Number(v);draw()});
  const markPct = buttons('pct',v=>{$('pct').value=v;draw()});
  const series = {};
  let maxMs=0;
  for(const t of r.trials){
    const rows=t.samples_ns_first_complete_hit;
    series[t.mode]=[0,1].map(i=>rows.map(s=>s[i]/1e6).sort((a,b)=>a-b));
    maxMs=Math.max(maxMs,series[t.mode][1].at(-1));
  }
  const ceiling=Math.ceil(maxMs/5)*5;
  const graph=$('chart');
  function draw(){
    const p=Number($('pct').value);
    markMode(mode);markTime(time);markPct(p);set('rank','P'+p);
    const t=r.trials.find(t=>t.mode===mode), values=series[mode][time], n=values.length;
    const quantile=a=>a[Math.ceil(p*a.length/100)-1], cut=quantile(values);
    const baseline=quantile(series.direct[time]), extra=cut-baseline;
    const tail=values.filter(v=>v>cut).length;
    const label=time?'Full response':'First text';
    set('quantileLabel',label+' · P'+p);
    metric('quantile',fmt(cut,3), 'milliseconds');
    metric('speed',fmt(t.requests_s,2),fmt(t.elapsed_s,3)+' s elapsed');
    metric('hits',mode==='direct'?'Bypass':fmt(100*t.hits/n,1)+'%',mode==='direct'?'Fixture only':fmt(t.hits)+' cache hits');
    metric('cost','$'+fmt(t.modeled_usd,4),fmt(t.modeled_token_savings_pct,1)+'% avoided');
    set('sampleSize',fmt(n)+' requests · '+fmt(r.concurrency)+' clients');
    set('insight',mode==='direct'
      ?'This baseline calls the streaming fixture directly. At P'+p+', '+label.toLowerCase()+' took '+fmt(cut,3)+' ms. Switch to Uncached to see the cost of the proxy path.'
      :label+' P'+p+' was '+fmt(Math.abs(extra),3)+' ms '+(extra>=0?'higher':'lower')+' than the direct trial ('+fmt(baseline,3)+' ms). '+(mode==='mixed'?'A hit replays stored events without waiting for generation.':'Each request passed through authentication, admission control and routing.'));
    const w=Math.max(240,graph.clientWidth),h=graph.clientHeight||215;
    const left=36, right=21, top=20, base=h-30, span=w-left-right;
    const count=w<500?30:60, width=span/count;
    const bins=Array.from({length:count},()=>[0,0]);
    for(const value of values)bins[Math.min(count-1,Math.floor(value*count/ceiling))][Number(value>cut)]++;
    const peak=Math.max(...bins.map(([a,b])=>a+b));
    const high=Math.max(4,Math.ceil(peak/4)*4);
    graph.setAttribute('viewBox','0 0 '+w+' '+h);
    graph.setAttribute('aria-label',label+' histogram. P'+p+' at '+fmt(cut,3)+' milliseconds. '+fmt(tail)+' slower requests.');
    graph.replaceChildren();
    const shape=(tag,attrs,text)=>{
      const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
      for(const key in attrs)el.setAttribute(key,attrs[key]);
      if(text!==undefined)el.textContent=text;
      graph.append(el);
      return el;
    };
    for(let i=0;i<=4;i++){
      const y=base-i*(base-top)/4;
      shape('line',{x1:left,x2:w-right,y1:y,y2:y,stroke:'var(--line)','stroke-dasharray':i?'3 4':'0'});
      shape('text',{x:left-8,y:y+4,'text-anchor':'end'},fmt(high*i/4));
    }
    for(let i=0;i<=5;i++){
      shape('text',{x:left+span*i/5,y:h-9,'text-anchor':'middle'},String(ceiling*i/5)+(i===5?' ms':''));
    }
    const normal=()=>set('binInfo',fmt(tail)+' slower than '+fmt(cut,3)+' ms · '+fmt(ceiling/count,2)+' ms per bin');
    normal();
    bins.forEach(([a,b],i)=>{
      const x=left+i*width, unit=(base-top)/high;
      if(a)shape('rect',{x,y:base-unit*a,width:width*.88,height:unit*a,rx:1.6,fill:'var(--bar)'});
      if(b)shape('rect',{x,y:base-unit*(a+b),width:width*.88,height:unit*b,rx:1.6,fill:'var(--warm)'});
      const zone=shape('rect',{x,y:top,width,height:base-top,fill:'transparent'});
      zone.onpointerenter=()=>{
        zone.setAttribute('fill','#120d2212');
        set('binInfo',fmt(i*ceiling/count,2)+'–'+fmt((i+1)*ceiling/count,2)+' ms · '+fmt(a+b)+' requests · '+fmt(b)+' above P'+p);
      };
      zone.onpointerleave=()=>{zone.setAttribute('fill','transparent');normal()};
    });
    const x=left+span*cut/ceiling;
    shape('line',{x1:x,x2:x,y1:top-4,y2:base,stroke:'var(--warm)','stroke-width':1.4,'stroke-dasharray':'4 3','pointer-events':'none'});
    shape('text',{x,y:11,'text-anchor':'middle',style:'fill:var(--warm);font-weight:bold'},'P'+p);
  }
  $('pct').oninput=draw;
  window.addEventListener('resize',draw);
  draw();
}
`;
const workflowCode = `
const steps=[
  ['Admit the plan','A client submits trim followed by lowercase. Replaying the same key and payload returns the existing workflow. Only trim is ready.','ready','—',0,
    "INSERT INTO workflows(request_key,digest,state)\\nVALUES($1,$2,'running')\\nON CONFLICT(request_key) DO NOTHING RETURNING id"],
  ['Claim the first step','Worker A claims the row and renews its lease with heartbeats. Other workers skip the row lock while the claim transaction runs.','leased','Worker A',1,
    'ORDER BY (state=\\'leased\\') DESC, COALESCE(expires_at,available_at), workflow_id,seq\\nLIMIT 1 FOR UPDATE SKIP LOCKED'],
  ['Kill the worker','After a heartbeat and concurrent submissions, the harness checks the lease and sends SIGKILL. The process disappears. Postgres still shows the last recorded owner until another worker reclaims the expired lease.','leased','Worker A',1,
    "SELECT clock_timestamp() FROM steps\\nWHERE workflow_id=1 AND seq=0\\n  AND state='leased' AND generation=1"],
  ['Fence the old attempt','After expiry, Worker B takes the step and records the previous attempt as lost. Increasing the generation protects the new attempt even if a stale client retries completion.','leased','Worker B',2,
    "-- Claim predicate and update fragments\\nOR (state='leased' AND expires_at<=statement_timestamp() AND attempts<$3)\\n-- ...\\ngeneration=s.generation+1, attempts=s.attempts+1,"],
  ['Write one receipt','The owner and generation must match an unexpired lease. Completing trim unblocks lowercase. Completing lowercase then writes the terminal value “crash” and finishes the workflow in one transaction.','done','—',2,
    "-- Completion predicate, then the terminal insert\\nWHERE workflow_id=$1 AND seq=$2 AND generation=$3 AND owner=$4\\n  AND state='leased' AND expires_at>clock_timestamp()\\n-- ...\\nINSERT INTO receipts VALUES($1,$2)"]
];
let step=2;
const select=buttons('step',v=>show(Number(v)));
function show(i){
  step=i;select(i);
  const [title,why,state,owner,generation,sql]=steps[i];
  set('phase','Step '+(i+1)+' of '+steps.length);
  set('headline',title);set('why',why);set('sql',sql);
  set('state',state);set('owner',owner);set('generation',generation);set('receipts',Number(i===4));
  $('previous').disabled=i===0;
  set('next',i===4?'Restart ↺':'Next step →');
}
$('previous').onclick=()=>show(Math.max(0,step-1));
$('next').onclick=()=>show((step+1)%steps.length);
show(step);
if(r){
  ready();
  metric('recovery',fmt(r.kill_to_reclaim_ms,2),'ms · '+fmt(r.lease_ms)+' ms lease');
  metric('speed',fmt(r.load_workflows_per_second,2),fmt(r.elapsed_seconds,2)+' s to drain');
  metric('dispatch',fmt(r.p99_ready_to_claim_ms,2),'ms · first claims');
  metric('verified',fmt(r.verified_unique_receipts),fmt(r.steps_completed)+' steps completed');
  set('run',fmt(r.clients)+' clients submitted '+fmt(r.load_workflows)+' load workflows alongside the crash victim. '+fmt(r.surviving_slots)+' worker slots survived the kill.');
  set('dropped',fmt(r.dropped));set('duplicates',fmt(r.duplicate_terminal_receipts));
  set('dead',fmt(r.dead));set('retried',fmt(r.lost_then_retried_attempts));set('beats',fmt(r.recovered_attempt_heartbeats));
}
`;


function pick(input,fields){
  if (!fields.every(k=>Number.isFinite(input?.[k]) && input[k]>=0)) return null;
  return Object.fromEntries(fields.map(k=>[k,input[k]]));
}
function extract(gateway,input){
  if(input?.status!=='passed') return null;
  if(!gateway) return pick(input,['kill_to_reclaim_ms','lease_ms','load_workflows_per_second','elapsed_seconds','p99_ready_to_claim_ms','verified_unique_receipts','steps_completed','clients','load_workflows','surviving_slots','dropped','duplicate_terminal_receipts','dead','lost_then_retried_attempts','recovered_attempt_heartbeats']);
  if(!Array.isArray(input.trials)||!Number.isSafeInteger(input.concurrency))return null;
  const trials=[];
  for(const mode of ['direct','proxy','mixed']){
    const t=input.trials.find(t=>t?.mode===mode);
    const stats=pick(t,['hits','requests_s','elapsed_s','modeled_usd','modeled_token_savings_pct']);
    const rows=t?.samples_ns_first_complete_hit;
    if(!stats||!Array.isArray(rows)||!rows.length||t.requests!==rows.length||
       !rows.every(s=>Array.isArray(s)&&s.length===3&&s.every(Number.isFinite)&&s[0]>0&&s[1]>=s[0]&&[0,1].includes(s[2]))) return null;
    trials.push({mode,...stats,samples_ns_first_complete_hit:rows});
  }
  return {trials,concurrency:input.concurrency};
}

export function page(kind, report=null, k6=null){
  if(!['gateway','workflow'].includes(kind))throw new TypeError('Unknown explorer');
  const g=kind==='gateway';
  const m=k6?.metrics;
  const summary=g?pick({count:m?.http_reqs?.count,rate:m?.http_reqs?.rate,p99:m?.http_req_duration?.['p(99)'],fails:m?.checks?.fails},['count','rate','p99','fails']):null;
  const data=JSON.stringify({report:extract(g,report),k6:summary}).replaceAll('<','\\u003c');
  const title=g?'Inference Gateway':'Flowline';
  const caption=g?'Explore the cost of proxying a stream. Compare first text and full response times across three local trials with a deterministic model fixture.':'What happens when a worker dies mid-job? Step through the lease protocol, then inspect the results from a Go and Postgres crash test on GitHub Actions.';
  const cmd=g?`RATE=100000 BURST=100000 docker compose up --build -d --wait
RATE=100000 BURST=100000 docker compose --profile load run --rm --no-deps load
docker compose down`:`docker compose up --build -d --wait
docker compose --profile proof run --build --rm verify
docker compose down`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Overlap</title><style>${style}</style></head>
<body class="${kind}">
<header><div class="wrap row">
<a href="/" class="brand"><svg viewBox="0 0 36 28" fill="none" stroke="currentColor" stroke-width="2.7" aria-hidden="true"><circle cx="13" cy="14" r="10.5"/><circle cx="23" cy="14" r="10.5"/></svg>Overlap</a>
<nav class="nav"><a href="/gateway" ${g?'aria-current="page"':''}>Gateway</a><a href="/workflow" ${!g?'aria-current="page"':''}>Workflow</a></nav>
</div></header>
<main class="wrap">
<div class="hero"><div class="kicker">${g?'01 / Python + Redis':'02 / Go + Postgres'} · ${g?"Local fixture":"GitHub Actions"}</div>
<h1>${title}</h1><p>${caption}</p></div>
<noscript>Enable JavaScript to explore the recorded benchmark.</noscript>
${g?gateway:workflow}
<section class="panel">
<div class="row"><h2>Run it locally</h2><button id="copy">Copy commands</button></div>
<pre id="command">${cmd}</pre>
<p class="hint">Run in the <code>${kind}</code> directory with Docker Compose v2. ${g?'These commands run the k6 ramp. Use the local fixture only. The Python harness in the README generates the three latency trials.':'The proof profile runs race tests and the crash benchmark. It writes the local report to results/benchmark.json.'} This page displays saved results. The commands start services on your machine.</p>
</section>
</main>
<footer class="wrap row"><a href="/">← Overlap</a><a href="/${g?'workflow':'gateway'}">${g?'Explore workflow recovery':'Explore gateway latency'} →</a></footer>
<script type="application/json" id="data">${data}</script><script>${common}${g?chartCode:workflowCode}</script>
</body></html>`;
}

