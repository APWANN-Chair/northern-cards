const LOGO_BY_EMAIL='Received by email';   // saved in the Logo column when the sponsor emailed it instead of uploading
function spLogoInfo(s){
  const rawUrl=s&&(s.logoUrl||s.logo_url||'');
  let url=safeUrl(rawUrl);
  const logoVal=String(s&&s.logo||'').trim();
  if(!url){
    const m=/https?:\/\/[^\s"'<>)]+/i.exec(logoVal);
    url=safeUrl(m?m[0]:logoVal);
  }
  if(!url&&SP&&SP.r2PublicBase&&/^logos\/[^\s"'<>]+$/i.test(logoVal)){
    url=safeUrl(String(SP.r2PublicBase).replace(/\/+$/,'')+'/'+logoVal);
  }
  const hasLogoVal=Boolean(logoVal&&!/^(pending|none|no|-|—)$/i.test(logoVal));
  const uploaded=Boolean(url||hasLogoVal||(s&&(s.logoUploaded===true||/uploaded/i.test(String(s.logoStatus||'')))));
  return {uploaded,url};
}
function spAmountDisplay(amt){
  const raw=String(amt==null?'':amt).trim();
  if(!raw)return '';
  return raw.startsWith('$')?raw:'$'+raw;
}
function spAmountInputVal(s){
  const raw=String(s&&s.amount!=null?s.amount:'').replace(/[$,\s]/g,'').trim();
  if(raw)return raw;
  return SP&&SP.flatFee!=null&&SP.flatFee!==''?String(SP.flatFee):'';
}
// Luncheons a sponsor can be moved to; the one the sponsor has now stays listed even when it is over.
const spLunchName=e=>e.name+(e.when?' ('+e.when+')':'');
function spLunchOptions(s){
  const cur=String(s.eventId||''),list=SP_MONTHS.filter(e=>!e.end||Date.parse(e.end)>Date.now()).map(e=>[e.id,spLunchName(e)]);
  if((cur||s.luncheon)&&!list.some(o=>o[0]===cur))list.unshift([cur||'?',s.luncheon||cur]);
  const now=cur||(s.luncheon?'?':'');
  return [['','Not sure yet']].concat(list).map(o=>'<option value="'+esc(o[0])+'"'+(o[0]===now?' selected':'')+'>'+esc(o[1])+'</option>').join('');
}
const spCanDelete=s=>s.status==='Inquiry'||s.status==='Declined';   // the server refuses the others too
const spHello=s=>{const f=String(s.contact||'').trim().split(/\s+/)[0];return f?'Hi '+f+',':'Hello,'};
// Confirming leaves one of these notes on the row; setting the status by hand does not.
const spWasEmailed=s=>!!s._emailed||/Paying by check|Check payment confirmed|Square Invoice (\S+ )?sent/i.test(s.notes||'');
// The notes without repeats, mailing addresses or invoice codes. The Sheet keeps the full text.
const spNotes=t=>[...new Set(String(t||'').split(/;\s*/).map(x=>x.replace(/\s*\(mail to:[^)]*\)/,'').replace(/^(Square Invoice) \S*[:-]\S* (?=sent)/i,'$1 ').trim()).filter(Boolean))].join(' · ');
const spInvoice=s=>(String(s.notes||'').match(/Invoice \d\d\/\d\d-\d{2,}/g)||['']).pop().slice(8);   // the last one: the notes start with the sponsor's own message
function tally(){
  const n=s=>(SP.sponsors||[]).filter(x=>x.status===s).length;
  $('#ss').innerHTML=[['Inquiries',n('Inquiry')],['Confirmed',n('Confirmed')],['Paid',n('Paid')+n('Thanked')]].map(a=>'<div class="tile2"><b>'+a[1]+'</b><span>'+a[0]+'</span></div>').join('');
}
// Soonest luncheon first, then sponsors without one, then luncheons that are over, newest first.
function spGroupOrder(groups,now){
  const at=g=>{
    const s=groups[g][0],e=SP_MONTHS.find(x=>x.id===s.eventId),end=Date.parse((e&&e.end)||'');
    if(end)return end;
    const m=/^m(\d{4})(\d{2})$/.exec(s.eventId||''),t=/([A-Z][a-z]+) (\d{4})/.exec(g),d=t?new Date(t[1]+' 1, '+t[2]):null;
    return m?Date.UTC(+m[1],+m[2],1):d&&!isNaN(d)?Date.UTC(d.getFullYear(),d.getMonth()+1,1):0;
  };
  const rank=g=>!groups[g][0].luncheon?1:at(g)>now?0:2;
  return Object.keys(groups).sort((a,b)=>rank(a)-rank(b)||(rank(a)===2?at(b)-at(a):at(a)-at(b))||a.localeCompare(b));
}
function sponsors(){
  const q=($('#q')||{value:''}).value.trim().toLowerCase();
  const all=(SP&&SP.sponsors)||[];
  const list=all.filter(s=>!q||[s.company,s.contact,s.luncheon,s.status,s.email,s.invoiceId,s.sponsorId].join(' ').toLowerCase().includes(q));
  const groups={};list.forEach(s=>{const g=s.luncheon||'Any luncheon / not sure yet';(groups[g]=groups[g]||[]).push(s)});
  $('#sl').innerHTML=(spGroupOrder(groups,Date.now()).map(g=>'<h2>'+esc(g)+' <span>'+groups[g].length+'</span></h2>'+groups[g].map(s=>{
    const si=all.indexOf(s);
    const amtTxt=spAmountDisplay(s.amount);
    const invId=String(s.invoiceId||s.invoice_id||'').trim();
    const invUrl=safeUrl(s.invoiceUrl||s.invoice_url||'');
    const logoUpUrl=safeUrl(s.logoUploadUrl||s.logo_upload_url||'');
    const logo=spLogoInfo(s);
    const needsConfirm=s.status==='Inquiry'||(s.status==='Confirmed'&&!invId);
    // An invoiced amount is fixed by the Square invoice; any other can be changed here and saves by itself.
    const confirmBar=!invId
      ?'<div class="sp-bar">'
        +'<label class="sp-amt-wrap"><span>$</span><input type="number" min="0" step="1" class="sp-amt" id="sp-amt-'+si+'" data-k="'+esc(s.key)+'" value="'+esc(spAmountInputVal(s))+'" placeholder="'+esc(SP&&SP.flatFee!=null?SP.flatFee:'400')+'" aria-label="Amount for '+esc(s.company)+'"></label>'
        +(needsConfirm?'<button type="button" class="act" data-sp-confirm="'+si+'" data-pm="square">Confirm &amp; Send Square Invoice</button>'
        +'<button type="button" class="act" data-sp-confirm="'+si+'" data-pm="check">Confirm (Check)</button>':'')
        +'</div>'
      :'';
    // One that came by email still has to be uploaded. A returning company's last logo is used until it is replaced.
    const links=(invUrl?'<a class="act" href="'+esc(invUrl)+'" target="_blank" rel="noopener noreferrer">Open invoice</a>':'')
      +(logoUpUrl?'<a class="act" href="'+esc(logoUpUrl)+'" target="_blank" rel="noopener noreferrer">'+(logo.url?'Replace logo':'Upload logo')+'</a>':'')
      +(logoUpUrl&&!logo.url?'<button type="button" class="act" data-sp-copy-logo="'+si+'">Copy logo link</button><span class="small" id="spcm-'+si+'"></span>':'')
      +(/\/api\/public\/logos\//.test(logo.url)?'<a class="act" href="/api/board/sponsors/logo?slug='+encodeURIComponent((/logos\/([a-z0-9-]+)\.png/.exec(logo.url)||[])[1]||'')+'">Download logo</a>':'')
      +(spInvoice(s)?'<a class="act" href="/api/board/sponsors/invoice?number='+encodeURIComponent(spInvoice(s))+'">Download invoice</a>':'');
    const notes=spNotes(s.notes);
    return '<div class="sp" data-s="'+esc(s.status)+'"><div class="row2"><div class="co">'+esc(s.company)+'</div>'
      +'<select class="st" data-k="'+esc(s.key)+'" data-s="'+esc(s.status)+'" aria-label="Status of '+esc(s.company)+'">'+(SP.statuses||[]).map(x=>'<option'+(x===s.status?' selected':'')+'>'+esc(x)+'</option>').join('')+'</select></div>'
      +'<div class="mt">'+esc(s.contact)+'</div>'
      +'<div class="badge-row">'
      +'<span class="pill" id="spa-'+si+'">Amount: '+esc(amtTxt||'—')+'</span>'
      +(invId?'<span class="pill" title="'+esc(invId)+'">Square invoice</span>':'')
      +(logo.uploaded
        ?'<span class="badge-ok" style="margin-top:0">'+(s.logo===LOGO_BY_EMAIL?'Logo received by email':'Logo uploaded')+'</span>'+(logo.url?'<img class="sp-logo-thumb" src="'+esc(logo.url)+'" alt="'+esc(s.company)+' logo" loading="lazy">':'')
        :'<span class="badge-warn" style="margin-top:0">Logo pending</span>')
      +'</div>'
      +'<div class="b" style="flex-wrap:wrap;align-items:center">'+(s.phone?'<a class="act" href="tel:'+esc(s.phone)+'">Call</a>':'')+(s.email?'<a class="act" data-sp-mail="'+esc(s.key)+'" href="mailto:'+esc(s.email)+'?body='+encodeURIComponent(spHello(s)+'\n\n')+'">Email</a>':'')
        +links
        +(!logo.uploaded||s.logo===LOGO_BY_EMAIL?'<button type="button" class="act" data-sp-logo="'+esc(s.key)+'">'+(logo.uploaded?'Undo logo received':'Logo received')+'</button>':'')
        +'<button type="button" class="act" id="spd-'+si+'" data-sp-del="'+esc(s.key)+'"'+(spCanDelete(s)?'':' style="display:none"')+'>Delete</button></div>'
      +(notes?'<div class="mt note">'+esc(notes)+'</div>':'')
      +'<label class="sp-ev-wrap">Luncheon <select class="sp-ev" data-k="'+esc(s.key)+'" aria-label="Luncheon for '+esc(s.company)+'">'+spLunchOptions(s)+'</select></label>'
      +confirmBar
      +'<div class="mt" id="m-'+esc(s.key)+'" data-sp-msg="'+si+'">'+(s._confirmMsg?esc(s._confirmMsg):'Received '+day(s.received))+'</div></div>';
  }).join('')).join('')||'<p class="addr">No sponsors yet.</p>');
  document.querySelectorAll('button[data-sp-confirm]').forEach(btn=>btn.onclick=async()=>{
    const si=+btn.dataset.spConfirm,pm=btn.dataset.pm,s=(SP.sponsors||[])[si];
    if(!s)return;
    const amtEl=document.getElementById('sp-amt-'+si);
    const amount=Number(amtEl?String(amtEl.value||'').trim():'');
    const msgEl=document.querySelector('[data-sp-msg="'+si+'"]')||document.getElementById('m-'+s.key);
    if(!(amount>0)){if(msgEl){msgEl.className='small err';msgEl.textContent='Enter the sponsorship amount first. Nothing was sent.'}return}
    const who=s.company||'This sponsor',sentBefore=spWasEmailed(s)?who+' was already sent a confirmation email. ':'';
    if(pm==='square'){if(!confirm(sentBefore+'Send a $'+amount+' Square invoice to '+(s.company||s.contact||'this sponsor')+(s.email?' at '+s.email:'')+'?'))return}
    else if(sentBefore&&!confirm(sentBefore+'Send it again?'))return;
    const rowBtns=document.querySelectorAll('button[data-sp-confirm="'+si+'"]');
    rowBtns.forEach(b=>{b.disabled=true});
    if(msgEl){msgEl.className='small';msgEl.textContent=pm==='square'?'Sending Square Invoice…':'Confirming check payment…'}
    PENDING++;EDITS++;
    try{
      const payload={row:s.key,sponsorId:s.sponsorId||undefined,paymentMethod:pm,amount};
      const res=await call('sponsors-confirm',payload);
      if(!res.ok)throw new Error(res.error||'Confirm failed');
      s.status=res.status||'Confirmed';
      if(res.emailSent)s._emailed=true;
      if(res.amount!=null&&res.amount!=='')s.amount=String(res.amount);
      else s.amount=String(amount);
      if(res.invoiceId)s.invoiceId=res.invoiceId;
      if(res.publicUrl||res.invoiceUrl)s.invoiceUrl=res.publicUrl||res.invoiceUrl;
      if(res.logoUploadUrl)s.logoUploadUrl=res.logoUploadUrl;
      if(res.logo)s.logo=res.logo;
      if(res.sponsorId)s.sponsorId=res.sponsorId;
      if(res.invoiceNumber&&spInvoice(s)!==res.invoiceNumber)s.notes=(s.notes?s.notes+'; ':'')+'Invoice '+res.invoiceNumber;
      const num=res.invoiceNumber?' Number '+res.invoiceNumber+'.':'';
      s._confirmMsg=pm==='square'?(res.emailSent===false?'The Square invoice was made, but the email to the sponsor did not go out.'+num+(s.invoiceUrl?' Send them this link: '+s.invoiceUrl:' Open it in Square to get the link.'):'Square Invoice sent.'+num)
        :res.emailSent===false?'Confirmed, but the email to the sponsor did not go out. Contact them yourself. Set to Paid when the check arrives.':'Confirmed. '+(res.invoiceNumber&&res.emailSent?'Invoice '+res.invoiceNumber+' emailed':'Paying by check; no invoice was emailed')+'; set to Paid when the check arrives.';
      if(res.invoiceProblem)s._confirmMsg+=' The invoice went out as a Word file because the PDF failed: '+res.invoiceProblem;
      saveCache();
      sponsors();
    }catch(e){
      rowBtns.forEach(b=>{b.disabled=false});
      if(msgEl){msgEl.className='small err';msgEl.textContent=e.message==='already_invoiced'?'This sponsor already has a Square invoice, so no new one was sent. Reload to see it.':'Could not confirm: '+plain(e)}
    }finally{PENDING--}
  });
  document.querySelectorAll('button[data-sp-copy-logo]').forEach(btn=>btn.onclick=async()=>{
    const si=+btn.dataset.spCopyLogo,s=(SP.sponsors||[])[si];
    const url=s?safeUrl(s.logoUploadUrl||s.logo_upload_url||''):'';
    const cm=document.getElementById('spcm-'+si);
    if(!url)return;
    const ok=await copyText(url);
    if(cm){cm.className='small'+(ok?'':' err');cm.textContent=ok?'Copied!':'Could not copy.'}
  });
  tally();
}
function showSponsors(){
  shell('Sponsors','<div class="tiles" id="ss"></div><div class="af"><input type="search" id="q" placeholder="Search company, contact, luncheon" aria-label="Search"></div><div id="sl"></div>');
  $('#q').oninput=sponsors;sponsors();
  const amountSaved=(s,amount)=>{s.amount=String(amount);const p=document.getElementById('spa-'+SP.sponsors.indexOf(s));if(p)p.textContent='Amount: '+spAmountDisplay(s.amount)};
  const saveAmount=async el=>{
    const s=SP.sponsors.find(x=>x.key===el.dataset.k);if(!s)return;
    const note=document.getElementById('m-'+s.key),raw=String(el.value||'').trim(),amount=Number(raw);
    if(!raw||!(amount>=0&&amount<=100000)){note.className='small err';note.textContent='Enter an amount from 0 to 100000. Not saved.';return}
    note.className='small';note.textContent='Saving…';
    PENDING++;EDITS++;
    try{const j=await call('sp-status',{row:s.key,sponsorId:s.sponsorId||undefined,amount});if(!j.ok)throw new Error(j.error);amountSaved(s,amount);note.textContent='Amount saved';saveCache()}
    catch(e){note.className='small err';note.textContent='Could not save the amount: '+plain(e)}
    finally{PENDING--}
  };
  const moveSponsor=async el=>{
    const s=SP.sponsors.find(x=>x.key===el.dataset.k);if(!s||el.value==='?')return;
    const to=SP_MONTHS.find(x=>x.id===el.value),luncheon=to?spLunchName(to):(el.value&&el.value===s.eventId?s.luncheon:'');
    let note=document.getElementById('m-'+s.key);
    note.className='small';note.textContent='Moving…';el.disabled=true;
    PENDING++;EDITS++;
    try{
      const j=await call('sp-status',{row:s.key,sponsorId:s.sponsorId||undefined,eventId:el.value,luncheon});
      if(!j.ok)throw new Error(j.error);
      s.eventId=el.value;s.luncheon=luncheon;s.key=j.key||s.key;
      saveCache();sponsors();   // shows the sponsor under the new luncheon
      note=document.getElementById('m-'+s.key);
      if(note){note.className='small';note.textContent='Moved to '+(luncheon||'not sure yet')}
    }catch(e){
      sponsors();note=document.getElementById('m-'+s.key);
      if(note){note.className='small err';note.textContent=e.message==='duplicate'?'Not moved: this sponsor already has an entry for that luncheon.':'Could not move: '+plain(e)}
    }finally{PENDING--}
  };
  const showDelete=s=>{const b=document.getElementById('spd-'+SP.sponsors.indexOf(s));if(b)b.style.display=spCanDelete(s)?'':'none'};
  const logoReceived=async btn=>{
    const s=SP.sponsors.find(x=>x.key===btn.dataset.spLogo);if(!s)return;
    const logo=s.logo===LOGO_BY_EMAIL?'':LOGO_BY_EMAIL,note=document.getElementById('m-'+s.key);
    btn.disabled=true;note.className='small';note.textContent='Saving…';PENDING++;EDITS++;
    try{const j=await call('sp-status',{row:s.key,sponsorId:s.sponsorId||undefined,logo});if(!j.ok)throw new Error(j.error);s.logo=logo;saveCache();sponsors()}
    catch(e){btn.disabled=false;note.className='small err';note.textContent='Could not save: '+plain(e)}
    finally{PENDING--}
  };
  $('#sl').onclick=async e=>{
    const btn=e.target.closest('button[data-sp-del],button[data-sp-logo]');if(!btn)return;
    if(btn.dataset.spLogo)return logoReceived(btn);
    const s=SP.sponsors.find(x=>x.key===btn.dataset.spDel);if(!s)return;
    if(!confirm('Delete '+(s.company||'this inquiry')+(s.luncheon?' ('+s.luncheon+')':'')+'? This removes the row from the Sponsors List'+(s.invoiceId?' and cancels the unpaid Square invoice':'')+'.'))return;
    const note=document.getElementById('m-'+s.key);
    btn.disabled=true;note.className='small';note.textContent='Deleting…';PENDING++;EDITS++;
    try{
      const j=await call('sponsors-delete',{row:s.key});if(!j.ok)throw new Error(j.error);
      SP.sponsors=SP.sponsors.filter(x=>x!==s);saveCache();sponsors();tally();
    }catch(err){
      btn.disabled=false;note.className='small err';
      note.textContent=err.message==='invoice_paid'?'Not deleted: the Square invoice has a payment on it.':err.message==='invoice_cancel'?'Not deleted: Square did not cancel the invoice. Try again, or cancel it in Square first.':err.message==='in_use'?'Not deleted: set it to Declined first.':err.message==='duplicate'?'Not deleted: two rows match. Delete it in the Sheet.':'Could not delete. Reload the page and try again.';
    }finally{PENDING--}
  };
  $('#sl').onchange=async e=>{
    const ev=e.target.closest('select.sp-ev');if(ev)return moveSponsor(ev);
    const amt=e.target.closest('input.sp-amt');if(amt)return saveAmount(amt);
    const sel=e.target.closest('select.st');if(!sel)return;
    const s=SP.sponsors.find(x=>x.key===sel.dataset.k),was=s.status,note=document.getElementById('m-'+sel.dataset.k);
    // Confirmed or paid with no amount saved yet: save the amount shown too, so the money totals include it.
    const shown=!String(s.amount||'').trim()&&['Confirmed','Paid','Thanked'].includes(sel.value)?Number(spAmountInputVal(s)):0;
    s.status=sel.value;sel.dataset.s=sel.value;note.className='small';note.textContent='Saving…';showDelete(s);   // shown at once, saved in the background
    tally();
    PENDING++;EDITS++;
    try{const j=await call('sp-status',Object.assign({row:s.key,status:s.status},s.sponsorId?{sponsorId:s.sponsorId}:{},shown>0?{amount:shown}:{}));if(!j.ok)throw new Error(j.error);if(/^https:/.test(j.logo||''))s.logo=j.logo;if(shown>0)amountSaved(s,shown);note.textContent=(shown>0?'Saved with amount $'+shown:'Saved')+({Thanked:'. Marked as thanked; no email was sent.',Paid:'. A thank-you draft is saved in the chapter Gmail the morning after the luncheon.'}[s.status]||'');delete s._confirmMsg;saveCache()}
    catch(e){s.status=was;sel.value=was;sel.dataset.s=was;note.className='small err';note.textContent='Could not save, so the status is back to '+was+': '+plain(e);showDelete(s);tally()}
    finally{PENDING--}
  };
}
