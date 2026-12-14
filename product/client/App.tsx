'use client';

import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Clock3, Copy, Globe2, History, Link2, LoaderCircle, Minus, Plus, RotateCcw, Sparkles, Users, X } from 'lucide-react';
import { clock, dayLabel, days, initialSlots, label, localZone, shiftDay, wall, year, zones } from './time';
import './styles.css';

declare const __HOSTED__:boolean
const hosted=typeof __HOSTED__!=='undefined' && __HOSTED__
type Answer = 'yes'|'maybe'|'no';
type Participant = {id:string,name:string,answers:Record<string,Answer>};
type Poll = {id:string,title:string,slots:string[],timezone:string,owner:boolean,version:number,finalSlot:string|null,updatedAt:string,participants:Participant[]};
type Snapshot = {viewerId:string,poll:Poll};
type List = {viewerId:string,polls:Poll[],realtime?:'sse'|'poll'};
type Navigate = (id?:string, list?:boolean) => void;
const choices = {yes:'Free',maybe:'Maybe',no:'Busy'};
const values = Object.keys(choices) as Answer[];
const endpoint = (id:string) => '/api/polls/'+encodeURIComponent(id);

class HttpError extends Error {
  constructor(message:string,public status:number){super(message);}
}
async function api<T>(url:string,method='GET',body?:unknown):Promise<T>{
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(),12000);
  try {
    const res = await fetch(url,{method,signal:controller.signal,cache:'no-store',
      headers:body?{'Content-Type':'application/json'}:undefined,
      body:body?JSON.stringify(body):undefined});
    const data = await res.json().catch(()=>null);
    if(!res.ok || !data) throw new HttpError(data?.error || 'Could not load this poll. Try again.',res.status);
    return data;
  } catch(error){
    if(error instanceof HttpError) throw error;
    throw new HttpError('Could not connect. Check your connection and try again.',0);
  } finally {clearTimeout(timer);}
}

function Zone({zone,setZone}:{zone:string,setZone:(value:string)=>void}){
  const names=useMemo(()=>zones(zone),[zone]);
  return <label className="zone"><Globe2 size={17}/>
    <select aria-label="Time zone" value={zone} onChange={e=>setZone(e.target.value)}>
      {names.map(name=><option key={name} value={name}>{name.replace(/_/g,' ')}</option>)}
    </select><ChevronDown size={16}/></label>;
}
function ClockToggle({h24,set}:{h24:boolean,set:(value:boolean)=>void}){
  return <div className="clock-toggle">{[false,true].map(flag=>
    <button type="button" key={String(flag)} aria-pressed={flag===h24} onClick={()=>set(flag)}>{flag?'24h':'12h'}</button>)}</div>;
}
function useColumns(){
  const [cols,set]=useState(7);
  useEffect(()=>{
    const update=()=>set(window.innerWidth<470?3:window.innerWidth<650?4:window.innerWidth<780?5:window.innerWidth<1050&&window.innerWidth>=850?5:7);
    update(); window.addEventListener('resize',update);
    return ()=>window.removeEventListener('resize',update);
  },[]);
  return cols;
}
function Calendar({zone,selected,change,h24,setH24}:{zone:string,selected:string[],change:(values:string[])=>void,h24:boolean,setH24:(v:boolean)=>void}){
  const cols=useColumns();
  const [now,setNow]=useState(Date.now);
  const today=wall(now,zone).day;
  const [start,setStart]=useState(()=>shiftDay(today,1));
  const phase=selected.length ? wall(Date.parse(selected[0]),zone).min%30 : 0;
  const grid = useMemo(()=>days(start,cols,zone,phase),[start,cols,zone,phase]);
  const headers=Array.from({length:cols},(_,i)=>shiftDay(start,i));
  const last=headers[cols-1];
  const finalDay = wall(now+year,zone).day;
  const body=useRef<HTMLDivElement>(null);
  const [focus,setFocus]=useState(20*cols);
  const target=Math.min(focus,48*cols-1);
  function arrow(e:React.KeyboardEvent,index:number){
    const moves:Record<string,number>={ArrowUp:-cols,ArrowDown:cols,ArrowLeft:-1,ArrowRight:1};
    const move=moves[e.key];
    if(!move)return;
    e.preventDefault();
    for(let k=index+move;k>=0&&k<48*cols;k+=move){
      const next=body.current?.querySelector<HTMLButtonElement>('[data-cell="'+k+'"]');
      if(next&&!next.disabled){setFocus(k);next.focus();break;}
    }
  }
  const drag=useRef<null|{add:boolean,visited:Set<string>,values:string[]}>(null);
  useEffect(()=>{
    if(body.current) body.current.scrollTop=(body.current.scrollHeight/48)*17;
    const stop=()=>{drag.current=null};
    window.addEventListener('pointerup',stop);
    window.addEventListener('pointercancel',stop);
    window.addEventListener('blur',stop);
    const id = window.setInterval(()=>setNow(Date.now()),30000);
    return ()=>{window.removeEventListener('pointerup',stop);window.removeEventListener('pointercancel',stop);window.removeEventListener('blur',stop);clearInterval(id);};
  },[]);
  function paint(iso:string){
    const d = drag.current;
    if(!d||d.visited.has(iso)) return;
    d.visited.add(iso);
    if(d.add && !d.values.includes(iso) && d.values.length<48) d.values=[...d.values,iso].sort();
    if(!d.add) d.values=d.values.filter(s=>s!==iso);
    change(d.values);
  }
  function toggle(iso:string){
    change(selected.includes(iso)?selected.filter(s=>s!==iso):selected.length<48?[...selected,iso].sort():selected);
  }
  const period = start.slice(0,7)===last.slice(0,7)?dayLabel(start,{month:'long',year:'numeric'}):
    dayLabel(start,{month:'short',...(start.slice(0,4)!==last.slice(0,4)?{year:'numeric'}:{})})+' – '+dayLabel(last,{month:'short',year:'numeric'});
  return <section className="calendar card" style={{'--cols':cols} as React.CSSProperties} aria-label="Calendar">
    <div className="calendar-head">
      <div className="month-nav">
        <button type="button" className="icon-btn" aria-label="Previous days" disabled={start<=today} onClick={()=>setStart(shiftDay(start,-cols)<today?today:shiftDay(start,-cols))}><ChevronLeft size={19}/></button>
        <button type="button" className="icon-btn" aria-label="Next days" disabled={last>=finalDay} onClick={()=>setStart(shiftDay(start,cols))}><ChevronRight size={19}/></button>
        <h2>{period}</h2>
      </div>
      <button type="button" className="button compact" onClick={()=>setStart(today)}>Today</button>
      <ClockToggle h24={h24} set={setH24}/>
    </div>
    <div className="dates grid"><span><Clock3 size={16}/></span>{headers.map(day=>
      <div key={day} className={day===today?'today':''}><span>{dayLabel(day,{weekday:'short'})}</span><strong>{+day.slice(-2)}</strong></div>)}</div>
    <div className="slots" ref={body} role="group" aria-label="Use arrow keys to move and space to choose a time">
      {Array.from({length:48},(_,i)=>{
        const min=i*30+phase; const time=clock(min,h24);
        return <div className={'grid line '+(i%2?'half':'')} key={i}>
          <span>{i%2===0?time.replace(':00 ',' '):''}</span>
          {headers.map((day,col)=>{
            const cell=i*cols+col;
            const iso=grid.get(day+'/'+min)||'';
            const chosen=selected.includes(iso);
            const blocked=!iso || !chosen&&(Date.parse(iso)<=now+60000||Date.parse(iso)>=now+year);
            const aria=day+' '+time;
            return <button type="button" key={day} disabled={blocked} data-slot={iso}
              data-cell={cell} tabIndex={cell===target?0:-1} onFocus={()=>setFocus(cell)} onKeyDown={e=>arrow(e,cell)}
              aria-label={aria} title={aria} aria-pressed={chosen}
              onClick={e=>{if(e.detail===0||!e.currentTarget.hasAttribute('data-mouse'))toggle(iso);e.currentTarget.removeAttribute('data-mouse');}}
              onPointerDown={e=>{
                if(e.pointerType!=='mouse'||e.button!==0){e.currentTarget.removeAttribute('data-mouse');return;}
                e.preventDefault();e.currentTarget.setAttribute('data-mouse','');
                drag.current={add:!chosen,visited:new Set(),values:selected};paint(iso);
              }}
              onPointerEnter={e=>{if(e.buttons===1&&e.pointerType==='mouse'&&!blocked)paint(iso)}}>
              <span>{chosen?<><Check size={14} strokeWidth={3}/>{time}</>:<Plus size={15}/>}</span>
            </button>;
          })}
        </div>;
      })}
    </div>
    <div className="calendar-foot"><span><i className="square"/>Available to select</span><span><i className="square chosen"/>Selected</span><small>30 min per slot</small></div>
  </section>;
}

function Create({navigate,ready}:{navigate:Navigate,ready:boolean}){
  const [zone,setZone]=useState(localZone);
  const [selected,change]=useState(()=>initialSlots(zone));
  const [h24,setH24]=useState(false);
  const [title,setTitle]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function submit(e:React.FormEvent){
    e.preventDefault();
    if(!title.trim()){setError('Give your poll a title.');return;}
    if(selected.some(slot=>Date.parse(slot)<=Date.now())){setError('Remove past times before publishing.');return;}
    setBusy(true);setError('');
    try {const {poll}=await api<Snapshot>('/api/polls','POST',{title:title.trim(),timezone:zone,slots:selected});navigate(poll.id);}
    catch(ex){setError((ex as Error).message);setBusy(false);}
  }
  return <>
    <div className="heading"><div><h1>Create a poll</h1><p>Pick a few meeting times and share one link with your group.</p></div></div>
    <form className="creator" onSubmit={submit}>
      <section className="card details">
        <h2><CalendarDays size={20}/> Poll details</h2>
        <label className="field">Meeting title<input data-testid="poll-title" maxLength={80} value={title} onChange={e=>setTitle(e.target.value)} placeholder="e.g. Weekly team sync" required/></label>
        <div className="field">Time zone<Zone zone={zone} setZone={setZone}/></div>
        <div className="duration"><Clock3 size={17}/>30-minute meeting</div>
        <div className="divider"/>
        <div className="selection-head"><h3>Selected times <span className="count" aria-live="polite">{selected.length}</span></h3>
          <button type="button" className="link" data-testid="clear-slots" disabled={!selected.length} onClick={()=>change([])}>Clear all</button></div>
        {selected.length===48&&<p className="notice">48 options selected. Remove a time to add another.</p>}
        <div className="selected-list">{selected.map(iso=>{
          const {date,time}=label(iso,zone,h24);
          return <div key={iso}><i/>{date}<strong>{time}</strong><button type="button" className="icon-btn" aria-label={'Remove '+date+' '+time} onClick={()=>change(selected.filter(i=>i!==iso))}><X size={15}/></button></div>;
        })}{!selected.length&&<p className="hint">Select a time on the calendar to get started.</p>}</div>
        <div className="actions">
          {error&&<p role="alert" className="error">{error}</p>}
          <button className="button primary" data-testid="create-poll" disabled={!ready||busy||!selected.length}>{busy?<LoaderCircle className="spin" size={18}/>:<Link2 size={19}/>}Create poll<span className="mobile-count"> · {selected.length} times</span></button>
        </div>
      </section>
      <Calendar zone={zone} h24={h24} setH24={setH24} selected={selected} change={change}/>
    </form>
  </>;
}

function MyPolls({list,navigate}:{list:Poll[],navigate:Navigate}){
  return <><div className="heading"><div><h1>My polls</h1><p>Polls you’ve organized or answered {hosted?'with this account':'on this browser'}.</p></div></div>
    {!list.length?<div className="card empty"><CalendarDays size={36}/><h2>No polls yet</h2><p>Create a poll to start finding a time together.</p>
      <button className="button primary" onClick={()=>navigate()}>Create a poll</button></div>:
    <div className="poll-list">{list.map(p=><button className="card poll-card" key={p.id} onClick={()=>navigate(p.id)}>
      <span className="tile"><CalendarDays size={22}/></span><div><h2>{p.title}</h2>
      <p>{p.owner?'Organizer':'Participant'} · {p.slots.length} options · {p.participants.length} responses</p></div>
      <span className={'status '+(p.finalSlot?'green':'')}>{p.finalSlot?'Scheduled':'Open'}</span><ChevronRight size={20}/></button>)}</div>}
  </>;
}

function Dialog({title,close,children}:{title:string,close:()=>void,children:React.ReactNode}){
  const el=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=el.current!;d.showModal();return ()=>d.close();},[]);
  return <dialog ref={el} aria-labelledby="dialog-title" onCancel={close} onClick={e=>{if(e.target===el.current)close()}}>
    <section><div className="dialog-title"><h2 id="dialog-title">{title}</h2><button className="icon-btn" aria-label="Close" onClick={close}><X size={19}/></button></div>{children}</section>
  </dialog>;
}

type Mutation = {method:'PUT'|'DELETE',path:'/vote'|'/final',body?:unknown};
function Respond({data,mutate,online}:{data:Snapshot,mutate:(m:Mutation)=>Promise<void>,online:boolean}){
  const {poll,viewerId}=data;
  const mine=poll.participants.find(p=>p.id===viewerId);
  const [zone,setZone]=useState(localZone);
  const [name,setName]=useState(mine?.name||'');
  const [answers,setAnswers]=useState<Record<string,Answer>>(mine?.answers||{});
  const [dirty,setDirty]=useState(false);
  const [busy,setBusy]=useState(false);
  const [h24,setH24]=useState(false);
  const [confirm,setConfirm]=useState<{slot:string|null,version:number}|null>(null);
  const [drop,setDrop]=useState(false);
  const [share,setShare]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [expanded,toggle]=useState('');
  const [copied,setCopied]=useState(false);
  const link=window.location.origin+window.location.pathname+'?poll='+encodeURIComponent(poll.id);
  useEffect(()=>{
    if(!dirty) {setName(mine?.name||''); setAnswers(mine?.answers||{});}
  },[dirty,mine]);
  useEffect(()=>{
    if(!copied)return;
    const id=setTimeout(()=>setCopied(false),2400);return ()=>clearTimeout(id);
  },[copied]);
  useEffect(()=>{
    if(!notice)return;
    const id=setTimeout(()=>setNotice(''),4500);return ()=>clearTimeout(id);
  },[notice]);
  async function copy(){
    try {await navigator.clipboard.writeText(link); setCopied(true);}
    catch{setShare(true);}
  }
  async function act(m:Mutation,success:string){
    if(busy)return;
    setConfirm(null);setDrop(false);setError('');setBusy(true);
    try {await mutate(m);setDirty(false);setNotice(success);}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  function submit(e:React.FormEvent){
    e.preventDefault();
    if(!name.trim()){setError('Enter a display name.');return;}
    if(!Object.keys(answers).length){setError('Mark your availability for at least one option.');return;}
    void act({method:'PUT',path:'/vote',body:{name:name.trim(),answers}},'Your availability was saved.');
  }
  function mark(slot:string,v:Answer){
    const next={...answers};
    if(next[slot]===v)delete next[slot];else next[slot]=v;
    setAnswers(next);setDirty(true);setError('');setNotice('');
  }
  const rows = [...poll.slots].sort().map(slot=>{
    const names={yes:[] as string[],maybe:[] as string[],no:[] as string[]};
    for(const person of poll.participants){
      const vote=person.answers[slot]; if(vote)names[vote].push(person.name);
    }
    return {slot,names,yes:names.yes.length,maybe:names.maybe.length,no:names.no.length};
  });
  const best = [...rows].filter(r=>r.yes&&Date.parse(r.slot)>Date.now())
    .sort((a,b)=>b.yes-a.yes||b.maybe-a.maybe||a.no-b.no)[0];
  const current=poll.finalSlot || best?.slot;
  const highlight=current&&label(current,zone,h24,true);
  const confirmTime = confirm?.slot && label(confirm.slot,zone,h24,true);
  return <>
    <div className="heading">
      <div><div className="overline"><span className={'status '+(poll.finalSlot?'green':'')}>{poll.finalSlot?'Scheduled':'Voting open'}</span>
        {poll.owner&&<span>Organizer</span>}</div><h1>{poll.title}</h1>
        <p className="metadata"><Clock3 size={16}/>30 min <Users size={16}/>{poll.participants.length} {poll.participants.length===1?'response':'responses'}</p></div>
      <button className="button primary" data-testid="copy-invite" onClick={copy}>{copied?<Check size={18}/>:<Copy size={18}/>}{copied?'Link copied':'Copy invite link'}</button>
    </div>
    {!online&&<p role="alert" className="notice">Live updates paused. Retrying automatically…</p>}
    {highlight&&<div className="highlight">
      <span className="tile">{poll.finalSlot?<CalendarDays/>:<Sparkles/>}</span><div><h3>{poll.finalSlot?'Meeting confirmed':'Best overlap'}</h3>
        <strong>{highlight.date} · {highlight.time}</strong>
        <p>{zone.replace(/_/g,' ')}{!poll.finalSlot&&best?' · '+best.yes+' of '+poll.participants.length+' free':''}</p></div>
      {poll.finalSlot&&poll.owner&&<button className="button" disabled={busy} data-testid="reopen" onClick={()=>setConfirm({slot:null,version:poll.version})}><RotateCcw size={16}/>Reopen voting</button>}
    </div>}
    <form className="card response" onSubmit={submit}>
      <div className="response-title"><div><h2>{poll.finalSlot?'Group availability':'Your availability'}</h2>
        <p className="hint">{poll.finalSlot?'Voting is closed.':'Choose a response for each time, then save.'}</p></div>
        <div className="zone-clock"><Zone zone={zone} setZone={setZone}/><ClockToggle h24={h24} set={setH24}/></div></div>
      {!poll.finalSlot&&<div className="voter"><label className="field">Your name<input data-testid="voter-name" required disabled={busy} maxLength={40} placeholder="Display name" autoComplete="given-name" value={name} onChange={e=>{setName(e.target.value);setDirty(true)}}/></label>
        <p className="hint">{hosted?'Members with the link can see names and responses. You can edit your vote while signed in.':'Anyone with the link can see names and responses. You can edit your vote from this browser.'}</p></div>}
      <div className="answer-table" data-owner={poll.owner&&!poll.finalSlot}>
        <div className="answer-row columns"><span>Meeting time</span><span>Group availability</span><span>{poll.finalSlot?'Your vote':'Your response'}</span></div>
        {rows.map(r=>{
          const t=label(r.slot,zone,h24,true);
          const n=poll.participants.length;
          const choice=answers[r.slot];
          return <div className={'answer-block '+(r.slot===current?'active':'')} key={r.slot}>
            <div className="answer-row">
              <div className="time-label"><strong>{t.date}</strong><span>{t.time}</span></div>
              <button type="button" className="breakdown" onClick={()=>toggle(expanded===r.slot?'':r.slot)} aria-expanded={expanded===r.slot}>
                <span className="meter">{n>0&&values.map(v=><i key={v} className={v} style={{width:(r.names[v].length/n*100)+'%'}}/>)}</span>
                <span>{n?r.yes+' free · '+r.maybe+' maybe · '+r.no+' busy':'No responses yet'}<ChevronDown size={15}/></span>
              </button>
              {poll.finalSlot?<span>{choice?choices[choice]:'No vote'}</span>:<div className="votes">{values.map(v=>
                <button key={v} className={v} type="button" data-vote={v} aria-label={choices[v]+' '+t.date+' '+t.time} disabled={busy} onClick={()=>mark(r.slot,v)} aria-pressed={choice===v}>
                  {v==='yes'?<Check size={16}/>:v==='maybe'?<Minus size={16}/>:<X size={16}/>}{choices[v]}</button>)}</div>}
              {poll.owner&&!poll.finalSlot&&<button type="button" className="button compact" data-final={r.slot} disabled={busy||Date.parse(r.slot)<=Date.now()} onClick={()=>setConfirm({slot:r.slot,version:poll.version})}>Finalize</button>}
            </div>
            {expanded===r.slot&&<div className="names">{[...values,'missing' as const].map(v=>{
              const people=v==='missing'?poll.participants.filter(person=>!person.answers[r.slot]).map(person=>person.name):r.names[v];
              return people.length?<span key={v}><strong>{v==='missing'?'No answer':choices[v]}</strong> {people.join(', ')}</span>:null;
            })}{!n&&'Share the poll link to collect votes.'}</div>}
          </div>;
        })}
      </div>
      {error&&<p role="alert" className="error">{error}</p>}
      {!poll.finalSlot&&<div className="save-row">{mine&&<button className="link danger" data-testid="delete-vote" type="button" disabled={busy} onClick={()=>setDrop(true)}>Remove my vote</button>}
        <button disabled={busy} className="button primary" data-testid="save-vote">{busy?<LoaderCircle className="spin" size={18}/>:<Check size={18}/>}{mine?'Update availability':'Save availability'}</button></div>}
    </form>
    {notice&&<div className="toast" role="status">{notice}</div>}
    {confirm&&<Dialog title={confirmTime?'Confirm meeting time?':'Reopen voting?'} close={()=>setConfirm(null)}>
      <p>{confirmTime?confirmTime.date+' · '+confirmTime.time+' ('+zone+')':'This will clear the confirmed time and keep existing votes.'}</p>
      {confirmTime&&<p>{dirty?'Your unsaved responses will be discarded. ':''}This closes voting. Share the result with your group separately.</p>}
      <div className="dialog-actions"><button className="button" onClick={()=>setConfirm(null)}>Cancel</button>
        <button className="button primary" data-testid="confirm-final" onClick={()=>act({path:'/final',method:'PUT',body:confirm},confirmTime?'Meeting time saved.':'Voting reopened.')}>{confirmTime?'Confirm time':'Reopen'}</button></div>
    </Dialog>}
    {drop&&<Dialog title="Remove your vote?" close={()=>setDrop(false)}><p>Your name and availability will be removed from this poll.</p><div className="dialog-actions"><button className="button" onClick={()=>setDrop(false)}>Cancel</button><button className="button primary" data-testid="confirm-delete" onClick={()=>act({method:'DELETE',path:'/vote'},'Vote removed.')}>Remove vote</button></div></Dialog>}
    {share&&<Dialog title="Share your poll" close={()=>setShare(false)}><p>Copy this invitation link to send to your group.</p><input aria-label="Invitation link" readOnly value={link} onFocus={e=>e.target.select()} autoFocus/></Dialog>}
  </>;
}

function route(){
  const query=new URLSearchParams(window.location.search);
  return {id:query.get('poll')||'',list:query.get('view')==='polls'};
}
export default function App(){
  const [page,setPage]=useState<ReturnType<typeof route>|null>(null);
  const [index,setIndex]=useState<List|null>(null);
  const [data,setData]=useState<Snapshot|null>(null);
  const [error,setError]=useState('');
  const [help,setHelp]=useState(false);
  const [online,setOnline]=useState(true);
  useEffect(()=>{
    const read=()=>{setPage(route());setError('');setData(null);setIndex(null);window.scrollTo(0,0);};
    read();window.addEventListener('popstate',read);return ()=>window.removeEventListener('popstate',read);
  },[]);
  const navigate:Navigate=(id,list)=>{
    history.pushState(null,'',location.pathname+(id?'?poll='+encodeURIComponent(id):list?'?view=polls':''));
    window.dispatchEvent(new Event('popstate'));
  };
  const update=useCallback((value:Snapshot)=>{
    setData(old=>old&&old.poll.id===value.poll.id&&old.poll.version>value.poll.version?old:value);
  },[]);
  const id=page?.id;
  useEffect(()=>{
    if(!page)return;
    let gone=false,stream:EventSource|undefined,connected=false,pending=false;
    let last=0;
    const refresh=async()=>{
      if(!id||gone||pending)return;
      pending=true;
      try {
        const next=await api<Snapshot>(endpoint(id));
        if(!gone){update(next);last=Date.now();setError('');setOnline(true);}
      } catch(e){
        if(!gone) {setOnline(false);if(!last || (e instanceof HttpError&&e.status===404)) setError((e as Error).message);}
      } finally {pending=false;}
    };
    async function load(){
      try {
        const list=await api<List>('/api/polls');
        if(gone)return;
        setIndex(list);setOnline(true);
        if(!id)return;
        await refresh();
        if(!gone&&last&&list.realtime==='sse'&&typeof EventSource!=='undefined'){
          stream=new EventSource(endpoint(id)+'/events');
          stream.onopen=()=>{connected=true;void refresh();};
          stream.onerror=()=>{connected=false;};
          stream.addEventListener('change',refresh);
        }
      }catch(e){if(!gone)setError((e as Error).message);}
    }
    void load();
    const tick=()=>{if(!document.hidden&&(!connected||Date.now()-last>30000))void refresh();};
    const interval=id?setInterval(tick,4000):undefined;
    window.addEventListener('focus',refresh);
    return ()=>{gone=true;stream?.close();clearInterval(interval);window.removeEventListener('focus',refresh);};
  },[page,id,update]);
  async function mutate(m:Mutation){
    if(!id)return;
    try{
      const next=await api<Snapshot>(endpoint(id)+m.path,m.method,m.body);
      if(route().id===id)update(next);
    } catch(e){
      if(e instanceof HttpError&&e.status===409){
        const next=await api<Snapshot>(endpoint(id));if(route().id===id)update(next);
        throw new Error('This poll changed. Review the latest availability and try again.');
      }
      throw e;
    }
  }
  const creating=page&&!id&&!page.list;
  return <div className="overlap">
    <header><div className="wrap topbar">
      <button className="brand" aria-label="Overlap home" onClick={()=>navigate()}>
        <svg viewBox="0 0 42 40" aria-hidden="true"><rect x="3" y="5" width="26" height="27" rx="7" transform="rotate(-12 16 18)" fill="#a4c5ff"/>
        <rect x="12" y="9" width="28" height="28" rx="7" fill="#265af5"/><path d="M18 19h16M21 14v3M31 14v3M21 26l3 3 7-7" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
        Overlap</button>
      <nav>
        <button className={'nav-button '+(page?.list?'current':'')} data-testid="my-polls" onClick={()=>navigate(undefined,true)}><History size={17}/>My polls</button>
        {!creating&&page&&<button className="button compact" data-testid="new-poll" onClick={()=>navigate()}><Plus size={17}/>New poll</button>}
        <button className="icon-btn help" aria-label="Help" onClick={()=>setHelp(true)}><CircleHelp size={21}/></button>
      </nav>
    </div></header>
    <main className="wrap">
      {error&&<div className="error error-line" role="alert">{error}<button className="link" onClick={()=>{setPage(route());setError('')}}>Retry</button></div>}
      {creating?<Create navigate={navigate} ready={!!index}/>:id&&data?.poll.id===id?<Respond key={id} data={data} mutate={mutate} online={online}/>:page?.list&&index?<MyPolls navigate={navigate} list={index.polls}/>:!error?<div className="loading" role="status"><LoaderCircle className="spin"/>Loading…</div>:<button className="button" onClick={()=>navigate()}><ArrowLeft size={16}/>Create a poll</button>}
    </main>
    {help&&<Dialog title="How Overlap works" close={()=>setHelp(false)}>
      <p>Select or drag across 30-minute times, give your meeting a title and create a poll. Use arrow keys to move and Space to select. Changing time zones keeps the same instants.</p>
      <p>Share the invitation with your group. {hosted?'Each participant needs site access and their own signed-in account.':'Each person can vote from a separate browser.'} The most free votes win. Ties favor more maybe votes, fewer busy votes, then the earliest time.</p>
      <p>{hosted?'Your account lets you edit your vote and manage your polls. Only people with site access and the link can see responses.':'Your session cookie lets you edit your vote and manage polls on this browser. Clearing cookies removes this access. Keep the link private because anyone with it can view responses.'}</p>
      {hosted&&<p>Engineering reports · <a href="/gateway">Inference Gateway</a> · <a href="/workflow">Flowline</a></p>}
      <div className="dialog-actions"><button className="button primary" onClick={()=>setHelp(false)}>Got it</button></div>
    </Dialog>}
  </div>;
}
