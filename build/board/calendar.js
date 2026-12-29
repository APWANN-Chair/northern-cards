// ---- Board meeting calendar. Subscribe is at the end of the tabs; the time, place and next date are set on the Agenda tab ----
let CAL=null;   // the Worker's answer: this officer's own address, and what the calendar says
const calLoad=async()=>{const j=await call('cal-get');if(!j.ok)throw new Error(j.error||'read');return CAL=Object.assign({},j,{open:CAL&&CAL.open})};
function calNote(html){
  const old=$('#cal-note');if(old)old.remove();
  $('nav.tabs').insertAdjacentHTML('afterend','<section class="card" id="cal-note" role="status">'+html+'</section>');
}
async function calSubscribe(){
  let j;
  try{j=await calLoad()}catch(e){return calNote('<p class="err">The calendar did not open: '+esc(plain(e))+'</p>')}
  const app=j.url.replace(/^https:/,'webcal:'),google='https://calendar.google.com/calendar/render?cid='+encodeURIComponent(app),ua=navigator.userAgent;
  if(/Android/.test(ua)){location.href=google;return}
  let left=false;const gone=()=>{left=true};addEventListener('blur',gone,{once:true});
  location.href=app;
  if(/iPhone|iPad|Macintosh/.test(ua))return;
  // A computer with no calendar app does nothing at all: offer the other ways.
  setTimeout(()=>{
    removeEventListener('blur',gone);if(left)return;
    calNote('<p>Add the board meetings to your calendar:</p><div class="b"><a class="act" href="'+esc(google)+'" target="_blank" rel="noopener noreferrer">Google Calendar</a><a class="act" href="'+esc(app)+'">Outlook or Apple</a></div>'
      +'<p class="small">Or paste this address where your calendar asks for one. It is yours alone, so please do not pass it on: <span class="cal-url">'+esc(j.url)+'</span></p>');
  },2000);
}
if(document.addEventListener)document.addEventListener('click',e=>{if(e.target&&e.target.closest&&e.target.closest('#cal-go')){e.preventDefault();calSubscribe()}});
function calForm(){
  const el=$('#ag-cal');if(!el||!CAL)return;
  const f=(k,label,type)=>'<label>'+label+'<input type="'+type+'" data-k="'+k+'" value="'+esc(CAL[k])+'"></label>';
  el.innerHTML='<details class="walk"'+(CAL.open?' open':'')+'><summary>Board calendar: time, place and next date</summary><div class="ct"><p class="small">The board meets on the first Thursday. To move only the next meeting, change its date. The time and place are for every meeting. Calendars follow within a day.</p>'
    +'<div class="ct-2">'+f('date','Next meeting','date')+f('place','Place','text')+f('start','Starts','time')+f('end','Ends','time')+'</div>'
    +'<div class="b"><button class="act" type="button" id="cal-save">Save for the board</button></div><p class="small" id="cal-msg" role="status"></p></div></details>';
  const d=el.querySelector('details');d.ontoggle=()=>{CAL.open=d.open};
  d.oninput=e=>{if(e.target.dataset.k)CAL[e.target.dataset.k]=e.target.value};
  $('#cal-save').onclick=calSave;
}
async function calSave(){
  const b=$('#cal-save');b.disabled=true;$('#cal-msg').textContent='Saving…';
  let said='Saved. Calendars pick it up within a day.',bad=false;
  try{
    const j=await call('cal-save',{month:CAL.month,date:CAL.date,start:CAL.start,end:CAL.end,place:CAL.place});
    if(!j.ok)throw new Error(j.error||'save');
    CAL=Object.assign({},j,{open:true});calForm();
  }catch(e){said='Not saved: '+plain(e);bad=true;b.disabled=false}
  const m=$('#cal-msg');if(m){m.className='small'+(bad?' err':'');m.textContent=said}
}
async function calShow(){if(!CAL)try{await calLoad()}catch(_){return}calForm()}

