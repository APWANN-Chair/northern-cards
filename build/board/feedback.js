const bar=v=>'<div class="bar"><i style="width:'+Math.round((v||0)/5*100)+'%"></i></div>';
function fbComment(c){
  const r=c.reply||{};
  return '<blockquote class="cm">'+(c.text?esc(c.text):'<span class="mt">No comment</span>')+' <span class="mt">'+[c.overall?c.overall+'/5':'',c.name?esc(c.name):'',c.email?esc(c.email):''].filter(Boolean).join(' · ')+'</span>'
    +(c.email?'<div class="b"><a class="act" data-fb-mail="'+esc(c.key)+'" href="mailto:'+encodeURIComponent(c.email)+'?subject='+encodeURIComponent(r.subject||'')+'&amp;body='+encodeURIComponent(r.text||'')+'">Reply</a></div>':'')+'</blockquote>';
}
function showFeedback(){
  const head=l=>'<h2>'+esc(l.name||l.id)+' <span>'+l.responses+' response'+(l.responses===1?'':'s')+'</span></h2>';
  // Feedback about the board, the website and so on (no ratings) comes first, then each luncheon.
  shell('Feedback',((FB.other||[]).map(o=>head(o)+o.comments.map(fbComment).join('')).join('')+FB.luncheons.map(l=>head(l)+'<div class="fbk">'
    +'<div class="rt"><b>'+l.overall+'</b><span>Overall</span>'+bar(l.overall)+'</div>'
    +'<div class="rt"><b>'+(l.speaker==null?'–':l.speaker)+'</b><span>Speaker / topic</span>'+bar(l.speaker)+'</div></div>'
    +(l.topics.length?'<div class="cm"><div class="k">Topics wanted</div>'+l.topics.map(t=>'<span class="pill">'+esc(t)+'</span>').join('')+'</div>':'')
    +l.comments.map(fbComment).join('')).join(''))||'<p class="addr">No feedback yet.</p>');
}
