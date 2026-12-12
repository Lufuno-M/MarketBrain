/* MarketBrain browser notification layer.
   This first release runs while the MarketBrain page is open. Background push
   requires a server-side subscription store and scheduled worker. */
(function(){
 'use strict';
 const $=s=>document.querySelector(s);
 const ALERT_KEY='mb_price_alerts_v1',INBOX_KEY='mb_notification_inbox_v1',PREF_KEY='mb_notification_prefs_v1',CAL_SEEN_KEY='mb_calendar_notified_v1',NEWS_SEEN_KEY='mb_news_seen_v1';
 const modal=$('#mb-alerts'),open=$('#alerts-open'),close=$('#mb-alert-close'),form=$('#mb-price-form'),symbol=$('#mb-alert-symbol'),direction=$('#mb-alert-direction'),target=$('#mb-alert-target'),priceList=$('#mb-price-list'),inboxList=$('#mb-notification-list'),count=$('#mb-alert-count'),status=$('#mb-alert-status');
 if(!modal||!open||!Array.isArray(live))return;
 const read=(k,d)=>{try{const v=JSON.parse(localStorage.getItem(k));return v==null?d:v}catch(e){return d}};
 const write=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));return true}catch(e){status.textContent='This browser could not save the notification settings.';return false}};
 let alerts=read(ALERT_KEY,[]),inbox=read(INBOX_KEY,[]),prefs=read(PREF_KEY,{calendar:true,news:true}),calendarSeen=read(CAL_SEEN_KEY,{}),newsSeen=read(NEWS_SEEN_KEY,{}),lastRun=0,calendarBusy=false,newsBusy=false;
 const fmt=(m,p)=>{const n=Number(p);return Number.isFinite(n)?(n<10?n.toFixed(5):n<1000?n.toFixed(3):n.toFixed(2)):'—'};
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const byKey=k=>live.find(m=>m.k===k);
 const saveAlerts=()=>write(ALERT_KEY,alerts);
 const saveInbox=()=>write(INBOX_KEY,inbox.slice(0,50));
 const savePrefs=()=>write(PREF_KEY,prefs);
 function render(){
  count.textContent=String(inbox.filter(x=>!x.read).length);
  priceList.innerHTML=alerts.length?alerts.map(a=>{
   const m=byKey(a.k),name=m?m.k+' · '+m.name:a.k;
   return '<div class="mb-alert-row"><div><strong>'+esc(name)+' '+(a.direction==='above'?'above':'below')+' '+esc(fmt(m,a.target))+'</strong><small>'+(a.fired?'Triggered · ':'Watching · ')+(a.lastPrice?'Last checked '+esc(fmt(m,a.lastPrice)):'Waiting for first price check')+'</small></div><button type="button" data-remove-alert="'+esc(a.id)+'">Remove</button></div>';
  }).join(''):'<div class="mb-alert-empty">No price alerts yet. Set a level above.</div>';
  inboxList.innerHTML=inbox.length?inbox.slice(0,15).map(x=>'<div class="mb-alert-row"><div><strong>'+esc(x.title)+'</strong><small>'+esc(x.body)+' · '+esc(new Date(x.at).toLocaleString())+'</small></div><button type="button" data-read-notice="'+esc(x.id)+'">'+(x.read?'Read':'Mark read')+'</button></div>').join(''):'<div class="mb-alert-empty">No notifications yet.</div>';
  $('#mb-calendar-toggle').checked=prefs.calendar!==false;
  $('#mb-news-toggle').checked=prefs.news!==false;
 }
 function addNotice(title,body,tag,url){
  const id=tag||('n'+Date.now().toString(36)+Math.random().toString(36).slice(2,6));
  if(inbox.some(x=>x.id===id))return;
  const item={id,title,body,at:Date.now(),read:false,url:url||''};
  inbox.unshift(item);inbox=inbox.slice(0,50);saveInbox();render();
  if('Notification'in window&&Notification.permission==='granted'&&!window.__mbPushRegistered){
   try{const n=new Notification(title,{body,tag:id,icon:'/favicon.ico'});n.onclick=()=>{window.focus();if(url)window.open(url,'_blank','noopener');n.close()}}catch(e){}
  }
 }
 function openPanel(){modal.classList.add('show');modal.setAttribute('aria-hidden','false');render()}
 function closePanel(){modal.classList.remove('show');modal.setAttribute('aria-hidden','true')}
 open.addEventListener('click',openPanel);close.addEventListener('click',closePanel);
 modal.addEventListener('click',e=>{if(e.target===modal)closePanel()});
 addEventListener('keydown',e=>{if(e.key==='Escape'&&modal.classList.contains('show'))closePanel()});
 symbol.innerHTML=live.filter(m=>m.on!==false).map(m=>'<option value="'+esc(m.k)+'">'+esc(m.k+' · '+m.name)+'</option>').join('');
 form.addEventListener('submit',async e=>{
  e.preventDefault();const m=byKey(symbol.value),v=Number(target.value);
  if(!m||!Number.isFinite(v)||v<=0){status.textContent='Choose an instrument and enter a valid target price.';return}
  const id=crypto.randomUUID(),source=({b:'binance',d:'deriv',t:'twelvedata'})[m.src];
  const alert={id,k:m.k,sym:m.sym,source,direction:direction.value,target:v,lastPrice:null,fired:false,created:Date.now()};
  alerts.unshift(alert);saveAlerts();target.value='';render();
  const cloudTD=window.__mbProviderState?.twelvedata?.status==='connected';
  status.textContent=m.src==='t'&&!TWELVE_KEY&&!cloudTD?'Price alert saved on this device. Connect Twelve Data to monitor it.':'Price alert saved on this device.';
  if(window.__mbProviderInvoke){
   try{const result=await window.__mbProviderInvoke({action:'price-alert-save',alert:{id,market_key:m.k,label:m.name,symbol:m.sym,source,direction:direction.value,target:v}});status.textContent=result.message||'Price alert saved for background monitoring.';}
   catch(error){status.textContent='Saved on this device only. Sign in to enable background monitoring. '+(error.message||'');}
  }
 });
 priceList.addEventListener('click',async e=>{
  const b=e.target.closest('[data-remove-alert]');if(!b)return;
  const id=b.dataset.removeAlert;alerts=alerts.filter(a=>a.id!==id);saveAlerts();render();
  if(window.__mbProviderInvoke&&/^[0-9a-f-]{36}$/i.test(id)){
   try{await window.__mbProviderInvoke({action:'price-alert-remove',id});}catch(error){status.textContent='Removed locally; account sync could not be confirmed.';}
  }
 });
 inboxList.addEventListener('click',e=>{
  const b=e.target.closest('[data-read-notice]');if(!b)return;
  const item=inbox.find(x=>x.id===b.dataset.readNotice);if(item)item.read=true;saveInbox();render();
 });
 $('#mb-calendar-toggle').addEventListener('change',e=>{
  prefs.calendar=e.target.checked;savePrefs();
  if(window.__mbProviderInvoke)window.__mbProviderInvoke({action:'push-preferences',preferences:prefs}).catch(()=>{});
 });
 $('#mb-news-toggle').addEventListener('change',e=>{
  prefs.news=e.target.checked;savePrefs();
  if(window.__mbProviderInvoke)window.__mbProviderInvoke({action:'push-preferences',preferences:prefs}).catch(()=>{});
 });
 const PUSH_VAPID_PUBLIC_KEY='BNpl3hAKzi2_yZevO6C4o2Qxid-4oxx4bHPGXFoLLgiVRwiMq4R0jYFvhVdzAfrZZlpnGPBfswqdPu49OfsTtck';
 function pushKeyBytes(value){
  const pad='='.repeat((4-value.length%4)%4),raw=atob((value+pad).replace(/-/g,'+').replace(/_/g,'/'));
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
 }
 $('#mb-alert-permission').addEventListener('click',async()=>{
  if(!('Notification'in window)){status.textContent='This browser does not support notifications.';return}
  if(!isSecureContext){status.textContent='Notifications require the secure MarketBrain address.';return}
  const ios=/iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
  if(ios&&!standalone){status.textContent='On iPhone or iPad, first add MarketBrain to your Home Screen, then open it from its icon to enable push.';return}
  try{
   const permission=await Notification.requestPermission();
   if(permission!=='granted'){status.textContent='Permission was not granted. In-app notifications still work while MarketBrain is open.';return}
   if(!('serviceWorker'in navigator)||!('PushManager'in window)){status.textContent='This browser allows local notifications but does not support web push.';return}
   const registration=await navigator.serviceWorker.ready;
   let subscription=await registration.pushManager.getSubscription();
   if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:pushKeyBytes(PUSH_VAPID_PUBLIC_KEY)});
   if(!window.__mbProviderInvoke)throw new Error('Sign in to your MarketBrain account before registering this device.');
   const saved=await window.__mbProviderInvoke({action:'push-subscribe',subscription:subscription.toJSON()});
   await window.__mbProviderInvoke({action:'push-preferences',preferences:prefs});
   window.__mbPushRegistered=true;
   status.textContent=saved.message||'Background push is enabled for this device.';
   $('#mb-alert-permission').textContent='Push enabled on this device';
  }catch(e){status.textContent='Could not enable background push: '+(e.message||String(e))}
 });;
 $('#mb-alert-test').addEventListener('click',async()=>{
  addNotice('MarketBrain notifications are working','This is a test notification from your current browser.','mb-test-'+Date.now());
  status.textContent='Test added to the notification centre.';
  if(window.__mbProviderInvoke){
   try{const result=await window.__mbProviderInvoke({action:'push-test'});status.textContent=result.message||'Push test completed.';}
   catch(e){if(!/no push subscription|enable push/i.test(e.message||''))status.textContent='In-app test worked; push test: '+(e.message||String(e));}
  }
 });;
 async function currentPrice(m){
  if(!m)return null;
  if(m.src==='b'){
   const r=await fetch('https://api.binance.com/api/v3/ticker/price?symbol='+encodeURIComponent(m.sym),{cache:'no-store'});
   if(!r.ok)throw Error('Binance price request failed');const j=await r.json();return Number(j.price);
  }
  if(m.src==='d'){
   const r=await derivRequest({ticks:m.sym});const p=Number(r.tick&&r.tick.quote||r.data&&r.data.tick&&r.data.tick.quote);if(Number.isFinite(p))return p;throw Error('Deriv did not return a tick');
  }
  if(window.__mbProviderState?.twelvedata?.status==='connected'&&window.__mbProviderInvoke){
   const result=await window.__mbProviderInvoke({action:'twelve-price',symbol:m.sym});
   if(!result.ok||!Number.isFinite(Number(result.price)))throw Error(result.error||'Twelve Data price unavailable');
   return Number(result.price);
  }
  if(!TWELVE_KEY)throw Error('Connect your Twelve Data key to monitor '+m.k);
  const r=await fetch('https://api.twelvedata.com/price?symbol='+encodeURIComponent(m.sym)+'&apikey='+encodeURIComponent(TWELVE_KEY),{cache:'no-store'});
  const j=await r.json();if(!r.ok||!j.price)throw Error(j.message||'Twelve Data price unavailable');return Number(j.price);
 }
 async function checkPrices(){
  const pending=alerts.filter(a=>!a.fired);if(!pending.length)return;
  const keys=[...new Set(pending.map(a=>a.k))];
  for(const k of keys){
   const m=byKey(k);if(!m)continue;
   try{
    const p=await currentPrice(m);if(!Number.isFinite(p))continue;
    for(const a of pending.filter(x=>x.k===k&&!x.fired)){
     const previous=Number(a.lastPrice),hit=a.direction==='above'?p>=a.target:p<=a.target;
     const crossed=Number.isFinite(previous)?(a.direction==='above'?previous<a.target&&hit:previous>a.target&&hit):hit;
     a.lastPrice=p;
     if(crossed){a.fired=true;addNotice(m.k+' price alert',m.name+' reached '+fmt(m,p)+' ('+a.direction+' '+fmt(m,a.target)+').','price-'+a.id);}
    }
    saveAlerts();
   }catch(e){status.textContent='Price monitoring: '+String(e.message||e)+'. Other alerts continue where data is available.'}
  }
  render();
 }
 const currencySet=new Set(['USD','GBP','EUR','JPY','AUD','CAD','CHF','NZD','ZAR','CNY']);
 let calendarData=[];
 async function checkCalendar(){
  if(!prefs.calendar||calendarBusy)return;calendarBusy=true;
  try{
   let cached=read('mb_ff3',null),data=cached&&Date.now()-cached.t<18e5?cached.d:null;
   if(!data&&window.__mbEcon){try{data=await window.__mbEcon()}catch(e){}}
   if(!data){const r=await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json',{cache:'no-store'});if(!r.ok)throw Error('Calendar feed unavailable');data=await r.json();if(!Array.isArray(data))throw Error('Calendar returned an unexpected response');write('mb_ff3',{t:Date.now(),d:data})}
   calendarData=data;const now=Date.now();
   for(const x of data){
    if(x.impact!=='High'||!currencySet.has(x.country))continue;
    const t=Date.parse(x.date);if(!Number.isFinite(t))continue;
    const mins=(t-now)/60000;if(mins<=0||mins>30)continue;
    const id=[x.country,x.title,x.date].join('|');
    if(mins<=30&&!calendarSeen[id+'|30']){calendarSeen[id+'|30']=true;addNotice(x.country+' · '+x.title,'High-impact economic release in about '+Math.max(1,Math.round(mins))+' minutes.','cal-'+id+'-30');}
    if(mins<=5&&!calendarSeen[id+'|5']){calendarSeen[id+'|5']=true;addNotice(x.country+' · '+x.title,'Release is due in about '+Math.max(1,Math.round(mins))+' minutes.','cal-'+id+'-5');}
   }
   write(CAL_SEEN_KEY,calendarSeen);
  }catch(e){status.textContent='Calendar notifications: '+String(e.message||e)}
  finally{calendarBusy=false}
 }
 const marketQuery='("Federal Reserve" OR "inflation" OR "CPI" OR "jobs report" OR "nonfarm payrolls" OR "Bank of England" OR "ECB" OR "Nasdaq" OR "S&P 500" OR "Bitcoin" OR "oil prices") sourcelang:english';
 function parseSeen(d){const v=String(d||'');return v.length>=15?Date.parse(v.slice(0,4)+'-'+v.slice(4,6)+'-'+v.slice(6,8)+'T'+v.slice(9,11)+':'+v.slice(11,13)+':'+v.slice(13,15)+'Z'):NaN}
 async function checkNews(){
  if(!prefs.news||newsBusy)return;newsBusy=true;
  try{
   const u='https://api.gdeltproject.org/api/v2/doc/doc?'+new URLSearchParams({query:marketQuery,mode:'ArtList',format:'json',maxrecords:'30',sort:'DateDesc',timespan:'1h'});
   const r=await fetch(u,{cache:'no-store'});if(!r.ok)throw Error('News feed unavailable');const j=await r.json(),items=(j.articles||[]).filter(x=>x.title&&/^https?:/.test(x.url||''));
   const fresh=[];
   for(const x of items){const when=parseSeen(x.seendate),id=x.url;if(!id||!Number.isFinite(when))continue;if(!newsSeen[id]){newsSeen[id]=when;fresh.push({...x,when})}}
   if(!read(NEWS_SEEN_KEY,null)){write(NEWS_SEEN_KEY,newsSeen);return}
   fresh.sort((a,b)=>b.when-a.when).slice(0,2).forEach(x=>addNotice('Market news',String(x.title).slice(0,170),'news-'+x.url,x.url));
   write(NEWS_SEEN_KEY,newsSeen);
  }catch(e){status.textContent='Market news notifications: '+String(e.message||e)}
  finally{newsBusy=false}
 }
 async function cycle(){
  if(Date.now()-lastRun<45000)return;lastRun=Date.now();
  await checkPrices();
 }
 render();
 if('serviceWorker'in navigator)navigator.serviceWorker.ready.then(reg=>reg.pushManager.getSubscription()).then(sub=>{window.__mbPushRegistered=!!sub;}).catch(()=>{});
 const supported='Notification'in window;
 if(!supported)$('#mb-alert-permission').textContent='Browser notifications unavailable';
 else if(Notification.permission==='granted')$('#mb-alert-permission').textContent='Browser notifications enabled';
 else if(Notification.permission==='denied')$('#mb-alert-permission').textContent='Notifications blocked in browser settings';
 checkPrices();checkCalendar();checkNews();
 setInterval(cycle,60000);
 setInterval(checkCalendar,5*60000);
 setInterval(checkNews,10*60000);
 document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){checkPrices();checkCalendar();checkNews()}});
 status.textContent='Price alerts, high-impact calendar events and market news are checked by the server every minute for signed-in devices with push enabled.';
})();