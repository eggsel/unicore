const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token=localStorage.getItem('token'),user=JSON.parse(localStorage.getItem('user')||'null');
document.documentElement.dataset.theme=localStorage.theme||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
// Icon set (outline, 24px grid)
const I={
 home:'<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
 grid:'<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>',
 mail:'<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>',
 bell:'<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
 user:'<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
 users:'<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
 ucheck:'<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><polyline points="17 11 19 13 23 9"/>',
 shield:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
 sun:'<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>',
 moon:'<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
 logout:'<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
 flag:'<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" y1="22" x2="4" y2="15"/>',
 tool:'<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
 flask:'<path d="M9 3h6"/><path d="M10 3v6L4 19a2 2 0 0 0 1.8 3h12.4a2 2 0 0 0 1.8-3l-6-10V3"/>',
 door:'<path d="M5 21V3h14v18"/><path d="M3 21h18"/><circle cx="15" cy="12" r="1"/>',
 building:'<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01M12 6h.01M16 6h.01M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01"/>',
 briefcase:'<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
 box:'<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>',
 pin:'<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
 chat:'<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
 help:'<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
 calendar:'<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
 megaphone:'<path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>',
 layers:'<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
 star:'<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
 trend:'<polyline points="23 18 13.5 8.5 8.5 13.5 1 6"/><polyline points="17 18 23 18 23 12"/>',
 clock:'<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
 clip:'<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/>',
 bar:'<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
 ban:'<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>',
 cap:'<path d="M22 10L12 5 2 10l10 5 10-5z"/><path d="M6 12v5c3 2 9 2 12 0v-5"/>',
 qr:'<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3"/>',
 camera:'<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
 printer:'<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
 plus:'<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
 trash:'<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
 download:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
 search:'<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
 chev:'<polyline points="6 9 12 15 18 9"/>',
 check:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>',
 lock:'<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
 edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
 image:'<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
 list:'<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>'};
const ic=(n,s=18)=>`<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[n]||''}</svg>`;
// Avatars: colored circle with the first letter (no emojis)
const PAL=['#3b7dd8','#16a34a','#d97706','#9333ea','#dc2626','#0891b2','#be185d','#4f46e5'];
const av=(name,avatar,size=32)=>{const m=/^c([0-7])$/.exec(avatar||''),n=String(name||'?'),i=m?+m[1]:[...n].reduce((a,c)=>a+c.charCodeAt(0),0)%8;
  return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size*.42)}px;background:${PAL[i]}">${esc(n.charAt(0).toUpperCase())}</span>`};
const badge=r=>`<span class="badge b-${esc(r)}">${esc(r)}</span>`;
const has=(...r)=>!!user&&r.includes(user.role);
const canMod=()=>has('admin','moderator');
const isStaff=()=>has('admin','moderator','custodian','faculty','staff');
const stars=n=>{n=Math.round((+n||0)*2)/2;return `<span class="rate" title="${n} of 5">${[1,2,3,4,5].map(i=>`<i class="${n>=i?'f':n>=i-.5?'h':''}">★</i>`).join('')}</span>`};
const fmt=d=>d?new Date(d).toLocaleString():'';
async function api(url,opt={}){
  opt.headers={...(opt.headers||{})};
  if(token)opt.headers.Authorization='Bearer '+token;
  if(opt.body&&!(opt.body instanceof FormData)){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(opt.body)}
  const r=await fetch(url,opt),d=await r.json().catch(()=>({}));
  if(r.status===401&&token&&!/^\/api\/(login|register|auth)/.test(url)){localStorage.removeItem('token');localStorage.removeItem('user');location.replace('login.html?next='+encodeURIComponent(location.pathname.split('/').pop()+location.search+location.hash))}
  if(!r.ok)throw Object.assign(new Error(d.error||'Request failed'),{code:d.code});return d;
}
const toast=m=>{if($('dialog[open]'))return alert(m);const t=document.createElement('div');t.className='toast';t.textContent=m;document.body.append(t);setTimeout(()=>t.remove(),3000)};
let _lb=null;document.addEventListener('click',e=>{const b=e.target.closest('button');_lb=b?{b,t:Date.now()}:null},true);
const run=async f=>{const c=_lb&&Date.now()-_lb.t<600?_lb.b:null;_lb=null;if(c){if(c.disabled)return;c.disabled=true}
  try{await f()}catch(e){toast(e.message)}finally{if(c&&c.isConnected)c.disabled=false}};
const debounce=(fn,ms=300)=>{let t;return(...x)=>{clearTimeout(t);t=setTimeout(()=>fn(...x),ms)}};
// Asset pictures: its own photo, or the bundled picture for its type (also used if a photo link is broken)
const TYPE_LIST=['equipment','lab','room','facility','service'];
const typeImg=t=>'img/type-'+(TYPE_LIST.includes(t)?t:'equipment')+'.svg';
const imgFor=a=>a.image_url||typeImg(a.type);
const imgTag=(a,alt='')=>`<img src="${esc(imgFor(a))}" alt="${esc(alt)}" loading="lazy" onerror="this.onerror=null;this.src='${typeImg(a.type)}'">`;
function tbl(sel,cols,rows,empty='Nothing here.'){
  $(sel).innerHTML=rows.length?'<tr>'+cols.map(c=>`<th>${c[0]}</th>`).join('')+'</tr>'+rows.map(r=>'<tr>'+cols.map(c=>`<td>${c[1](r)}</td>`).join('')+'</tr>').join(''):`<tr><td class="meta">${empty}</td></tr>`;
}
function modal(h,wide){let d=$('#md');if(!d){document.body.insertAdjacentHTML('beforeend','<dialog id="md"></dialog>');d=$('#md')}d.className=wide?'wide':'';d.innerHTML=h+'<p><button class="ghost" onclick="$(\'#md\').close()">Close</button></p>';if(!d.open)d.showModal()}
function logout(){token=null;user=null;localStorage.removeItem('token');localStorage.removeItem('user');location.href='login.html'}
const isMgr=()=>has('admin','custodian','moderator');
const ASSET_ICON={equipment:'box',lab:'flask',room:'door',facility:'building',service:'briefcase'};
const aic=(t,s=28)=>ic(ASSET_ICON[t]||'box',s);
const chip=(t,c)=>`<span class="chip ${c}">${esc(String(t).replace(/_/g,' '))}</span>`;
const qs=k=>new URLSearchParams(location.search).get(k);
const poll=(fn,ms)=>{fn().catch(()=>{});setInterval(()=>{if(!document.hidden)fn().catch(()=>{})},ms)};
const printHtml=h=>{const w=open('','_blank');w.document.write(`<html><head><title>UniCore</title><style>body{font-family:sans-serif;text-align:center}svg{width:260px;height:260px}</style></head><body>${h}</body></html>`);w.document.close();w.focus();setTimeout(()=>w.print(),300)};
// Upload photos/videos straight to storage using signed URLs, returns [{type,url}]
const OKTYPES=['image/jpeg','image/png','image/webp','image/gif','image/avif','video/mp4','video/webm','video/quicktime'];
async function upload(files){const media=[];for(const f of [...files].slice(0,4)){
  if(!OKTYPES.includes(f.type))throw new Error(f.name+': use a JPG, PNG, WEBP or GIF photo, or an MP4, WEBM or MOV video');
  if(f.size>50*1024*1024)throw new Error(f.name+' is larger than 50 MB');toast('Uploading '+f.name+'...');
  const u=await api('/api/upload-url',{method:'POST',body:{filename:f.name,content_type:f.type}});
  const fd=new FormData();fd.append('cacheControl','3600');fd.append('',f);
  const r=await fetch(u.signedUrl,{method:'PUT',body:fd});if(!r.ok)throw new Error('Upload failed for '+f.name);media.push({type:u.type,url:u.url})}return media}
// Rejecting a loan or booking request: the person must give a reason, and the requester gets to read it
const REJECT_REASONS=['That item is not available on those dates.','The item is under maintenance.','The room is reserved for a school activity.','The details are incomplete. Please request again.'];
function rejectDialog(url,method,body,done){
  window._rj={url,method,body,done};
  modal(`<h3>Reject this request</h3><p class="meta">The person who asked will see this reason.</p>
   <select id="rj_q" onchange="if(this.value)$('#rj_t').value=this.value"><option value="">Quick reasons...</option>${REJECT_REASONS.map(r=>`<option>${esc(r)}</option>`).join('')}</select>
   <textarea id="rj_t" rows="3" maxlength="200" placeholder="Reason for rejecting (required)"></textarea>
   <button class="danger" onclick="sendReject()">Reject request</button>`);
}
const sendReject=()=>run(async()=>{const r=$('#rj_t').value.trim();if(r.length<3)throw new Error('Please write a reason first');
  const j=window._rj,d=await api(j.url,{method:j.method,body:{...j.body,reason:r}});$('#md').close();toast(d.message||'Rejected');if(j.done)j.done()});
// QR proof modal for assets, loans and bookings
let _qr=null;
const printQr=()=>{if(_qr)printHtml(`<div style="max-width:300px;margin:auto">${_qr.svg}</div><h3>${esc(_qr.title)}</h3><b>${esc(_qr.code)}</b>`)};
async function qrModal(kind,id){const d=await api(`/api/${kind}/${id}/qr`);_qr=d;
  modal(`<h3 style="margin:0">${esc(d.title)}</h3><div class="meta">${esc(d.subtitle||'')}</div><div class="qrbox" id="qrbox">${d.svg}</div>
  <div style="text-align:center"><b>${esc(d.code)}</b><div class="meta">${kind==='assets'?'Asset ID label. Scan to see details, borrow, report or leave feedback.':d.purpose==='return'?'RETURN QR. Show this to the custodian when you hand the item back. When they scan it, the loan is marked returned and finished.':'Proof of transaction. Staff scan it to record borrowing, returning or availing.'}</div></div>
  <p class="row"><button class="sm" onclick="printQr()">${ic('printer',14)} Print</button></p>`)}
const LOGO='<svg width="44" height="44" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="21" fill="#168a3e" stroke="#1d3f99" stroke-width="3.5"/><path d="M9 21l15-7 15 7-15 7z" fill="#fff"/><path d="M16 25v6c4 3 12 3 16 0v-6" fill="none" stroke="#fff" stroke-width="2.4"/><path d="M38 21v9" stroke="#f7b500" stroke-width="2.6"/><circle cx="38" cy="31.5" r="2.4" fill="#f7b500"/></svg>';
window.searchHook=null;
function initNav(active){
  if(!token||!user){location.replace('login.html?next='+encodeURIComponent(location.pathname.split('/').pop()+location.search+location.hash));return false}
  const items=[['index.html','Assets'],['reports.html','Reports'],['requests.html','Requests'],['feedback.html','Feedback'],['scan.html','Scan QR'],['account.html','My account'],...(isMgr()?[['admin.html','Admin']]:[])];
  const ICON={'index.html':'grid','reports.html':'flag','requests.html':'clip','feedback.html':'star','scan.html':'qr','account.html':'user','admin.html':'shield'};
  const kids=[...document.body.childNodes].filter(n=>n.nodeName!=='SCRIPT');
  const wrap=document.createElement('div');wrap.className='wrap';
  wrap.innerHTML=`<header class="hdr"><a class="logo" href="index.html">${LOGO}<span><b>UniCore</b><small>Campus assets and reports</small></span></a>
   <label class="gsearch">${ic('search',18)}<input id="gs" placeholder="Search assets, facilities, equipment" autocomplete="off"></label>
   <div class="hact"><a class="iconbtn" href="account.html#notes" title="Notifications" aria-label="Notifications">${ic('bell',18)}<i id="nc" hidden></i></a>
    <div class="um"><button class="ubtn" id="ub" aria-haspopup="true">${av(user.anon_name,user.avatar,32)}<span>${esc(user.anon_name||user.full_name)}</span>${ic('chev',14)}</button>
     <div class="dd" id="dd" hidden><div class="who"><b>${esc(user.full_name||'')}</b><div class="meta">${esc(user.anon_name||'')} ${badge(user.role)}</div></div>
      <a href="account.html#profile">${ic('user',16)} Profile</a><a href="account.html#msgs">${ic('mail',16)} Messages</a><a href="account.html#notes">${ic('bell',16)} Notifications</a>
      <button id="tm"></button><button onclick="logout()">${ic('logout',16)} Log out</button></div></div></div></header>
   <div class="shell"><nav class="side" aria-label="Main menu"><div class="me">${av(user.full_name,user.avatar,56)}<b id="sd_name">${esc(user.full_name||'')}</b><div class="meta" id="sd_id">ID no. ${esc(user.id_number||'')}</div>${badge(user.role)}<div class="meta fixed">Name and ID number cannot be changed</div></div>
    ${items.map(i=>`<a href="${i[0]}" class="${i[0]===active?'on':''}">${ic(ICON[i[0]]||'grid',18)} <span>${i[1]}</span></a>`).join('')}</nav><div class="content" id="content"></div></div>`;
  const content=wrap.querySelector('#content');kids.forEach(n=>content.appendChild(n));
  document.body.prepend(wrap);
  const theme=()=>{const d=document.documentElement.dataset.theme==='dark';$('#tm').innerHTML=ic(d?'sun':'moon',16)+(d?' Light mode':' Dark mode')};theme();
  $('#tm').onclick=()=>{const t=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=t;localStorage.theme=t;theme()};
  $('#ub').onclick=e=>{e.stopPropagation();$('#dd').hidden=!$('#dd').hidden};document.addEventListener('click',e=>{if(!e.target.closest('.um'))$('#dd').hidden=true});
  const gs=$('#gs');
  gs.addEventListener('input',()=>{if(window.searchHook)window.searchHook(gs.value)});
  gs.addEventListener('keydown',e=>{if(e.key==='Enter'&&!window.searchHook)location.href='index.html?q='+encodeURIComponent(gs.value)});
  api('/api/me').then(d=>{if(!d.user){logout();return}const o=user.role;user={...user,id_number:d.user.id_number,role:d.user.role,full_name:d.user.full_name,anon_name:d.user.anon_name,avatar:d.user.avatar};localStorage.setItem('user',JSON.stringify(user));const sid=$('#sd_id');if(sid)sid.textContent='ID no. '+(d.user.id_number||'');if(o!==user.role)location.reload()}).catch(()=>{});
  api('/api/notifications').then(d=>{if(d.unread){$('#nc').hidden=false;$('#nc').textContent=d.unread}}).catch(()=>{});
  return true;
}