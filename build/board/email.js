// ---- Email (#email) ----
function defaultNewsletterMonth(){
  return new Date().toLocaleDateString('en-US',{timeZone:'America/Los_Angeles',month:'long',year:'numeric'});
}
const EMAIL_AUDIENCES=[
  ['all','All Members'],
  ['board','Board Only'],
  ['unregistered','Unregistered for Next Luncheon'],
  ['registered','Registered for a Luncheon'],
  ['custom','People I Choose'],
  ['test','Test (chapter Gmail only)']
];
const emailByEvent=a=>a==='unregistered'||a==='registered';
const emailOpen=a=>a==='board'||a==='test';   // no member addresses to keep private: may use To and RSVP
const EMAIL_GMAIL_LIMIT=500,EMAIL_WARN_AT=450;   // a regular Gmail account, per day
let EM=null;
const EM_DRAFT='apwa-board-email';   // removed on Sign out with the other board copies
const emailExtras=()=>({newsHtml:'',photos:[],banner:null,ypPastHtml:'',ypNextHtml:''});   // the newsletter's optional sections
const EMAIL_MAX_PHOTOS=4,GIF_MAX=1.5*1048576,GIF_AIM=1048576,GIF_TAKES=25*1048576;   // a larger GIF is made over to fit GIF_AIM
const EMAIL_MAX_MB=10;
const emailCalBlank=()=>({on:false,title:'',date:'',start:'11:30',end:'13:15',allDay:false,endDate:'',place:'',link:'',details:'',reminders:['1440'],rsvp:false,repeat:'',months:[1,2,3,4,5,6,7,8,9,10,11,12],ends:'never',count:'10',until:'',skip:[]});
const emailBlankText=h=>!String(h||'').replace(/<[^>]*>|&nbsp;/g,'').trim();
// The repeat choices in plain words, from the event's date.
function emailRepeats(date){
  const d=/^\d{4}-\d{2}-\d{2}$/.test(date||'')?new Date(date+'T12:00:00Z'):null,ok=d&&!isNaN(d);
  const f=o=>new Intl.DateTimeFormat('en-US',Object.assign({timeZone:'UTC'},o)).format(d);
  const day=ok?f({weekday:'long'}):'',n=ok?Math.ceil(d.getUTCDate()/7):0;
  return [['','Does not repeat'],['daily','Daily'],['weekdays','Every weekday (Mon-Fri)'],['weekly','Weekly'+(ok?' on '+day:'')],['biweekly','Every 2 weeks'+(ok?' on '+day:'')],
    ['monthnth','Monthly'+(ok?' on the '+(['first','second','third','fourth'][n-1]||'last')+' '+day:' (same weekday)')],['monthday','Monthly'+(ok?' on day '+d.getUTCDate():' (same day number)')],['yearly','Yearly'+(ok?' on '+f({month:'long',day:'numeric'}):'')]];
}
const emailSide=()=>({
  cal:emailCalBlank(),
  files:[],
  sendTo:'bcc',   // or 'to', for the board only
  split:0,   // at most this many on each draft (0 = one draft)
  people:null,find:'',membersIn:false,membersBusy:false,   // for People I Choose: [{email,name,on,member}]. Kept only while this page is open
  msgName:'',   // the saved message being changed
  wasName:'',   // the name an imported message had
  typed:false   // something is written that is not saved anywhere
});
const emailHasText=(em,mode)=>(mode==='newsletter'?[em.nl.noteHtml,em.nl.newsHtml,em.nl.ypPastHtml,em.nl.ypNextHtml,esc((em.nl.banner||{}).text||'')]:[em.ann.html,esc((em.ann.banner||{}).text||'')]).some(h=>!emailBlankText(h));
const emailUnsaved=em=>em.sides.newsletter.typed||em.sides.adhoc.typed;
// Keeps what is not saved on this device, in case the page closes (not pictures or attachments).
function emailKeep(em){
  const bit=k=>{const s=em.sides[k];return s.typed?{cal:s.cal,sendTo:s.sendTo,msgName:s.msgName}:null},n=bit('newsletter'),a=bit('adhoc');
  if(!n&&!a){store(EM_DRAFT,null);return}
  const text=gif=>{const f=x=>Object.assign({},x,{photos:[]},x.banner&&!gif?{banner:Object.assign({},x.banner,{data:''})}:{});return JSON.stringify({at:Date.now(),mode:em.mode,nl:n?f(em.nl):{},ann:a?f(em.ann):{},sides:{newsletter:n,adhoc:a}})};
  const all=text(true);store(EM_DRAFT,all);
  if((em.nl.banner||em.ann.banner)&&stored(EM_DRAFT)!==all)store(EM_DRAFT,text(false));   // no room for the headline picture: the words matter more
}
function initEmailState(){
  if(EM)return EM;
  EM={
    mode:'newsletter',
    nl:Object.assign({subject:'APWA Northern Nevada Branch news: '+defaultNewsletterMonth(),noteHtml:'',includeJobs:true,includeSpeaker:true,audience:'all',eventId:''},emailExtras()),
    ann:{subject:'',html:'',photos:[],banner:null,audience:'all',eventId:''},
    made:{key:'',n:0},   // drafts saved so far for one subject and audience, to warn before making them again
    turn:0,   // goes up with every change, so a slow preview of older text is not used
    parts:[],   // the drafts already saved
    msgs:[],
    preview:null,
    saved:false,
    busy:false,
    eventsLoaded:false,
    events:[],
    // The newsletter and the announcement share nothing: em.cal, em.files and the rest are those of the one being shown.
    sides:{newsletter:emailSide(),adhoc:emailSide()}
  };
  Object.keys(EM.sides.adhoc).forEach(k=>Object.defineProperty(EM,k,{get(){return this.sides[this.mode][k]},set(v){this.sides[this.mode][k]=v}}));
  try{
    const d=JSON.parse(stored(EM_DRAFT)||'null');
    if(d&&Date.now()-d.at<14*86400000){
      Object.assign(EM.nl,d.nl);Object.assign(EM.ann,d.ann);
      if(d.sides)for(const k of ['newsletter','adhoc']){const s=d.sides[k];if(s){Object.assign(EM.sides[k].cal,s.cal);Object.assign(EM.sides[k],{sendTo:s.sendTo,msgName:s.msgName||'',typed:true})}}
      EM.mode=d.mode;
      if(!d.sides){Object.assign(EM.cal,d.cal);EM.sendTo=d.sendTo;['newsletter','adhoc'].forEach(k=>{EM.sides[k].typed=emailHasText(EM,k)})}   // kept before the two were separate
      EM.restored=true;
    }else if(d)store(EM_DRAFT,null);
  }catch(_){}
  return EM;
}
const EMAIL_REMINDERS=[['0','At the start'],['15','15 minutes before'],['30','30 minutes before'],['60','1 hour before'],['120','2 hours before'],['1440','1 day before'],['2880','2 days before'],['10080','1 week before']];
// Starts the calendar event from the next luncheon; everything can be changed.
function emailCalFrom(ev){
  const f=iso=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).formatToParts(new Date(iso)).map(x=>[x.type,x.value]));return {d:p.year+'-'+p.month+'-'+p.day,t:p.hour+':'+p.minute}};
  if(!ev||!ev.start||isNaN(Date.parse(ev.start)))return {};
  const s=f(ev.start),e=ev.end&&!isNaN(Date.parse(ev.end))?f(ev.end):null;
  return Object.assign({title:String(ev.name||''),date:s.d,start:s.t,place:String(ev.where||''),details:ev.url?'Register: '+ev.url:''},e?{end:e.t}:{});
}
function emailPayload(em){
  const cur=em.mode==='newsletter'?em.nl:em.ann;
  const evId=cur.eventId||(!cur.eventGone&&em.events&&em.events[0]&&em.events[0].id)||'';
  const payload={mode:em.mode,audience:cur.audience,subject:String(cur.subject||'').trim()};
  if(emailByEvent(cur.audience)&&evId)payload.eventId=evId;
  if(cur.audience==='custom')payload.recipients=(em.people||[]).filter(p=>p.on).map(p=>p.email);
  const board=emailOpen(cur.audience);
  if(em.cal.on){
    const k=em.cal,ev=payload.event={title:k.title,date:k.date,place:k.place,link:k.link,details:k.details,reminders:k.reminders,rsvp:board&&k.rsvp};
    if(k.allDay){ev.allDay=true;if(k.endDate)ev.endDate=k.endDate}else{ev.start=k.start;ev.end=k.end}
    if(k.repeat){
      ev.repeat=k.repeat;ev.ends=k.ends;ev.skip=k.skip;
      if(k.ends==='count')ev.count=Number(k.count);
      if(k.ends==='until')ev.until=k.until;
      if(k.repeat.startsWith('month'))ev.months=k.months;
    }
  }
  if(board&&em.sendTo==='to')payload.sendTo='to';
  if(cur.banner&&cur.banner.data)payload.banner={text:cur.banner.text,data:cur.banner.data};
  if(em.mode==='newsletter'){
    payload.chairNoteHtml=emailBlankText(cur.noteHtml)?'':cur.noteHtml;
    payload.includeJobs=Boolean(cur.includeJobs);
    if(cur.includeSpeaker===false)payload.includeSpeaker=false;
    const yp={past:emailBlankText(cur.ypPastHtml)?'':cur.ypPastHtml,next:emailBlankText(cur.ypNextHtml)?'':cur.ypNextHtml};
    if(yp.past||yp.next)payload.yp=yp;
    if(!emailBlankText(cur.newsHtml))payload.newsHtml=cur.newsHtml;
    if(cur.photos.length)payload.photos=cur.photos;
  }else{
    payload.bodyHtml=String(cur.html||'');
    if((cur.photos||[]).length)payload.photos=cur.photos;
  }
  return payload;
}
// A picture small enough to go out with every newsletter: at most maxW wide and under max bytes.
// A moving picture (GIF or moving WebP) made over as a GIF of at most `max` bytes: narrower and with fewer frames until it fits.
// Every frame shares one set of colors, and a dot that hardly changed is left as it was, which is what keeps it small.
// Resolves null for a picture that doesn't move, or on a browser that can't take one apart.
async function smallGif(bytes,type,max){
  if(!window.ImageDecoder||!(await ImageDecoder.isTypeSupported(type)))return null;
  const dec=new ImageDecoder({data:bytes,type}),shots=[];let every=0,again=0;
  try{
    await dec.tracks.ready;await dec.completed;
    const n=dec.tracks.selectedTrack.frameCount,rep=dec.tracks.selectedTrack.repetitionCount;
    if(n<2)return null;
    again=Number.isFinite(rep)?rep:0;   // 0 plays for ever
    const times=[],keepAt=[];let total=0,first=null;
    for(let i=0;i<n;i++){
      const {image}=await dec.decode({frameIndex:i}),ms=Math.max(20,(image.duration||100000)/1000);
      first=first||[image.displayWidth,image.displayHeight];
      times.push(total);total+=ms;
      if(i===0||total-keepAt[keepAt.length-1]>=80){
        const c=document.createElement('canvas');c.width=Math.min(592,first[0]);c.height=Math.max(1,Math.round(first[1]*c.width/first[0]));
        const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);g.drawImage(image,0,0,c.width,c.height);
        shots.push(c);keepAt.push(times[i]);
      }
      image.close();
      if(shots.length>=150)break;   // a clip longer than this ends early
    }
    every=Math.max(80,total/shots.length);
  }finally{dec.close()}
  for(const [w,skip] of [[592,1],[480,1],[480,2],[360,2],[288,2],[288,3],[220,3],[160,4]]){
    const out=gifOf(shots.filter((_,i)=>i%skip===0),Math.min(w,shots[0].width),Math.round(every*skip/10),again);
    if(out.length<=max)return out;
    await new Promise(ok=>setTimeout(ok));   // lets the page breathe
  }
  return null;
}
function gifOf(shots,w,delay,again){
  const h=Math.max(1,Math.round(shots[0].height*w/shots[0].width)),c=document.createElement('canvas');c.width=w;c.height=h;
  const g=c.getContext('2d',{willReadFrequently:true}),frames=shots.map(s=>{g.drawImage(s,0,0,w,h);return g.getImageData(0,0,w,h).data});
  // The colors: 255 that cover the ones in use, by cutting the fullest box in two; the last place means "as before".
  const count=new Uint32Array(32768),bin=(d,i)=>(d[i]>>3)<<10|(d[i+1]>>3)<<5|d[i+2]>>3;
  for(const d of frames)for(let i=0;i<d.length;i+=4)count[bin(d,i)]++;
  const part=(v,k)=>v>>(10-5*k)&31,sized=list=>{let best=0,axis=0,n=0;for(let k=0;k<3;k++){let lo=31,hi=0;for(const v of list){const x=part(v,k);if(x<lo)lo=x;if(x>hi)hi=x}if(hi-lo>best){best=hi-lo;axis=k}}for(const v of list)n+=count[v];return {list,axis,score:best*Math.sqrt(n),n}};
  const used=[];count.forEach((n,v)=>{if(n)used.push(v)});
  const boxes=[sized(used)];
  while(boxes.length<255){
    let at=0;boxes.forEach((b,i)=>{if(b.score>boxes[at].score)at=i});
    const b=boxes[at];if(!b.score)break;
    b.list.sort((x,y)=>part(x,b.axis)-part(y,b.axis));
    let run=0,cut=1;for(let i=0;i<b.list.length-1;i++){run+=count[b.list[i]];cut=i+1;if(run*2>=b.n)break}
    boxes.splice(at,1,sized(b.list.slice(0,cut)),sized(b.list.slice(cut)));
  }
  const pal=new Uint8Array(768),near=new Uint8Array(32768);
  boxes.forEach((b,i)=>{for(let k=0;k<3;k++){let s=0;for(const v of b.list)s+=(part(v,k)*8+4)*count[v];pal[i*3+k]=Math.round(s/b.n)}for(const v of b.list)near[v]=i});
  const out=[];const put=(...b)=>{for(const x of b)out.push(x)},two=n=>put(n&255,n>>8&255);
  put(71,73,70,56,57,97);two(w);two(h);put(0xF7,0,0);for(const x of pal)out.push(x);
  if(shots.length>1){put(33,255,11);for(const ch of 'NETSCAPE2.0')out.push(ch.charCodeAt(0));put(3,1);two(again);put(0)}
  const shown=new Uint8Array(w*h);
  frames.forEach((d,f)=>{
    const px=new Uint8Array(w*h);
    for(let p=0,i=0;p<px.length;p++,i+=4){
      const v=near[bin(d,i)],o=shown[p]*3;
      if(f&&Math.abs(pal[o]-d[i])+Math.abs(pal[o+1]-d[i+1])+Math.abs(pal[o+2]-d[i+2])<30)px[p]=255;else px[p]=shown[p]=v;
    }
    put(33,249,4,f?5:4);two(delay);put(255,0,44);two(0);two(0);two(w);two(h);put(0,8);
    // GIF's own packing (LZW), in blocks of up to 255 bytes
    let block=[],bits=0,held=0,size=9,next=258,seen=new Map();
    const byte=b=>{block.push(b);if(block.length===255){out.push(255);for(const x of block)out.push(x);block=[]}};
    const code=n=>{bits|=n<<held;held+=size;while(held>=8){byte(bits&255);bits>>>=8;held-=8}};
    code(256);let cur=px[0];
    for(let p=1;p<px.length;p++){
      const key=cur<<8|px[p],hit=seen.get(key);
      if(hit!==undefined){cur=hit;continue}
      code(cur);
      if(next===4096){code(256);size=9;next=258;seen=new Map()}
      else{if(next===1<<size)size++;seen.set(key,next++)}
      cur=px[p];
    }
    code(cur);code(257);if(held)byte(bits&255);
    if(block.length){out.push(block.length);for(const x of block)out.push(x)}
    out.push(0);
  });
  out.push(59);
  return Uint8Array.from(out);
}
async function smallPicture(file,maxW,type='image/png',max=200*1024){
  const src=URL.createObjectURL(file);
  try{
    const img=await new Promise((ok,no)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=no;i.src=src});
    let w=Math.min(maxW,img.naturalWidth);
    for(;;){
      const c=document.createElement('canvas');c.width=w;c.height=Math.max(1,Math.round(img.naturalHeight*w/img.naturalWidth));
      const g=c.getContext('2d');
      if(type==='image/jpeg'){g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height)}
      g.drawImage(img,0,0,c.width,c.height);
      const data=c.toDataURL(type,.82).split(',')[1];
      if(data.length*3/4<=max)return {type,data};
      if(w<100)throw new Error('too big');
      w=Math.floor(w*.85);
    }
  }finally{URL.revokeObjectURL(src)}
}
// ---- People from a spreadsheet, a text file or pasted text. Read in this browser; the file itself goes nowhere.
const PEOPLE_MAX=2000;
const xmlText=s=>String(s).replace(/&#x([0-9a-f]+);/gi,(_,h)=>String.fromCodePoint(parseInt(h,16))).replace(/&#(\d+);/g,(_,d)=>String.fromCodePoint(Number(d))).replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
// Rows of cells from CSV or tab-separated text, quotes included.
function textRows(text){
  text=text.replace(/\r\n?/g,'\n');   // older Mac files end lines with a bare return
  const first=text.slice(0,2000).split(/\r?\n/)[0]||'',sep=first.includes('\t')?'\t':first.includes(';')&&!first.includes(',')?';':',';
  const rows=[[]];let cell='',q=false;
  const put=()=>{rows[rows.length-1].push(cell.trim());cell=''};
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(q){if(c!=='"')cell+=c;else if(text[i+1]==='"'){cell+='"';i++}else q=false}
    else if(c==='"'&&!cell.trim()){q=true;cell=''}
    else if(c===sep)put();
    else if(c==='\n'){put();rows.push([])}
    else cell+=c;
  }
  put();
  return rows;
}
// The visible rows of an .xlsx file's visible sheets: {sheets:[{name,rows}],hidden}. The file is a zip of XML parts.
async function xlsxSheets(buf){
  const v=new DataView(buf),bytes=new Uint8Array(buf),dec=new TextDecoder();
  let e=buf.byteLength-22;
  while(e>=0&&v.getUint32(e,true)!==0x06054b50)e--;
  if(e<0)throw new Error('not a spreadsheet, or it has a password. Save it as .xlsx or .csv');
  const parts={};
  for(let n=v.getUint16(e+10,true),p=v.getUint32(e+16,true);n>0;n--){
    const len=v.getUint16(p+28,true),name=dec.decode(bytes.subarray(p+46,p+46+len));
    parts[name]={method:v.getUint16(p+10,true),size:v.getUint32(p+20,true),full:v.getUint32(p+24,true),at:v.getUint32(p+42,true)};
    p+=46+len+v.getUint16(p+30,true)+v.getUint16(p+32,true);
  }
  const read=async name=>{
    const f=parts[name];if(!f)return '';
    if(f.full>60e6)throw new Error('too large to read');
    const start=f.at+30+v.getUint16(f.at+26,true)+v.getUint16(f.at+28,true),raw=bytes.subarray(start,start+f.size);
    if(f.method===0)return dec.decode(raw);
    return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
  const plainT=x=>xmlText((x.replace(/<rPh[\s\S]*?<\/rPh>/g,'').match(/<t(?: [^>]*)?>[\s\S]*?<\/t>/g)||[]).map(t=>t.replace(/<[^>]*>/g,'')).join(''));
  const shared=((await read('xl/sharedStrings.xml')).match(/<si>[\s\S]*?<\/si>/g)||[]).map(plainT);
  const attr=(tag,k)=>xmlText((new RegExp('[ :]'+k+'="([^"]*)"').exec(tag)||[])[1]||'');
  const files={};
  for(const t of (await read('xl/_rels/workbook.xml.rels')).match(/<Relationship [^>]*>/g)||[])files[attr(t,'Id')]=attr(t,'Target').replace(/^\/?(xl\/)?/,'xl/');
  let list=((await read('xl/workbook.xml')).match(/<sheet [^>]*>/g)||[]).map(t=>({name:attr(t,'name'),file:files[attr(t,'r:id')||attr(t,'id')],off:/ state="(hidden|veryHidden)"/.test(t)})).filter(s=>parts[s.file]);
  if(!list.length)list=Object.keys(parts).filter(n=>/^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort().map(n=>({name:n.split('/').pop().replace('.xml',''),file:n}));
  const out={sheets:[],hidden:0};
  for(const s of list){
    const rows=((await read(s.file)).replace(/<row[^>]*\/>/g,'').match(/<row[ >][\s\S]*?<\/row>/g)||[]).filter(r=>{const off=s.off||/^<row[^>]* hidden="(1|true)"/.test(r);if(off)out.hidden++;return !off});
    out.sheets.push({name:s.name,rows:rows.map(r=>{
      const cells=[];
      for(const m of r.matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){
        const ref=/ r="([A-Z]+)/.exec(m[1]),type=(/ t="(\w+)"/.exec(m[1])||[])[1],val=(/<v[^>]*>([\s\S]*?)<\/v>/.exec(m[2]||'')||[])[1];
        const col=ref?[...ref[1]].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1:cells.length;
        if(col<200)cells[col]=(type==='s'?shared[Number(val)]||'':type==='inlineStr'?plainT(m[2]||''):xmlText(val||'')).trim();
      }
      return Array.from(cells,x=>x||'');
    })});
  }
  return out;
}
// Everyone with an address in the rows, once each. The name comes from a Name or Contact column, else the first cell that looks like one.
function peopleFrom(rows){
  const NAME=/^(full ?name|name|member|member name|contact|contact name|attendee|nombre)$/i,MAIL=/^[a-z0-9.!#$%&*+=?^_{}~'-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
  const people=new Map(),bad=[];let same=0,nameCol=-1,firstCol=-1,lastCol=-1;
  for(const row of rows){
    const r=row.map(c=>c.replace(/\p{Cf}/gu,'').replace(/\s+/g,' ').trim());   // no invisible characters
    if(!r.some(c=>c.includes('@'))){
      if(nameCol>=0||firstCol>=0)continue;   // the headings were found already
      const find=re=>r.findIndex(c=>re.test(c.trim())),n=find(NAME),f=find(/^first( ?name)?$/i),l=find(/^last( ?name)?$/i);
      if(n>=0||f>=0){nameCol=n;firstCol=f;lastCol=l}
      continue;
    }
    const looks=c=>c&&!c.includes('@')&&/^[\p{L}][\p{L} .,'’-]{1,60}$/u.test(c);
    const both=firstCol>=0?[r[firstCol],lastCol>=0?r[lastCol]:''].filter(Boolean).join(' '):'';
    const rowName=(nameCol>=0&&r[nameCol]&&!r[nameCol].includes('@')?r[nameCol]:both)||r.find(looks)||'';
    let inRow=0;
    for(const c of r){
      if(!c.includes('@'))continue;
      let at=0;
      for(const x of c.split(/[\s,;:|\/<>()[\]"“”\\]+/)){
        if(!x.includes('@'))continue;
        const email=x.toLowerCase().replace(/^[-'‘’.*•]+|[-'‘’.*]+$/g,'');
        if(!MAIL.test(email)){bad.push(x.slice(0,80));continue}
        at=c.indexOf(x,at);
        const before=c.slice(0,at),own=/"([^"]+)"\s*<\s*$/.exec(before)||/([^,;|<>"]+)<\s*$/.exec(before);
        at+=x.length;
        if(people.has(email)){same++;continue}
        people.set(email,{email,name:(own?own[1]:inRow?'':rowName).trim()});inRow++;
      }
    }
  }
  return {people:[...people.values()],same,bad};
}
const letters=s=>typeof Intl!=='undefined'&&Intl.Segmenter?[...new Intl.Segmenter('en',{granularity:'grapheme'}).segment(s)].map(x=>x.segment):[...s];
// A small formatting editor. The Worker keeps only plain formatting tags and text colors.
// Dark enough to read on the email's white.
const ED_COLORS=[['#1B3A6B','Navy'],['#0A6F8A','Teal'],['#C23A12','Orange'],['#1B7A46','Green'],['#B3261E','Red'],['#6B3FA0','Purple']];
const ED_MIXES={rainbow:['#C62828','#B34700','#8A6100','#1B7A46','#1565C0','#6B3FA0'],chapter:['#1B3A6B','#0A6F8A','#C23A12']};
const ED_MIX_MAX=150;   // every letter carries its own color, and Gmail cuts off very long messages
// Letter-by-letter colors for the selected words, or (no colors given) their colors taken off. False when nothing is selected or it is too long.
function edPaint(ed,cols){
  const sel=window.getSelection();if(!sel.rangeCount)return false;
  const r=sel.getRangeAt(0),picked=[],tw=document.createTreeWalker(ed,NodeFilter.SHOW_TEXT);
  for(let n;(n=tw.nextNode());)if(r.intersectsNode(n)){const a=n===r.startContainer?r.startOffset:0,z=n===r.endContainer?r.endOffset:n.length;if(z>a||!cols)picked.push({n,a,z})}
  const total=picked.reduce((s,p)=>s+letters(p.n.data.slice(p.a,p.z)).filter(c=>c.trim()).length,0);
  if(cols&&(!total||total>ED_MIX_MAX))return false;
  const whole=new Set(picked.filter(p=>p.a===0&&p.z===p.n.length).map(p=>p.n));
  const inside=x=>{const w=document.createTreeWalker(x,NodeFilter.SHOW_TEXT);for(let n;(n=w.nextNode());)if(!whole.has(n))return false;return true};
  const old=new Set();
  for(const p of picked)for(let x=p.n.parentElement;x&&x!==ed;x=x.parentElement)if(/^(FONT|SPAN)$/.test(x.tagName)&&(!cols||inside(x)))old.add(x);
  old.forEach(x=>x.replaceWith(...x.childNodes));
  if(!cols){ed.normalize();return true}
  let i=0,first=null,last=null;
  for(const {n,a,z} of picked){
    const f=document.createDocumentFragment();
    if(a)f.append(n.data.slice(0,a));
    for(const c of letters(n.data.slice(a,z))){
      if(!c.trim()){f.append(c);continue}
      const s=document.createElement('span');s.style.color=cols[i++%cols.length];s.textContent=c;f.append(s);first=first||s;last=s;
    }
    if(z<n.length)f.append(n.data.slice(z));
    n.replaceWith(f);
  }
  const back=document.createRange();back.setStartBefore(first);back.setEndAfter(last);sel.removeAllRanges();sel.addRange(back);
  return true;
}
// The chapter's own animated pictures, drawn by build/make-gifs.mjs. The Worker allows only these (EMAIL_GIFS) and the moving emoji inside the text.
const ED_GIFS=[['barricade','Barricade'],['cone','Traffic cone'],['water','Water drop'],['register','Register'],['truck-line','Dump truck'],['road-line','Road line'],['confetti-line','Confetti line'],['snow-line','Snow line']];
const GIF_AT='https://apwann.org/assets/gifs/';
// Every emoji: [group, [[emoji, name, words to find it by, code of its moving picture if it has one]]] (build/make-emoji.mjs). Read when a panel first opens; without it there are still ICONS.
const EMOJI_AT='https://apwann.org/assets/emoji/';
let emojiRead=null;
const allEmoji=()=>emojiRead||(emojiRead=fetch('../assets/emoji/list.json').then(r=>{if(!r.ok)throw new Error('not read');return r.json()}).catch(()=>{emojiRead=null;return []}));
// The ones whose words start with what was typed, those named that way first.
function findEmoji(list,find){
  const f=find.trim().toLowerCase().split(/\s+/).filter(Boolean),has=t=>f.every(w=>(' '+t).includes(' '+w)),hit=list.filter(i=>has(i[2]));
  return f.length?hit.filter(i=>has(i[1])).concat(hit.filter(i=>!has(i[1]))):hit;
}
const iconButtons=(list,kind)=>list.map(i=>'<button type="button" data-ed="'+(kind||'put')+'" data-c="'+(kind?i[3]:i[0])+'" title="'+esc(i[1])+'" aria-label="'+esc(i[1])+'">'+(kind?'<img src="../assets/emoji/'+i[3]+'.gif" alt="" width="40" height="40" loading="lazy">':i[0])+'</button>').join('')||'<span class="small">Nothing found. Try another word.</span>';
const ED_BTNS=[['bold','<b>B</b>','Bold'],['italic','<i>I</i>','Italic'],['underline','<u>U</u>','Underline'],['h2','Heading','Heading'],['p','Text','Normal text'],['insertUnorderedList','• List','Bullets'],['insertOrderedList','1. List','Numbers'],['blockquote','Quote','Quote'],['insertHorizontalRule','Line','Dividing line'],['link','Link','Link'],['button','Button','A link that looks like a button']];
function editorHtml(id,label,html,ph){
  return '<span class="small" id="'+id+'-l">'+label+'</span><div class="ed-bar" id="'+id+'-bar" role="toolbar" aria-label="Formatting">'
    +ED_BTNS.map(b=>'<button type="button" data-ed="'+b[0]+'" title="'+b[2]+'" aria-label="'+b[2]+'">'+b[1]+'</button>').join('')
    +(id==='em-look-sig'?'':'<button type="button" data-ed="color" aria-expanded="false" title="Text color">Color</button><span class="ed-cols" hidden>'   // a signature keeps the email\'s own colors
      +ED_COLORS.map(c=>'<button type="button" class="ed-sw" data-ed="paint" data-c="'+c[0]+'" style="background:'+c[0]+'" title="'+c[1]+'" aria-label="'+c[1]+' text"></button>').join('')
      +Object.keys(ED_MIXES).map(m=>'<button type="button" data-ed="mix" data-c="'+m+'" title="Colors the selected words letter by letter">'+letters(m==='rainbow'?'Rainbow':'Chapter').map((c,i)=>'<b style="color:'+ED_MIXES[m][i%ED_MIXES[m].length]+'">'+c+'</b>').join('')+'</button>').join('')
      +'<button type="button" data-ed="mark" title="Yellow behind the words"><span style="background:#FFF3A3">Highlight</span></button><button type="button" data-ed="nocolor">No color</button></span>'
      +'<button type="button" data-ed="icons" aria-expanded="false">😀 Icons</button><button type="button" data-ed="gifs" aria-expanded="false">GIFs</button><div class="ed-more" hidden></div>')
    +'</div><div class="ed" id="'+id+'" contenteditable="true" role="textbox" aria-multiline="true" aria-labelledby="'+id+'-l" data-ph="'+esc(ph)+'">'+html+'</div>';
}
function wireEditor(id,changed,pictures){
  const ed=$('#'+id),bar=$('#'+id+'-bar');
  const blank=()=>emailBlankText(ed.innerHTML)&&!/<hr|<img/i.test(ed.innerHTML);
  const save=()=>{
    if(blank()){changed('');return}
    const c=ed.cloneNode(true);   // browsers put lists inside paragraphs; the copy that is sent has them side by side
    c.querySelectorAll('p>ul,p>ol,p>p').forEach(x=>{const p=x.parentNode;if(p&&p.tagName==='P')p.replaceWith(...p.childNodes)});
    changed(c.innerHTML);
  };
  ed.oninput=save;
  ed.onkeyup=ed.onmouseup=()=>setTimeout(marks);   // once the cursor has moved
  ed.onfocus=()=>{
    setTimeout(marks);
    try{document.execCommand('defaultParagraphSeparator',false,'p')}catch(_){}
    if(ed.innerHTML)return;
    ed.innerHTML='<p><br></p>';   // so the first line is a paragraph too, and Heading works before typing
    const s=window.getSelection();s.removeAllRanges();const r=document.createRange();r.setStart(ed.firstChild,0);r.collapse(true);s.addRange(r);
  };
  ed.onblur=()=>{if(blank())ed.innerHTML='';setTimeout(marks)};
  // Pasted or dropped: words come in as plain text (no stray fonts or colors), and pictures go with the photos.
  const pictureIn=d=>{
    const files=Array.from(d.files||[]),moving=files.filter(f=>f.type==='image/gif');
    const doc=new DOMParser().parseFromString(d.getData('text/html')||'','text/html'),img=doc.querySelector('img[src]'),t=d.getData('text/plain').trim();
    if((t&&!/^https?:\/\/\S+$/.test(t))||doc.body.textContent.trim())return null;   // Word and Excel add a picture of the words
    if(moving.length)return moving;
    if(img&&/^(https:|data:image\/)/i.test(img.getAttribute('src')))return [img.getAttribute('src')];
    return files.length?files:null;
  };
  const take=(e,d)=>{
    const got=d&&pictures?pictureIn(d):null;if(!got)return false;
    e.preventDefault();
    if(typeof got[0]==='string'&&(got[0].startsWith(GIF_AT)||got[0].startsWith(EMOJI_AT))){document.execCommand('insertHTML',false,'<img src="'+esc(got[0])+'" alt="">');save()}   // one of ours, copied from a message
    else pictures(got);
    return true;
  };
  ed.onpaste=e=>{const d=e.clipboardData||window.clipboardData;if(take(e,d))return;e.preventDefault();document.execCommand('insertText',false,d.getData('text/plain'))};
  let mine=false;ed.ondragstart=()=>{mine=true};ed.ondragend=()=>{mine=false};   // moving something within the message is left to the browser
  ed.ondragover=e=>{if(!mine&&pictures&&/Files|text\/html/.test(Array.from(e.dataTransfer.types).join()))e.preventDefault()};
  ed.ondrop=e=>{if(!mine&&!take(e,e.dataTransfer)&&(e.dataTransfer.files||[]).length)e.preventDefault()};
  // Navy for the formatting where the cursor is, as for the open panel.
  const marks=()=>{
    const at=document.activeElement===ed,s=window.getSelection(),n=at&&s.rangeCount?s.getRangeAt(0).startContainer:null,el=n&&(n.nodeType===1?n:n.parentElement);
    const inside=sel=>{const x=el&&el.closest(sel);return Boolean(x&&x!==ed&&ed.contains(x))},state=c=>{try{return at&&document.queryCommandState(c)}catch(_){return false}};
    const on={h2:inside('h2'),blockquote:inside('blockquote'),link:inside('a:not([data-button])'),button:inside('a[data-button]')};
    on.p=Boolean(el)&&!on.h2&&!on.blockquote&&!inside('li');
    ['bold','italic','underline','insertUnorderedList','insertOrderedList'].forEach(c=>{on[c]=state(c)});
    if(on.h2)on.bold=on.italic=false;   // a heading is bold and slanted by itself
    if(on.button)on.bold=false;
    Object.keys(on).forEach(c=>{const b=bar.querySelector('[data-ed="'+c+'"]');if(b)b.setAttribute('aria-pressed',String(Boolean(on[c])))});
  };
  let spot=null,more='';   // where the cursor was, for when the icon search box takes it
  const keep=()=>{const s=window.getSelection();if(s.rangeCount&&ed.contains(s.getRangeAt(0).startContainer))spot=s.getRangeAt(0).cloneRange()};
  bar.onmousedown=e=>{keep();if(!/^(INPUT|SELECT|OPTION|A)$/.test(e.target.tagName))e.preventDefault()};   // keeps the selection
  const openMore=kind=>{
    const box=bar.querySelector('.ed-more');more=more===kind?'':kind;box.hidden=!more;
    bar.querySelectorAll('[data-ed=icons],[data-ed=gifs]').forEach(x=>x.setAttribute('aria-expanded',String(x.dataset.ed===more)));
    if(!more)return;
    const icons=more==='icons',mine=icons?ICONS.map(i=>[i[0],i[1],i[1]]):[];let groups=[];
    box.innerHTML=(icons?'':'<div class="ed-gifs">'+ED_GIFS.map(g=>'<button type="button" data-ed="gif" data-c="'+g[0]+'"><img src="../assets/gifs/'+g[0]+'.gif" alt=""><span>'+g[1]+'</span></button>').join('')+'</div>')
      +'<div class="ed-find"><input type="search" placeholder="'+(icons?'Find an icon':'Find a moving icon')+': truck, water, award..." aria-label="'+(icons?'Find an icon':'Find a moving icon')+'"><select aria-label="Kind"></select></div><div class="ed-icons"></div>'
      +(icons?'':'<p class="small">These go where the cursor is. To use another GIF, paste it or drag it into the message; it goes with the photos. Moving icons: <a href="https://googlefonts.github.io/noto-emoji-animation/" target="_blank" rel="noopener">Noto Animated Emoji</a> by Google, <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>, made smaller.</p>');
    const find=box.querySelector('input'),pick=box.querySelector('select');
    const out=box.querySelector('.ed-icons'),SOME=76;let rest=[];
    const fillBox=()=>{while(rest.length&&out.scrollTop+out.clientHeight>out.scrollHeight-120)out.insertAdjacentHTML('beforeend',iconButtons(rest.splice(0,SOME),'moving'))};   // moving ones a screenful at a time: together they are 24 MB
    const draw=()=>{
      const every=groups.flatMap(g=>g[1]),have=new Set(every.map(i=>i[0])),g=groups[Number(pick.value)-1];
      const from=pick.value==='all'?mine.filter(i=>!have.has(i[0])).concat(every):g?g[1]:mine,hit=findEmoji(from,find.value);
      rest=icons?[]:hit.slice(SOME);out.scrollTop=0;out.innerHTML=icons?iconButtons(hit):iconButtons(hit.slice(0,SOME),'moving');
      fillBox();
    };
    out.onscroll=fillBox;
    const fill=()=>{const was=pick.value;pick.innerHTML=(icons?'<option value="0">Chapter picks</option>':'')+'<option value="all">All '+(icons?'':'moving ')+'icons</option>'+groups.map((g,i)=>'<option value="'+(i+1)+'">'+esc(g[0].replace('&','and'))+'</option>').join('');if(was)pick.value=was;draw()};
    find.oninput=()=>{pick.value='all';draw()};pick.onchange=()=>{find.value='';draw()};
    const opened=more;
    if(icons)fill();else box.querySelector('.ed-icons').textContent='Loading…';
    allEmoji().then(all=>{if(more!==opened||!box.contains(find))return;groups=icons?all:all.map(g=>[g[0],g[1].filter(i=>i[3])]).filter(g=>g[1].length);fill()});
  };
  bar.onclick=e=>{
    const b=e.target.closest('button');if(!b)return;
    const c=b.dataset.ed;
    if(c==='color'){const box=bar.querySelector('.ed-cols');box.hidden=!box.hidden;b.setAttribute('aria-expanded',String(!box.hidden));return}
    if(c==='icons'||c==='gifs'){openMore(c);return}
    if(document.activeElement!==ed){ed.focus();if(spot&&ed.contains(spot.startContainer)){const s=window.getSelection();s.removeAllRanges();s.addRange(spot)}}
    if(c==='link'||c==='button'){
      const sel=window.getSelection(),range=sel.rangeCount?sel.getRangeAt(0).cloneRange():null;
      let u=String(prompt('Link address:','https://')||'').trim();
      if(!u||u==='https://')return;
      if(!/^(https?:\/\/|mailto:)/i.test(u))u=u.includes('@')?'mailto:'+u:'https://'+u;
      ed.focus();if(range){sel.removeAllRanges();sel.addRange(range)}
      if(c==='button'){
        const words=(range&&range.toString().trim())||String(prompt('Words on the button:','Register Now')||'').trim();if(!words)return;
        ed.focus();if(range){sel.removeAllRanges();sel.addRange(range)}
        document.execCommand('insertHTML',false,'<a data-button href="'+esc(u)+'">'+esc(words)+'</a>&nbsp;');
      }else if(range&&!range.collapsed)document.execCommand('createLink',false,u);
      else document.execCommand('insertHTML',false,'<a href="'+esc(u)+'">'+esc(u)+'</a>');
    }else if(c==='put'){document.execCommand('insertText',false,b.dataset.c);keep()}
    else if(c==='moving'){document.execCommand('insertHTML',false,'<img src="'+EMOJI_AT+b.dataset.c+'.gif" alt="" width="40">');keep()}
    else if(c==='gif'){
      const pic='<img src="'+GIF_AT+b.dataset.c+'.gif" alt="">';let u='';
      if(b.dataset.c==='register'){
        keep();u=String(prompt('Where should it take people?','https://apwann.org/')||'').trim();if(!u)return;
        if(!/^https?:\/\//i.test(u))u='https://'+u;
        ed.focus();if(spot){const s=window.getSelection();s.removeAllRanges();s.addRange(spot)}
      }
      document.execCommand('insertHTML',false,u?'<a href="'+esc(u)+'">'+pic+'</a>&nbsp;':pic);keep();
    }else if(c==='paint')document.execCommand('foreColor',false,b.dataset.c);
    else if(c==='mix'){if(!edPaint(ed,ED_MIXES[b.dataset.c])){alert('Select the words to color first, up to '+ED_MIX_MAX+' letters.');return}}
    else if(c==='mark')document.execCommand('hiliteColor',false,'#FFF3A3');
    else if(c==='nocolor')edPaint(ed,null);
    else if(c==='h2'||c==='p'||c==='blockquote')document.execCommand('formatBlock',false,c);
    else document.execCommand(c,false,null);
    save();marks();
  };
}
function renderEmail(em){
  shell('Email',
    '<div class="seg" role="group" aria-label="Email mode">'
    +'<button type="button" id="em-mode-nl" data-emode="newsletter" aria-pressed="'+(em.mode==='newsletter'?'true':'false')+'">Monthly Newsletter</button>'
    +'<button type="button" id="em-mode-ann" data-emode="adhoc" aria-pressed="'+(em.mode==='adhoc'?'true':'false')+'">Ad-Hoc Announcement</button>'
    +'</div>'
    +'<div class="af"><label class="small" for="em-msgs" id="em-msgs-l">Saved messages</label><select id="em-msgs"></select></div>'
    +'<div class="b" style="flex-wrap:wrap"><button type="button" class="act" id="em-msg-save">Save</button><button type="button" class="act" id="em-msg-as">Save as…</button><button type="button" class="act" id="em-msg-del">Delete</button><button type="button" class="act" id="em-imp">Import from Drive</button></div>'
    +'<div id="em-imp-wrap" class="af" style="display:none"><label class="small" for="em-imp-pick">Saved messages in Google Drive</label><select id="em-imp-pick"></select></div>'
    +'<p id="em-msg-note" class="small" style="min-height:1.2em"></p>'
    +'<div id="em-form" class="af"></div>'
    +'<details id="em-look" class="af"><summary>Signature and pictures</summary><div id="em-look-box"></div><p id="em-look-msg" class="small" style="min-height:1.2em"></p></details>'
    +'<div id="em-to-wrap" class="af"><label class="small" for="em-to">Recipients go on</label><select id="em-to"><option value="bcc">Bcc (addresses stay private)</option><option value="to">To (board members see each other)</option></select></div>'
    +'<label class="chk"><input type="checkbox" id="em-cal-on"> Add a calendar event to this message</label>'
    +'<div id="em-cal" class="af"></div>'
    +'<div class="af"><label class="small" for="em-file">Attachments (PDF, Office, pictures; up to '+EMAIL_MAX_MB+' MB together)</label><input type="file" id="em-file" multiple accept=".pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.gif,.csv,.txt"></div>'
    +'<div id="em-files"></div><p id="em-file-msg" class="small err"></p>'
    +'<h2>1. Preview <span id="em-count-wrap"></span></h2>'
    +'<div class="b"><button type="button" class="act" id="em-preview">Preview Email</button></div>'
    +'<p id="em-prev-msg" class="small" style="min-height:1.2em"></p>'
    +'<div id="em-prev-box" style="display:none"><iframe id="em-frame" class="email-frame" sandbox="" srcdoc="" title="Email preview"></iframe></div>'
    +'<h2>2. Send Test to Myself</h2>'
    +'<p class="small">Sends a single test copy only to your signed-in Cloudflare Access email.</p>'
    +'<div class="b"><button type="button" class="act" id="em-test" disabled>Send Test to Myself</button></div>'
    +'<p id="em-test-msg" class="small" style="min-height:1.2em"></p>'
    +'<h2>3. Save Draft in Chapter Gmail</h2>'
    +'<p class="small">Saves one draft with everyone on it. Nothing is sent until you open it in Gmail and click Send.</p>'
    +'<div id="em-split-wrap" class="af"><label class="small" for="em-split">Split a long list: at most this many people on each draft (empty = one draft)</label><input type="number" id="em-split" min="1" max="'+PEOPLE_MAX+'" value="'+(em.split||'')+'"></div>'
    +'<p id="em-limit" class="small err" style="display:none"></p>'
    +'<div class="b"><button type="button" class="go" id="em-draft" disabled>Save Draft in Chapter Gmail</button><button type="button" class="act" id="em-copy" disabled>Copy Addresses</button></div>'
    +'<p id="em-draft-msg" class="small" style="min-height:1.2em"></p>'
  );

  const cur=()=>em.mode==='newsletter'?em.nl:em.ann;
  function updateEmailGates(){
    const hasPrev=Boolean(em.preview);
    const cnt=hasPrev?em.preview.count:0;
    $('#em-preview').disabled=em.busy;
    $('#em-test').disabled=!hasPrev||em.busy;
    $('#em-draft').disabled=!hasPrev||cnt<=0||em.busy||em.saved;
    const n=draftCount(),left=n-em.parts.length;
    $('#em-draft').textContent=n>1?(em.saved?'All '+n+' Drafts Saved':'Save '+(em.parts.length?'the Other ':'')+left+' Draft'+(left===1?'':'s')+' in Chapter Gmail'):'Save Draft in Chapter Gmail';
    $('#em-copy').disabled=!hasPrev||cnt<=0||em.busy;
    const lim=$('#em-limit'),near=cnt>=EMAIL_WARN_AT;
    lim.style.display=near?'block':'none';
    lim.textContent=near?cnt+' recipients is '+(cnt>=EMAIL_GMAIL_LIMIT?'at or over':'close to')+" Gmail's limit of about "+EMAIL_GMAIL_LIMIT+' a day. Split it below and send the drafts on different days.':'';
    const cw=$('#em-count-wrap');
    if(cw)cw.innerHTML=hasPrev?'<span class="badge-count" id="em-count">'+esc(cnt+' recipient'+(cnt===1?'':'s'))+'</span>':'';
    const pb=$('#em-prev-box');
    if(pb)pb.style.display=hasPrev?'block':'none';
  }
  // How many drafts the list makes. Everyone on To must be on one message.
  function draftCount(){
    const cnt=em.preview?em.preview.count:0;
    return em.split&&cnt&&!(emailOpen(cur().audience)&&em.sendTo==='to')?Math.ceil(cnt/em.split):1;
  }
  // Drawn only once its box is showing, in a new frame each time: a frame filled while hidden can stay blank.
  function drawPreview(){
    const fr=$('#em-frame');if(!fr||!em.preview)return;
    const f=fr.cloneNode(false);f.srcdoc=em.preview.html;fr.replaceWith(f);
    const pm=$('#em-prev-msg');pm.className='small';pm.textContent=em.preview.note;
  }
  // Every change comes through here.
  function resetPreview(typed){
    em.typed=typed!==false&&emailHasText(em,em.mode);
    emailKeep(em);
    em.preview=null;em.turn++;
    em.saved=false;em.parts=[];
    const fr=$('#em-frame');if(fr)fr.srcdoc='';
    const pm=$('#em-prev-msg');if(pm){pm.className='small';pm.textContent=''}
    const tm=$('#em-test-msg');if(tm){tm.className='small';tm.textContent=''}
    const sm=$('#em-draft-msg');if(sm){sm.className='small';sm.textContent=''}
    updateEmailGates();
  }
  // Photos: of the newsletter's news, or of an announcement.
  let takePhotos=null;
  function wirePhotos(){
    const drawPhotos=msg=>{
      $('#em-photos').innerHTML=cur().photos.map((p,i)=>'<div class="b" style="align-items:center;margin:6px 0"><img src="data:'+esc(p.type)+';base64,'+esc(p.data)+'" alt="" style="height:64px;width:86px;object-fit:cover;border-radius:8px"><input type="text" data-cap="'+i+'" value="'+esc(p.caption)+'" maxlength="200" aria-label="Caption for photo '+(i+1)+'" placeholder="Caption (optional)" style="flex:1;min-width:0"><button type="button" class="act" data-photo-rm="'+i+'">Remove</button></div>').join('');
      $('#em-photo-msg').textContent=msg||'';
    };
    drawPhotos();
    $('#em-photos').oninput=e=>{const i=e.target.dataset.cap;if(i==null)return;cur().photos=cur().photos.map((p,j)=>j===Number(i)?Object.assign({},p,{caption:e.target.value}):p);resetPreview()};
    $('#em-photos').onclick=e=>{const i=e.target.dataset.photoRm;if(i==null)return;cur().photos=cur().photos.filter((_,j)=>j!==Number(i));drawPhotos();resetPreview()};
    // From the file box, or pasted or dropped into a message (then a picture can also be a web address).
    takePhotos=async list=>{
      const to=cur(),left=[],say=t=>{if(cur()===to&&$('#em-photo-msg'))$('#em-photo-msg').textContent=t};
      const news=$('#em-news');if(news)news.open=true;
      for(let f of list){
        const name=typeof f==='string'?'The picture':f.name||'The picture';
        if(to.photos.length>=EMAIL_MAX_PHOTOS){left.push(name+' was left out: '+EMAIL_MAX_PHOTOS+' photos at most');continue}
        say('Adding the picture…');
        if(typeof f==='string'){
          try{const r=await fetch(f,{credentials:'omit',referrerPolicy:'no-referrer'});if(!r.ok)throw new Error('not read');f=await r.blob()}
          catch(_){left.push('That website does not let its picture be copied. Save it on this device, then drag the file in');continue}
        }
        try{
          if(f.size>GIF_TAKES)throw new Error('big');
          let pic=null;
          if(f.type==='image/gif'||f.type==='image/webp'){
            let raw=new Uint8Array(await f.arrayBuffer());
            const fits=f.type==='image/gif'&&raw.length<=GIF_MAX;   // kept as it is
            if(!fits){say('Making the GIF smaller…');raw=await smallGif(raw,f.type,GIF_AIM)}
            if(!raw&&f.type==='image/gif'){left.push(name+' is '+(f.size/1048576).toFixed(1)+' MB and could not be made smaller here. Use Chrome or Edge, or a GIF up to 1.5 MB');continue}
            if(raw){let s='';for(let i=0;i<raw.length;i+=8192)s+=String.fromCharCode(...raw.subarray(i,i+8192));pic={type:'image/gif',data:btoa(s)}}
          }
          pic=pic||await smallPicture(f,900,'image/jpeg',150*1024);
          if(to.photos.length<EMAIL_MAX_PHOTOS)to.photos=to.photos.concat(Object.assign({caption:''},pic));
        }catch(e){left.push(name+(e.message==='big'?' is over 25 MB':' could not be used. Choose a PNG, JPG or GIF'))}
      }
      if(cur()===to&&$('#em-photos')){drawPhotos(left.length?left.join('. ')+'.':'');resetPreview();if($('#em-photo-msg').scrollIntoView)$('#em-photo-msg').scrollIntoView({block:'nearest'})}
    };
    $('#em-photo').onchange=async()=>{const el=$('#em-photo'),list=Array.from(el.files||[]);await takePhotos(list);el.value=''};
  }
  // The headline: a moving picture made on the page at fancy/ (build/fancy.html), which hands it over with the settings to change it later.
  function wireBanner(){
    const to=cur();
    const show=()=>{
      const b=to.banner,i=$('#em-ban-img'),n=$('#em-ban-msg');
      i.style.display=b&&b.data?'block':'none';if(b&&b.data){i.src='data:image/gif;base64,'+b.data;i.alt=b.text}
      $('#em-ban-open').textContent=b?'Change Headline':'Make a Headline';$('#em-ban-rm').style.display=b?'':'none';
      n.className='small'+(b&&!b.data?' err':'');
      n.textContent=!b?'':b.data?'In the email ('+Math.round(b.data.length*.75/1024)+' KB).':'Not in the email: the picture was too large to keep on this device. Choose Change Headline, then Use in email.';
    };
    $('#em-ban-open').onclick=()=>{
      const d=document.createElement('dialog'),fr=document.createElement('iframe');
      d.className='fancy';d.setAttribute('aria-label','Make a headline');fr.title='Headline maker';fr.src='fancy/'+(to.banner&&to.banner.code?'#'+to.banner.code:'');
      const hear=e=>{
        if(e.origin!==location.origin||e.source!==fr.contentWindow||!e.data)return;
        if(e.data.type==='headline'){
          to.banner={text:String(e.data.text),code:String(e.data.code),data:String(e.data.data)};
          if(cur()===to){show();resetPreview()}
        }else if(e.data.type!=='headline-close')return;
        d.close();
      };
      d.onclose=()=>{removeEventListener('message',hear);d.remove()};
      addEventListener('message',hear);d.append(fr);document.body.append(d);d.showModal();
    };
    $('#em-ban-rm').onclick=()=>{to.banner=null;show();resetPreview()};
    show();
  }
  // People I Choose: the members list, a file or pasted addresses, with a tick for each person.
  const pickNote=(t,bad)=>{const n=$('#em-pick-msg');n.className='small'+(bad?' err':'');n.textContent=t};
  function shownPeople(){const f=em.find.trim().toLowerCase();return (em.people||[]).filter(p=>!f||(p.name+' '+p.email).toLowerCase().includes(f))}
  function drawPeople(){
    const all=em.people||[],shown=shownPeople(),on=all.filter(p=>p.on),hidden=on.length-shown.filter(p=>p.on).length,others=on.filter(p=>!p.member).length;
    $('#em-pick-count').textContent=on.length+' of '+all.length+' chosen'+(hidden?' ('+hidden+' hidden by the search)':'')+(others&&em.membersIn?'. '+others+(others===1?' is':' are')+' not on the listserv: check that they did not ask to leave it':'')+'.';
    $('#em-pick-list').innerHTML=shown.slice(0,300).map(p=>'<label class="chk" style="padding:4px 0"><input type="checkbox" data-mail="'+esc(p.email)+'"'+(p.on?' checked':'')+'> <span style="overflow-wrap:anywhere">'+(p.name?'<b>'+esc(p.name)+'</b> ':'')+esc(p.email)+'</span></label>').join('')+(shown.length>300?'<p class="small">'+(shown.length-300)+' more: search to see them.</p>':'');
  }
  function addPeople(list,on,member,s){
    s=s||em.sides[em.mode];
    s.people=s.people||[];
    const have=new Map(s.people.map(p=>[p.email,p]));let added=0;
    for(const p of list){
      const old=have.get(p.email);
      if(old){if(on)old.on=true;if(member)old.member=true;old.name=old.name||p.name;continue}
      const x={email:p.email,name:p.name||'',on,member};have.set(p.email,x);s.people.push(x);added++;
    }
    s.people.sort((a,b)=>(a.name||a.email).localeCompare(b.name||b.email));
    return added;
  }
  async function loadMembers(){
    const s=em.sides[em.mode],here=()=>em.sides[em.mode]===s&&cur().audience==='custom';
    if(s.membersIn||s.membersBusy)return;
    s.membersBusy=true;pickNote('Loading the members list…');
    try{
      const r=await call('email-people',{audience:'all'});
      if(!r.ok)throw new Error(r.error||'not read');
      addPeople(r.people||[],false,true,s);s.membersIn=true;
      if(here()){drawPeople();pickNote('')}
    }catch(e){if(here())pickNote('Could not load the members list: '+plain(e)+' Choose the audience again to retry.',true)}
    s.membersBusy=false;
  }
  function takeRows(sheets,from,hidden){
    const best={people:[],same:0,bad:[]},used=[],have=new Set();
    for(const s of sheets){
      const g=peopleFrom(s.rows);
      best.same+=g.same;best.bad.push(...g.bad);if(g.people.length)used.push(s.name);
      for(const p of g.people)if(have.has(p.email))best.same++;else{have.add(p.email);best.people.push(p)}
    }
    if(!best.people.length){pickNote('No email addresses found in '+from+'.'+(hidden?' Hidden rows and sheets were skipped.':'')+(best.bad.length?' Not valid: '+best.bad.slice(0,5).join(', ')+'.':''),true);return}
    addPeople(best.people,true,false);drawPeople();resetPreview();
    if(used.length>1)from+=' ('+used.length+' sheets: '+used.join(', ')+')';
    pickNote(best.people.length+' address'+(best.people.length===1?'':'es')+' from '+from+' ticked.'+(best.same?' '+best.same+' repeated.':'')+(hidden?' '+hidden+' hidden row'+(hidden===1?' was':'s were')+' skipped.':'')+(best.bad.length?' Not valid: '+best.bad.slice(0,5).join(', ')+(best.bad.length>5?' and '+(best.bad.length-5)+' more':'')+'.':''));
  }
  function renderPick(){
    const box=$('#em-pick'),on=cur().audience==='custom';
    box.style.display=on?'grid':'none';
    if(!on){box.innerHTML='';return}
    box.innerHTML='<label class="small" for="em-pick-file">Add people from a spreadsheet (.xlsx, .csv or .txt). It is read on this device only</label><input type="file" id="em-pick-file" accept=".xlsx,.csv,.txt,.tsv">'
      +'<label class="small" for="em-pick-text">Or paste addresses</label><textarea id="em-pick-text" rows="2" placeholder="One per line, or separated by commas"></textarea>'
      +'<div class="b" style="flex-wrap:wrap"><button type="button" class="act" id="em-pick-add">Add Pasted</button><button type="button" class="act" id="em-pick-all">Tick All Shown</button><button type="button" class="act" id="em-pick-none">Untick All Shown</button></div>'
      +'<p id="em-pick-msg" class="small" style="min-height:1.2em"></p>'
      +'<input type="search" id="em-pick-find" placeholder="Search names and addresses" aria-label="Search people" value="'+esc(em.find)+'">'
      +'<p id="em-pick-count" class="small" aria-live="polite"></p><div id="em-pick-list" role="group" aria-label="People" style="max-height:320px;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:6px 10px"></div>';
    $('#em-pick-find').oninput=()=>{em.find=$('#em-pick-find').value;drawPeople()};
    $('#em-pick-list').onchange=e=>{const p=em.people.find(x=>x.email===e.target.dataset.mail);if(!p)return;p.on=Boolean(e.target.checked);drawPeople();resetPreview()};
    const tick=v=>()=>{shownPeople().forEach(p=>{p.on=v});drawPeople();resetPreview()};
    $('#em-pick-all').onclick=tick(true);$('#em-pick-none').onclick=tick(false);
    $('#em-pick-add').onclick=()=>{const t=$('#em-pick-text');takeRows([{name:'',rows:t.value.split(/\n+/).map(l=>[l])}],'the pasted text');if(!/\berr\b/.test($('#em-pick-msg').className))t.value=''};
    $('#em-pick-file').onchange=async()=>{
      const el=$('#em-pick-file'),f=(el.files||[])[0],s=em.sides[em.mode];if(!f)return;
      pickNote('Reading '+f.name+'…');
      try{
        if(f.size>10*1048576)throw new Error('the file is over 10 MB');
        const buf=await f.arrayBuffer();let sheets,hidden=0;
        if(/\.xlsx$/i.test(f.name))({sheets,hidden}=await xlsxSheets(buf));
        else{let t;try{t=new TextDecoder('utf-8',{fatal:true}).decode(buf)}catch(_){t=new TextDecoder('windows-1252').decode(buf)}sheets=[{name:'',rows:textRows(t)}]}
        if(em.sides[em.mode]===s&&cur().audience==='custom')takeRows(sheets,f.name,hidden);
      }catch(e){if(em.sides[em.mode]===s&&cur().audience==='custom')pickNote('Could not read '+f.name+': '+plain(e),true)}
      el.value='';
    };
    drawPeople();loadMembers();
  }
  function renderEmailFields(){
    const c=cur(),isNl=em.mode==='newsletter';
    if(!c.eventId&&!c.eventGone&&em.events&&em.events[0]&&em.events[0].id)c.eventId=em.events[0].id;
    const audOpts=EMAIL_AUDIENCES.map(a=>'<option value="'+esc(a[0])+'"'+(c.audience===a[0]?' selected':'')+'>'+esc(a[1])+'</option>').join('');
    const evOpts=(em.events&&em.events.length)
      ?(c.eventId?'':'<option value="">Choose a luncheon…</option>')+em.events.map(e=>'<option value="'+esc(e.id)+'"'+(c.eventId===e.id?' selected':'')+'>'+esc(e.name)+(e.when?' ('+esc(e.when.split(' · ')[0])+')':'')+'</option>').join('')
      :'<option value="">No upcoming events found</option>';
    $('#em-mode-nl').setAttribute('aria-pressed',isNl?'true':'false');
    $('#em-mode-ann').setAttribute('aria-pressed',isNl?'false':'true');
    $('#em-form').innerHTML=
      '<label class="small" for="em-subj">Subject</label>'
      +'<input type="text" id="em-subj" value="'+esc(c.subject)+'" placeholder="'+(isNl?'APWA Northern Nevada Branch news: '+esc(defaultNewsletterMonth()):'Announcement subject')+'">'
      +'<details id="em-ban" class="af"'+(c.banner?' open':'')+'><summary>Fancy headline (optional)</summary><p class="small">Animated words at the top of the email.</p>'
        +'<div class="b"><button type="button" class="act" id="em-ban-open"></button><button type="button" class="act" id="em-ban-rm">Remove</button></div>'
        +'<img id="em-ban-img" alt="" style="display:none;max-width:min(100%,592px);border-radius:10px"><p id="em-ban-msg" class="small" style="min-height:1.2em"></p></details>'
      +(isNl
        ?editorHtml('em-note','Chair&rsquo;s note',c.noteHtml,'Welcome to this month\'s branch update...')
          +'<details id="em-news" class="af"'+(c.newsHtml||c.photos.length?' open':'')+'><summary>Branch news and photos (optional)</summary>'
          +editorHtml('em-newsText','News',c.newsHtml,'How the last luncheon went, results, announcements...')
          +'<label class="small" for="em-photo">Photos and GIFs (up to '+EMAIL_MAX_PHOTOS+', shown above the news; you can also paste or drag them into the message, and a large GIF is made smaller)</label><input type="file" id="em-photo" accept="image/png,image/jpeg,image/webp,image/gif" multiple><div id="em-photos"></div><p id="em-photo-msg" class="small" style="min-height:1.2em"></p></details>'
          +'<details id="em-yp" class="af"'+(c.ypPastHtml||c.ypNextHtml?' open':'')+'><summary>Young Professionals (optional)</summary><p class="small">Gets its own section in the newsletter. A part left empty is skipped.</p>'
          +editorHtml('em-ypPast','What happened',c.ypPastHtml,'Events since the last newsletter...')
          +editorHtml('em-ypNext','Coming up',c.ypNextHtml,'Next events: what, when, where, and a link...')+'</details>'
          +'<label class="chk"><input type="checkbox" id="em-spk"'+(c.includeSpeaker!==false?' checked':'')+'> Include the next speaker\'s bio and talk description (from the Square listing)</label>'
          +'<label class="chk"><input type="checkbox" id="em-jobs"'+(c.includeJobs?' checked':'')+'> Include jobs</label>'
        :editorHtml('em-msg-body','Message',c.html,'Write your announcement message...')
          +'<label class="small" for="em-photo">Photos and GIFs (up to '+EMAIL_MAX_PHOTOS+', shown above the message; you can also paste or drag them into the message, and a large GIF is made smaller)</label><input type="file" id="em-photo" accept="image/png,image/jpeg,image/webp,image/gif" multiple><div id="em-photos"></div><p id="em-photo-msg" class="small" style="min-height:1.2em"></p>')
      +'<label class="small" for="em-aud">Audience</label>'
      +'<select id="em-aud" aria-label="Audience">'+audOpts+'</select>'
      +'<div id="em-ev-wrap" style="display:'+(emailByEvent(c.audience)?'block':'none')+'">'
      +'<label class="small" for="em-ev">Luncheon Event</label>'
      +'<select id="em-ev" aria-label="Event">'+evOpts+'</select>'
      +'</div><div id="em-pick" class="af"></div>';
    renderPick();wirePhotos();wireBanner();
    $('#em-subj').oninput=()=>{cur().subject=$('#em-subj').value;resetPreview()};
    if(isNl){
      wireEditor('em-note',h=>{cur().noteHtml=h;resetPreview()},l=>takePhotos(l));
      wireEditor('em-newsText',h=>{cur().newsHtml=h;resetPreview()},l=>takePhotos(l));
      wireEditor('em-ypPast',h=>{cur().ypPastHtml=h;resetPreview()},l=>takePhotos(l));
      wireEditor('em-ypNext',h=>{cur().ypNextHtml=h;resetPreview()},l=>takePhotos(l));
      $('#em-spk').onchange=()=>{cur().includeSpeaker=Boolean($('#em-spk').checked);resetPreview()};
      $('#em-jobs').onchange=()=>{cur().includeJobs=Boolean($('#em-jobs').checked);resetPreview()};
    }else{
      wireEditor('em-msg-body',h=>{cur().html=h;resetPreview()},l=>takePhotos(l));
    }
    $('#em-aud').onchange=()=>{
      cur().audience=$('#em-aud').value;
      renderBoardOnly();
      const ew=$('#em-ev-wrap');
      if(ew)ew.style.display=emailByEvent(cur().audience)?'block':'none';
      renderPick();
      resetPreview();
    };
    $('#em-ev').onchange=()=>{cur().eventId=$('#em-ev').value;cur().eventGone=!cur().eventId;resetPreview()};
  }

  // Showing addresses to everyone (the To line, RSVP) is offered only for the board and the test.
  function renderBoardOnly(){
    const board=emailOpen(cur().audience);
    $('#em-to-wrap').style.display=board?'block':'none';
    $('#em-to').value=em.sendTo;
    const rw=$('#em-rsvp-wrap');if(rw)rw.style.display=em.cal.on&&board?'block':'none';
  }
  function renderCal(){
    const k=em.cal,box=$('#em-cal');
    $('#em-cal-on').checked=k.on;
    const fld=(id,label,type,extra)=>'<label class="small" for="em-cal-'+id+'">'+label+'</label><input type="'+type+'" id="em-cal-'+id+'" value="'+esc(k[id])+'"'+(extra||'')+'>';
    const chk=(id,label,on)=>'<label class="chk"><input type="checkbox" id="em-cal-'+id+'"'+(on?' checked':'')+'> '+label+'</label>';
    const sel=(id,label,opts)=>'<label class="small" for="em-cal-'+id+'">'+label+'</label><select id="em-cal-'+id+'">'+opts.map(r=>'<option value="'+r[0]+'"'+(k[id]===r[0]?' selected':'')+'>'+esc(r[1])+'</option>').join('')+'</select>';
    const day=s=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'}).format(new Date(s+'T12:00:00Z'));
    const mon=m=>new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short'}).format(new Date(Date.UTC(2027,m-1,1)));
    box.innerHTML=!k.on?'':fld('title','Event title','text')
      +chk('allDay','All day',k.allDay)
      +fld('date',k.allDay?'First day':'Date','date')
      +(k.allDay?fld('endDate','Last day (leave empty for one day)','date'):fld('start','Starts (Pacific Time)','time')+fld('end','Ends','time'))
      +sel('repeat','Repeat',emailRepeats(k.date))
      +(!k.repeat?'':(k.repeat.startsWith('month')?'<span class="small">Only in these months</span><div class="mos" id="em-cal-months">'+k.months.concat([1,2,3,4,5,6,7,8,9,10,11,12].filter(m=>!k.months.includes(m))).sort((a,b)=>a-b).map(m=>'<label class="chk"><input type="checkbox" data-m="'+m+'"'+(k.months.includes(m)?' checked':'')+'> '+mon(m)+'</label>').join('')+'</div>':'')
        +sel('ends','Ends',[['never','Never'],['count','After a number of dates'],['until','On a date']])
        +(k.ends==='count'?fld('count','Number of dates','number',' min="1" max="100"'):k.ends==='until'?fld('until','Last date','date'):'')
        +'<label class="small" for="em-cal-skipdate">Skip a date (holidays, a month off)</label><div class="b"><input type="date" id="em-cal-skipdate"><button type="button" class="act" id="em-cal-skipadd" style="white-space:nowrap">Skip it</button></div>'
        +'<div class="b" id="em-cal-skips" style="flex-wrap:wrap">'+k.skip.map(s=>'<button type="button" class="act" data-skip="'+esc(s)+'" title="Stop skipping this date">'+esc(day(s))+' ✕</button>').join('')+'</div>')
      +fld('place','Place or address','text')+fld('link','Online meeting link (optional)','text',' placeholder="https://"')
      +'<label class="small" for="em-cal-details">Details (optional)</label><textarea id="em-cal-details" rows="3">'+esc(k.details)+'</textarea>'
      +'<span class="small" id="em-cal-rem-l">Reminders (tick any)</span><div id="em-cal-reminders" role="group" aria-labelledby="em-cal-rem-l" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:6px">'+EMAIL_REMINDERS.map(r=>'<label class="chk"><input type="checkbox" data-r="'+r[0]+'"'+(k.reminders.includes(r[0])?' checked':'')+'> '+r[1]+'</label>').join('')+'</div>'
      +'<div id="em-rsvp-wrap"><label class="chk"><input type="checkbox" id="em-cal-rsvp"'+(k.rsvp?' checked':'')+'> Ask for an RSVP (a real invitation)</label><p class="small">Everyone invited can see the other board members\' addresses. Replies come to the chapter Gmail.</p></div>';
    if(k.on){
      const redraw=()=>{renderCal();resetPreview()};
      ['title','place','link','details'].concat(k.allDay?['endDate']:['start','end'],k.repeat&&k.ends!=='never'?[k.ends]:[]).forEach(id=>{const el=$('#em-cal-'+id);el.oninput=el.onchange=()=>{k[id]=el.value;resetPreview()}});
      $('#em-cal-date').onchange=()=>{k.date=$('#em-cal-date').value;const r=$('#em-cal-repeat');r.innerHTML=emailRepeats(k.date).map(x=>'<option value="'+x[0]+'"'+(k.repeat===x[0]?' selected':'')+'>'+esc(x[1])+'</option>').join('');resetPreview()};
      $('#em-cal-allDay').onchange=()=>{k.allDay=Boolean($('#em-cal-allDay').checked);redraw()};
      $('#em-cal-repeat').onchange=()=>{k.repeat=$('#em-cal-repeat').value;redraw()};
      if(k.repeat){
        $('#em-cal-ends').onchange=()=>{k.ends=$('#em-cal-ends').value;redraw()};
        if(k.repeat.startsWith('month'))$('#em-cal-months').onchange=e=>{const m=Number(e.target.dataset.m);k.months=k.months.filter(x=>x!==m).concat(e.target.checked?[m]:[]).sort((a,b)=>a-b);resetPreview()};
        $('#em-cal-skipadd').onclick=()=>{const s=$('#em-cal-skipdate').value;if(s&&!k.skip.includes(s)){k.skip=k.skip.concat(s).sort();redraw()}};
        $('#em-cal-skips').onclick=e=>{const s=e.target.dataset.skip;if(s){k.skip=k.skip.filter(x=>x!==s);redraw()}};
      }
      $('#em-cal-reminders').onchange=e=>{const r=e.target.dataset.r;k.reminders=k.reminders.filter(x=>x!==r).concat(e.target.checked?[r]:[]);resetPreview()};
      $('#em-cal-rsvp').onchange=()=>{k.rsvp=Boolean($('#em-cal-rsvp').checked);resetPreview()};
    }
    renderBoardOnly();
  }
  $('#em-cal-on').onchange=()=>{
    em.cal.on=Boolean($('#em-cal-on').checked);
    // A message to the board is usually about a meeting, so only its title is filled in.
    if(em.cal.on&&!em.cal.title&&!em.cal.date)Object.assign(em.cal,cur().audience==='board'?{title:cur().subject}:emailCalFrom(em.events&&em.events[0]));
    renderCal();resetPreview();
  };
  $('#em-to').onchange=()=>{em.sendTo=$('#em-to').value==='to'?'to':'bcc';resetPreview()};

  // Attachments stay in this page until the test or the draft; saved messages do not keep them.
  function renderFiles(msg){
    $('#em-files').innerHTML=em.files.map((f,i)=>'<div class="row2" style="margin:4px 0"><span>'+esc(f.name)+' <span class="mt">'+(f.size<1e6?Math.max(1,Math.round(f.size/1024))+' KB':(f.size/1048576).toFixed(1)+' MB')+'</span></span><button type="button" class="act" data-file="'+i+'">Remove</button></div>').join('');
    $('#em-file-msg').textContent=msg||'';
  }
  $('#em-files').onclick=e=>{const i=e.target.dataset.file;if(i==null)return;em.files.splice(Number(i),1);em.saved=false;renderFiles();updateEmailGates()};
  $('#em-file').onchange=async()=>{
    const el=$('#em-file'),left=[],s=em.sides[em.mode];
    for(const f of Array.from(el.files||[])){
      if(!/\.(pdf|docx|xlsx|pptx|png|jpe?g|gif|csv|txt)$/i.test(f.name)){left.push(f.name+' is not a type that can be attached');continue}
      if(s.files.length>=10){left.push(f.name+' was left out: 10 files at most');continue}
      if(s.files.reduce((n,x)=>n+x.size,0)+f.size>EMAIL_MAX_MB*1048576){left.push(f.name+' goes over '+EMAIL_MAX_MB+' MB. Link to it instead');continue}
      try{
        const url=await new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(String(r.result));r.onerror=no;r.readAsDataURL(f)});
        s.files.push({name:f.name,size:f.size,data:url.slice(url.indexOf(',')+1)});
      }catch(_){left.push(f.name+' could not be read')}
    }
    el.value='';if(em.sides[em.mode]!==s)return;
    em.saved=false;
    renderFiles(left.length?left.join('. ')+'.':'');updateEmailGates();
  };
  const withFiles=()=>em.files.length?{files:em.files.map(f=>({name:f.name,data:f.data}))}:{};

  // The signature and pictures under every newsletter, shared by the officers. Loaded when first opened.
  const LOOK_PICS=[['headshot','Headshot',360],['penned','Handwritten signature (goes to everyone on the list, who could copy it)',540]];
  function lookNote(t,bad){const n=$('#em-look-msg');n.className='small'+(bad?' err':'');n.textContent=t}
  function renderLook(){
    const k=em.look;
    $('#em-look-box').innerHTML=(k.saved?'':'<div class="notice">These come from the chapter Gmail and Drive. Click Save to keep them here instead.</div>')
      +editorHtml('em-look-sig','Signature: name and title first, then one line each',k.signature||'','Name | Title')
      +LOOK_PICS.map(p=>'<div style="margin:12px 0"><label class="small" for="em-look-'+p[0]+'">'+p[1]+'</label>'
        +(k[p[0]]?'<div class="b" style="align-items:center;margin:6px 0"><img src="data:'+esc(k[p[0]].type)+';base64,'+esc(k[p[0]].data)+'" alt="" style="max-height:90px;max-width:200px;background:#fff;border-radius:8px"><button type="button" class="act" data-look-rm="'+p[0]+'">Remove</button></div>':'')
        +'<input type="file" id="em-look-'+p[0]+'" accept="image/png,image/jpeg,image/webp"></div>').join('')
      +'<p class="small">Sponsor logos are uploaded on the Sponsors tab.</p>'
      +'<div class="b"><button type="button" class="act" id="em-look-save">Save signature and pictures</button></div>';
    wireEditor('em-look-sig',h=>{k.signature=h;lookNote('Not saved yet.')});
    LOOK_PICS.forEach(p=>{$('#em-look-'+p[0]).onchange=async()=>{
      const f=($('#em-look-'+p[0]).files||[])[0];if(!f)return;
      try{k[p[0]]=await smallPicture(f,p[2]);renderLook();lookNote('Not saved yet.')}
      catch(_){lookNote('Could not use that picture. Choose a PNG or JPG.',true)}
    }});
    $('#em-look-save').onclick=async()=>{
      const b=$('#em-look-save');b.disabled=true;lookNote('Saving…');
      try{
        const r=await call('email-look-save',{signature:k.signature||'',headshot:k.headshot||null,penned:k.penned||null});
        if(!r.ok)throw new Error(r.error||'not saved');
        em.look=r;renderLook();resetPreview(em.typed);lookNote('Saved. A preview can take a minute to show the change.');
      }catch(e){b.disabled=false;lookNote('Could not save: '+plain(e),true)}
    };
  }
  $('#em-look-box').onclick=e=>{const p=e.target.dataset&&e.target.dataset.lookRm;if(!p)return;em.look[p]=null;renderLook();lookNote('Not saved yet.')};
  $('#em-look').ontoggle=async()=>{
    if(!$('#em-look').open||em.lookBusy)return;
    if(em.look){renderLook();return}
    em.lookBusy=true;lookNote('Loading…');
    try{
      const r=await call('email-look');
      if(!r.ok)throw new Error(r.error||'not read');
      em.look=r;renderLook();lookNote('');
    }catch(e){lookNote('Could not load them: '+plain(e)+' Then close and open this again.',true)}
    em.lookBusy=false;
  };

  // Saved messages, shared by the officers
  function msgNote(t,bad){const n=$('#em-msg-note');n.className='small'+(bad?' err':'');n.textContent=t}
  const isMine=m=>((m.data||{}).mode==='adhoc'?'adhoc':'newsletter')===em.mode;   // each type has its own list
  function renderMsgs(){
    const mine=em.msgs.filter(isMine),what=em.mode==='adhoc'?'announcement':'newsletter';
    $('#em-msgs-l').textContent='Saved '+what+'s';
    $('#em-msgs').innerHTML='<option value="">'+(mine.length?'Choose a saved '+what+'…':'None saved yet')+'</option>'+mine.map(m=>'<option value="'+esc(m.name)+'"'+(m.name===em.msgName?' selected':'')+'>'+esc(m.name)+'</option>').join('');
    $('#em-msg-save').disabled=$('#em-msg-del').disabled=!em.msgName;
  }
  async function changeMsg(name,body,done){
    const s=em.sides[em.mode],turn=em.turn;
    msgNote('Saving…');
    try{
      const res=await call('email-saved',Object.assign({name},body));
      if(!res.ok)throw new Error(res.error||'not saved');
      em.msgs=res.messages||[];s.msgName=body.remove?'':res.name;s.wasName='';
      if(!body.remove&&em.turn===turn)s.typed=false;   // something typed meanwhile is still unsaved
      emailKeep(em);
      renderMsgs();msgNote(done);
    }catch(e){msgNote('Could not save the change: '+plain(e),true)}
  }
  const msgData=()=>({mode:em.mode,fields:Object.assign({},cur()),cal:Object.assign({},em.cal),sendTo:em.sendTo});
  $('#em-msg-save').onclick=()=>em.msgName&&changeMsg(em.msgName,{data:msgData()},'Saved.');
  $('#em-msg-as').onclick=()=>{
    const name=String(prompt('Save this message as:',em.msgName||em.wasName||cur().subject||'')||'').trim();
    if(!name)return;
    if(em.msgs.some(m=>m.name===name&&isMine(m))&&!confirm('Replace the saved message "'+name+'"?'))return;
    return changeMsg(name,{data:msgData()},'Saved.');
  };
  $('#em-msg-del').onclick=()=>em.msgName&&confirm('Delete the saved message "'+em.msgName+'" for all officers?')&&changeMsg(em.msgName,{remove:true},'Deleted.');
  function loadMsg(d){
    em.mode=d.mode==='adhoc'?'adhoc':'newsletter';
    if(em.mode==='newsletter')Object.assign(em.nl,emailExtras());else Object.assign(em.ann,{photos:[],banner:null});   // not kept from the message before
    Object.assign(cur(),d.fields||{});
    const byEvent=emailByEvent(cur().audience),gone=byEvent&&!(em.events||[]).some(e=>e.id===cur().eventId);
    cur().eventGone=gone;if(gone||!byEvent)cur().eventId='';   // saved for an earlier luncheon: never moved to the next one by itself
    (em.people||[]).forEach(p=>{p.on=false});   // ticked for the message before
    Object.assign(em.cal,emailCalBlank(),d.cal||{});
    if(d.cal&&!d.cal.reminders&&d.cal.reminder!=null)em.cal.reminders=d.cal.reminder===''?[]:[d.cal.reminder];   // saved when only one could be chosen
    em.sendTo=d.sendTo==='to'?'to':'bcc';
    renderEmailFields();renderCal();resetPreview(false);
    msgNote(['Loaded.'].concat(gone?['Choose the luncheon: the one it was saved for is over.']:[],cur().audience==='custom'?['Choose the people again: they are not saved with a message.']:[],em.cal.on?['Check the calendar event\'s date.']:[]).join(' '));
  }
  // Loading a message replaces the text on the page.
  const mayReplace=()=>!em.typed||confirm('Replace the message you are writing? What you typed is not saved.');
  $('#em-msgs').onchange=()=>{
    if($('#em-msgs').value&&!mayReplace()){renderMsgs();return}
    const m=em.msgs.find(x=>x.name===$('#em-msgs').value&&isMine(x));
    em.msgName=m?m.name:'';em.wasName='';
    if(m)loadMsg(m.data||{});else msgNote('');
    renderMsgs();
  };
  // Import: a saved message from its copy in the chapter Drive opens as a new message; Save as… keeps it on the board.
  $('#em-imp').onclick=async()=>{
    const b=$('#em-imp');b.disabled=true;msgNote('Reading the Drive folder…');
    try{
      const r=await call('email-import',{});
      if(!r.ok)throw new Error(r.error||'not read');
      const by=new Map();(r.files||[]).sort((x,y)=>x.name.localeCompare(y.name)).forEach(f=>by.set(f.folder,(by.get(f.folder)||[]).concat(f)));
      $('#em-imp-pick').innerHTML='<option value="">'+(by.size?'Choose a message…':'No saved messages in the folder')+'</option>'
        +[...by.keys()].sort().map(k=>'<optgroup label="'+esc(k)+'">'+by.get(k).map(f=>'<option value="'+esc(f.id)+'">'+esc(f.name)+'</option>').join('')+'</optgroup>').join('');
      $('#em-imp-wrap').style.display='block';msgNote('');
    }catch(e){msgNote('Could not read the Drive folder: '+plain(e),true)}
    b.disabled=false;
  };
  $('#em-imp-pick').onchange=async()=>{
    const el=$('#em-imp-pick'),id=el.value;if(!id)return;
    el.disabled=true;msgNote('Opening the message…');
    try{
      const r=await call('email-import',{id});
      if(!r.ok)throw new Error(r.error||'not read');
      showMode(r.data.mode);
      if(mayReplace()){
        em.msgName='';em.wasName=r.name;
        loadMsg(r.data);renderMsgs();resetPreview();   // not saved yet
        const n=$('#em-msg-note');n.textContent+=' Choose Save as… to keep it here. Add any attachments again.';
        $('#em-imp-wrap').style.display='none';
      }else msgNote('');
    }catch(e){msgNote('Could not open it: '+plain(e),true)}
    el.disabled=false;el.value='';
  };
  if(!em.msgsLoaded){
    em.msgsLoaded=true;
    call('email-saved-list').then(r=>{if(!r.ok)throw 0;em.msgs=r.messages||[];renderMsgs();if(r.uncopied)msgNote((r.uncopied===1?'1 saved message has':r.uncopied+' saved messages have')+' no copy in Google Drive yet. If this stays, tell the branch chair.')}).catch(()=>{em.msgsLoaded=false;msgNote('Could not load the saved messages. Reload the page to try again.',true)});
  }

  const showMode=mode=>{
    if(em.mode===mode)return;
    em.mode=mode;
    renderEmailFields();renderCal();renderFiles();renderMsgs();msgNote('');
    $('#em-split').value=em.split||'';
    resetPreview(em.typed);
  };
  $('#em-mode-nl').onclick=()=>showMode('newsletter');
  $('#em-mode-ann').onclick=()=>showMode('adhoc');
  $('#em-preview').onclick=async()=>{
    const c=cur(),pm=$('#em-prev-msg');
    if(!String(c.subject||'').trim()){pm.className='small err';pm.textContent='Enter a subject before previewing.';return}
    if(em.mode==='adhoc'&&emailBlankText(c.html)){pm.className='small err';pm.textContent='Enter a message before previewing.';return}
    if(emailByEvent(c.audience)&&!String(c.eventId||'').trim()){pm.className='small err';pm.textContent='Select a luncheon event for this audience.';return}
    const chosen=c.audience==='custom'?(em.people||[]).filter(p=>p.on).length:1;
    if(!chosen||chosen>PEOPLE_MAX){pm.className='small err';pm.textContent=chosen?'Choose at most '+PEOPLE_MAX+' people.':'Choose at least one person first.';return}
    em.saved=false;em.parts=[];$('#em-draft-msg').textContent='';
    em.busy=true;updateEmailGates();
    const turn=em.turn;
    pm.className='small';pm.textContent='Rendering preview…';
    try{
      const res=await call('email-preview',emailPayload(em));
      if(!res.ok)throw new Error(res.error||'Preview failed');
      const rawCnt=res.audienceCount!=null?res.audienceCount:(res.count!=null?res.count:(res.recipientCount!=null?res.recipientCount:0));
      const count=Math.max(0,Math.floor(Number(rawCnt)||0));
      const html=String(res.html!=null?res.html:(res.htmlBody!=null?res.htmlBody:(res.previewHtml!=null?res.previewHtml:'')));
      if(!html.trim())throw new Error('the message came back empty. Please try again');
      if(em.turn!==turn)throw new Error('something changed while it was loading. Preview again');
      em.preview={count,html,listId:res.listId||'',note:[count?'Preview ready.':'No recipients match this audience.'].concat(res.notes||[]).join(' ')};
    }catch(e){
      em.preview=null;
      pm.className='small err';pm.textContent='Could not preview: '+plain(e);
    }finally{
      em.busy=false;updateEmailGates();drawPreview();
    }
  };
  $('#em-test').onclick=async()=>{
    if(!em.preview)return;
    const tm=$('#em-test-msg');
    em.busy=true;updateEmailGates();
    tm.className='small';tm.textContent='Sending test email…';
    try{
      const res=await call('email-test',Object.assign(emailPayload(em),withFiles()));
      if(!res.ok)throw new Error(res.error||'Test send failed');
      tm.className='badge-ok';tm.textContent='Test email sent'+(res.to?' to '+res.to:'')+'.';
    }catch(e){
      tm.className='small err';tm.textContent='Could not send test: '+plain(e);
    }finally{
      em.busy=false;updateEmailGates();
    }
  };
  $('#em-draft').onclick=async()=>{
    if(!em.preview||em.preview.count<=0||em.saved)return;
    const sm=$('#em-draft-msg'),n=draftCount();
    const link=res=>'https://mail.google.com/mail/?'+(res.gmailAccount?'authuser='+encodeURIComponent(res.gmailAccount):'')+'#drafts'+(/^[a-z0-9]+$/i.test(res.threadId||'')?'/'+res.threadId:'');
    const people=c=>c+' recipient'+(c===1?'':'s');
    // Taken once: a change while the drafts are being saved stops the rest instead of mixing two messages.
    const parts=em.parts,msg=Object.assign(emailPayload(em),withFiles(),{expectedCount:em.preview.count},em.preview.listId?{listId:em.preview.listId}:{}),size=em.split;
    const key=[msg.subject,msg.audience,msg.eventId].join('|');
    if(em.made.key!==key)em.made={key,n:0};
    if(!parts.length&&em.made.n&&!confirm((em.made.n===1?'A draft':em.made.n+' drafts')+' with this subject and audience '+(em.made.n===1?'was':'were')+' already saved. If both are sent, people get it twice. Delete the earlier one in Gmail first. Save again?'))return;
    em.busy=true;updateEmailGates();
    try{
      while(parts.length<n){
        if(em.parts!==parts)throw new Error('the message changed. Delete the drafts already saved, then preview again');
        const i=parts.length;
        sm.className='small';sm.textContent=n>1?'Saving draft '+(i+1)+' of '+n+'…':'Saving the draft…';
        const res=await call('email-draft',Object.assign({},msg,n>1?{part:{index:i,size}}:{}));
        if(!res.ok)throw new Error(res.error||'Draft not saved');
        parts.push(res);em.made.n++;
      }
      if(em.parts===parts){em.typed=false;emailKeep(em);em.saved=true}   // a change or a new preview allows another one
      const res=parts[0],notes=res.notes&&res.notes.length?' '+esc(res.notes.join(' ')):'';
      sm.className='small';
      sm.innerHTML=n>1
        ?'<b>'+n+' drafts saved.</b> Open each in Gmail, check it, then click Send:<br>'+parts.map((p,i)=>'<a href="'+esc(link(p))+'" target="_blank" rel="noopener">Draft '+(i+1)+'</a> ('+people(Number(p.count)||0)+')').join('<br>')+notes
        :'<b>Draft saved with '+people(Number(res.count)||0)+' '+(res.line==='to'?'on To':'in Bcc')+'.</b> <a href="'+esc(link(res))+'" target="_blank" rel="noopener">Open it in Gmail</a>, check it, then click Send.'+notes;
    }catch(e){
      sm.className='small err';sm.textContent=(parts.length?parts.length+' of '+n+' drafts are in Gmail. ':'')+'Could not save the draft: '+plain(e);
    }finally{
      em.busy=false;updateEmailGates();
    }
  };
  $('#em-split').onchange=()=>{
    em.split=Math.min(PEOPLE_MAX,Math.max(0,Math.floor(Number($('#em-split').value)||0)));
    $('#em-split').value=em.split||'';
    em.saved=false;em.parts=[];$('#em-draft-msg').textContent='';updateEmailGates();
  };
  $('#em-copy').onclick=async()=>{
    const sm=$('#em-draft-msg');sm.className='small';sm.textContent='Reading the addresses…';
    try{
      const p=emailPayload(em),r=await call('email-people',{audience:p.audience,eventId:p.eventId,recipients:p.recipients});
      if(!r.ok)throw new Error(r.error||'not read');
      const ok=await copyText(r.people.map(x=>x.email).join('; '));
      sm.textContent=ok?r.people.length+' addresses copied. Paste them on the Bcc line, not To, so they stay private.':'Could not copy them on this device.';
    }catch(e){sm.className='small err';sm.textContent='Could not copy the addresses: '+plain(e)}
  };

  renderEmailFields();
  renderCal();
  renderFiles();
  renderMsgs();
  if(em.restored){em.restored=false;msgNote('This is what you were writing before the page closed. Pictures and attachments need to be added again.')}
  updateEmailGates();drawPreview();   // still there after a look at another tab
}
async function showEmail(){
  const em=initEmailState();
  if(!em.eventsLoaded){
    em.eventsLoaded=true;
    try{em.events=await loadHeadcountFallbackEvents()}catch(_){em.events=[]}
  }
  renderEmail(em);
}
