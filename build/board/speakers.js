// ---- Speakers (#speakers) ----
const SPK_STATUSES=['Proposed','Scheduled','Completed','Declined'];
// Square lets only its own Dashboard create events, so a month with no event yet gets the details to enter there.
function spkNewEvent(monthId){
  const m=/^m(\d{4})(\d{2})$/.exec(monthId||'');if(!m)return null;
  const first=new Date(Date.UTC(+m[1],+m[2]-1,1)),third=new Date(Date.UTC(+m[1],+m[2]-1,1+(4-first.getUTCDay()+7)%7+14));
  const f=(d,o)=>new Intl.DateTimeFormat('en-US',Object.assign({timeZone:'UTC'},o)).format(d);
  return {name:'APWA Northern Nevada '+f(first,{month:'long',year:'numeric'})+' Luncheon',date:f(third,{weekday:'long',month:'long',day:'numeric',year:'numeric'})};
}
function spkIcsText(sp,ev){
  const icsEsc=s=>String(s||'').replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\r?\n/g,'\\n');
  const fmtUtc=ms=>{
    const d=new Date(ms);
    return isNaN(d.getTime())?'':'0'.repeat(0)+d.getUTCFullYear()+String(d.getUTCMonth()+1).padStart(2,'0')+String(d.getUTCDate()).padStart(2,'0')+'T'+String(d.getUTCHours()).padStart(2,'0')+String(d.getUTCMinutes()).padStart(2,'0')+String(d.getUTCSeconds()).padStart(2,'0')+'Z';
  };
  const startMs=ev&&ev.start?Date.parse(ev.start):NaN;
  const endMs=ev&&ev.end?Date.parse(ev.end):(Number.isFinite(startMs)?startMs+90*60000:NaN);
  if(!Number.isFinite(startMs))return '';   // no invite without a real date
  const dtStart=fmtUtc(startMs),dtEnd=fmtUtc(endMs);
  const topic=sp.title||sp.topic||'APWA Luncheon Presentation';
  const who=[sp.name,sp.credentials,sp.organization].filter(Boolean).join(', ');
  const loc=(ev&&(ev.where||ev.venue))||'APWA Northern Nevada Luncheon';
  const uid=String(sp.id||'speaker').replace(/[^a-zA-Z0-9_-]/g,'')+'@apwa-nn-speaker';
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//APWA Northern Nevada//Board Portal//EN',
    'BEGIN:VEVENT',
    'UID:'+uid,
    'DTSTAMP:'+fmtUtc(Date.now()),
    'DTSTART:'+dtStart,
    'DTEND:'+dtEnd,
    'SUMMARY:'+icsEsc('APWA Speaker: '+topic),
    'LOCATION:'+icsEsc(loc),
    'DESCRIPTION:'+icsEsc('Speaker: '+who+'\nTopic: '+topic+(sp.avNeeds?'\nAV: '+sp.avNeeds:'')),
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');
}
const spkMailto=sp=>'mailto:'+encodeURIComponent(sp.email)+(sp.reply?'?subject='+encodeURIComponent(sp.reply.subject||'')+'&body='+encodeURIComponent(sp.reply.text||''):'');
function spkNormalize(raw,fbEvents){
  const d=(raw&&typeof raw==='object')?raw:{};
  const r2Base=String(d.r2PublicBase||'').replace(/\/+$/,'');
  const rawList=Array.isArray(d.speakers)?d.speakers:(Array.isArray(d.proposals)?d.proposals:[]);
  const speakers=rawList.map((x,i)=>{
    const hsKey=String(x&&(x.headshotKey||x.headshot_key)||'').trim();
    const hsUrl=safeUrl(x&&(x.headshotUrl||x.headshot)||'')||(r2Base&&hsKey?safeUrl(r2Base+'/'+hsKey.replace(/^\/+/,'')):'');
    const hsRaw=x&&(x.headshotApproved!=null?x.headshotApproved:x.headshot_approved);
    const hsOk=hsRaw===true||/^(yes|true|1)$/i.test(String(hsRaw||'').trim());
    return {
      id:String((x&&(x.id||x.speakerId||x.key||x.row))||('spk-'+i)),
      name:String(x&&(x.name||x.speakerName)||''),
      credentials:String(x&&x.credentials||''),
      organization:String(x&&(x.organization||x.org||x.company)||''),
      email:String(x&&x.email||''),
      phone:String(x&&x.phone||''),
      title:String(x&&(x.title||x.topic||x.proposedTitle)||''),
      abstract:String(x&&(x.abstract!=null?x.abstract:x.description)||''),
      objectives:Array.isArray(x&&x.objectives)?x.objectives.join('\n'):String(x&&(x.objectives||x.learningObjectives)||''),
      preferredMonths:Array.isArray(x&&x.preferredMonths)?x.preferredMonths.join(', '):String(x&&(x.preferredMonths||x.months)||''),
      avNeeds:String(x&&(x.avNeeds||x.av||x.equipment)||''),
      headshotKey:hsKey,
      headshotUrl:hsUrl,
      headshotApproved:hsOk,
      status:String(x&&x.status||'Proposed'),
      eventId:String(x&&(x.eventId||x.luncheonId||x.assignedLuncheon)||''),
      eventName:String(x&&(x.eventName||x.luncheonName)||''),
      notes:String(x&&x.notes||''),
      pdh:x&&x.pdh!=null&&x.pdh!==''?String(x.pdh):'1.0',
      received:String(x&&(x.received||x.created)||''),
      reply:(x&&x.reply)||null,
      bio:String(x&&x.bio||''),
      description:String(x&&x.description||'')
    };
  });
  const statuses=Array.isArray(d.statuses)&&d.statuses.length?d.statuses:SPK_STATUSES;
  const events=(Array.isArray(d.events)&&d.events.length?d.events:(Array.isArray(d.luncheons)&&d.luncheons.length?d.luncheons:fbEvents))||[];
  return {speakers,statuses,events,gmailAccount:String(d.gmailAccount||''),squareSend:String(d.squareSend||'off'),squareTemplate:String(d.squareTemplate||'')};
}
// What the speaker sent in, for Edit: field, label, limit, and rows for the long ones. The Worker checks them again.
const SPK_FIELDS=[['name','Name',120],['credentials','Credentials',120],['organization','Organization',160],['email','Email',254],['phone','Phone',40],['title','Presentation title',200],
  ['abstract','Abstract',3000,8],['bio','Speaker bio',2000,6],['objectives','Learning objectives',1000,3],['preferredMonths','Preferred months',200],['avNeeds','AV needs',500,2]];
function spkEditForm(sp,si){
  const typed=(SPK_TYPED[sp.id]||{}).edit||{};
  return '<div class="kit-box" id="spk-edit-'+si+'">'
    +SPK_FIELDS.map(([k,label,max,rows])=>{
      const id='spk-e-'+k+'-'+si,v=esc(typed[k]?typed[k].now:sp[k]),at='id="'+id+'" class="spk-e" data-si="'+si+'" data-k="'+k+'" maxlength="'+max+'"';
      return '<label class="small" for="'+id+'">'+label+'</label>'+(rows?'<textarea '+at+' rows="'+rows+'">'+v+'</textarea>':'<input type="text"'+(k==='email'?' inputmode="email"':k==='phone'?' inputmode="tel"':'')+' '+at+' value="'+v+'">');
    }).join('')
    +'<div class="b"><button type="button" class="act" id="spk-esave-'+si+'" data-spk-esave="'+si+'">Save changes</button><button type="button" class="act" id="spk-ecancel-'+si+'" data-spk-ecancel="'+si+'">Cancel</button></div></div>';
}
let SPK_TYPED={};   // notes, descriptions and corrections typed but not saved yet, by speaker; kept while the list is redrawn or read again
const spkTyped=(sp,k,v)=>{const t=SPK_TYPED[sp.id]=SPK_TYPED[sp.id]||{};if(v===undefined){delete t[k];if(!Object.keys(t).length)delete SPK_TYPED[sp.id]}else t[k]=v};
function renderSpeakers(spk){
  spk.speakers.forEach(sp=>{
    const t=SPK_TYPED[sp.id]||{};
    if(t.description!=null)Object.assign(sp,{description:t.description,_descOpen:true});
    if(t.link)sp._link=t.link;
    if(t.edit)sp._editOpen=true;
  });
  shell('Speakers',
    '<div class="tiles" id="spk-tiles"></div>'
    +'<div class="af"><input type="search" id="spk-q" placeholder="Search speaker, organization, topic, status" aria-label="Search speakers"></div>'
    +'<div id="spk-list"></div>'
  );
  function drawTiles(){
    const all=spk.speakers||[];
    const pending=all.filter(x=>x.status==='Proposed').length;
    const ready=all.filter(x=>x.status==='Scheduled').length;
    $('#spk-tiles').innerHTML=[['Proposed',pending],['Scheduled',ready]].map(a=>'<div class="tile2"><b>'+a[1]+'</b><span>'+a[0]+'</span></div>').join('');
  }
  function drawList(){
    const q=($('#spk-q')||{value:''}).value.trim().toLowerCase();
    const all=spk.speakers||[];
    const list=all.filter(sp=>!q||[sp.name,sp.credentials,sp.organization,sp.title,sp.email,sp.status,sp.preferredMonths].join(' ').toLowerCase().includes(q));
    $('#spk-list').innerHTML=list.map(sp=>{
      const si=all.indexOf(sp);
      const ev=(spk.events||[]).find(e=>e.id===sp.eventId)||null;
      const booked=sp.status==='Scheduled';
      const inSquare=Boolean(ev&&ev.start);
      const newEv=booked&&!inSquare&&spk.squareSend==='on'?spkNewEvent(sp.eventId):null;
      const descHtml=sp.status==='Declined'?'':'<details class="kit-box"'+(booked||sp._descOpen?' open':'')+' data-si="'+si+'"><summary class="small" style="font-weight:600;cursor:pointer">Luncheon description</summary>'
        +'<textarea class="spk-desc" id="spk-desc-'+si+'" data-si="'+si+'" rows="12" maxlength="10000" aria-label="Luncheon description" style="margin-top:8px">'+esc(sp.description)+'</textarea>'
        +'<p class="small" style="margin:4px 0">Keep the Topic, Speaker and PDH lines: the website and the PDH certificates read them from Square.</p>'
        +(newEv?'<div class="small" style="margin:8px 0"><b>This luncheon is not on the website yet.</b><ol style="margin:4px 0;padding-left:20px">'
          +'<li>In Square, duplicate '+(/^[A-Z0-9]{24}$/.test(spk.squareTemplate)?'<a href="https://app.squareup.com/dashboard/items/library/'+spk.squareTemplate+'" target="_blank" rel="noopener">the event to copy</a>':'a past luncheon')+', or create a new event with the same tickets, location and questions. Keep it hidden for now.</li>'
          +'<li>Name: <b>'+esc(newEv.name)+'</b><br>Date: the third Thursday is <b>'+esc(newEv.date)+'</b><br>Time: <b>11:30 AM to 1:15 PM</b></li>'
          +'<li>Save it, open it, and paste its link here. Then press Send to Square.</li></ol>'
          +'<input type="url" id="spk-link-'+si+'" value="'+esc(sp._link||'')+'" placeholder="https://app.squareup.com/dashboard/items/library/..." aria-label="Link to the new Square event"></div>':'')
        +'<div class="b" style="flex-wrap:wrap">'
        +'<button type="button" class="act" data-spk-desc-save="'+si+'">Save description</button>'
        +'<button type="button" class="act" data-spk-desc-copy="'+si+'">Copy description</button>'
        +(booked&&(spk.squareSend==='test'||(spk.squareSend==='on'&&(inSquare||newEv)))?'<button type="button" class="act" data-spk-square="'+si+'">Send to Square'+(spk.squareSend==='test'?' (test event)':'')+'</button>':'')
        +'</div>'
        +(booked&&!inSquare&&!newEv?'<p class="small" style="margin:4px 0">Create this luncheon in Square to get its calendar invite and add the speaker to the headcount.</p>':'')
        +'<div class="small" id="spk-dmsg-'+si+'" role="status" style="min-height:1.1em"></div><div id="spk-sq-'+si+'"></div></details>';
      const evOpts=spLunchOptions({eventId:sp.eventId,luncheon:sp.eventName});   // the same luncheons as the Sponsors tab
      return '<div class="sp" data-s="'+esc(sp.status)+'">'
        +'<div class="row2"><div class="co">'+esc(sp.title||'Untitled Proposal')+'</div>'
        +'<select class="st spk-st" id="spk-st-'+si+'" data-si="'+si+'" data-s="'+esc(sp.status)+'" aria-label="Status of '+esc(sp.name)+'">'+(spk.statuses||SPK_STATUSES).map(x=>'<option'+(x===sp.status?' selected':'')+'>'+esc(x)+'</option>').join('')+'</select></div>'
        +'<div class="spk-head">'
        +(sp.headshotUrl?'<img class="spk-avatar" src="'+esc(sp.headshotUrl)+'" alt="'+esc(sp.name)+' headshot" loading="lazy">':'')
        +'<div><div style="font-weight:600">'+esc(sp.name)+(sp.credentials?', '+esc(sp.credentials):'')+'</div>'
        +(sp.organization?'<div class="mt">'+esc(sp.organization)+'</div>':'')
        +'</div></div>'
        +'<div class="b">'+(sp.phone?'<a class="act" href="tel:'+esc(sp.phone)+'">Call</a>':'')+(sp.email?'<a class="act" id="spk-mail-'+si+'" data-spk-mail="'+esc(sp.id)+'"'+(spk.gmailAccount?' data-account="'+esc(spk.gmailAccount)+'"':'')+' href="'+esc(spkMailto(sp))+'">Email</a>':'')+(sp._editOpen?'':'<button type="button" class="act" id="spk-edit-btn-'+si+'" data-spk-edit="'+si+'">Edit</button>')+'</div>'
        +(sp._editOpen?spkEditForm(sp,si):'')
        +'<div class="small" id="spk-emsg-'+si+'" role="status">'+esc(sp._editMsg||'')+'</div>'
        +(sp._editOpen?'':(sp.abstract?'<div class="mt note">'+esc(sp.abstract)+'</div>':'')
        +'<div class="mt"><b>Bio:</b> '+(sp.bio?esc(sp.bio):'No bio yet')+'</div>'
        +(sp.objectives?'<div class="mt"><b>Learning objectives:</b> '+esc(sp.objectives)+'</div>':'')
        +(sp.preferredMonths?'<div class="mt"><b>Preferred months:</b> '+esc(sp.preferredMonths)+'</div>':'')
        +(sp.avNeeds?'<div class="mt"><b>AV needs:</b> '+esc(sp.avNeeds)+'</div>':''))
        +'<div class="af" style="margin-top:10px">'
        +'<label class="small" for="spk-ev-'+si+'">Assigned Luncheon</label>'
        +'<select class="spk-ev" id="spk-ev-'+si+'" data-si="'+si+'">'+evOpts+'</select>'
        +'<label class="chk"><input type="checkbox" class="spk-hs" id="spk-hs-'+si+'" data-si="'+si+'"'+(sp.headshotApproved?' checked':'')+'> Headshot approved for public /speak/ &amp; promos</label>'
        +'<label class="small" for="spk-notes-'+si+'">Notes</label>'
        +'<textarea class="spk-notes" id="spk-notes-'+si+'" data-si="'+si+'" rows="2" placeholder="Reviewer notes, schedule details...">'+esc((SPK_TYPED[sp.id]||{}).notes!=null?SPK_TYPED[sp.id].notes:sp.notes)+'</textarea>'
        +'</div>'
        +'<div class="b" style="flex-wrap:wrap">'
        +'<button type="button" class="act" data-spk-save="'+si+'" id="spk-save-'+si+'">Save notes</button>'
        +(booked&&inSquare?'<button type="button" class="act" data-spk-ics="'+si+'" id="spk-ics-'+si+'">Calendar invite</button>':'')
        +'</div>'
        +descHtml
        +'<div class="mt" id="spk-msg-'+si+'">'+(SPK_TYPED[sp.id]?'Not saved yet':sp.received?'Received '+esc(day(sp.received)):'')+'</div>'
        +'</div>';
    }).join('')||'<p class="addr">No speaker proposals match.</p>';

    // was: the values before this change. If the save fails, the page goes back to them.
    async function saveSpeaker(si,redrawAfter,was){
      const sp=spk.speakers[si];if(!sp)return;
      const say=(text,bad)=>{const m=document.getElementById('spk-msg-'+si);if(m){m.className='small'+(bad?' err':'');m.textContent=text}};
      const lockRow=on=>['spk-st-','spk-ev-','spk-hs-','spk-save-'].forEach(k=>{const el=document.getElementById(k+si);if(el)el.disabled=on});
      lockRow(true);say('Saving…');
      try{
        const ev=sp.eventId?(spk.events||[]).find(e=>e.id===sp.eventId):null;
        const eventName=sp.eventId?String((ev&&ev.name)||sp.eventName||''):'';
        const res=await call('speakers-status',{id:sp.id,speakerId:sp.id,status:sp.status,eventId:sp.eventId,luncheonId:sp.eventId,eventName,headshotApproved:sp.headshotApproved,notes:sp.notes});
        if(!res.ok)throw new Error(res.error||'Save failed');
        if('notes' in was)spkTyped(sp,'notes');
        if(res.reply){sp.reply=res.reply;const ml=document.getElementById('spk-mail-'+si);if(ml&&sp.email)ml.href=spkMailto(sp)}
        drawTiles();
        if(redrawAfter)drawList();
        say('Saved');
      }catch(e){
        Object.assign(sp,was);
        drawList();
        say('notes' in was?'Could not save the notes: '+plain(e):'Could not save, so the change was undone: '+plain(e),true);
      }
      lockRow(false);
    }
    document.querySelectorAll('select.spk-st').forEach(sel=>sel.onchange=()=>{
      const si=+sel.dataset.si,sp=spk.speakers[si];if(!sp)return;
      const was={status:sp.status};
      sp.status=sel.value;sel.dataset.s=sel.value;
      return saveSpeaker(si,true,was);
    });
    document.querySelectorAll('select.spk-ev').forEach(sel=>sel.onchange=()=>{
      const si=+sel.dataset.si,sp=spk.speakers[si];if(!sp)return;
      const was={eventId:sp.eventId,eventName:sp.eventName};
      sp.eventId=sel.value;
      const ev=sp.eventId?(spk.events||[]).find(e=>e.id===sp.eventId):null;
      const selOpt=(sel.selectedOptions&&sel.selectedOptions[0])||(sel.options&&sel.selectedIndex>=0&&sel.options[sel.selectedIndex]);
      const month=SP_MONTHS.find(x=>x.id===sp.eventId);
      const optText=month?month.name:!ev&&sp.eventId&&selOpt?selOpt.text:'';
      sp.eventName=sp.eventId?String((ev&&ev.name)||optText||''):'';
      return saveSpeaker(si,true,was);
    });
    document.querySelectorAll('input.spk-hs').forEach(chk=>chk.onchange=()=>{
      const si=+chk.dataset.si,sp=spk.speakers[si];if(!sp)return;
      const was={headshotApproved:sp.headshotApproved};
      sp.headshotApproved=Boolean(chk.checked);
      return saveSpeaker(si,false,was);
    });
    document.querySelectorAll('button[data-spk-save]').forEach(btn=>btn.onclick=()=>{
      const si=+btn.dataset.spkSave,sp=spk.speakers[si],ta=document.getElementById('spk-notes-'+si);
      if(!sp)return;
      const was={notes:sp.notes};
      if(ta)sp.notes=ta.value;
      return saveSpeaker(si,false,was);
    });
    document.querySelectorAll('textarea.spk-notes').forEach(ta=>ta.oninput=()=>{const sp=spk.speakers[+ta.dataset.si];if(sp)spkTyped(sp,'notes',ta.value===sp.notes?undefined:ta.value)});
    document.querySelectorAll('button[data-spk-edit]').forEach(btn=>btn.onclick=()=>{
      const si=+btn.dataset.spkEdit,sp=spk.speakers[si];if(!sp)return;
      sp._editOpen=true;sp._editMsg='';drawList();
      const el=document.getElementById('spk-e-name-'+si);if(el)el.focus();
    });
    // Only fields that differ are kept, each with the text it replaces, so nobody else's change is overwritten.
    const flat=s=>String(s||'').replace(/\s+/g,' ').trim();
    document.querySelectorAll('.spk-e').forEach(el=>el.oninput=()=>{
      const sp=spk.speakers[+el.dataset.si],k=el.dataset.k;if(!sp)return;
      const edit=Object.assign({},(SPK_TYPED[sp.id]||{}).edit),was=edit[k]?edit[k].was:sp[k];
      if(flat(el.value)===flat(was))delete edit[k];else edit[k]={was,now:el.value};
      spkTyped(sp,'edit',Object.keys(edit).length?edit:undefined);
    });
    const closeEdit=(si,msg)=>{
      const sp=spk.speakers[si];
      spkTyped(sp,'edit');sp._editOpen=false;sp._editMsg=msg;
      if(SPK!==spk||!document.getElementById('spk-list'))return;   // another tab, or a newer list, is showing
      drawList();
      const b=document.getElementById('spk-edit-btn-'+si);if(b)b.focus();
    };
    document.querySelectorAll('button[data-spk-ecancel]').forEach(btn=>btn.onclick=()=>closeEdit(+btn.dataset.spkEcancel,''));
    document.querySelectorAll('button[data-spk-esave]').forEach(btn=>btn.onclick=async()=>{
      const si=+btn.dataset.spkEsave,sp=spk.speakers[si];if(!sp)return;
      const changes=(SPK_TYPED[sp.id]||{}).edit;
      if(!changes)return closeEdit(si,'Nothing was changed.');
      const say=(text,bad)=>{const m=document.getElementById('spk-emsg-'+si);if(m){m.className='small'+(bad?' err':'');m.textContent=text}};
      const lock=on=>['spk-esave-','spk-ecancel-'].concat(SPK_FIELDS.map(f=>'spk-e-'+f[0]+'-')).forEach(k=>{const el=document.getElementById(k+si);if(el)el.disabled=on});
      lock(true);say('Saving…');
      try{
        const res=await call('speakers-edit',{speakerId:sp.id,changes});
        if(!res.ok)throw new Error(res.error||'Save failed');
        const now=res.speaker,typedDesc=(SPK_TYPED[sp.id]||{}).description!=null;
        SPK_FIELDS.forEach(([k])=>{if(now)sp[k]=String(now[k]||'');else if(changes[k])sp[k]=flat(changes[k].now)});
        if(now){sp.reply=now.reply;if(!typedDesc)sp.description=String(now.description||'')}
        const listed=['name','credentials','organization','title','abstract','bio'].some(k=>changes[k]);
        closeEdit(si,'Saved.'+(!listed||sp.status==='Declined'?'':(!now?' Reload the page to see the new luncheon description.':res.ownDescription||typedDesc?' The luncheon description below was edited by hand, so make the change there too.':' The luncheon description below is updated too.')
          +(sp.status==='Scheduled'?' If it is already in Square, send it again.':'')));
      }catch(e){lock(false);say('Could not save: '+plain(e),true)}
    });
    // The edited text is kept on the speaker, so redrawing the list does not lose it.
    document.querySelectorAll('textarea.spk-desc').forEach(ta=>ta.oninput=()=>{const sp=spk.speakers[+ta.dataset.si];if(sp){sp.description=ta.value;sp._descOpen=true;spkTyped(sp,'description',ta.value)}});
    const descNote=(si,text,bad)=>{const n=document.getElementById('spk-dmsg-'+si);if(n){n.className='small'+(bad?' err':'');n.textContent=text}};
    async function saveDescription(si){
      const sp=spk.speakers[si],res=await call('speakers-description',{speakerId:sp.id,description:sp.description});
      if(!res.ok)throw new Error(res.error||'Save failed');
      sp.description=String(res.description||'');spkTyped(sp,'description');
      const ta=document.getElementById('spk-desc-'+si);if(ta)ta.value=sp.description;
    }
    document.querySelectorAll('button[data-spk-desc-save]').forEach(btn=>btn.onclick=async()=>{
      const si=+btn.dataset.spkDescSave;if(!spk.speakers[si])return;
      btn.disabled=true;descNote(si,'Saving…');
      try{await saveDescription(si);descNote(si,'Description saved.')}catch(e){descNote(si,'Could not save: '+plain(e),true)}
      btn.disabled=false;
    });
    document.querySelectorAll('button[data-spk-desc-copy]').forEach(btn=>btn.onclick=async()=>{
      const si=+btn.dataset.spkDescCopy,sp=spk.speakers[si];if(!sp)return;
      const ok=await copyText(sp.description);
      descNote(si,ok?'Description copied.':'Could not copy.',!ok);
    });
    // Saves the text, shows it next to what Square has now, and sends it only after Replace is pressed.
    document.querySelectorAll('button[data-spk-square]').forEach(btn=>btn.onclick=async()=>{
      const si=+btn.dataset.spkSquare,sp=spk.speakers[si],box=document.getElementById('spk-sq-'+si);if(!sp||!box)return;
      btn.disabled=true;descNote(si,'Reading the Square listing…');
      try{
        const linkEl=document.getElementById('spk-link-'+si),link=String((linkEl&&linkEl.value)||'').trim(),req=Object.assign({speakerId:sp.id},link?{link}:{});
        sp._link=link;
        await saveDescription(si);
        const p=await call('speakers-square',req);
        if(!p.ok)throw new Error(p.error||'Square is not available');
        descNote(si,'');
        const pre=(label,text)=>'<div><div class="small" style="font-weight:600">'+label+'</div><div class="mt note" style="white-space:pre-wrap">'+esc(text||'(empty)')+'</div></div>';
        box.innerHTML='<p class="small"><b>'+esc(p.name)+'</b>'+(p.test?' (test event)':'')+(p.visibility?' · '+esc(String(p.visibility).toLowerCase())+' on the Square site':'')+'</p>'+pre('In Square now',p.current)+pre('Will be replaced with',p.next)
          +(p.headshot?'<label class="chk"><input type="checkbox" id="spk-sq-hs-'+si+'"'+(p.headshotSent?'':' checked')+'> '+(p.headshotSent?'Send the headshot again':'Include headshot')+(p.hasPicture?' (replaces the event\'s main picture)':' (becomes the event\'s main picture)')+'</label>'
            +(sp.headshotUrl?'<img src="'+esc(sp.headshotUrl)+'" alt="Headshot to send" style="max-width:120px;border-radius:8px">':'')
            :'<p class="small">'+(sp.headshotKey?'The headshot is not included: tick "Headshot approved" first.':'No headshot on file.')+'</p>')
          +'<div class="b"><button type="button" class="act" id="spk-sq-yes-'+si+'">Replace it in Square</button><button type="button" class="act" id="spk-sq-no-'+si+'">Cancel</button></div>';
        const close=()=>{box.innerHTML='';btn.disabled=false};
        document.getElementById('spk-sq-no-'+si).onclick=close;
        const yes=document.getElementById('spk-sq-yes-'+si);
        yes.onclick=async()=>{
          const hs=document.getElementById('spk-sq-hs-'+si),withHs=Boolean(p.headshot&&hs&&hs.checked);
          yes.disabled=true;descNote(si,'Sending to Square…');
          try{
            const r=await call('speakers-square',Object.assign({},req,{version:p.version},withHs?{headshot:true}:{}));
            if(!r.ok)throw new Error(r.error||'Send failed');
            descNote(si,'Sent. Square now has this description'+(withHs?' and headshot':'')+(linkEl?'. Make the event visible in Square when it is ready; the website lists it within about an hour.':'; the website picks it up within about an hour.'));
          }catch(e){descNote(si,'Not confirmed: '+plain(e),true)}
          close();
        };
      }catch(e){descNote(si,'That did not work: '+plain(e),true);btn.disabled=false}
    });
    document.querySelectorAll('button[data-spk-ics]').forEach(btn=>btn.onclick=()=>{
      const si=+btn.dataset.spkIcs,sp=spk.speakers[si];if(!sp)return;
      const ev=(spk.events||[]).find(e=>e.id===sp.eventId)||null;
      const ics=spkIcsText(sp,ev);if(!ics)return;
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([ics],{type:'text/calendar;charset=utf-8'}));
      a.download=(sp.name||'speaker').toLowerCase().replace(/[^a-z0-9]+/g,'-')+'.ics';
      a.click();
    });
    drawTiles();
  }
  $('#spk-q').oninput=drawList;
  drawList();
}
async function showSpeakers(){
  shell('Speakers','<p class="small">Loading speakers…</p>');
  try{
    const [spRes,fbEvents]=await Promise.all([
      call('speakers-list'),
      loadHeadcountFallbackEvents().catch(()=>[])
    ]);
    if(spRes.ok===false)throw new Error(spRes.error||'read');
    SPK=spkNormalize(spRes,fbEvents);
    renderSpeakers(SPK);
  }catch(e){
    if(e.status===401){page('<p class="card err">Your sign-in has expired. Sign in again at the top of the page.</p>');return}
    shell('Speakers','<p class="err">Could not load the speakers: '+esc(plain(e))+'</p>');
  }
}

