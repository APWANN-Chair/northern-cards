// ---- Certificates (PDH). The rows are the Certificates tab of the Luncheon Registration Sheet; Google makes the PDFs and Gmail drafts ----
let CERT=null;   // what the tab shows; typed keeps unsaved fields while it is redrawn
const certNew=()=>({ev:'',data:null,typed:{},open:{},edit:'',at:'',msg:'',err:'',problems:[],busy:false,run:null});
const certDay=d=>d?new Date(d+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}):'No date';
const certN=(n,one,many)=>n+' '+(n===1?one:many||one+'s');
const certTodo=d=>(d.people||[]).filter(p=>!p.status&&!p.problem);
const CERT_DETAIL={topic:'ct-d-topic',speaker:'ct-d-speaker',pdh:'ct-d-pdh',date:'ct-d-date',location:'ct-d-location'};
const CERT_CHECKED=/(^|, )checked$/i;   // an officer pressed Looks right
function certGroups(people){
  const g={check:[],ready:[],done:[],skip:[]};
  (people||[]).forEach((p,i)=>g[p.status==='Skipped'?'skip':p.status?'done':p.problem||(!CERT_CHECKED.test(p.note)&&(!p.emailOk||(p.note&&!/^(Walk-in|Presenter PDH)$/.test(p.note))))?'check':'ready'].push([p,i]));
  return g;
}
const certOkable=g=>g.check.map(x=>x[0]).filter(p=>!p.problem);   // a row that cannot be made needs an edit, not an approval
// The value of a field on the page: what was typed, else what was saved.
const certVal=(st,id,saved)=>id in st.typed?st.typed[id]:saved==null?'':String(saved);
function certField(st,id,label,saved,type,attrs){
  return '<label>'+label+'<input type="'+(type||'text')+'" id="'+id+'" value="'+esc(certVal(st,id,saved))+'"'+(attrs?' '+attrs:'')+(st.busy?' disabled':'')+'></label>';
}
const CERT_HRS='step="0.25" min="0" max="8"';
const certHrs=v=>String(v).trim()===''?'':Number(v);   // blank is refused; 0 is allowed
function certSaid(st){
  return (st.busy&&!st.run?'<p class="small" role="status">Working…</p>':'')+(st.err?'<p class="err" role="alert">'+esc(st.err)+'</p>':'')+(st.msg?'<p class="notice" role="status">'+esc(st.msg)+'</p>':'')
    +(st.problems.length?'<p class="err">Not made: '+st.problems.map(esc).join('; ')+'</p>':'');
}
function certPersonHtml(st,p,i,kind){
  const btn=(what,label)=>'<button class="act" data-do="'+what+'" data-i="'+i+'"'+(st.busy?' disabled':'')+'>'+label+'</button>';
  if(st.edit&&st.edit===p.rowKey)return '<div class="sp ct-'+kind+'"><div class="ct">'+certField(st,'ct-e-name','Name on the certificate',p.name)+certField(st,'ct-e-email','Email',p.email,'email')
    +certField(st,'ct-e-topic','Topic',p.topic)+'<div class="ct-2">'+certField(st,'ct-e-pdh','PDH hours',p.pdh,'number',CERT_HRS)+'</div></div>'
    +'<div class="b">'+btn('save','Save')+btn('cancel','Cancel')+'</div>'+(st.at==='edit'?certSaid(st):'')+'</div>';
  const ev=st.data.event,own=[p.pdh!=null&&p.pdh!==ev.pdh?p.pdh+' PDH':'',p.topic&&p.topic!==ev.topic?'Topic: '+p.topic:''].filter(Boolean).join(' · ');
  // Short facts go beside the name and on the email line, so every card in Ready is the same height.
  const tag=/^(Walk-in|Presenter PDH|Checked)(, checked)?$/i.test(p.note)&&kind!=='done'?p.note.replace('Presenter PDH','presenter').toLowerCase():'';
  const mail=p.emailOk||kind==='done'||kind==='skip'?esc(p.email):(p.email?esc(p.email)+' ':'')+'<span class="badge-warn">'+(p.email?'Email looks wrong':'No email')+'</span>';
  return '<div class="sp ct-'+kind+'"><div class="co">'+esc(p.name||'(no name)')+(tag?'<span class="ct-tag"> ('+esc(tag)+')</span>':'')+'</div><div class="mt ct-mail">'+[mail,esc(own)].filter(Boolean).join(' · ')+'</div>'
    +(p.problem&&(kind==='check'||kind==='ready')?'<span class="badge-warn">Cannot be made: '+esc(p.problem)+'</span>':'')
    +(p.note&&!tag&&kind!=='done'?'<div class="mt note">'+esc(p.note)+'</div>':'')
    +(kind==='done'?'<div class="mt note">'+(/^PDF only/.test(p.status)?'<span class="badge-warn">'+esc(p.status)+'</span>':esc(p.status))+(p.certId?' · '+esc(p.certId):'')+'</div>':'')
    +'<div class="b">'+(kind==='skip'?btn('unskip','Put back'):kind==='done'?(p.pdf?'<a class="act" href="'+esc(p.pdf)+'" target="_blank" rel="noopener noreferrer">Open PDF</a>':'')+btn('redo','Make again…'):(kind==='check'&&!p.problem?btn('approve',p.emailOk?'Looks right':'OK without email'):'')+btn('edit','Edit')+btn('skip','Leave out'))+'</div></div>';
}
function certHtml(st){
  const d=st.data,off=st.busy?' disabled':'';
  const near=certSaid(st),said=st.at?'':near;   // next to the button that was pressed
  if(!d)return st.busy?'<p class="small">Loading certificates…</p>':said+'<div class="b"><button class="act" data-do="reload">Try again</button></div>';
  if(!d.events.length)return said+'<p class="addr">No one is checked in for a luncheon yet. Tick people on the Attendees tab, then come back here.</p>';
  let out='<div class="ct"><label>Luncheon<select id="ct-ev"'+off+'>'+d.events.map(e=>'<option value="'+esc(e.id)+'"'+(e.id===st.ev?' selected':'')+'>'+esc(certDay(e.date)+' · '+e.name+' · '+(e.archived?'archived':e.rows?e.made+' made, '+e.left+' to do':e.checkedIn+' checked in'))+'</option>').join('')+'</select></label></div>';
  if(!d.ready)out+='<p class="notice">Certificates are not set up yet. In the Luncheon Registration Sheet, choose APWA PDH, then Set up certificates.</p>';
  if(!d.event)return out+said;
  if(d.event.archived&&!st.open.old)return out+'<p class="notice">This luncheon is archived. Reopen it to make a certificate again or add someone who was missed. Its archive Sheet stays as it is.</p><div class="ct"><button class="go" data-do="reopen"'+off+'>Reopen this luncheon</button></div>'+said;
  const ev=d.event,g=certGroups(d.people),rows=d.people.length||(ev.archived?1:0),wait=d.waiting.length,todo=certTodo(d).length;
  // 1. Details and the list of people
  out+='<details data-open="det"'+((st.open.det==null?!rows||wait:st.open.det)?' open':'')+'><summary>Luncheon details</summary><p class="small">Printed on every certificate.'+(ev.fromSquare?' Filled in from the event on Square.':'')+' Hours or a topic changed for one person stay as they are.</p><div class="ct">'
    +certField(st,'ct-d-topic','Presentation topic',ev.topic)+certField(st,'ct-d-speaker','Speaker',ev.speaker)
    +'<div class="ct-2">'+certField(st,'ct-d-pdh','PDH hours',ev.pdh,'number',CERT_HRS)+certField(st,'ct-d-date','Date',ev.date,'date')+'</div>'+certField(st,'ct-d-location','Location',ev.location)
    +'<button class="go" data-do="prepare"'+off+'>'+(!rows?'List '+certN(wait,'person','people')+' checked in':wait?'Save details and add '+certN(wait,'person','people')+' checked in since':'Save details')+'</button></div>'
    +(wait?'<p class="small">'+(rows?'Checked in since: ':'Checked in: ')+d.waiting.map(p=>esc(p.name||'(no name)')).join(', ')+'</p>':'')+'</details>';
  if(rows){
    // 2. Make
    const noMail=certTodo(d).filter(p=>!p.emailOk).length;
    if(st.run)out+='<div class="ct-bar"><i style="width:'+Math.round(100*Math.min(1,st.run.made/st.run.total))+'%"></i></div><p class="small" role="status">Made '+st.run.made+' of '+st.run.total+'. Keep this page open.'+(st.run.stop?' Stopping after this batch…':'')+'</p><button class="act" data-do="stop"'+(st.run.stop?' disabled':'')+'>Stop</button>';
    else out+='<div class="ct"><button class="go" data-do="make"'+(todo&&d.ready?off:' disabled')+'>'+(todo?'Make '+certN(todo,'certificate'):'Nothing left to make')+'</button></div><p class="small">Each one is a PDF in Drive and a draft in the chapter Gmail. Nothing is sent until you send it there.'+(noMail?' '+certN(noMail,'person has','people have')+' no usable email and will get a PDF only.':'')+'</p>';
    out+=said;
    if(g.done.length&&!st.run)out+='<a class="act" href="https://mail.google.com/mail/'+(d.gmailAccount?'?authuser='+encodeURIComponent(d.gmailAccount):'')+'#drafts" target="_blank" rel="noopener noreferrer">Open Gmail drafts</a>';
    // 3. People
    [['check','Check these first'],['ready','Ready'],['done','Finished'],['skip','Left out']].forEach(k=>{
      if(g[k[0]].length)out+='<h2>'+k[1]+'<span>'+g[k[0]].length+'</span></h2>'+(k[0]==='check'&&certOkable(g).length>1?'<div class="b" style="margin-bottom:10px"><button class="act" data-do="approve-all"'+off+'>All '+certOkable(g).length+' look right</button></div>':'')+'<div class="ct-list">'+g[k[0]].map(x=>certPersonHtml(st,x[0],x[1],k[0])).join('')+'</div>';
    });
    const pres=certVal(st,'ct-a-kind','walkin')==='presenter';
    out+='<details data-open="add"'+(st.open.add?' open':'')+'><summary>Add someone: missed, walk-in or presenter</summary><div class="ct"><label>Who<select id="ct-a-kind"'+off+'><option value="walkin">Attendee (missed or walk-in)</option><option value="presenter"'+(pres?' selected':'')+'>Presenter</option></select></label>'
      +certField(st,'ct-a-name','Name on the certificate',pres?ev.speaker:'')+certField(st,'ct-a-email','Email','','email')+certField(st,'ct-a-topic','Topic',ev.topic)
      +'<div class="ct-2">'+certField(st,'ct-a-pdh','PDH hours',ev.pdh,'number',CERT_HRS)+'</div><button class="go" data-do="add"'+off+'>Add</button>'+(st.at==='add'?near:'')+'</div></details>';
  }else out+=said;
  return out+'<div class="b"><button class="act" data-do="reload"'+off+'>Reload the list</button></div>';
}
const certErr=e=>e.status===401?'Your sign-in has expired. Sign in again at the top of the page.':/^(TypeError|SyntaxError)$/.test(e.name)?'No answer from the server. Check your connection and reload the list.':plain(e);
const certForget=(st,prefix)=>Object.keys(st.typed).forEach(k=>{if(k.startsWith(prefix))delete st.typed[k]});
// One request. Every answer carries the whole list again.
async function certAsk(st,fields){
  st.at=fields.do==='save'?'edit':fields.do==='add'?'add':'';
  st.busy=true;st.err='';st.msg='';st.problems=[];certDraw(st);
  let j=null;
  try{
    j=await call('cert',Object.assign({eventId:st.ev},fields));
    if(!j.ok)throw new Error(j.error||'Something went wrong.');
    st.data=j;st.msg=j.message||'';if(j.event)st.ev=j.event.id;
  }catch(e){j=null;st.err=certErr(e)}
  st.busy=false;certDraw(st);
  return j;
}
async function certMake(st){
  const total=certTodo(st.data).length;
  st.run={total,made:0,drafted:0,stop:false};st.busy=true;st.err='';st.msg='';st.problems=[];certDraw(st);
  let left=total,failed='';
  try{
    for(;;){
      const j=await call('cert',{do:'make',eventId:st.ev});
      if(!j.ok)throw new Error(j.error||'Something went wrong.');
      st.data=j;st.run.made+=j.made;st.run.drafted+=j.drafted;st.problems=j.problems||[];
      const stuck=!j.made&&j.left>=left;left=j.left;
      if(!left||stuck||st.run.stop||CERT!==st||TAB!=='certificates')break;   // leaving the tab stops after this batch
      certDraw(st);
    }
  }catch(e){failed=certErr(e)+' Nothing is made twice: press Make again to finish the rest.'}
  const r=st.run;
  st.msg=r.made?'Made '+certN(r.made,'certificate')+' and saved '+certN(r.drafted,'Gmail draft')+'.'+(left?' '+left+' still to do.':' Open Gmail drafts, look them over, and send.'):'';
  st.err=failed;st.run=null;st.busy=false;certDraw(st);
}
async function certDo(st,what,i){
  const p=st.data&&st.data.people&&st.data.people[i],who=p?{row:p.row,rowKey:p.rowKey}:{},ev=st.data&&st.data.event;
  const person=pre=>({name:certVal(st,pre+'name',''),email:certVal(st,pre+'email',''),topic:certVal(st,pre+'topic',''),pdh:certHrs(certVal(st,pre+'pdh',''))});
  if(what==='reload')return certAsk(st,{do:'list'});
  if(what==='stop'){if(st.run)st.run.stop=true;return certDraw(st)}
  if(st.busy)return;
  if(what==='edit'){certForget(st,'ct-e-');st.at=st.err=st.msg='';st.edit=p.rowKey;Object.assign(st.typed,{'ct-e-name':p.name,'ct-e-email':p.email,'ct-e-topic':p.topic,'ct-e-pdh':String(p.pdh==null?ev.pdh:p.pdh)});return certDraw(st,'ct-e-name')}
  if(what==='cancel'){certForget(st,'ct-e-');st.edit=st.at=st.err='';return certDraw(st)}
  if(what==='save'){if(await certAsk(st,Object.assign({do:'save'},who,person('ct-e-')))){certForget(st,'ct-e-');st.edit=st.at='';certDraw(st)}return}
  if(what==='prepare'){
    const f={do:'prepare'};Object.keys(CERT_DETAIL).forEach(k=>{f[k]=certVal(st,CERT_DETAIL[k],ev[k])});f.pdh=certHrs(f.pdh);
    if(await certAsk(st,f)){certForget(st,'ct-d-');delete st.open.det;certDraw(st)}
    return;
  }
  if(what==='add'){
    const kind=certVal(st,'ct-a-kind','walkin'),f={do:'add',kind,name:certVal(st,'ct-a-name',kind==='presenter'?ev.speaker:''),email:certVal(st,'ct-a-email',''),topic:certVal(st,'ct-a-topic',ev.topic),pdh:certHrs(certVal(st,'ct-a-pdh',ev.pdh))};
    if(await certAsk(st,f)){certForget(st,'ct-a-');certDraw(st)}
    return;
  }
  if(what==='redo'&&!confirm('Make the certificate for '+p.name+' again? It keeps its number. Delete the earlier Gmail draft, or tell them which copy to keep if it was sent.'))return;
  if(what==='skip'||what==='unskip'||what==='redo')return certAsk(st,Object.assign({do:'status',action:what},who));
  if(what==='reopen'){if(await certAsk(st,{do:'reopen'})){st.open.old=true;st.open.add=!st.data.people.length;certDraw(st)}return}
  if(what==='approve')return certAsk(st,{do:'approve',rows:[who]});
  if(what==='approve-all'){
    const list=certOkable(certGroups(st.data.people)),noMail=list.filter(x=>!x.emailOk).length;
    if(noMail&&!confirm('Approve all '+list.length+'? '+certN(noMail,'person has','people have')+' no usable email and will get a PDF only.'))return;
    return certAsk(st,{do:'approve',rows:list.map(x=>({row:x.row,rowKey:x.rowKey}))});
  }
  if(what==='make'){
    st.at='';
    const unsaved=Object.keys(CERT_DETAIL).some(k=>certVal(st,CERT_DETAIL[k],ev[k])!==String(ev[k]==null?'':ev[k]));
    if(unsaved||st.edit){st.msg='';st.err=st.edit?'Save or cancel the person you are editing first.':'Save the luncheon details first, or reload the page to drop the change.';return certDraw(st)}
    const list=certTodo(st.data),noMail=list.filter(x=>!x.emailOk).length,wait=st.data.waiting.length,zero=list.filter(x=>x.pdh===0).length;
    if(!confirm('Make '+certN(list.length,'certificate')+'? Drafts are saved in the chapter Gmail. Nothing is sent.'+(zero?' '+(zero===1?'1 shows':zero+' show')+' 0 PDH hours.':'')+(noMail?' '+certN(noMail,'person has','people have')+' no usable email and will get a PDF only.':'')+(wait?' '+certN(wait,'person','people')+' checked in since are not on the list yet.':'')))return;
    return certMake(st);
  }
}
function certDraw(st,focus){
  if(CERT!==st||TAB!=='certificates')return;
  shell('PDH Certs','<div id="cert">'+certHtml(st)+'</div>');
  const root=$('#cert');if(!root)return;
  root.onclick=e=>{
    const s=e.target.closest('summary');if(s){st.open[s.parentNode.dataset.open]=!s.parentNode.open;return}   // about to open or close: kept for the next redraw
    const b=e.target.closest('[data-do]');if(b)certDo(st,b.dataset.do,Number(b.dataset.i));
  };
  root.oninput=e=>{if(/^ct-[dea]-/.test(e.target.id))st.typed[e.target.id]=e.target.value};
  root.onchange=e=>{
    if(e.target.id==='ct-ev'){const n=certNew();n.data=st.data;n.ev=e.target.value;CERT=n;certAsk(n,{do:'list'})}
    else if(e.target.id==='ct-a-kind')certDraw(st);
  };
  const f=focus&&$('#'+focus);if(f)f.focus();
}
async function showCertificates(){
  const st=CERT||(CERT=certNew());
  if(st.busy)return certDraw(st);   // still making certificates, or loading
  await certAsk(st,{do:'list'});   // the newest luncheon, or the one picked before
}

