// ---- Agenda. A Google Doc for each board meeting; the Worker fills in the dates, luncheons and monthly duties ----
let AGENDA=null;
const AG_PLACE='apwa-agenda-place',AG_TIME='apwa-agenda-time';
// The board meets on the first Thursday: this month's if it is still ahead, else next month's.
function agendaNext(now){
  const first=(y,m)=>{const d=new Date(Date.UTC(y,m,1));d.setUTCDate(1+(4-d.getUTCDay()+7)%7);return d.toISOString().slice(0,10)};
  const p=pacParts(now.toISOString()),today=p.year+'-'+p.month+'-'+p.day,here=first(+p.year,+p.month-1);
  return here>=today?here:first(+p.year,+p.month);
}
const agendaLink=(a,label)=>/^https:\/\/docs\.google\.com\//.test(a.url||'')?'<a class="act" href="'+esc(a.url)+'" target="_blank" rel="noopener noreferrer">'+label+'</a>':'';
function agendaHtml(st){
  const off=st.busy?' disabled':'',made=(st.agendas||[]).find(a=>a.date===st.date),btn=(what,label)=>'<button class="act" data-do="'+what+'"'+off+'>'+label+'</button>';
  const said=(st.busy?'<p class="small" role="status">'+esc(st.busy)+'</p>':'')+(st.err?'<p class="err" role="alert">'+esc(st.err)+'</p>':'')+(st.msg?'<p class="notice" role="status">'+esc(st.msg)+'</p>':'');
  if(!st.agendas)return said+(st.busy?'':'<div class="b">'+btn('list','Try again')+'</div>');
  const field=(id,label,type,v)=>'<label>'+label+'<input type="'+type+'" id="'+id+'" value="'+esc(v)+'"'+off+'></label>';
  const older=st.agendas.filter(a=>a!==made);
  return '<p class="addr">Makes the board meeting agenda by copying the last one, logos and notes included, then changing the dates and filling in speakers and sponsors. Go through the action items and reports afterward: they come over as they were.</p>'
    +'<div class="ct"><div class="ct-2">'+field('ag-date','Meeting date','date',st.date)+(made?'':field('ag-time','Time','text',st.time)+field('ag-place','Place','text',st.place))+'</div></div>'
    +'<div class="b">'+(made?agendaLink(made,'Open agenda')+btn('update','Update luncheons'):btn('make','Make agenda'))+'</div>'+said
    +'<p class="small">'+(made?'Update luncheons adds speakers marked Scheduled and sponsors marked Confirmed or Paid. It changes only the speaker and sponsor lists and the lines that repeat them, so notes are safe.':'Speakers marked Scheduled and sponsors marked Confirmed or Paid are added to the lists.')+'</p>'
    +(older.length?'<h2>Other agendas</h2>'+older.map(a=>'<div class="sp"><div class="co">'+esc(certDay(a.date))+'</div><div class="b">'+agendaLink(a,'Open')+'</div></div>').join(''):'');
}
async function agendaDo(st,what){
  if(st.busy)return;
  st.err=st.msg='';
  if(what!=='list'&&!st.date){st.err='Choose the meeting date.';return agendaDraw(st)}
  st.busy=what==='make'?'Making the agenda. This takes about half a minute…':what==='update'?'Updating the speaker and sponsor lists…':'Loading agendas…';
  agendaDraw(st);
  try{
    const months=SP_MONTHS.map(m=>({id:m.id,end:m.end}));
    const j=await call('agenda',what==='list'?{do:what}:what==='update'?{do:what,date:st.date,months}:{do:what,date:st.date,time:st.time,place:st.place,months});
    if(!j.ok)throw new Error(j.error||'unknown');
    if(what==='list')st.agendas=j.agendas||[];
    else{
      st.agendas=[j.agenda].concat(st.agendas.filter(a=>a.date!==j.agenda.date)).sort((a,b)=>a.date<b.date?1:-1);
      st.msg=what==='make'?'Agenda made from the '+certDay(j.from)+' one.'+((j.check||[]).length?' Please check: '+j.check.join('; ')+'.':''):(j.changed||[]).length?'Updated: '+j.changed.join(', ')+'.':'The lists were already up to date.';
      if(what==='make'){store(AG_PLACE,st.place);store(AG_TIME,st.time)}
    }
  }catch(e){
    st.err=e.status===401?'Your sign-in has expired. Sign in again at the top of the page.':'That did not work: '+plain(e);
  }finally{st.busy=''}
  agendaDraw(st);
}
function agendaDraw(st){
  if(AGENDA!==st||TAB!=='agenda')return;
  shell('Agenda','<div id="agenda">'+agendaHtml(st)+'</div><div id="ag-cal"></div>');
  calShow();
  const root=$('#agenda');if(!root)return;
  root.onclick=e=>{const b=e.target.closest('[data-do]');if(b)agendaDo(st,b.dataset.do)};
  root.oninput=e=>{const k={'ag-time':'time','ag-place':'place'}[e.target.id];if(k)st[k]=e.target.value};
  root.onchange=e=>{if(e.target.id==='ag-date'){st.date=e.target.value;st.msg=st.err='';agendaDraw(st)}};
}
async function showAgenda(){
  const st=AGENDA||(AGENDA={date:agendaNext(new Date()),time:stored(AG_TIME)||'12:00–1:00 PM',place:stored(AG_PLACE)||'',agendas:null,busy:'',msg:'',err:''});
  if(st.busy)return agendaDraw(st);
  await agendaDo(st,'list');
}

