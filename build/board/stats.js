// ---- Stats (#stats Executive Dashboard + Annual / PACE Report) ----
function currentFyPac(date){
  const d=date?new Date(date):new Date();
  const p=pacParts(isNaN(d.getTime())?new Date().toISOString():d.toISOString());
  const start=+p.month>=7?+p.year:+p.year-1;
  return start+'-'+(start+1);
}
const stUsdFmt=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const stUsd=v=>v==null||v===''||!Number.isFinite(Number(v))?'—':stUsdFmt.format(Number(v));
const stInt=v=>v==null||v===''||!Number.isFinite(Number(v))?'—':Math.round(Number(v)).toLocaleString('en-US');
const stPct=v=>v==null||v===''||!Number.isFinite(Number(v))?'—':Number(v).toFixed(1).replace(/\.0$/,'')+'%';
const stRat=v=>v==null||v===''||!Number.isFinite(Number(v))?'—':Number(v).toFixed(2).replace(/\.00$/,'').replace(/(\.\d)0$/,'$1');
const stHrs=v=>v==null||v===''||!Number.isFinite(Number(v))?'—':Number(v).toFixed(1).replace(/\.0$/,'');
const stSigned=v=>v==null||v===''||!Number.isFinite(Number(v))?'—':(Number(v)>0?'+':'')+Math.round(Number(v)).toLocaleString('en-US');
function stShortLabel(l){
  const d=String(l&&l.date||'').trim();
  if(/^\d{4}-\d{2}-\d{2}/.test(d))return d.slice(5,10);
  // Older luncheons may have only a month on file.
  if(/^\d{4}-(0[1-9]|1[0-2])$/.test(d))return ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+d.slice(5)-1];
  const n=String(l&&l.name||l&&l.eventId||'').trim();
  return n.length>8?n.slice(0,8)+'…':(n||'—');
}
function statsAttendanceSvg(luncheons){
  const list=Array.isArray(luncheons)?luncheons:[];
  if(!list.length)return '<p class="small">No luncheons recorded for this fiscal year yet.</p>';
  const n=list.length,W=Math.max(460,n*64+56),H=185,padL=36,padR=12,padT=18,padB=32,plotW=W-padL-padR,plotH=H-padT-padB;
  const maxRaw=Math.max(1,...list.flatMap(l=>[Number(l.registered)||0,Number(l.checkedIn)||0]));
  const yMax=Math.max(5,Math.ceil(maxRaw/5)*5);
  const slotW=plotW/n,barW=Math.min(18,Math.max(6,(slotW-10)/2));
  const grid=[0,0.5,1].map(f=>{
    const y=(padT+plotH*(1-f)).toFixed(1),val=Math.round(yMax*f);
    return '<line x1="'+padL+'" y1="'+y+'" x2="'+(W-padR)+'" y2="'+y+'" stroke="var(--line)" stroke-width="1"/>'
      +'<text x="'+(padL-6)+'" y="'+(+y+3)+'" text-anchor="end" font-size="10" fill="var(--muted)">'+val+'</text>';
  }).join('');
  const bars=list.map((l,i)=>{
    const cx=padL+i*slotW+slotW/2;
    const reg=l.registered==null?null:Math.max(0,Number(l.registered)||0);
    const chk=l.checkedIn==null?null:Math.max(0,Number(l.checkedIn)||0);
    const regH=reg==null?0:(reg/yMax)*plotH,chkH=chk==null?0:(chk/yMax)*plotH;
    const lbl=stShortLabel(l);
    return (reg!=null?'<rect x="'+(cx-barW-1).toFixed(1)+'" y="'+(padT+plotH-regH).toFixed(1)+'" width="'+barW.toFixed(1)+'" height="'+regH.toFixed(1)+'" rx="2" fill="var(--teal)"><title>'+esc((l.name||lbl)+' Registered: '+reg)+'</title></rect>':'')
      +(chk!=null?'<rect x="'+(cx+1).toFixed(1)+'" y="'+(padT+plotH-chkH).toFixed(1)+'" width="'+barW.toFixed(1)+'" height="'+chkH.toFixed(1)+'" rx="2" fill="var(--navy)"><title>'+esc((l.name||lbl)+' Checked in: '+chk)+'</title></rect>':'')
      +'<text x="'+cx.toFixed(1)+'" y="'+(H-12)+'" text-anchor="middle" font-size="10" fill="var(--muted)">'+esc(lbl)+'</text>';
  }).join('');
  return '<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc('Bar chart of checked-in versus registered attendees across '+n+' luncheons')+'" style="width:100%;height:auto;display:block">'+grid+bars+'</svg>';
}
function statsNetSvg(luncheons){
  const list=Array.isArray(luncheons)?luncheons:[];
  if(!list.length)return '<p class="small">No revenue data recorded for this fiscal year yet.</p>';
  const n=list.length,W=Math.max(460,n*64+68),H=185,padL=48,padR=12,padT=20,padB=32,plotW=W-padL-padR,plotH=H-padT-padB;
  const vals=list.map(l=>l.totalNet==null?0:(Number(l.totalNet)||0));
  const maxPos=Math.max(100,...vals,0),minNeg=Math.min(0,...vals),span=Math.max(1,maxPos-minNeg);
  const zeroY=padT+(maxPos/span)*plotH,slotW=plotW/n,barW=Math.min(28,Math.max(10,slotW*0.55));
  const grid=[0,0.5,1].map(f=>{
    const v=minNeg+span*f,y=(padT+plotH*(1-f)).toFixed(1);
    const lbl=Math.abs(v)>=1000?'$'+(v/1000).toFixed(1).replace(/\.0$/,'')+'k':'$'+Math.round(v);
    return '<line x1="'+padL+'" y1="'+y+'" x2="'+(W-padR)+'" y2="'+y+'" stroke="var(--line)" stroke-width="1"/>'
      +'<text x="'+(padL-6)+'" y="'+(+y+3)+'" text-anchor="end" font-size="10" fill="var(--muted)">'+esc(lbl)+'</text>';
  }).join('');
  const pts=[];
  const bars=list.map((l,i)=>{
    const cx=padL+i*slotW+slotW/2,lbl=stShortLabel(l);
    const v=l.totalNet==null?null:(Number(l.totalNet)||0);
    let rect='';
    if(v!=null){
      const yVal=padT+((maxPos-v)/span)*plotH;
      const y=Math.min(yVal,zeroY),h=Math.max(2,Math.abs(zeroY-yVal));
      pts.push(cx.toFixed(1)+','+yVal.toFixed(1));
      rect='<rect x="'+(cx-barW/2).toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+barW.toFixed(1)+'" height="'+h.toFixed(1)+'" rx="2" fill="'+(v>=0?'var(--green)':'var(--accent)')+'"><title>'+esc((l.name||lbl)+' Total net: '+stUsd(v))+'</title></rect>';
    }
    return rect+'<text x="'+cx.toFixed(1)+'" y="'+(H-12)+'" text-anchor="middle" font-size="10" fill="var(--muted)">'+esc(lbl)+'</text>';
  }).join('');
  const line=pts.length>1?'<polyline fill="none" stroke="var(--navy)" stroke-width="2" points="'+pts.join(' ')+'"/>':'';
  const dots=pts.map(pt=>{const xy=pt.split(',');return '<circle cx="'+xy[0]+'" cy="'+xy[1]+'" r="3" fill="var(--navy)"/>'}).join('');
  return '<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc('Total net revenue chart across '+n+' luncheons')+'" style="width:100%;height:auto;display:block">'+grid+'<line x1="'+padL+'" y1="'+zeroY.toFixed(1)+'" x2="'+(W-padR)+'" y2="'+zeroY.toFixed(1)+'" stroke="var(--muted)" stroke-width="1"/>'+bars+line+dots+'</svg>';
}
// Attendance compares like with like: only luncheons where check-in was used.
function statsAttendance(luncheons,t){
  const held=(Array.isArray(luncheons)?luncheons:[]).filter(l=>l.noShowPct!=null);
  if(!held.length)return {text:'—',sub:'no check-ins yet'};
  const sum=k=>held.reduce((a,l)=>a+(Number(l[k])||0),0);
  const n=Number(t.luncheons)||held.length;
  return {text:stInt(sum('checkedIn'))+' / '+stInt(sum('registered')),sub:held.length<n?'check-in used at '+held.length+' of '+n:'checked in / reg'};
}
function statsPrintHtml(data){
  const d=data&&typeof data==='object'?data:{};
  const t=d.totals&&typeof d.totals==='object'?d.totals:{};
  const luncheons=Array.isArray(d.luncheons)?d.luncheons:[];
  const att=statsAttendance(luncheons,t);
  const fy=String(d.fy||currentFyPac());
  const genStr=d.generatedAt?fmtPacFull(d.generatedAt):fmtPacFull(new Date().toISOString());
  const lsGrowth=(t.listservNet==null&&t.listservJoins==null&&t.listservLeaves==null)
    ?'—'
    :stSigned(t.listservNet)+' (+'+stInt(t.listservJoins)+' / −'+stInt(t.listservLeaves)+')';
  const kpiRows=[
    ['Luncheons held',stInt(t.luncheons)],
    ['Total registered',stInt(t.registered)],
    ['Attendance ('+att.sub+')',att.text],
    ['No-show rate',stPct(t.noShowPct)],
    ['PDH hours issued',stHrs(t.pdhHours)],
    ['Net ticket revenue',stUsd(t.netTickets)],
    ['Sponsor revenue',stUsd(t.sponsorRevenue)],
    ['Sponsors paid',stInt(t.sponsorsPaid)],
    ['Total net',stUsd(t.totalNet)],
    ['Avg overall rating',stRat(t.avgOverall)],
    ['Avg speaker rating',stRat(t.avgSpeaker)],
    ['Feedback responses',stInt(t.feedbackCount)],
    ['Listserv growth (+joins / −leaves)',lsGrowth],
    ['Bounced addresses',stInt(t.bounced)],
    ['Active jobs',stInt(t.jobsActive)]
  ];
  if(t.gcViews!=null)kpiRows.push(['Card / site page views (GoatCounter)',stInt(t.gcViews)]);
  const finRows=[
    ['Gross ticket revenue',stUsd(t.grossTickets)],
    ['Square processing fees',stUsd(t.squareFees)],
    ['Ticket refunds',stUsd(t.refunds)],
    ['Net ticket revenue',stUsd(t.netTickets)],
    ['Sponsorship revenue',stUsd(t.sponsorRevenue)],
    ['Total net revenue',stUsd(t.totalNet)]
  ];
  if(d.payoutsTotal!=null)finRows.push(['Square payouts total (reconciliation)',stUsd(d.payoutsTotal)]);
  const hiRows=[
    ['Luncheons held',stInt(t.luncheons)],
    ['Total registered',stInt(t.registered)],
    ['Attendance ('+att.sub+')',att.text],
    ['PDH hours issued',stHrs(t.pdhHours)],
    ['Sponsors paid',stInt(t.sponsorsPaid)],
    ['Average speaker score',stRat(t.avgSpeaker)],
    ['Listserv net growth',lsGrowth],
    ['Active jobs posted',stInt(t.jobsActive)]
  ];
  const tblRows=luncheons.map(l=>'<tr>'
    +'<td>'+esc(l.date||'—')+'</td>'
    +'<td>'+esc(l.name||l.eventId||'—')+'</td>'
    +'<td>'+esc(stInt(l.registered))+'</td>'
    +'<td>'+esc(stInt(l.checkedIn))+'</td>'
    +'<td>'+esc(stPct(l.noShowPct))+'</td>'
    +'<td>'+esc(stUsd(l.grossTickets))+'</td>'
    +'<td>'+esc(stUsd(l.squareFees))+'</td>'
    +'<td>'+esc(stUsd(l.refunds))+'</td>'
    +'<td>'+esc(stUsd(l.netTickets))+'</td>'
    +'<td>'+esc(stUsd(l.sponsorRevenue))+'</td>'
    +'<td>'+esc(stUsd(l.totalNet))+'</td>'
    +'<td>'+esc(stHrs(l.pdhIssued))+'</td>'
    +'<td>'+esc(stRat(l.avgOverall))+'</td>'
    +'</tr>').join('')||'<tr><td colspan="13">No luncheons recorded for this fiscal year.</td></tr>';
  const rowHtml=r=>'<tr><th>'+esc(r[0])+'</th><td>'+esc(r[1])+'</td></tr>';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    +'<title>APWA Northern Nevada — FY '+esc(fy)+' Annual &amp; PACE Report</title>'
    +'<style>'
    +'body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#14233F;margin:24px;font-size:13px;line-height:1.4}'
    +'h1{margin:0 0 4px;font-size:22px;color:#1B3A6B}h2{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:#0E8FB0;border-bottom:1px solid #D5DCE8;padding-bottom:4px;margin:18px 0 8px}'
    +'.meta{color:#5A6882;margin:0 0 14px;font-size:12px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}'
    +'table{width:100%;border-collapse:collapse;margin-bottom:8px}th,td{padding:5px 7px;border-bottom:1px solid #E1E7F1;text-align:left}'
    +'.kv th{color:#5A6882;font-weight:500;width:62%}.kv td{text-align:right;font-weight:600}'
    +'.ev th{background:#EEF1F6;color:#1B3A6B;font-size:11px;text-align:right}.ev th:first-child,.ev td:first-child,.ev th:nth-child(2),.ev td:nth-child(2){text-align:left}'
    +'.ev td{text-align:right}.ev td:nth-child(2){font-weight:600}'
    +'footer{margin-top:20px;padding-top:10px;border-top:1px solid #D5DCE8;color:#5A6882;font-size:11px;text-align:center}'
    +'@media print{body{margin:12px}h2{break-after:avoid}tr{break-inside:avoid}}'
    +'</style></head><body>'
    +'<h1>APWA Nevada Chapter — Northern Branch</h1>'
    +'<p class="meta">Executive Summary &amp; Annual / PACE Report · Fiscal Year '+esc(fy)+' (July 1 – June 30) · Generated '+esc(genStr)+'</p>'
    +'<div class="grid">'
    +'<div><h2>Financial Summary</h2><table class="kv">'+finRows.map(rowHtml).join('')+'</table></div>'
    +'<div><h2>Program Highlights</h2><table class="kv">'+hiRows.map(rowHtml).join('')+'</table></div>'
    +'</div>'
    +'<h2>KPI Summary</h2><table class="kv">'+kpiRows.map(rowHtml).join('')+'</table>'
    +'<h2>Per-Luncheon Breakdown</h2>'
    +'<table class="ev"><thead><tr><th>Date</th><th>Luncheon</th><th>Reg</th><th>In</th><th>No-Show</th><th>Gross</th><th>Fees</th><th>Refunds</th><th>Net Tix</th><th>Sponsors</th><th>Total Net</th><th>PDH</th><th>Rating</th></tr></thead><tbody>'+tblRows+'</tbody></table>'
    +'<footer>Prepared for Nevada Chapter Board / Treasurer reconciliation / APWA PACE Award</footer>'
    +'</body></html>';
}
let STATS_FY='';
function renderStats(data,notice){
  const d=data&&typeof data==='object'?data:{};
  const t=d.totals&&typeof d.totals==='object'?d.totals:{};
  const luncheons=Array.isArray(d.luncheons)?d.luncheons:[];
  const fy=String(d.fy||STATS_FY||currentFyPac());
  STATS_FY=fy;
  const optsRaw=Array.isArray(d.fyOptions)&&d.fyOptions.length?d.fyOptions:[fy];
  const opts=optsRaw.includes(fy)?optsRaw:[fy,...optsRaw];
  const updatedStr=d.generatedAt?fmtPacFull(d.generatedAt):'—';
  const base=(CK||'').replace(/\/+$/,'');
  const exportUrl=base+'/stats/export?fy='+encodeURIComponent(fy);
  const att=statsAttendance(luncheons,t);
  const lsHasAny=t.listservNet!=null||t.listservJoins!=null||t.listservLeaves!=null;
  const lsMain=t.listservNet!=null?stSigned(t.listservNet):(lsHasAny?'—':'—');
  const lsSub=lsHasAny?'+'+stInt(t.listservJoins)+' / −'+stInt(t.listservLeaves):'';
  const tiles=[
    ['Luncheons',stInt(t.luncheons),t.registered!=null?stInt(t.registered)+' registered':''],
    ['Attendance',att.text,att.sub],
    ['No-show %',stPct(t.noShowPct),''],
    ['PDH hours',stHrs(t.pdhHours),'issued'],
    ['Net tickets',stUsd(t.netTickets),''],
    ['Sponsors',stUsd(t.sponsorRevenue),t.sponsorsPaid!=null?stInt(t.sponsorsPaid)+' paid':''],
    ['Total net',stUsd(t.totalNet),d.payoutsTotal!=null?'Payouts: '+stUsd(d.payoutsTotal):'','hi'],
    ['Avg overall',stRat(t.avgOverall),t.feedbackCount!=null?stInt(t.feedbackCount)+' responses':''],
    ['Avg speaker',stRat(t.avgSpeaker),''],
    ['Listserv net',lsMain,lsSub],
    ['Bounced',stInt(t.bounced),''],
    ['Active jobs',stInt(t.jobsActive),'']
  ];
  if(t.gcViews!=null)tiles.push(['Page views',stInt(t.gcViews),'GoatCounter']);
  const tblRows=luncheons.map(l=>'<tr>'
    +'<td>'+esc(l.date||'—')+'</td>'
    +'<td>'+esc(l.name||l.eventId||'—')+'</td>'
    +'<td>'+esc(stInt(l.registered))+'</td>'
    +'<td>'+esc(stInt(l.checkedIn))+'</td>'
    +'<td>'+esc(stPct(l.noShowPct))+'</td>'
    +'<td>'+esc(stUsd(l.grossTickets))+'</td>'
    +'<td>'+esc(stUsd(l.squareFees))+'</td>'
    +'<td>'+esc(stUsd(l.refunds))+'</td>'
    +'<td>'+esc(stUsd(l.netTickets))+'</td>'
    +'<td>'+esc(stUsd(l.sponsorRevenue))+'</td>'
    +'<td>'+esc(stUsd(l.totalNet))+'</td>'
    +'<td>'+esc(stHrs(l.pdhIssued))+'</td>'
    +'<td>'+esc(stRat(l.avgOverall))+'</td>'
    +'</tr>').join('')||'<tr><td colspan="13" style="text-align:center">No luncheons recorded for FY '+esc(fy)+'.</td></tr>';
  shell('Stats',
    (notice?'<div class="notice">'+esc(notice)+'</div>':'')
    +'<div class="st-ctrl">'
    +'<select id="st-fy" aria-label="Fiscal Year">'+opts.map(o=>'<option value="'+esc(o)+'"'+(o===fy?' selected':'')+'>FY '+esc(o)+'</option>').join('')+'</select>'
    +'<button type="button" class="act" id="st-refresh">Refresh Stats</button>'
    +'</div>'
    +'<div class="small" id="st-updated">Updated '+esc(updatedStr)+'</div>'
    +'<p class="small" id="st-msg" style="min-height:1.2em"></p>'
    +'<div class="st-tiles" id="st-tiles">'+tiles.map(x=>'<div class="tile2'+(x[3]?' '+x[3]:'')+'"><b>'+esc(x[1])+'</b><span>'+esc(x[0])+'</span>'+(x[2]?'<span class="st-sub">'+esc(x[2])+'</span>':'')+'</div>').join('')+'</div>'
    +'<div class="st-chart">'
    +'<div class="st-chart-t"><span>Attendance per Luncheon</span><span class="st-leg"><span><i style="background:var(--teal)"></i>Registered</span><span><i style="background:var(--navy)"></i>Checked in</span></span></div>'
    +statsAttendanceSvg(luncheons)
    +'</div>'
    +'<div class="st-chart">'
    +'<div class="st-chart-t"><span>Total Net Revenue per Luncheon</span><span class="st-leg"><span><i style="background:var(--green)"></i>Net revenue</span></span></div>'
    +statsNetSvg(luncheons)
    +'</div>'
    +'<h2>Per-Luncheon Breakdown <span>'+esc(luncheons.length)+' event'+(luncheons.length===1?'':'s')+'</span></h2>'
    +'<div class="st-tbl-wrap"><table class="st-tbl"><thead><tr><th>Date</th><th>Name</th><th>Reg</th><th>Checked in</th><th>No-show %</th><th>Gross</th><th>Fees</th><th>Refunds</th><th>Net tickets</th><th>Sponsors</th><th>Total net</th><th>PDH</th><th>Avg rating</th></tr></thead><tbody>'+tblRows+'</tbody></table></div>'
    +'<div class="abtn" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">'
    +'<a class="act" id="st-export" href="'+esc(exportUrl)+'">Download CSV</a>'
    +'<button type="button" class="act" id="st-print">Print Annual / PACE Report</button>'
    +'</div>'
  );
  $('#st-fy').onchange=e=>showStats(e.target.value);
  $('#st-refresh').onclick=async()=>{
    const btn=$('#st-refresh'),msg=$('#st-msg');
    btn.disabled=true;
    if(msg){msg.className='small';msg.textContent='Refreshing stats…'}
    try{
      const res=await call('stats-refresh',{fy});
      if(!res.ok)throw new Error(res.error||'Refresh failed');
      renderStats(res,'');
    }catch(e){
      btn.disabled=false;
      if(e.status===401){page('<p class="card err">Your sign-in has expired. Sign in again at the top of the page.</p>');return}
      if(msg){msg.className='small err';msg.textContent='Could not refresh stats: '+plain(e)}
    }
  };
  $('#st-print').onclick=()=>{
    const html=statsPrintHtml(d);
    const opener=(typeof window!=='undefined'&&typeof window.open==='function')?window.open:(typeof open==='function'?open:null);
    const w=opener?opener('','_blank'):null;
    if(w&&w.document){
      w.document.open();
      w.document.write(html);
      w.document.close();
      if(typeof w.focus==='function')w.focus();
      if(typeof w.print==='function')w.print();
      return;
    }
    const msg=$('#st-msg');
    if(msg){msg.className='small err';msg.textContent='Allow popups to open the printable Annual / PACE Report.'}
  };
}
async function showStats(fy){
  const targetFy=fy||STATS_FY||currentFyPac();
  STATS_FY=targetFy;
  shell('Stats','<p class="small">Loading stats for FY '+esc(targetFy)+'…</p>');
  try{
    const res=await call('stats-get',{fy:targetFy});
    if(!res.ok)throw new Error(res.error||'Failed to load stats');
    renderStats(res,'');
  }catch(e){
    if(e.status===401){page('<p class="card err">Your sign-in has expired. Sign in again at the top of the page.</p>');return}
    shell('Stats','<p class="err">Could not load the stats: '+esc(plain(e))+'</p>');
  }
}
