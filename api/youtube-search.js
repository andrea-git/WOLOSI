export default async function handler(req,res){
res.setHeader('Cache-Control','no-store');
if(req.method!=='GET')return res.status(405).json({error:'Metodo non consentito'});
if(!process.env.LOGBOOK_PIN || req.headers['x-logbook-pin']!==process.env.LOGBOOK_PIN)return res.status(401).json({error:'Accedi prima al logbook.'});
const key=process.env.YOUTUBE_API_KEY;
if(!key)return res.status(503).json({error:'Ricerca da configurare: YOUTUBE_API_KEY. Puoi già incollare un link YouTube.'});
const q=String(req.query.q||'').trim().slice(0,150);
if(!q)return res.status(400).json({error:'Inserisci una ricerca'});
try{const p=new URLSearchParams({part:'snippet',type:'video',videoEmbeddable:'true',videoSyndicated:'true',maxResults:'8',q,key});
const r=await fetch('https://www.googleapis.com/youtube/v3/search?'+p);
if(!r.ok)return res.status(502).json({error:'Ricerca YouTube non disponibile (quota o configurazione API).'});
const data=await r.json();return res.status(200).json({items:(data.items||[]).map(x=>({id:x.id.videoId,title:x.snippet.title,thumbnail:x.snippet.thumbnails?.medium?.url||x.snippet.thumbnails?.default?.url}))});}catch{return res.status(502).json({error:'Errore di connessione a YouTube'});}
}