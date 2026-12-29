function boardTab(){
  if(SP&&FB){if(TAB==='feedback')showFeedback();else showSponsors();refreshIfOld();return}
  page('<p class="card small">Loading…</p>');
  loadBoard().then(()=>{if(TAB==='sponsors'||TAB==='feedback')show()})
    .catch(e=>{if(TAB==='sponsors'||TAB==='feedback')page('<p class="card err">'+(e.status===401?'Your sign-in has expired. Sign in again at the top of the page.':'Could not load: '+esc(plain(e)))+'</p>')});
}
function show(){stopPoll();if(TAB==='attendees')showAttendees();else if(TAB==='certificates')showCertificates();else if(TAB==='headcount')showHeadcount();else if(TAB==='promo')showPromo();else if(TAB==='email')showEmail();else if(TAB==='speakers')showSpeakers();else if(TAB==='agenda')showAgenda();else if(TAB==='stats')showStats();else boardTab()}

