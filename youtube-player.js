(() => {
'use strict';
const panel=document.getElementById('youtubePanel'), status=document.getElementById('ytStatus'), form=document.getElementById('ytForm'), input=document.getElementById('ytQuery'), results=document.getElementById('ytResults'), frame=document.getElementById('ytFrame');
let player, ready=false, selected='', position=0, generation=0, loading;
const key='wolosi-youtube:v1';
try {const saved=JSON.parse(localStorage.getItem(key)||'{}'); selected=/^[\w-]{11}$/.test(saved.id)?saved.id:''; position=Math.max(0,Number(saved.seconds)||0);} catch {}
function remember(){try {if(ready && player) position=Number(player.getCurrentTime())||0; if(selected)localStorage.setItem(key,JSON.stringify({id:selected,seconds:position}));}catch{}}
let ducked = null;
function restoreVolume() {
  const saved = ducked;
  ducked = null;
  if (!saved || saved.player !== player || !ready) return;
  try {
    // Respect manual volume changes made during the cue.
    if (player.getVolume() === saved.low) player.setVolume(saved.original);
  } catch { /* The iframe may have been closed. */ }
}
function lowerVolume() {
  if (!ready || !player || ducked) return;
  try {
    if (player.getPlayerState() !== 1 || player.isMuted()) return;
    const original = player.getVolume();
    if (!Number.isFinite(original) || original <= 1) return;
    const low = Math.max(1, Math.round(original * 0.3));
    player.setVolume(low);
    ducked = { player, original, low };
  } catch { /* Volume control is optional on mobile. */ }
}
document.addEventListener('wolosi:rest-cue', lowerVolume);
document.addEventListener('wolosi:rest-cue-end', restoreVolume);
window.addEventListener('pagehide', restoreVolume);
function pause(){restoreVolume();remember();if(ready)player.pauseVideo();}
function api(){if(window.YT?.Player)return Promise.resolve(); if(!loading)loading=new Promise((resolve,reject)=>{const previous=window.onYouTubeIframeAPIReady;window.onYouTubeIframeAPIReady=()=>{previous?.();resolve();};const script=document.createElement('script');script.src='https://www.youtube.com/iframe_api';script.onerror=()=>{loading=null;script.remove();reject(new Error('Player non disponibile'));};document.head.append(script);});return loading;}
async function show(id,seconds=0){const token=++generation;pause();selected=id;position=seconds;try{localStorage.setItem(key,JSON.stringify({id,seconds}));}catch{} frame.hidden=false;status.textContent='Caricamento player…';try{await api();if(token!==generation||!panel.open)return;if(player){player.destroy();player=null;ready=false;}frame.replaceChildren();const host=document.createElement('div');frame.append(host);player=new YT.Player(host,{width:'100%',height:'100%',videoId:id,playerVars:{playsinline:1,autoplay:0,start:Math.floor(seconds),origin:location.origin},events:{onReady:({target})=>{ready=true;const iframe=target.getIframe();const permissions=(iframe.getAttribute('allow')||'').split(';').map(x=>x.trim()).filter(Boolean);if(!permissions.some(x=>x.split(/\s+/)[0]==='picture-in-picture'))permissions.push('picture-in-picture');iframe.setAttribute('allow',permissions.join('; '));iframe.setAttribute('allowfullscreen','');status.textContent='Premi Play. Per il PiP prova il pulsante nativo nel video a schermo intero.';},onStateChange:()=>remember(),onError:()=>{status.textContent='Video non riproducibile nel player. Selezionane un altro.';},onAutoplayBlocked:()=>{status.textContent='Premi Play per riprendere.';}}});}catch(e){status.textContent=e.message;}}
function videoId(value){if(/^[\w-]{11}$/.test(value))return value;try{const u=new URL(value);const h=u.hostname.toLowerCase();if(h==='youtu.be')return u.pathname.split('/')[1];if(['youtube.com','www.youtube.com','m.youtube.com'].includes(h))return u.searchParams.get('v')||u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})/)?.[1];}catch{}return null;}
panel.addEventListener('toggle',()=>{if(!panel.open){pause();++generation;if(player){player.destroy();player=null;ready=false;}frame.replaceChildren();frame.hidden=true;}else if(selected&&!player)show(selected,position);});
form.addEventListener('submit',async e=>{e.preventDefault();const q=input.value.trim();if(!q)return;const id=videoId(q);results.replaceChildren();if(id&&/^[\w-]{11}$/.test(id)){show(id);return;}const token=++generation;status.textContent='Ricerca…';try{const response=await fetch('/api/youtube-search?q='+encodeURIComponent(q),{headers:{'X-Logbook-Pin':localStorage.getItem('workout-logbook:pin')||''}});const data=await response.json();if(token!==generation)return;if(!response.ok)throw new Error(data.error||'Ricerca non disponibile');for(const item of data.items){const b=document.createElement('button');b.type='button';b.className='yt-result';const img=document.createElement('img');img.src=item.thumbnail;img.alt='';img.loading='lazy';const label=document.createElement('span');label.textContent=item.title;b.append(img,label);b.onclick=()=>{results.replaceChildren();show(item.id);};results.append(b);}status.textContent=data.items.length?'Seleziona un video.':'Nessun risultato.';}catch(e){status.textContent=e.message;}});
document.addEventListener('wolosi:camera-open',pause);
document.addEventListener('visibilitychange',remember);window.addEventListener('pagehide',remember);setInterval(remember,5000);
})();