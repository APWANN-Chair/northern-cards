// ---- Attendees (moved here from the cards) ----
let ATT=null,SH={ev:null,checks:{},status:''},POLL=null,ONLINE=null;
const attErr=e=>e.message==='auth'?'Your sign-in has expired. Sign in again at the top of the page.':'Could not load the list. Check your connection and try again.';
// Shared check-in: taps are queued on the phone, sent to the chapter's Google Sheet, and every phone
// re-reads the Sheet every few seconds. With no connection, taps wait in the queue and go when it's back.
function pend(){try{return JSON.parse(stored('apwa-ck-q')||'[]')}catch(_){return[]}}
function setPend(q){store('apwa-ck-q',q.length?JSON.stringify(q):null)}
function isIn(ev,id){
  const q=pend().filter(function(c){return c.event===ev&&c.id===id});
  if(q.length)return q[q.length-1].in;
  const s=SH.ev===ev&&SH.checks[id];return !!(s&&s.in);
}
function whoIn(ev,id){
  if(SH.ev!==ev)return '';
  const s=SH.checks[id];if(!s||!s.in)return '';
  const t=s.at?new Date(s.at).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}):'';
  return 'Checked in'+(s.by?' by '+s.by:'')+(t?' at '+t:'');
}
async function api(body){
  const r=await boardFetch(body&&body.op,body);
  if(r.status===401||r.redirected){checkSignIn(r);const e=new Error('HTTP 401 (session expired)');e.status=401;throw e}
  const t=await r.text();let j;
  try{j=JSON.parse(t)}catch(_){const m=/(?:Error|Exception)[^<]{0,160}/.exec(t.replace(/<[^>]+>/g,' '));throw new Error('HTTP '+r.status+(m?' '+m[0].trim():' (not JSON)'))}
  checkSignIn(r,j);
  if(!j.ok)throw new Error(j.error||'fail');
  j._saved=!!(r.headers&&r.headers.get&&r.headers.get('X-Saved-Copy'));   // set by sw.js when there was no connection
  return j;
}
const clock=t=>new Date(t||Date.now()).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',second:'2-digit'});
// A saved copy never replaces newer ticks this page already has.
function takeChecks(ev,j){
  const at=j.now||new Date().toISOString();
  if(!j._saved||SH.ev!==ev||!(SH.at>at))SH={ev:ev,checks:j.checks||{},at:at};
  SH.status=j._saved?'No connection · showing check-ins from '+clock(SH.at):'Shared check-in · synced '+clock(SH.at);
}
// Walk-ins added on this phone, kept until the shared list has had time to show them: { event, row }.
function walkIns(){try{return JSON.parse(stored('apwa-board-walkins')||'[]')}catch(_){return[]}}
function withWalkIns(ev,rows){
  const waiting=new Set(pend().map(c=>c.id)),all=walkIns(),keep=all.filter(w=>waiting.has(w.row.id)||Date.now()-Date.parse(w.row.created)<10*60000);
  if(keep.length!==all.length)store('apwa-board-walkins',keep.length?JSON.stringify(keep):null);
  return rows.concat(keep.filter(w=>w.event===ev&&!rows.some(r=>r.id===w.row.id)).map(w=>w.row));
}
// Number each registration by when it was made (1 = first to register), once per event.
function numberRows(rows){rows.slice().sort(function(a,b){return String(a.created||'').localeCompare(String(b.created||''))||String(a.id).localeCompare(String(b.id))}).forEach(function(r,i){r.n=i+1})}
// The check-in poll brings the luncheon's registrations too, so someone who just paid shows up without a reload.
function takeRoster(ev,j){
  const now=ATT&&(!j._saved||String(j.now)>String(ATT.updated))&&Array.isArray(j.events)?j.events.find(function(e){return e&&e.id===ev}):null;
  const mine=ATT&&(ATT.events||[]).find(function(e){return e.id===ev});
  if(!now||!mine||!Array.isArray(now.rows))return;
  now.rows=withWalkIns(ev,now.rows);
  numberRows(now.rows);
  const same=JSON.stringify(now.rows)===JSON.stringify(mine.rows);
  ATT.updated=j.now||ATT.updated;
  if(!same){mine.rows=now.rows;store('apwa-att-cache',JSON.stringify(ATT))}
}
let syncing=false;
async function sync(ev,redraw){
  if(syncing)return;
  syncing=true;const q=pend();
  try{
    const j=q.length?await api({op:'set',event:ev,changes:q}):await api({op:'get',event:ev});
    if(q.length)setPend(pend().slice(q.length));
    takeChecks(ev,j);takeRoster(ev,j);
    const left=j._saved?pend().length:0;if(left)SH.status+=' · '+left+' check-in'+(left>1?'s':'')+' waiting to send';
  }catch(e){
    const n=pend().length;
    const expired=e.status===401||/\b401\b/.test(e.message);
    SH.status=expired?'Your sign-in has expired'+(n?' · '+n+' check-in'+(n>1?'s':'')+' preserved offline':'')
      :(navigator.onLine?'Shared check-in: trying again… '+plain(e):'No connection')+(n?' · '+n+' check-in'+(n>1?'s':'')+' waiting to send':'');
  }finally{syncing=false}
  if(redraw)redraw();
}
function stopPoll(){if(POLL){clearInterval(POLL);POLL=null}if(ONLINE){removeEventListener('online',ONLINE);ONLINE=null}}
// Cutoff for the luncheon headcount: 5:00 PM Pacific on the Monday before the event.
function cutoffOf(ev){
  if(!ev||!ev.start)return null;
  const tz='America/Los_Angeles',s=new Date(ev.start);
  const p={};new Intl.DateTimeFormat('en-US',{timeZone:tz,year:'numeric',month:'numeric',day:'numeric',weekday:'short'}).formatToParts(s).forEach(function(x){p[x.type]=x.value});
  const dow=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(p.weekday);
  const back=((dow-1+7)%7)||7;
  const guess=Date.UTC(+p.year,+p.month-1,+p.day-back,17,0,0);
  // shift from UTC to Pacific (handles daylight saving)
  const q={};new Intl.DateTimeFormat('en-US',{timeZone:tz,hourCycle:'h23',year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric'}).formatToParts(new Date(guess)).forEach(function(x){q[x.type]=x.value});
  const asPac=Date.UTC(+q.year,+q.month-1,+q.day,+q.hour,+q.minute);
  return new Date(guess+(guess-asPac));
}
function fmtCut(d){return d.toLocaleString('en-US',{timeZone:'America/Los_Angeles',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}
function mergeAttendeeEvents(apiEvents,metaEvents){
  const byMeta=new Map((Array.isArray(metaEvents)?metaEvents:[]).filter(e=>e&&e.id).map(e=>[e.id,e]));
  const seen=new Set();
  const out=(Array.isArray(apiEvents)?apiEvents:[]).filter(e=>e&&e.id).map(e=>{
    seen.add(e.id);
    const m=byMeta.get(e.id)||{};
    return Object.assign({},e,{
      name:e.name||m.name||'',
      when:e.when||m.when||'',
      start:e.start||m.start||'',
      end:e.end||m.end||'',
      rows:Array.isArray(e.rows)?e.rows:[]
    });
  });
  for(const m of byMeta.values()){
    if(!seen.has(m.id))out.push({id:m.id,name:m.name||'',when:m.when||'',start:m.start||'',end:m.end||'',rows:[]});
  }
  return out;
}
async function loadAttendeesWorker(){
  try{
    const [j,meta]=await Promise.all([
      api({op:'get',event:''}),
      fetch('../events.json',{cache:'no-store'}).then(r=>r.ok?r.json():[]).catch(()=>[])
    ]);
    const data={updated:j.now||new Date().toISOString(),squareAt:j.squareAt||'',events:mergeAttendeeEvents(j.events,meta)};
    if(j.eventId&&j.checks)takeChecks(j.eventId,j);
    try{store('apwa-att-cache',JSON.stringify(data))}catch(_){}
    return data;
  }catch(e){
    if(e.status===401)throw new Error('auth');
    try{
      const cached=JSON.parse(stored('apwa-att-cache')||'null');
      if(cached&&Array.isArray(cached.events))return cached;
    }catch(_){}
    throw e;
  }
}
function showAttendees(){
  stopPoll();
  if(!ATT){
    page('<article class="card att"><div class="role">Board only</div><h1>Attendees</h1><p class="err" id="aerr">Loading…</p></article>');
    loadAttendeesWorker().then(function(d){ATT=d;if(TAB==='attendees')showAttendees()})
    .catch(function(e){
      if(TAB!=='attendees'||!$('#aerr'))return;
      $('#aerr').textContent=attErr(e);
      $('#aerr').insertAdjacentHTML('afterend','<div class="abtn"><button class="act" type="button" id="aretry">Try again</button></div>');
      $('#aretry').onclick=showAttendees;
    });
    return;
  }
  const now=Date.now();
  const evs=ATT.events||[];
  let sel=stored('apwa-att-ev');
  if(!evs.some(function(e){return e.id===sel})){const up=evs.find(function(e){return Date.parse(e.end)>now});sel=(up||evs[0]||{}).id}
  const types=[...new Set(evs.flatMap(function(e){return e.rows.map(function(r){return r.type})}).filter(Boolean))].sort();
  const upd=new Date(ATT.squareAt||ATT.updated).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  page('<article class="card att"><div class="role">Board only · '+(ATT.squareAt?'Square last updated ':'List updated ')+esc(upd)+'</div><h1>Attendees</h1>'
    +(ATT.squareAt&&Date.now()-Date.parse(ATT.squareAt)>3*3600e3&&navigator.onLine!==false?'<div class="notice">Registrations have not updated from Square since '+esc(upd)+'. Newer ones may be missing.</div>':'')
    +(evs.length?'':'<p class="addr">No upcoming events.</p>')
    +'<div class="af"><select id="ae" aria-label="Event">'+evs.map(function(e){return '<option value="'+esc(e.id)+'"'+(e.id===sel?' selected':'')+'>'+esc(e.name)+(e.when?' ('+esc(e.when.split(' · ')[0])+')':'')+'</option>'}).join('')+'</select>'
    +'<input type="search" id="aq" placeholder="Search names, email, dietary" aria-label="Search">'
    +'<select id="at" aria-label="Ticket type"><option value="">All ticket types</option>'+types.map(function(t){return '<option>'+esc(t)+'</option>'}).join('')+'</select>'
    +'<select id="ao" aria-label="Sort"><option value="name">Sort by name</option><option value="reg"'+(stored('apwa-att-sort')==='reg'?' selected':'')+'>Sort by registration order</option></select>'
    +'<label class="chk"><input type="checkbox" id="ac"'+(stored('apwa-att-cut')?' checked':'')+'> <span id="acl">Registered by the Monday 5 PM cutoff only</span></label>'
    +'<label class="chk"><input type="checkbox" id="ad"> Dietary needs only</label>'
    +'<label class="chk"><input type="checkbox" id="an"> Not checked in only</label></div>'
    +(evs.length?'<details class="walk" id="aw"><summary>Add a walk-in</summary><form class="af" id="awf"><label>Name<input type="text" id="awn" maxlength="120" autocomplete="off"></label><label>Email, for the PDH certificate<input type="email" id="awe" maxlength="200" autocomplete="off"></label><button class="act">Add and check in</button><p class="small">Someone who pays through Square shows up on the list by themselves.</p></form></details><p class="small" id="awm" role="status"></p>':'')
    +'<div class="asum" id="asum"></div><div class="asum" id="async"></div><ul id="alist"></ul>'
    +'<div class="abtn"><button class="act" type="button" id="acsv">Download CSV</button></div></article>');
  evs.forEach(function(e){e.rows=withWalkIns(e.id,e.rows);numberRows(e.rows)});
  let drawn=null;
  const curEv=function(){return evs.find(function(e){return e.id===$('#ae').value})||{rows:[],id:''}};
  function list(){
    if(!$('#alist'))return;
    const ev=curEv();
    store('apwa-att-ev',ev.id);
    const q=$('#aq').value.trim().toLowerCase(),t=$('#at').value,d=$('#ad').checked,n=$('#an').checked;
    const cut=cutoffOf(ev),useCut=$('#ac').checked&&cut;
    $('#acl').textContent=cut?'Registered by the cutoff only ('+fmtCut(cut)+')':'Registered by the Monday 5 PM cutoff only';
    const late=function(r){return cut&&r.type!=='Walk-in'&&r.created&&Date.parse(r.created)>cut.getTime()};
    const base=useCut?ev.rows.filter(function(r){return !late(r)}):ev.rows;
    const lateN=cut?ev.rows.filter(late).length:0;
    const rows=base.filter(function(r){
      if(t&&r.type!==t)return false;
      if(d&&!r.dietary)return false;
      if(n&&isIn(ev.id,r.id))return false;
      if(q&&['#'+r.n,r.name,r.extra,r.email,r.dietary,r.buyer,r.other,r.type].join(' ').toLowerCase().indexOf(q.replace(/^#?(\d+)$/,'#$1'))<0)return false;
      return true;
    }).sort($('#ao').value==='reg'?function(a,b){return a.n-b.n}:function(a,b){return a.name.localeCompare(b.name)});
    const seats=base.reduce(function(s,r){return s+r.qty},0);
    const inn=base.filter(function(r){return isIn(ev.id,r.id)}).reduce(function(s,r){return s+r.qty},0);
    const byType={};base.forEach(function(r){byType[r.type||'Other']=(byType[r.type||'Other']||0)+r.qty});
    $('#asum').textContent=(useCut?'By cutoff: ':'')+base.filter(function(r){return !r.guest}).length+' registrations · '+seats+' seats · '+Object.keys(byType).map(function(k){return k+' '+byType[k]}).join(' · ')+' · '+inn+' of '+seats+' checked in'+(rows.length!==base.length?' · showing '+rows.length:'')+(lateN?(useCut?' · '+lateN+' late hidden':' · '+lateN+' after cutoff'):'');
    $('#async').textContent=SH.status||'Shared check-in · connecting…';
    const html=rows.map(function(r){
      const c=isIn(ev.id,r.id),w=c?whoIn(ev.id,r.id):'';
      return '<li'+(c?' class="in"':'')+'><label><input type="checkbox" data-in="'+esc(r.id)+'"'+(c?' checked':'')+' aria-label="Checked in: '+esc(r.name)+'"><div>'
        +'<div class="nm"><span class="rn">#'+r.n+'</span> '+esc(r.name)+(r.qty>1?' <span class="mt">+'+(r.qty-1)+'</span>':'')+'</div>'
        +(r.extra?'<div class="mt">With: '+esc(r.extra)+'</div>':'')
        +(late(r)?'<span class="tag d">After cutoff</span>':'')+(r.type?'<span class="tag">'+esc(r.type)+'</span>':'')+(r.dietary?'<span class="tag d">'+esc(r.dietary)+'</span>':'')
        +((r.paid||r.buyer)?'<div class="mt">'+esc((r.paid?'Paid '+fmtCut(new Date(r.paid)):'Bought')+(r.buyer?' by '+r.buyer:''))+'</div>':'')
        +((r.email||r.phone)?'<div class="mt">'+esc([r.email,r.phone].filter(Boolean).join(' · '))+'</div>':'')
        +(r.other?'<div class="mt">'+esc(r.other)+'</div>':'')
        +(w?'<div class="mt">'+esc(w)+'</div>':'')+'</div></label></li>';
    }).join('')||'<li><div class="mt">Nobody matches.</div></li>';
    if(html!==drawn)$('#alist').innerHTML=drawn=html;   // redrawing every few seconds would swallow a tap
  }
  ['at','ad','an'].forEach(function(id){$('#'+id).addEventListener('change',list)});
  $('#ac').addEventListener('change',function(){store('apwa-att-cut',$('#ac').checked?'1':null);list()});
  $('#ao').addEventListener('change',function(){store('apwa-att-sort',$('#ao').value==='reg'?'reg':null);list()});
  $('#ae').addEventListener('change',function(){SH={ev:null,checks:{},status:''};list();sync(curEv().id,list)});
  $('#aq').addEventListener('input',list);
  $('#alist').addEventListener('change',function(e){
    const id=e.target.dataset.in;if(!id)return;
    const ev=curEv(),r=ev.rows.find(function(x){return x.id===id})||{};
    const q=pend();q.push({event:ev.id,eventName:ev.name,id:id,name:r.name||'',in:e.target.checked,by:'',at:new Date().toISOString()});setPend(q);
    list();sync(ev.id,list);
  });
  if($('#awf'))$('#awf').addEventListener('submit',function(e){
    e.preventDefault();
    const ev=curEv(),name=$('#awn').value.trim().replace(/\s+/g,' '),email=$('#awe').value.trim(),m=$('#awm');
    if(!name){m.textContent='Enter their name.';$('#awn').focus();return}
    if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)){m.textContent='That email address does not look right.';$('#awe').focus();return}
    const twin=ev.rows.find(function(r){return r.name.trim().toLowerCase()===name.toLowerCase()});
    if(twin&&!confirm(twin.name+' is already on the list (#'+twin.n+'). Add another person with the same name?'))return;
    const at=new Date().toISOString(),id='WALK-'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
    store('apwa-board-walkins',JSON.stringify(walkIns().concat({event:ev.id,row:{id:id,name:name,email:email,qty:1,type:'Walk-in',created:at}})));
    const q=pend();q.push({event:ev.id,eventName:ev.name,id:id,name:name,in:true,by:'',at:at,walkIn:{name:name,email:email}});setPend(q);
    ev.rows=withWalkIns(ev.id,ev.rows);numberRows(ev.rows);store('apwa-att-cache',JSON.stringify(ATT));
    $('#awn').value='';$('#awe').value='';m.textContent=name+' is added and checked in.'+(email?'':' Without an email, add one on the PDH Certs tab to send a certificate.');$('#awn').focus();
    list();sync(ev.id,list);
  });
  $('#acsv').addEventListener('click',function(){
    const ev=curEv();
    const cols=['name','extra','qty','type','dietary','buyer','email','phone','other','created','paid'];
    const cell=function(v){v=String(v==null?'':v);if(/^[=+\-@]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"'};
    const csv=[['reg_no'].concat(cols,['checked_in','check_in_note']).join(',')].concat(ev.rows.slice().sort(function(a,b){return a.n-b.n}).map(function(r){return [r.n].concat(cols.map(function(k){return cell(r[k])})).concat([isIn(ev.id,r.id)?'yes':'',cell(whoIn(ev.id,r.id))]).join(',')})).join('\r\n');
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download=(ev.name||'attendees').replace(/[^\w]+/g,'-')+'.csv';a.click();
  });
  list();
  sync(curEv().id,list);
  POLL=setInterval(function(){if(document.visibilityState==='visible'&&$('#alist'))sync(curEv().id,list)},6000);
  ONLINE=function(){if($('#alist'))sync(curEv().id,list)};addEventListener('online',ONLINE);
}

