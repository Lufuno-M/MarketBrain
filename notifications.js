/* MarketBrain device push controls. Notifications are delivered by the server worker,
   never by a page-open polling loop or a silent local inbox. */
(function(){
 'use strict';
 const $=s=>document.querySelector(s);
 const KEY='mb_price_alerts_v1',PREF='mb_notification_prefs_v1';
 const modal=$('#mb-alerts'),open=$('#alerts-open'),close=$('#mb-alert-close'),form=$('#mb-price-form');
 const symbol=$('#mb-alert-symbol'),direction=$('#mb-alert-direction'),target=$('#mb-alert-target');
 const list=$('#mb-price-list'),status=$('#mb-alert-status'),enable=$('#mb-alert-permission');
 if(!modal||!open||!Array.isArray(live))return;
 const markets=live;
 const read=(k,d)=>{try{const v=JSON.parse(localStorage.getItem(k));return v==null?d:v}catch(_){return d}};
 const write=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v));return true}catch(_){return false}};
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 let alerts=read(KEY,[]),prefs={surges:true,news:true,calendar:true,...read(PREF,{})},busy=false;
 const fmt=(m,p)=>{const n=Number(p);return Number.isFinite(n)?(n<10?n.toFixed(5):n<1000?n.toFixed(3):n.toFixed(2)):'—'};
 const byKey=k=>markets.find(m=>m.k===k);
 const deviceId=(()=>{let id=localStorage.getItem('mb_push_device_id');if(!/^[0-9a-f-]{36}$/i.test(id||'')){id=crypto.randomUUID();localStorage.setItem('mb_push_device_id',id)}return id})();
 async function deviceAction(payload){
  const config=await window.__mbCloudConfig();
  const response=await fetch(config.url.replace(/\\/+$/,'')+'/functions/v1/push-device',{
   method:'POST',headers:{'Content-Type':'application/json','apikey':config.publishableKey,'Authorization':'Bearer '+config.publishableKey},
   body:JSON.stringify({...payload,deviceId})
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.ok)throw new Error(data.error||'MarketBrain push service is unavailable.');
  return data;
 }
 const invoke=async payload=>{if(!window.__mbProviderInvoke)throw new Error('Sign in to your MarketBrain account to manage custom price levels.');return window.__mbProviderInvoke(payload)};
 function setStatus(message){status.textContent=message}
 function render(){
  list.innerHTML=alerts.length?alerts.map(a=>{const m=byKey(a.k);return '<div class="mb-alert-row"><div><strong>'+esc((m?m.k+' · '+m.name:a.k)+' '+(a.direction==='above'?'above':'below')+' '+fmt(m,a.target))+'</strong><small>Background price alert</small></div><button type="button" data-remove-alert="'+esc(a.id)+'">Remove</button></div>'}).join(''):'<div class="mb-alert-empty">No custom price levels saved.</div>';
  $('#mb-push-surges').checked=prefs.surges!==false;$('#mb-push-news').checked=prefs.news!==false;$('#mb-push-calendar').checked=prefs.calendar!==false;
 }
 function panel(show){modal.classList.toggle('show',show);modal.setAttribute('aria-hidden',String(!show));if(show)render()}
 open.addEventListener('click',()=>panel(true));close.addEventListener('click',()=>panel(false));
 modal.addEventListener('click',e=>{if(e.target===modal)panel(false)});
 addEventListener('keydown',e=>{if(e.key==='Escape'&&modal.classList.contains('show'))panel(false)});
 symbol.innerHTML=markets.filter(m=>m.on!==false).map(m=>'<option value="'+esc(m.k)+'">'+esc(m.k+' · '+m.name)+'</option>').join('');
 async function savePrefs(){
  prefs={surges:$('#mb-push-surges').checked,news:$('#mb-push-news').checked,calendar:$('#mb-push-calendar').checked};
  write(PREF,prefs);
  try{await deviceAction({action:'preferences',preferences:prefs});setStatus('Your notification preferences are saved.')}
  catch(e){setStatus(e.message||'Could not save notification preferences.')}
 }
 ['surges','news','calendar'].forEach(k=>$('#mb-push-'+k).addEventListener('change',savePrefs));
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(busy)return;
  const m=byKey(symbol.value),v=Number(target.value);
  if(!m||!Number.isFinite(v)||v<=0){setStatus('Choose an instrument and enter a valid price.');return}
  const source=({b:'binance',d:'deriv',t:'twelvedata'})[m.src],id=crypto.randomUUID();
  busy=true;setStatus('Saving your custom price alert…');
  try{
   await invoke({action:'price-alert-save',alert:{id,market_key:m.k,label:m.name,symbol:m.sym,source,direction:direction.value,target:v}});
   alerts.unshift({id,k:m.k,sym:m.sym,source,direction:direction.value,target:v});write(KEY,alerts);target.value='';render();setStatus('Custom price alert is active. It will arrive as a push notification.');
  }catch(error){setStatus(error.message||'Could not save this price alert.')}
  finally{busy=false}
 });
 list.addEventListener('click',async e=>{
  const button=e.target.closest('[data-remove-alert]');if(!button)return;
  try{await invoke({action:'price-alert-remove',id:button.dataset.removeAlert});alerts=alerts.filter(a=>a.id!==button.dataset.removeAlert);write(KEY,alerts);render();setStatus('Custom price alert removed.')}
  catch(error){setStatus(error.message||'Could not remove this alert.')}
 });
 const VAPID='BNpl3hAKzi2_yZevO6C4o2Qxid-4oxx4bHPGXFoLLgiVRwiMq4R0jYFvhVdzAfrZZlpnGPBfswqdPu49OfsTtck';
 function keyBytes(v){const pad='='.repeat((4-v.length%4)%4),raw=atob((v+pad).replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(raw,c=>c.charCodeAt(0))}
 async function refreshPushState(){
  const dot=$('#mb-push-dot'),title=$('#mb-push-state-title'),copy=$('#mb-push-state-copy');
  if(!('Notification'in window)){dot.dataset.state='blocked';title.textContent='Push is not supported here';copy.textContent='Use a browser or device that supports web push.';enable.disabled=true;return}
  if(Notification.permission==='denied'){dot.dataset.state='blocked';title.textContent='Notifications are blocked';copy.textContent='Allow notifications for MarketBrain in your device settings.';enable.textContent='Notifications blocked';return}
  let sub=null;try{if('serviceWorker'in navigator)sub=await (await navigator.serviceWorker.ready).pushManager.getSubscription()}catch(_){}
  if(Notification.permission==='granted'&&sub){dot.dataset.state='on';title.textContent='Push is enabled on this device';copy.textContent='MarketBrain can notify you when important updates arrive.';enable.textContent='Push enabled';}
  else{dot.dataset.state='';title.textContent='Push notifications are off';copy.textContent='Enable push once to receive updates when MarketBrain is closed.';enable.textContent='Enable push notifications'}
 }
 enable.addEventListener('click',async()=>{
  if(!('Notification'in window)||!('serviceWorker'in navigator)||!('PushManager'in window)){setStatus('This browser does not support web push.');return}
  if(!isSecureContext){setStatus('Push requires the secure MarketBrain website.');return}
  const ios=/iphone|ipad|ipod/i.test(navigator.userAgent),standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
  if(ios&&!standalone){setStatus('On iPhone or iPad, add MarketBrain to your Home Screen and open it there before enabling push.');return}
  try{
   const permission=await Notification.requestPermission();if(permission!=='granted'){setStatus('Notification permission was not granted.');await refreshPushState();return}
   const reg=await navigator.serviceWorker.ready;let sub=await reg.pushManager.getSubscription();
   if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:keyBytes(VAPID)});
   const saved=await deviceAction({action:'subscribe',subscription:sub.toJSON()});
   await invoke({action:'push-preferences',preferences:prefs});
   setStatus(saved.message||'This device is registered for push.');await refreshPushState();
  }catch(error){setStatus(error.message||'Could not enable push notifications.')}
 });
 $('#mb-alert-test').addEventListener('click',async()=>{
  try{const result=await deviceAction({action:'test'});setStatus(result.message||'Test push sent.')}
  catch(error){setStatus(error.message||'Could not send a test push.')}
 });
 render();refreshPushState();
 if('serviceWorker'in navigator)navigator.serviceWorker.ready.then(reg=>reg.pushManager.getSubscription()).then(sub=>{if(sub)window.__mbPushRegistered=true}).catch(()=>{});
})();