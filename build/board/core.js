const CK=/*CHECKIN*/"";
const SP_MONTHS=/*SPONSOR_MONTHS*/[];
const ICONS=/*ICONS*/[];   // build/icons.json: [icon, words to find it by]
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const store=(k,v)=>{try{v==null?localStorage.removeItem(k):localStorage.setItem(k,v)}catch(_){}};
const stored=k=>{try{return localStorage.getItem(k)}catch(_){return null}};
// The Attendees keys (apwa-att-*, apwa-ck-*) are the ones the cards' Attendees tab used, so a phone with unsent offline ticks there keeps them here.
const PASS='apwa-att-pass';   // the board passphrase from before the sign-in: only ever deleted
const TABS=['sponsors','speakers','feedback','attendees','headcount','certificates','promo','email','agenda','stats'];
const tabOf=h=>{const t=(h||'').slice(1);return TABS.includes(t)?t:'sponsors'};
let TAB=tabOf(location.hash),SP=null,FB=null,SPK=null,PENDING=0,EDITS=0,FRESH=0,LOADING=null;   // EDITS counts sponsor changes, so a list read before one is not shown after it
const CACHE='apwa-board-cache';
// On a computer, email links open a new message in the chapter Gmail instead of whatever mail app the computer picks.
// Phones keep their own mail app.
function gmailUrl(mailto,account){
  const m=/^mailto:([^?]*)\??(.*)$/.exec(mailto);
  return 'https://mail.google.com/mail/?'+(account?'authuser='+encodeURIComponent(account)+'&':'')+'view=cm&fs=1&to='+encodeURIComponent(decodeURIComponent(m[1]))+(m[2]?'&'+m[2].replace(/(^|&)subject=/,'$1su='):'');
}
function openInGmail(e){
  const a=e.target&&e.target.closest?e.target.closest('a[href^="mailto:"]'):null;
  const own=!!(a&&a.dataset&&a.dataset.account!=null);   // the venue email: the signed-in officer's Gmail, or the browser's current one
  const account=own?a.dataset.account:SP&&SP.gmailAccount;   // from the Worker; without it the link works as usual
  if(!a||(!account&&!own)||!window.matchMedia)return;
  const touch=!window.matchMedia('(pointer:fine)').matches;
  if(touch&&!(account&&a.dataset&&a.dataset.invite))return;
  e.preventDefault();
  if(touch)return draftWithInvite(a,account);
  if(a.dataset&&a.dataset.spMail)return openDraft(a,account,'sponsors-draft',a.dataset.spMail);
  if(a.dataset&&a.dataset.spkMail)return openDraft(a,account,'speakers-draft',a.dataset.spkMail);
  if(a.dataset&&a.dataset.fbMail)return openDraft(a,account,'feedback-draft',a.dataset.fbMail);
  window.open(gmailUrl(a.getAttribute('href'),account),'_blank','noopener');
}
// Saves a draft in the chapter Gmail, then opens that mailbox at the draft. If that fails, a plain new message opens instead.
async function openDraft(a,account,op,row){
  const w=window.open('','_blank');   // opened now: browsers block a tab opened after waiting
  if(w){w.opener=null;try{w.document.body.textContent='Starting your draft in Gmail…'}catch(_){}}
  let url=gmailUrl(a.getAttribute('href'),account),problem='';
  mailNote(a,'');
  try{
    const j=await call(op,{row});
    if(!j.ok)problem=plain({message:j.error});
    else url='https://mail.google.com/mail/?authuser='+encodeURIComponent(account)+'#drafts'+(/^[a-z0-9]+$/i.test(j.threadId||'')?'/'+j.threadId:'');
  }catch(e){problem=plain(e)}
  if(problem&&a.dataset.invite)mailNote(a,'The message that opened has no calendar invite, because the Gmail draft could not be saved: '+problem+' Close it and press Email again.',true);
  if(w)w.location.replace(url);else location.href=url;
}
// The line under a speaker's buttons.
function mailNote(a,text,bad){
  const n=/^spk-mail-/.test(a.id||'')&&document.getElementById(a.id.replace('mail','emsg'));
  if(n){n.className='small'+(bad?' err':'');n.textContent=text}
}
// A phone's or tablet's mail app cannot be handed a file, so a message with an invite is saved in the chapter Gmail there too.
async function draftWithInvite(a,account){
  mailNote(a,'Saving a draft in Gmail…');
  try{
    const j=await call('speakers-draft',{row:a.dataset.spkMail});
    if(!j.ok)throw new Error(j.error||'Save failed');
    mailNote(a,'The email is saved in '+account+' with the calendar invite attached. Open Gmail, then Drafts, to review and send it.');
  }catch(e){mailNote(a,'Could not save the Gmail draft: '+plain(e)+' Press Email again.',true)}
}
if(document.addEventListener)document.addEventListener('click',openInGmail);
// Shown over every tab when the sign-in has run out or the address is not an officer's; gone after the next answer.
function signInNotice(text,again){
  const n=$('#signin');if(!n)return;
  n.hidden=!text;n.innerHTML=text?'<span>'+esc(text)+'</span>'+(again?' <button type="button" class="act" id="signin-go">Sign in again</button>':''):'';
  if(text&&again)$('#signin-go').onclick=()=>location.reload();
}
function checkSignIn(r,j){
  if(r.status===401||r.redirected)signInNotice('Your sign-in has expired. Check-ins waiting to send are kept.',true);
  else signInNotice(j&&j.code==='not_an_officer'?j.error:'');
}
// The header makes Cloudflare Access answer 401 when the sign-in has run out; without it the page sees "no connection".
// An error in words that say what to do. The Worker's own sentences are shown as they are.
const PLAIN={
  conflict:'someone else saved this after you opened it. Reload the page to see their version, then make your change again.',
  missing:'it is no longer in the Google Sheet. Reload the page.',
  duplicate:'there is already an entry like this.',
  square_unconfigured:'Square is not connected. Use Confirm (Check), or tell the branch chair.',
  square_invoice_failed:'Square did not make the invoice. Try again in a minute.',
  speakers_unconfigured:'the Speakers sheet is not connected. Tell the branch chair.',
  email_unconfigured:'sending email is not set up. Tell the branch chair.',
  email_send_failed:'the email did not go out. Try again in a minute.',
  draft_unconfigured:'Gmail drafts are not set up. Tell the branch chair.',
  file_too_large:'the file is too large.',
  empty_file:'the file is empty.'
};
function plain(e){
  const m=String((e&&e.message)||'');
  if(e&&e.status===401)return 'your sign-in has expired. Sign in again at the top of the page.';
  if(e&&e.name==='TypeError')return 'no answer from the server. Check your connection and try again.';
  if(e&&e.name==='SyntaxError'||/not JSON/.test(m))return 'the server did not give a usable answer. Try again in a minute.';
  return PLAIN[m]||(m&&!/^(undefined|read|fail|[a-z0-9]+(_[a-z0-9]+)+)$/.test(m)?m:'something went wrong'+(/_/.test(m)?' ('+m+')':'')+'. Try again, or tell the branch chair.');
}
function boardFetch(op,payload){
  const send=(url,init)=>fetch(url,Object.assign({},init,{headers:Object.assign({'X-Requested-With':'XMLHttpRequest'},init&&init.headers)}));
  const base=CK.replace(/\/+$/,'');
  if(op==='sp-board')return send(base+'/sponsors');
  if(op==='fb-board')return send(base+'/feedback');
  if(op==='get')return send(base+'/attendees?eventId='+encodeURIComponent((payload&&payload.event)||''));
  if(op==='hc-get')return send(base+'/headcount'+(payload&&payload.eventId?'?eventId='+encodeURIComponent(payload.eventId):''));
  if(op==='email-saved-list')return send(base+'/email/saved');
  if(op==='cal-get')return send(base+'/calendar');
  if(op==='email-look')return send(base+'/email/look');
  if(op==='promo-get')return send(base+'/promo');
  if(op==='li-status')return send(base+'/linkedin');
  if(op==='speakers-list')return send(base+'/speakers');
  if(op==='stats-get'){const q=[];if(payload&&payload.fy)q.push('fy='+encodeURIComponent(payload.fy));if(payload&&payload.refresh)q.push('refresh=1');return send(base+'/stats'+(q.length?'?'+q.join('&'):''));}
  const map={'cert':'/certificates','agenda':'/agenda','cal-save':'/calendar','sp-status':'/sponsors/status','sponsors-confirm':'/sponsors/confirm','sponsors-delete':'/sponsors/delete','sponsors-draft':'/sponsors/draft','feedback-draft':'/feedback/draft','hc-save':'/headcount','hc-sent':'/headcount/sent','li-post':'/linkedin/post','li-off':'/linkedin/disconnect','email-preview':'/email/preview','email-import':'/email/import','email-test':'/email/test','email-draft':'/email/draft','email-people':'/email/people','email-saved':'/email/saved','email-look-save':'/email/look','speakers-status':'/speakers/status','speakers-description':'/speakers/description','speakers-edit':'/speakers/edit','speakers-square':'/speakers/square','speakers-draft':'/speakers/draft','stats-refresh':'/stats/refresh'};
  const path=map[op]||'/checkin';
  const body=op==='set'&&payload&&payload.changes!==undefined?{event:payload.event,changes:payload.changes}:(payload||{});
  return send(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
}
async function call(op,extra){
  const r=await boardFetch(op,extra);
  if(r.status===401||r.redirected){checkSignIn(r);const e=new Error('HTTP 401');e.status=401;throw e}
  const j=await r.json();checkSignIn(r,j);
  return j;
}
// Google takes a second or two per request, so: show the last copy at once, load both tabs together, refresh quietly.
// Names and emails of people who left feedback are not kept on the phone; they appear once the refresh is done.
const fbNoNames=fb=>{const strip=a=>(a||[]).map(l=>Object.assign({},l,{comments:(l.comments||[]).map(c=>({at:c.at,overall:c.overall,text:c.text}))}));return Object.assign({},fb,{luncheons:strip(fb.luncheons)},fb.other?{other:strip(fb.other)}:{})};
function saveCache(){try{if(SP&&FB)store(CACHE,JSON.stringify({sp:SP,fb:fbNoNames(FB)}))}catch(_){}}
// What this page said about a confirmation stays until the page is reloaded.
function keepNotes(was,now){
  ((now&&now.sponsors)||[]).forEach(n=>{const o=((was&&was.sponsors)||[]).find(x=>x.key===n.key);if(o&&o._confirmMsg&&o.status===n.status)Object.assign(n,{_confirmMsg:o._confirmMsg,_emailed:o._emailed,invoiceUrl:n.invoiceUrl||o.invoiceUrl})});
}
const refreshIfOld=()=>{if(Date.now()-FRESH>300000&&!LOADING)refresh()};
function loadBoard(){
  const seen=EDITS;
  if(!LOADING)LOADING=Promise.all([call('sp-board'),call('fb-board')]).then(([sp,fb])=>{for(const x of [sp,fb])if(x.ok===false)throw new Error(x.error||'read');if(!SP||(PENDING===0&&EDITS===seen)){keepNotes(SP,sp);SP=sp}FB=fb;FRESH=Date.now();saveCache()}).finally(()=>{LOADING=null});
  return LOADING;
}
async function refresh(){
  const note=$('#up');if(note)note.textContent='· Updating…';
  try{
    await loadBoard();
    const typing=document.activeElement&&document.activeElement.classList&&document.activeElement.classList.contains('sp-amt');   // redrawing would erase it
    if(PENDING===0&&!typing&&(TAB==='sponsors'||TAB==='feedback')){
      if(TAB==='sponsors'&&$('#q')&&$('#q').value)sponsors();else show();   // a search stays as typed
    }
    const n2=$('#up');if(n2)n2.textContent='· Up to date';
  }catch(e){const n3=$('#up');if(n3)n3.textContent='· Could not refresh, showing the last copy'}
}
async function wipeCaches(){
  store(PASS,null);store(CACHE,null);
  try{
    for(let i=localStorage.length-1;i>=0;i--){
      const k=localStorage.key(i);
      if(k&&(k.startsWith('apwa-board-')||k==='apwa-att-cache'))localStorage.removeItem(k);
    }
  }catch(_){}
  if(typeof indexedDB!=='undefined'&&indexedDB.databases){
    try{
      const dbs=await indexedDB.databases();
      await Promise.all((dbs||[]).filter(d=>d&&d.name&&d.name.startsWith('apwa-board-')).map(d=>new Promise(res=>{
        const req=indexedDB.deleteDatabase(d.name);req.onsuccess=req.onerror=req.onblocked=()=>res();
      })));
    }catch(_){}
  }
  const sw=navigator.serviceWorker&&navigator.serviceWorker.controller;
  if(sw){
    await new Promise(res=>{
      let done=false;const fin=()=>{if(!done){done=true;res()}};
      setTimeout(fin,400);
      try{
        const mc=typeof MessageChannel!=='undefined'?new MessageChannel():null;
        if(mc){mc.port1.onmessage=fin;sw.postMessage({type:'WIPE_BOARD_CACHE'},[mc.port2])}
        else{sw.postMessage({type:'WIPE_BOARD_CACHE'});fin()}
      }catch(_){try{sw.postMessage({type:'WIPE_BOARD_CACHE'})}catch(__){}fin()}
    });
  }
}
function lock(){
  SP=null;FB=null;SPK=null;ATT=null;CERT=null;HC_EV='';HC_ALL=null;HC_DRAFT=null;SPK_TYPED={};EM=null;FRESH=0;CAL=null;stopPoll();
  store(PASS,null);store(CACHE,null);
  wipeCaches().then(()=>{location.assign('/cdn-cgi/access/logout')});
}
function nav(){
  return '<nav class="tabs">'+[['sponsors','Sponsors'],['speakers','Speakers'],['feedback','Feedback'],['attendees','Attendees'],['headcount','Headcount'],['certificates','PDH Certs'],['promo','Promo'],['email','Email'],['agenda','Agenda'],['stats','Stats']].map(t=>'<a href="#'+t[0]+'" data-t="'+t[0]+'"'+(TAB===t[0]?' aria-current="true"':'')+'>'+t[1]+'</a>').join('')
    +'<a href="#" id="cal-go" class="lock">Subscribe to Calendar</a><a href="#" id="lk" class="lock">Sign out</a></nav>';
}
function wireNav(){
  $('#lk').onclick=e=>{
    e.preventDefault();
    const n=pend().length;
    if(n&&!confirm('You have '+n+' offline check-in'+(n===1?'':'s')+' waiting to sync. Sign out anyway? (Your unsent check-ins will stay queued on this device until you sign back in.)'))return;
    if((HC_DRAFT||Object.keys(SPK_TYPED).length||(EM&&emailUnsaved(EM)))&&!confirm('Something you typed on the board is not saved. Sign out and lose it?'))return;
    lock();
  };
  document.querySelectorAll('nav a[data-t]').forEach(a=>a.onclick=e=>{e.preventDefault();TAB=a.dataset.t;history.replaceState(null,'','#'+TAB);show()});
}
function page(html){$('#v').innerHTML=nav()+html;wireNav()}
function shell(title,inner){page('<article class="card"><div class="role">Board only <span id="up"></span></div><h1>'+title+'</h1>'+inner+'</article>')}
const day=s=>s?new Date(s).toLocaleDateString('en-US',{month:'short',day:'numeric'}):'';
