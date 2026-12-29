// ---- Headcount (#headcount) & Social Promo (#promo) ----
const safeUrl=u=>{const s=String(u||'').trim();if(!s||/[\s"'<>]/.test(s))return '';return /^(?:https?:\/\/|\/|\.\.?\/)/i.test(s)?s:''};
async function copyText(txt){
  if(navigator.clipboard&&navigator.clipboard.writeText){
    try{await navigator.clipboard.writeText(txt);return true}catch(_){}
  }
  const ta=document.createElement('textarea');
  ta.value=txt;ta.setAttribute('readonly','');ta.style.cssText='position:fixed;opacity:0;left:-9999px';
  document.body.appendChild(ta);ta.select();
  let ok=false;try{ok=document.execCommand('copy')}catch(_){}
  document.body.removeChild(ta);
  return ok;
}
function pacParts(iso){
  if(!iso)return null;
  const d=new Date(iso);if(isNaN(d.getTime()))return null;
  const p={};
  new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).formatToParts(d).forEach(x=>{p[x.type]=x.value});
  return p;
}
function isoToPacInput(iso){
  const p=pacParts(iso);
  return p?p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute:'';
}
function pacInputToIso(val){
  const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(val||'').trim());
  if(!m)return '';
  const want=Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5]);
  let g=want;
  for(let k=0;k<3;k++){
    const p=pacParts(new Date(g).toISOString());
    g+=want-Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute);
  }
  const dt=new Date(g);
  const p=pacParts(dt.toISOString());
  const utcMs=Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute);
  const offMin=Math.round((utcMs-dt.getTime())/60000);
  const sign=offMin>=0?'+':'-',abs=Math.abs(offMin);
  const hh=String(Math.floor(abs/60)).padStart(2,'0'),mm=String(abs%60).padStart(2,'0');
  return m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5]+':00'+sign+hh+':'+mm;
}
function fmtPacFull(iso){
  if(!iso)return '';
  const d=new Date(iso);if(isNaN(d.getTime()))return String(iso);
  return d.toLocaleString('en-US',{timeZone:'America/Los_Angeles',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' PT';
}
function hcCalc(st){
  const paid=Math.max(0,Number(st&&st.paidSeats||0));
  const paidSet=new Set(((st&&st.paidEmails)||[]).map(x=>String(x||'').trim().toLowerCase()).filter(Boolean));
  let effectiveComps=0,dedupCount=0;
  const rows=((st&&st.adjustments)||[]).map(r=>{
    const rawCnt=r&&(r.count!=null?r.count:r.rawCount);
    const cnt=Math.max(0,Math.floor(Number(rawCnt)||0));
    const em=String(r&&r.email||'').trim().toLowerCase();
    const srvDups=Array.isArray(r&&r.duplicateEmails)?r.duplicateEmails:[];
    const dup=Boolean((em&&paidSet.has(em))||(r&&r.deduped&&!em)||(!r._editedEmail&&srvDups.length>0));
    const eff=dup?Math.max(0,cnt-(srvDups.length||1)):cnt;
    effectiveComps+=eff;
    if(dup&&cnt>0)dedupCount++;
    return Object.assign({},r,{count:cnt,_dup:dup,_eff:eff});
  });
  return {paid,effectiveComps,total:paid+effectiveComps,dedupCount,rows};
}
// The guarantee is booked in tables of 8. fill = open seats that round it up, whatever was filled in before.
function hcTables(calc){
  const filled=calc.rows.filter(r=>r.id==='tables').reduce((s,r)=>s+r._eff,0),need=n=>(8-n%8)%8;
  const tables=Math.ceil(calc.total/8),seats=tables*8,open=seats-calc.total;
  return {tables,seats,open,filled,fill:need(calc.total-filled),text:tables+' table'+(tables===1?'':'s')+' of 8'+(open?' ('+seats+' seats, '+open+' open)':'')};
}
function hcDietary(st,calc){
  const items=[];
  ((st&&st.dietary)||[]).forEach(x=>{
    if(!x)return;
    if(typeof x==='string'){if(x.trim())items.push({text:x.trim(),who:'',src:'Square'})}
    else{
      const txt=String(x.dietary!=null?x.dietary:(x.note!=null?x.note:'')).trim();
      const src=String(x.type||x.source||'Square').trim();
      if(txt&&src!=='comp')items.push({text:txt,who:String(x.name||'').trim(),src:src==='square'?'Square':src});
    }
  });
  (calc&&calc.rows||[]).forEach(r=>{
    const d=String(r.dietary||'').trim();
    if(d&&r._eff>0)items.push({text:d,who:String(r.label||'Comp').trim(),src:'Comp'});
  });
  return items;
}
function hcEmailText(st,calc,full){
  const evName=st.eventName||'Upcoming Luncheon';
  const evDate=st.eventDate||st.eventWhen||'';
  const venue=st.venueName||'Venue';
  const notes=String(st.notes||'').trim();
  const diet=hcDietary(st,calc);
  const lines=['Hello '+(st.venueContact?st.venueContact.trim().split(/\s+/)[0]:venue!=='Venue'?venue+' team':'team')+',','',
    'Final guaranteed headcount for '+evName+(evDate?' ('+evDate+')':'')+':',
    'Final Guaranteed Total: '+calc.total+' ('+calc.paid+' paid + '+calc.effectiveComps+' comps/adjustments)'].concat(calc.total?['Tables: '+hcTables(calc).text]:[]);
  if(full){
    const bt=st.byType||{};
    const btParts=Object.keys(bt).map(k=>k+': '+bt[k]);
    if(btParts.length)lines.push('Ticket breakdown: '+btParts.join(', '));
    const activeAdj=calc.rows.filter(r=>r._eff>0||r.label);
    if(activeAdj.length){
      lines.push('','Comps & adjustments:');
      activeAdj.forEach(r=>lines.push('- '+(r.label||'Adjustment')+': '+r._eff+(r._dup?' (deduped against paid order)':'')));
    }
    lines.push('','Dietary restrictions ('+diet.length+'):');
    if(diet.length)diet.forEach(d=>lines.push('- '+d.text+(d.who?' ('+d.who+')':'')));
    else lines.push('- None reported');
    if(notes)lines.push('','Venue / AV notes:',notes);
  }else{
    if(diet.length){
      const grouped={};
      diet.forEach(d=>{grouped[d.text]=(grouped[d.text]||0)+1});
      lines.push('Dietary ('+diet.length+'): '+Object.keys(grouped).map(k=>grouped[k]>1?grouped[k]+'x '+k:k).join('; '));
    }else lines.push('Dietary: None reported');
    if(notes)lines.push('AV / Notes: '+notes);
  }
  lines.push('','Thank you,','APWA Northern Nevada Branch');
  return lines.join('\n');
}
function hcMailtoHref(st,calc){
  const to=encodeURIComponent(String(st.venueEmail||'').trim());
  const cc=String(st.chairEmail||'').trim();
  const subj='APWA Northern Nevada Luncheon — Final Headcount ('+(st.eventName||'Luncheon')+')';
  let body=hcEmailText(st,calc,false);
  const build=b=>'mailto:'+to+'?'+(cc?'cc='+encodeURIComponent(cc)+'&':'')+'subject='+encodeURIComponent(subj)+'&body='+encodeURIComponent(b);
  let href=build(body);
  while(href.length>=1800&&body.length>80){
    body=body.slice(0,Math.floor(body.length*0.8));
    const cut=body.lastIndexOf('\n');
    body=(cut>40?body.slice(0,cut):body)+'\n(Full details in Board portal)';
    href=build(body);
  }
  return href;
}
function hcNormalize(raw,evFallback){
  const d=(raw&&raw.headcount)?raw.headcount:(raw||{});
  const evs=Array.isArray(raw&&raw.events)?raw.events:(Array.isArray(d.events)?d.events:(evFallback||[]));
  const ev=evs.find(e=>e.id===d.eventId)||evs[0]||{};
  const paidSet=new Set();
  const addPaid=e=>{const s=String(e||'').trim().toLowerCase();if(s)paidSet.add(s)};
  if(Array.isArray(d.paidEmails))d.paidEmails.forEach(addPaid);
  if(Array.isArray(raw&&raw.paidEmails))raw.paidEmails.forEach(addPaid);
  if(Array.isArray(d.duplicateEmails))d.duplicateEmails.forEach(addPaid);
  const rows=Array.isArray(d.rows)?d.rows:(ev.rows||[]);
  if(rows.length){rows.forEach(r=>addPaid(r.email))}
  const paidEmails=[...paidSet];
  let byType=d.byType||d.ticketBreakdown||null;
  if(!byType&&rows.length){byType={};rows.forEach(r=>{const k=r.type||'Ticket';byType[k]=(byType[k]||0)+(Number(r.qty)||1)})}
  let dietary=Array.isArray(d.dietaryList)?d.dietaryList:(Array.isArray(d.dietary)?d.dietary:null);
  if(!dietary){dietary=rows.filter(r=>r.dietary).map(r=>({name:r.name,dietary:r.dietary,type:r.type}))}
  const paidSeats=d.paidSeats!=null?Number(d.paidSeats):(d.paidCount!=null?Number(d.paidCount):rows.reduce((s,r)=>s+(Number(r.qty)||1),0));
  const defAdj=[{id:'speakers',label:'Speakers',count:0,email:'',dietary:''},{id:'sponsors',label:'Sponsor comps',count:0,email:'',dietary:''},{id:'freebies',label:'Freebies / Board / Guests',count:0,email:'',dietary:''},{id:'buffer',label:'Walk-in buffer',count:0,email:'',dietary:''}];
  return {
    events:evs,
    eventId:d.eventId||ev.id||'',
    eventName:d.eventName||ev.name||'Luncheon',
    eventDate:d.eventDate||(ev.start?ev.start.slice(0,10):''),
    eventWhen:ev.when||'',
    headcountDueAt:d.headcountDueAt||'',
    revision:Number(d.revision||0),
    paidSeats,
    byType:byType||{},
    paidEmails,
    dietary,
    adjustments:Array.isArray(d.adjustments)?d.adjustments.map((a,i)=>({id:a.id||('adj-'+i),label:String(a.label||''),count:Number(a.count!=null?a.count:(a.rawCount!=null?a.rawCount:0)),email:String(a.email||(Array.isArray(a.emails)?a.emails.join(', '):'')),dietary:String(a.dietary||''),deduped:Boolean(a.deduped),duplicateEmails:Array.isArray(a.duplicateEmails)?a.duplicateEmails:[]})):defAdj,
    notes:d.notes!=null?String(d.notes):String((d.venue&&d.venue.notes)||''),
    venueName:d.venueName||(d.venue&&d.venue.name)||'',
    venueEmail:d.venueEmail||(d.venue&&d.venue.email)||(d.email&&d.email.to)||(raw&&raw.email&&raw.email.to)||'',
    venueContact:String((d.venue&&d.venue.contact)||''),
    mailAccount:String((raw&&raw.mailAccount)||''),
    chairEmail:d.chairEmail||(d.email&&d.email.cc)||(raw&&raw.email&&raw.email.cc)||'',
    sentAt:d.sentAt||null,
    sentBy:d.sentBy||null,
    sentTotal:d.sentTotal!=null?Number(d.sentTotal):null,
    sentNotes:String(d.sentNotes||'')
  };
}
let HC_EV='',HC_ALL=null,HC_DRAFT=null;   // HC_DRAFT: changes not saved yet, kept while looking at another tab
// Upcoming luncheons first, then the ones that are over (still in the attendee list), newest first.
function hcSplitEvents(evs,now){
  const isPast=e=>{const t=Date.parse(e.end||e.start||'');return !(t>=now)};
  const last=e=>(e.rows||[]).reduce((m,r)=>Math.max(m,Date.parse(r.created)||0),Date.parse(e.start)||0);
  const list=(evs||[]).filter(e=>e&&e.id);
  return list.filter(e=>!isPast(e)).sort((a,b)=>Date.parse(a.start||a.end)-Date.parse(b.start||b.end))
    .concat(list.filter(isPast).sort((a,b)=>last(b)-last(a)).map(e=>Object.assign({},e,{past:true})));
}
async function loadHeadcountEvents(){
  let evs=(ATT&&ATT.events)||HC_ALL;
  if(!evs){try{evs=HC_ALL=(await loadAttendeesWorker()).events}catch(_){evs=await loadHeadcountFallbackEvents()}}
  return hcSplitEvents(evs,Date.now());
}
async function loadHeadcountFallbackEvents(){
  if(ATT&&Array.isArray(ATT.events)&&ATT.events.length)return ATT.events;
  try{const r=await fetch('../events.json',{cache:'no-store'});if(r.ok)return await r.json()}catch(_){}
  return [];
}
async function showHeadcount(eventId){
  if(eventId)HC_EV=eventId;
  shell('Headcount','<p class="small">Loading headcount…</p>');
  let raw=null,notice='',unread=false;   // unread: the saved comps are not known, so there is no total to give
  const fbEvents=await loadHeadcountEvents();
  if(!HC_EV&&fbEvents[0]&&fbEvents[0].id)HC_EV=fbEvents[0].id;
  try{
    const r=await call('hc-get',HC_EV?{eventId:HC_EV}:undefined);
    if(r.ok===false)throw new Error(r.error||'read');
    raw=r;
  }catch(e){
    if(e.status===401){page('<p class="card err">Your sign-in has expired. Sign in again at the top of the page.</p>');return}
    unread=true;
    notice='The headcount could not be loaded: '+plain(e)+' The total and the venue email come back once it loads.';
  }
  if(!raw){
    const ev=fbEvents.find(e=>e.id===HC_EV)||fbEvents[0]||{id:'',name:'No upcoming event',rows:[]};
    const cut=cutoffOf(ev);
    raw={events:fbEvents,eventId:ev.id,eventName:ev.name,headcountDueAt:cut?cut.toISOString():''};
  }
  const st=hcNormalize(raw,fbEvents);
  HC_EV=st.eventId;st.unread=unread;
  const d=HC_DRAFT&&HC_DRAFT.eventId===st.eventId?HC_DRAFT:null;
  if(d&&(notice||d.revision===st.revision)){
    Object.assign(st,{adjustments:d.adjustments,notes:d.notes,headcountDueAt:d.headcountDueAt,revision:d.revision,edits:1,kept:true});HC_DRAFT=st;
    notice=(notice?notice+' ':'')+'Your changes are still here but not saved yet. Click Save adjustments to keep them.';
  }else if(d){
    HC_DRAFT=null;
    notice='Someone else saved this headcount while you were changing it. This is their version; your unsaved changes were not kept.';
  }
  renderHeadcount(st,notice);
}
function renderHeadcount(st,notice){
  const past=!!((st.events||[]).find(e=>e.id===st.eventId)||{}).past;
  const evOpts=(st.events||[]).map(e=>'<option value="'+esc(e.id)+'"'+(e.id===st.eventId?' selected':'')+'>'+(e.past?'Past: ':'')+esc(e.name)+(e.when?' ('+esc(e.when.split(' · ')[0])+')':'')+'</option>').join('');
  const btKeys=Object.keys(st.byType||{});
  const dueDisplay=st.headcountDueAt?fmtPacFull(st.headcountDueAt):'Not set';
  shell('Headcount',
    (notice?'<div class="notice" id="hc-note">'+esc(notice)+'</div>':'')
    +'<div class="af">'
    +(evOpts?'<select id="hc-ev" aria-label="Event">'+evOpts+'</select>':'<p class="addr">No upcoming events found.</p>')
    +'</div>'
    +'<div class="tiles" id="hc-tiles"></div>'
    +'<p class="small" id="hc-tables" style="margin:8px 0 0"></p>'
    +(past?'':'<div class="b"><button type="button" class="act" id="hc-fill">Round to full tables</button></div>')
    +(btKeys.length?'<div class="cm"><div class="k">Paid ticket breakdown</div>'+btKeys.map(k=>'<span class="pill">'+esc(k)+': '+esc(st.byType[k])+'</span>').join('')+'</div>':'')
    +'<div id="hc-sent-wrap"></div>'
    +'<h2>Deadline &amp; Override <span id="hc-due-lbl">'+esc(dueDisplay)+'</span></h2>'
    +'<div class="af"><label class="small" for="hc-due">Headcount Due At (Pacific time, override for federal holidays)</label>'
    +'<input type="datetime-local" id="hc-due" value="'+esc(isoToPacInput(st.headcountDueAt))+'"></div>'
    +'<h2>Comps &amp; Adjustments <span id="hc-dedup-note"></span></h2>'
    +'<div id="hc-adj"></div>'
    +'<div class="b"><button type="button" class="act" id="hc-add">+ Add adjustment</button></div>'
    +'<h2>Venue / AV Notes</h2>'
    +'<div class="af"><textarea id="hc-notes" rows="3" placeholder="Podium, lavalier mic, projector screen, room setup...">'+esc(st.notes)+'</textarea></div>'
    +'<div class="b" style="margin-top:12px"><button type="button" class="go" id="hc-save">Save adjustments</button></div>'
    +'<p id="hc-msg" class="small" style="min-height:1.2em"></p>'
    +'<h2>Dietary Restrictions <span id="hc-diet-n"></span></h2>'
    +'<div id="hc-diet"></div>'
    +'<div id="hc-send"'+(st.unread?' hidden':'')+'><h2>Treasurer Delivery</h2>'
    +'<div class="abtn" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">'
    +'<a class="act" id="hc-mailto" data-account="'+esc(st.mailAccount)+'" href="#">Open Venue Email (Treasurer)</a>'
    +'<button type="button" class="act" id="hc-copy">Copy Full Email</button>'
    +'<button type="button" class="act" id="hc-sent">Mark Sent to Venue</button>'
    +'</div>'
    +'<p id="hc-act-msg" class="small" style="min-height:1.2em"></p></div>'
  );

  function updateDerived(){
    const calc=hcCalc(st);
    $('#hc-tiles').innerHTML=
      '<div class="tile2"><b>'+calc.paid+'</b><span>Paid</span></div>'
      +'<div class="tile2"><b>+'+(st.unread?'–':calc.effectiveComps)+'</b><span>Effective Comps</span></div>'
      +'<div class="tile2 hi"><b>'+(st.unread?'–':calc.total)+'</b><span>Final Guaranteed</span></div>';
    const tb=hcTables(calc);
    $('#hc-tables').textContent=calc.total&&!st.unread?tb.text:'';
    if($('#hc-fill')){
      $('#hc-fill').style.display=!st.unread&&(tb.filled||(calc.total&&tb.fill))?'':'none';
      $('#hc-fill').textContent=tb.filled?'Undo rounding (back to '+(calc.total-tb.filled)+' seats)':'Round to full tables ('+(calc.total+tb.fill)+' seats)';
    }
    $('#hc-dedup-note').textContent=calc.dedupCount?calc.dedupCount+' comp email already paid (excluded)':'';
    calc.rows.forEach((r,i)=>{
      const badge=document.getElementById('hc-dup-'+i);
      if(badge){badge.textContent=r._dup?'Already in paid registrations — excluded from comps':'';badge.style.display=r._dup?'inline-block':'none'}
    });
    const diet=hcDietary(st,calc);
    $('#hc-diet-n').textContent=diet.length+' total';
    $('#hc-diet').innerHTML=diet.length?diet.map(d=>'<div class="mt">• <b>'+esc(d.text)+'</b>'+(d.who?' — '+esc(d.who):'')+'</div>').join(''):'<p class="small">None reported.</p>';
    $('#hc-mailto').href=hcMailtoHref(st,calc);
    $('#hc-due-lbl').textContent=st.headcountDueAt?fmtPacFull(st.headcountDueAt):'Not set';
    const sw=$('#hc-sent-wrap');
    if(st.sentAt){
      const t=new Date(st.sentAt);
      const tStr=isNaN(t.getTime())?String(st.sentAt):t.toLocaleString('en-US',{timeZone:'America/Los_Angeles',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' PT';
      const total=st.sentTotal!=null&&st.sentTotal!==calc.total,notes=st.sentTotal!=null&&String(st.notes||'').trim()!==st.sentNotes.trim();
      sw.innerHTML='<div class="badge-ok">Sent by '+esc(st.sentBy||'Treasurer')+' at '+esc(tStr)+'</div>'
        +(total||notes?'<div class="notice" style="border-left-color:var(--accent)"><b>Changed since it was sent.</b> '+(total?'The venue was told '+st.sentTotal+'; it is now '+calc.total+'. ':'The venue notes are different now. ')+'Email the venue again, then click Mark Sent to Venue.</div>':'');
    }else{sw.innerHTML=''}
  }

  function renderAdjRows(){
    const box=$('#hc-adj');
    box.innerHTML=(st.adjustments||[]).map((r,i)=>
      '<div class="adj" data-i="'+i+'">'
      +'<div class="adj-top">'
      +'<input type="text" data-f="label" value="'+esc(r.label)+'" placeholder="Label (e.g. Speakers, Sponsor comps)" aria-label="Adjustment label">'
      +'<input type="number" min="0" step="1" data-f="count" value="'+esc(r.count)+'" aria-label="Count">'
      +'<button type="button" class="rm" data-rm="'+i+'" aria-label="Remove row">×</button>'
      +'</div>'
      +'<div class="adj-sub">'
      +'<input type="email" data-f="email" value="'+esc(r.email||'')+'" placeholder="Optional email (paid dedup)" aria-label="Email for paid dedup">'
      +'<input type="text" data-f="dietary" value="'+esc(r.dietary||'')+'" placeholder="Dietary note (optional)" aria-label="Dietary note">'
      +'</div>'
      +'<span class="badge-warn" id="hc-dup-'+i+'" style="display:none"></span>'
      +'</div>'
    ).join('')||'<p class="small">No comps or adjustments yet.</p>';
  }

  renderAdjRows();
  updateDerived();

  const edited=()=>{st.edits=(st.edits||0)+1;HC_DRAFT=st};
  if($('#hc-ev'))$('#hc-ev').onchange=e=>{
    if(HC_DRAFT&&!confirm('Your headcount changes are not saved. Leave them and switch luncheons?')){e.target.value=st.eventId;return}
    HC_DRAFT=null;return showHeadcount(e.target.value);
  };
  $('#hc-due').oninput=e=>{st.headcountDueAt=e.target.value?pacInputToIso(e.target.value):'';edited();updateDerived()};
  $('#hc-notes').oninput=e=>{st.notes=e.target.value;edited();updateDerived()};
  $('#hc-adj').oninput=e=>{
    const card=e.target.closest('.adj');if(!card)return;
    const i=+card.dataset.i,f=e.target.dataset.f;
    if(!f||!st.adjustments[i])return;
    st.adjustments[i][f]=f==='count'?Math.max(0,Math.floor(Number(e.target.value)||0)):e.target.value;
    if(f==='email'){st.adjustments[i].deduped=false;st.adjustments[i]._editedEmail=true}
    edited();updateDerived();
  };
  $('#hc-adj').onclick=e=>{
    const btn=e.target.closest('button[data-rm]');if(!btn)return;
    st.adjustments.splice(+btn.dataset.rm,1);
    edited();renderAdjRows();updateDerived();
  };
  if($('#hc-fill'))$('#hc-fill').onclick=()=>{
    const tb=hcTables(hcCalc(st)),fill=tb.filled?0:tb.fill;   // a second click takes the rounding off
    st.adjustments=st.adjustments.filter(r=>r.id!=='tables');
    if(fill)st.adjustments.push({id:'tables',label:'Open seats to fill tables of 8',count:fill,email:'',dietary:''});
    edited();renderAdjRows();updateDerived();
    const msg=$('#hc-msg');msg.className='small';msg.textContent=(fill?'Rounded to full tables.':'Rounding removed.')+' Click Save adjustments to keep it.';
  };
  $('#hc-add').onclick=()=>{
    st.adjustments.push({id:'custom-'+Date.now(),label:'',count:1,email:'',dietary:''});
    edited();renderAdjRows();updateDerived();
  };
  // Resolves true once the changes are in the Sheet.
  async function saveHeadcount(){
    const msg=$('#hc-msg'),btn=$('#hc-save'),seen=st.edits;
    btn.disabled=true;msg.className='small';msg.textContent='Saving…';
    try{
      const payload={
        eventId:st.eventId,eventName:st.eventName,eventDate:st.eventDate,
        headcountDueAt:st.headcountDueAt||null,expectedRevision:st.revision,revision:st.revision,
        adjustments:st.adjustments.map(a=>({id:a.id,label:String(a.label||'').trim(),count:Math.max(0,Math.floor(Number(a.count)||0)),email:String(a.email||'').trim(),dietary:String(a.dietary||'').trim()})),
        notes:st.notes
      };
      const res=await call('hc-save',payload);
      if(!res.ok)throw new Error(res.error||'Save failed');
      const next=hcNormalize(res,st.events);
      st.revision=next.revision||(st.revision+1);
      const typed=st.edits!==seen;   // changed while it was saving: keep what is on the screen
      if(!typed){
        st.edits=0;HC_DRAFT=null;
        if(st.kept){st.kept=false;$('#hc-note').style.display='none'}
      }
      if(!typed&&(res.adjustments||res.headcount&&res.headcount.adjustments))st.adjustments=next.adjustments;
      if(res.paidSeats!=null||res.headcount&&res.headcount.paidSeats!=null)st.paidSeats=next.paidSeats;
      if(!typed)renderAdjRows();
      updateDerived();
      msg.className='small';msg.textContent='Saved to Headcount sheet (rev '+st.revision+').'+(typed?' You made another change since; save again.':'');
      return !typed;
    }catch(e){
      msg.className='small err';msg.textContent='Could not save: '+plain(e);
      return false;
    }finally{btn.disabled=false}
  }
  $('#hc-save').onclick=saveHeadcount;
  $('#hc-copy').onclick=async()=>{
    const ok=await copyText(hcEmailText(st,hcCalc(st),true));
    const am=$('#hc-act-msg');
    am.className='small'+(ok?'':' err');
    am.textContent=ok?'Full headcount email copied to clipboard.':'Could not copy automatically — select text from the preview.';
  };
  function applySent(res,msgText){
    if(res&&res.revision!=null)st.revision=Number(res.revision);
    else if(res&&res.headcount&&res.headcount.revision!=null)st.revision=Number(res.headcount.revision);
    st.sentAt=(res&&(res.sentAt||(res.headcount&&res.headcount.sentAt)))||new Date().toISOString();
    st.sentBy=(res&&(res.sentBy||(res.headcount&&res.headcount.sentBy)))||'Treasurer';
    st.sentTotal=hcCalc(st).total;st.sentNotes=String(st.notes||'');
    updateDerived();
    const am=$('#hc-act-msg');
    am.className='small';am.textContent=msgText;
  }
  $('#hc-sent').onclick=async()=>{
    const am=$('#hc-act-msg'),btn=$('#hc-sent');
    btn.disabled=true;am.className='small';am.textContent='Recording sent status…';
    try{
      // What was sent is what is on the screen, so that is saved first.
      if(st.edits&&!await saveHeadcount()){am.className='small err';am.textContent='Not marked sent: your changes are not saved. See the message under Save adjustments.';return}
      const res=await call('hc-sent',{eventId:st.eventId,expectedRevision:st.revision,revision:st.revision,sentTotal:hcCalc(st).total});
      if(!res.ok)throw new Error(res.error||'Failed');
      applySent(res,'Marked sent — 4:30 PM PT safety nudge disarmed.');
    }catch(e){
      am.className='small err';am.textContent='Could not mark sent: '+plain(e);
    }finally{btn.disabled=false}
  };
}

function promoCards(raw){
  const d=(raw&&raw.promo)?raw.promo:(raw||{});
  const norm=(c,defKind,idx)=>{
    if(!c||typeof c!=='object')return null;
    const files=c.files||{};
    const imgs=c.images||{};
    const arr=Array.isArray(imgs)?imgs:null;
    const li=c.linkedinUrl||files.wide||files.landscape||files.linkedin||(arr?(arr.find(x=>x.width===1200||/linkedin|1200|wide/i.test(String(x.label||x.name||'')))||{}).url:(imgs.linkedin||imgs.wide||imgs.landscape||imgs['1200x628']))||c.linkedin||c.wide||'';
    const sq=c.squareUrl||files.square||(arr?(arr.find(x=>x.width===1080||/square|1080/i.test(String(x.label||x.name||'')))||{}).url:(imgs.square||imgs['1080x1080']))||c.square||'';
    const rawKind=c.type||c.kind||defKind;
    const kind=rawKind==='luncheon'?'Luncheon':rawKind==='jobs'?'Jobs':rawKind;
    const title=c.title||c.eventName||c.name||kind;
    const linkedinUrl=safeUrl(li);
    const squareUrl=safeUrl(sq);
    return {
      id:String(c.id||c.key||kind.toLowerCase().replace(/[^a-z0-9]+/g,'-')+'-'+idx),
      kind,title,
      subtitle:c.subtitle||c.when||c.eventDate||c.period||'',
      eventKey:c.eventKey||c.eventId||c.id||'',
      linkedinUrl,
      squareUrl,
      caption:String(c.caption||c.text||c.copy||'')
    };
  };
  if(Array.isArray(d.cards))return d.cards.map((c,i)=>norm(c,'Social Card',i)).filter(Boolean);
  if(Array.isArray(d.items))return d.items.map((c,i)=>norm(c,'Social Card',i)).filter(Boolean);
  const out=[];
  if(d.luncheon)out.push(norm(d.luncheon,'Luncheon',0));
  if(d.jobs)out.push(norm(d.jobs,'Jobs',1));
  return out.filter(Boolean);
}
const LI_PAGE='https://www.linkedin.com/company/144316173/admin/dashboard/';   // APWA Northern Nevada; only the Page's admins can open it
const LI_RESULT={connected:'LinkedIn is connected.',cancelled:'LinkedIn was not connected.',expired:'That LinkedIn sign-in took too long. Try again.',failed:'LinkedIn did not accept the sign-in. Try again.',unconfigured:'LinkedIn posting is not set up yet.'};
async function showPromo(){
  shell('Promo','<p class="small">Loading promo cards…</p>');
  const liLoad=call('li-status').catch(()=>null);
  let data=null,errMsg='';
  try{data=await call('promo-get')}
  catch(e){
    if(e.status===401){page('<p class="card err">Your sign-in has expired. Sign in again at the top of the page.</p>');return}
    errMsg=plain(e);
  }
  if(!data){
    try{
      const r=await fetch('../promo.json',{cache:'no-store'});
      if(r.ok)data=await r.json();
    }catch(_){}
  }
  const cards=promoCards(data);
  if(!cards.length){
    shell('Promo','<p class="addr">'+(errMsg?'Could not load promo cards: '+esc(errMsg):'No social promo cards generated yet. They appear after the next luncheon or jobs build.')+'</p>');
    return;
  }
  let li=await liLoad;
  if(!li||!li.configured)li=null;
  let liMsg='';
  if(typeof location!=='undefined'&&location.search){   // back from LinkedIn's sign-in
    liMsg=LI_RESULT[new URLSearchParams(location.search).get('linkedin')]||'';
    if(liMsg&&typeof history!=='undefined')history.replaceState(null,'',location.pathname+location.hash);
  }
  shell('Promo',
    '<p class="addr">Ready-to-post cards and captions for the chapter LinkedIn Page or your own. Nothing is posted until you do it.</p>'
    +(liMsg?'<p class="small">'+esc(liMsg)+'</p>':'')
    +(!li?'':li.connected
      ?'<p class="small">Posting to LinkedIn as <b>'+esc(li.name||'you')+'</b> until '+esc(new Date(li.expiresAt).toLocaleDateString('en-US',{month:'long',day:'numeric'}))+', then connect again. <button type="button" class="act" id="li-off">Disconnect</button></p>'
      :'<p class="small"><a class="act" id="li-on" href="'+esc(CK.replace(/\/+$/,'')+'/linkedin/connect')+'">Connect my LinkedIn</a> to post from here with one click. You do this about every two months.</p>')
    +cards.map((c,i)=>{
      const links=[
        c.linkedinUrl?{label:'1200×628 LinkedIn',url:c.linkedinUrl}:null,
        c.squareUrl?{label:'1080×1080 Square',url:c.squareUrl}:null
      ].filter(Boolean);
      return '<div class="promo-card" data-pi="'+i+'">'
        +'<div class="role">'+esc(c.kind)+(c.subtitle?' <span>· '+esc(c.subtitle)+'</span>':'')+'</div>'
        +'<div class="co" style="margin:4px 0 6px">'+esc(c.title)+'</div>'
        +(links.length?'<div class="promo-prev">'+links.map(l=>'<a href="'+esc(l.url)+'" target="_blank" rel="noopener noreferrer"><img src="'+esc(l.url)+'" alt="'+esc(c.title+' '+l.label)+'" loading="lazy"><span>'+esc(l.label)+'</span></a>').join('')+'</div>':'<p class="small">Preview images not uploaded yet.</p>')
        +'<label class="small" for="pcap-'+i+'">Caption</label>'
        +'<textarea class="cap" id="pcap-'+i+'" rows="5">'+esc(c.caption)+'</textarea>'
        +'<div class="abtn" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">'
        +'<button type="button" class="act" data-ppg="'+i+'">Post as APWA Northern Nevada</button>'
        +'<button type="button" class="act" data-pli="'+i+'">'+(li&&li.connected?'Post to my own LinkedIn now':'Post on my own LinkedIn')+'</button>'
        +'<button type="button" class="act" data-pcopy="'+i+'">Copy Caption</button>'
        +'</div><p class="small" id="pmsg-'+i+'" style="min-height:1.2em"></p></div>';
    }).join('')
  );
  if(li&&li.connected)$('#li-off').onclick=async()=>{try{await call('li-off')}catch(_){}showPromo()};
  // Connected: the Worker posts the square picture and caption after a confirmation. Otherwise the picture is downloaded,
  // the caption copied and the steps shown (a link preview is only a thumbnail in the feed; an uploaded photo is full width).
  const byHand=(i,url,first)=>{
    const c=cards[i],ta=document.getElementById('pcap-'+i),m=document.getElementById('pmsg-'+i);
    const pic=c.squareUrl||c.linkedinUrl,name=pic?pic.split('/').pop():'';
    copyText(ta?ta.value:c.caption);
    if(pic){
      const a=document.createElement('a');a.href=pic;a.download=name;
      document.body.appendChild(a);a.click();a.remove();
    }
    window.open(url,'_blank','noopener');
    m.className='small';m.textContent=(pic?'Picture downloaded and caption copied. In LinkedIn: 1) '+first+', 2) choose '+name+' from Downloads and click Next, 3) paste the caption (Ctrl+V), 4) Post.':'Caption copied. In LinkedIn, start a post and paste it (Ctrl+V).');
  };
  // LinkedIn lets an app post as a Page only after a formal review, so the chapter's Page is always done by hand.
  document.querySelectorAll('button[data-ppg]').forEach(btn=>btn.onclick=()=>byHand(+btn.dataset.ppg,LI_PAGE,'on the Page, start a post and click the photo icon'));
  document.querySelectorAll('button[data-pli]').forEach(btn=>btn.onclick=()=>{
    const i=+btn.dataset.pli,c=cards[i],ta=document.getElementById('pcap-'+i),m=document.getElementById('pmsg-'+i);
    const pic=c.squareUrl||c.linkedinUrl;
    if(li&&li.connected)return postToLinkedIn(btn,m,li,{picture:pic,caption:ta?ta.value:c.caption,title:c.title});
    byHand(i,'https://www.linkedin.com/feed/','click Photo under "Start a post"');
  });
  document.querySelectorAll('button[data-pcopy]').forEach(btn=>btn.onclick=async()=>{
    const i=+btn.dataset.pcopy,ta=document.getElementById('pcap-'+i),m=document.getElementById('pmsg-'+i);
    const ok=await copyText(ta?ta.value:cards[i].caption);
    m.className='small'+(ok?'':' err');
    m.textContent=ok?'Caption copied to clipboard.':'Could not copy caption.';
  });
}

async function postToLinkedIn(btn,m,li,post){
  if(!confirm('Post this picture and caption on LinkedIn as '+(li.name||'you')+' now? Anyone can see it.'))return;
  btn.disabled=true;m.className='small';m.textContent='Posting to LinkedIn…';
  let j;
  try{j=await call('li-post',post)}
  catch(e){   // the post may have gone up before the connection dropped, so the button stays off
    m.className='small err';m.textContent=e.status===401?'Your sign-in has expired, so nothing was posted. Sign in again at the top of the page.':'No answer came back. Look at your LinkedIn before posting again; reload this page to retry.';return;
  }
  if(j.ok){m.className='badge-ok';m.innerHTML='Posted to LinkedIn.'+(j.url?' <a href="'+esc(j.url)+'" target="_blank" rel="noopener noreferrer">See the post</a>':'');return}
  btn.disabled=false;m.className='small err';
  m.textContent=j.error==='linkedin_connect'?'LinkedIn needs you to connect again, so nothing was posted. Reload this page and click Connect my LinkedIn.':'Not posted: '+(j.error||'unknown error');
}

