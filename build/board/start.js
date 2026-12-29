// Leaving or reloading with unsaved headcount or speaker text asks first. The email being written is kept on the device.
addEventListener('beforeunload',e=>{if(HC_DRAFT||Object.keys(SPK_TYPED).length){e.preventDefault();e.returnValue=''}});
// Back on the page after minutes away (another tab, a locked phone): get the current lists.
if(document.addEventListener)document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&SP&&FB&&(TAB==='sponsors'||TAB==='feedback'))refreshIfOld()});
addEventListener('hashchange',()=>{const t=tabOf(location.hash);if(t===TAB)return;TAB=t;show()});
// Behind the sign-in the old passphrase is no longer used, and an attendee list from a past luncheon has no reason to stay here.
function dropOldSaved(now){
  store(PASS,null);
  let at=NaN;try{at=Date.parse(JSON.parse(stored('apwa-att-cache')).updated)}catch(_){}
  if(!(now-at<14*864e5))store('apwa-att-cache',null);
}
(async()=>{
  dropOldSaved(Date.now());
  try{const c=JSON.parse(stored(CACHE)||'null');if(c&&c.sp&&c.fb){SP=c.sp;FB=c.fb}}catch(_){}
  show();
})();
// Offline: the cards' service worker (scope: the whole site) keeps this page and the last attendee list for no signal.
if('serviceWorker' in navigator&&location.protocol!=='file:')navigator.serviceWorker.register('../sw.js').catch(()=>{});
