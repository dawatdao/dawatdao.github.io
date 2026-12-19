// DawatDao API — Cloudflare Worker + D1 (binding name: DB)
// Secret: ADMIN_KEY (Worker Settings > Variables and Secrets)
// Optional pore: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID secret dile new order e Telegram notification jabe.
// Flow: customer order form (package+phone+TrxID+card data) -> pending order ->
// ASH admin.html theke Approve -> card save -> customer page polling e auto-unlock (secret+guest link).
// Photo: Luxury/Custom, max 5, choto base64 D1 te.
const CORS={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type,X-Admin-Key'};
const J=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{'Content-Type':'application/json',...CORS}});
const uid=()=>crypto.randomUUID().replaceAll('-','');
const PRICES={basic:99,premium:299,luxury:499,custom:999};
async function hash(x){const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x));return [...new Uint8Array(b)].map(v=>v.toString(16).padStart(2,'0')).join('')}
async function init(db){
 await db.batch([
  db.prepare(`CREATE TABLE IF NOT EXISTS cards(id TEXT PRIMARY KEY,secret_hash TEXT,package TEXT,data TEXT,photos TEXT DEFAULT '[]',paid INTEGER DEFAULT 1,created_at TEXT DEFAULT CURRENT_TIMESTAMP)`),
  db.prepare(`CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,package TEXT,phone TEXT,trx TEXT,status TEXT DEFAULT 'pending',created_at TEXT DEFAULT CURRENT_TIMESTAMP)`)]);
 const cols=(await db.prepare(`PRAGMA table_info(orders)`).all()).results.map(r=>r.name);
 for(const [c,t] of [['name','TEXT'],['amount','INTEGER'],['data','TEXT'],['token_hash','TEXT'],['card_id','TEXT'],['decided_at','TEXT']])
  if(!cols.includes(c))await db.prepare(`ALTER TABLE orders ADD COLUMN ${c} ${t}`).run();
 try{await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_trx ON orders(trx) WHERE trx<>''`).run()}catch(e){}
}
const isAdmin=(req,env)=>!!env.ADMIN_KEY&&req.headers.get('X-Admin-Key')===env.ADMIN_KEY;
// Secret plaintext DB te na: ADMIN_KEY theke derive, tai polling e abar banano jay.
const orderSecret=(env,orderId)=>hash('dawatdao-card:'+orderId+':'+env.ADMIN_KEY);
async function notifyTelegram(env,o){
 if(!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_CHAT_ID)return;
 try{await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:`DawatDao new order\nPackage: ${o.package} (৳${o.amount})\nName: ${o.name||'-'}\nPhone: ${o.phone}\nTrxID: ${o.trx}\nOrder: ${o.id}\nApprove: https://dawatdao.github.io/admin.html`})})}catch(e){}
}
export default{async fetch(req,env){
 if(req.method==='OPTIONS')return new Response(null,{headers:CORS});
 const u=new URL(req.url),db=env.DB;if(!db)return J({error:'DB binding nai'},500);await init(db);
 if(u.pathname==='/health')return J({ok:true,service:'dawatdao-api',orders:true});
 // Customer order submit (TrxID shoho)
 if(u.pathname==='/api/order'&&req.method==='POST'){const b=await req.json().catch(()=>({}));
  const pkg=String(b.package||''),phone=String(b.phone||'').replace(/[\s-]/g,'').replace(/^\+?880/,'0'),
        trx=String(b.trx||'').trim().toUpperCase(),name=String(b.name||'').trim().slice(0,80);
  if(!PRICES[pkg])return J({error:'package vul'},400);
  if(!/^01[3-9]\d{8}$/.test(phone))return J({error:'WhatsApp number thik din (01XXXXXXXXX)'},400);
  if(!/^[A-Z0-9]{6,20}$/.test(trx))return J({error:'bKash TrxID thik din'},400);
  if(!b.data||typeof b.data!=='object')return J({error:'card data nai, page refresh kore abar try korun'},400);
  const data=JSON.stringify(b.data);if(data.length>200000)return J({error:'card data boro'},400);
  const dup=await db.prepare('SELECT id,status FROM orders WHERE trx=?').bind(trx).first();
  if(dup)return J({error:'Ei TrxID agei use hoyeche. Vul hole WhatsApp e message korun.',duplicate:true},409);
  const id=uid().slice(0,12),token=uid()+uid();
  try{await db.prepare('INSERT INTO orders(id,package,phone,trx,name,amount,data,token_hash) VALUES(?,?,?,?,?,?,?,?)')
   .bind(id,pkg,phone,trx,name,PRICES[pkg],data,await hash(token)).run()}
  catch(e){return J({error:'Ei TrxID agei use hoyeche.',duplicate:true},409)}
  await notifyTelegram(env,{id,package:pkg,amount:PRICES[pkg],name,phone,trx});
  return J({ok:true,order_id:id,token,status:'pending',amount:PRICES[pkg],
   message:'Payment verification cholche. Approve hole ei page ei auto-unlock hobe.'})}
 // Customer polling: token chara status/link pabe na
 let m=u.pathname.match(/^\/api\/order\/([a-z0-9]+)\/status$/);
 if(m&&req.method==='POST'){const b=await req.json().catch(()=>({}));
  const o=await db.prepare('SELECT * FROM orders WHERE id=?').bind(m[1]).first();
  if(!o||!o.token_hash||await hash(String(b.token||''))!==o.token_hash)return J({error:'order nai'},404);
  if(o.status==='approved'&&o.card_id){
   const secret=await orderSecret(env,o.id);
   return J({ok:true,status:'approved',package:o.package,
    secret_link:`https://dawatdao.github.io/#card=${o.card_id}-${secret}`,
    guest_link:`https://dawatdao.github.io/#view=${o.card_id}`})}
  return J({ok:true,status:o.status,package:o.package,amount:o.amount})}
 // Admin: pending order list
 if(u.pathname==='/api/admin/orders'&&req.method==='GET'){
  if(!isAdmin(req,env))return J({error:'admin key vul'},403);
  const st=['pending','approved','rejected'].includes(u.searchParams.get('status'))?u.searchParams.get('status'):'pending';
  const r=await db.prepare('SELECT id,package,phone,trx,name,amount,status,card_id,created_at FROM orders WHERE status=? ORDER BY created_at DESC LIMIT 100').bind(st).all();
  return J({ok:true,orders:r.results})}
 // Admin: approve / reject
 m=u.pathname.match(/^\/api\/admin\/orders\/([a-z0-9]+)\/(approve|reject)$/);
 if(m&&req.method==='POST'){
  if(!isAdmin(req,env))return J({error:'admin key vul'},403);
  const o=await db.prepare('SELECT * FROM orders WHERE id=?').bind(m[1]).first();
  if(!o)return J({error:'order nai'},404);
  if(m[2]==='reject'){
   if(o.status==='approved')return J({error:'approved order reject hobe na'},409);
   await db.prepare("UPDATE orders SET status='rejected',decided_at=CURRENT_TIMESTAMP WHERE id=?").bind(o.id).run();
   return J({ok:true,status:'rejected'})}
  if(o.status==='approved'&&o.card_id)return J({ok:true,status:'approved',card_id:o.card_id,
   guest_link:`https://dawatdao.github.io/#view=${o.card_id}`});
  if(o.status==='rejected')return J({error:'rejected order approve hobe na, customer ke notun order korte bolun'},409);
  if(!o.data)return J({error:'order e card data nai (purano order), manual unlock use korun'},400);
  const cardId=uid().slice(0,16),secret=await orderSecret(env,o.id);
  await db.batch([
   db.prepare('INSERT INTO cards(id,secret_hash,package,data,photos) VALUES(?,?,?,?,?)')
    .bind(cardId,await hash(secret),o.package,o.data,'[]'),
   db.prepare("UPDATE orders SET status='approved',card_id=?,decided_at=CURRENT_TIMESTAMP WHERE id=?").bind(cardId,o.id)]);
  return J({ok:true,status:'approved',card_id:cardId,
   secret_link:`https://dawatdao.github.io/#card=${cardId}-${secret}`,
   guest_link:`https://dawatdao.github.io/#view=${cardId}`})}
 // Admin manual fallback: payment verify er por paid card save (purano flow)
 if(u.pathname==='/api/admin/save'&&req.method==='POST'){
  if(!isAdmin(req,env))return J({error:'admin key vul'},403);
  const b=await req.json().catch(()=>({}));if(!b.data||!PRICES[b.package])return J({error:'data/package lagbe'},400);
  const id=uid().slice(0,16),secret=uid()+uid();
  await db.prepare('INSERT INTO cards(id,secret_hash,package,data,photos) VALUES(?,?,?,?,?)')
   .bind(id,await hash(secret),b.package,JSON.stringify(b.data).slice(0,200000),'[]').run();
  return J({ok:true,id,secret_link:`https://dawatdao.github.io/#card=${id}-${secret}`,guest_link:`https://dawatdao.github.io/#view=${id}`})}
 // Guest view (secret chara, photo shoho)
 m=u.pathname.match(/^\/api\/card\/([a-z0-9]+)$/);
 if(m&&req.method==='GET'){const r=await db.prepare('SELECT package,data,photos FROM cards WHERE id=? AND paid=1').bind(m[1]).first();
  return r?J({ok:true,package:r.package,data:JSON.parse(r.data),photos:JSON.parse(r.photos)}):J({error:'card nai'},404)}
 // Owner secret diye photo add/remove + data update
 m=u.pathname.match(/^\/api\/card\/([a-z0-9]+)\/owner$/);
 if(m&&req.method==='POST'){const b=await req.json().catch(()=>({}));
  const r=await db.prepare('SELECT * FROM cards WHERE id=?').bind(m[1]).first();
  if(!r||await hash(String(b.secret||''))!==r.secret_hash)return J({error:'secret vul'},403);
  if(b.action==='photos'){
   if(!['luxury','custom'].includes(r.package))return J({error:'photo sudhu Luxury/Custom'},403);
   const ph=Array.isArray(b.photos)?b.photos.slice(0,5):[];
   if(ph.some(x=>typeof x!=='string'||!x.startsWith('data:image/')||x.length>350000))return J({error:'photo boro/vul, choto pic din'},400);
   await db.prepare('UPDATE cards SET photos=? WHERE id=?').bind(JSON.stringify(ph),m[1]).run();
   return J({ok:true,photos:ph.length})}
  if(b.action==='data'&&b.data){await db.prepare('UPDATE cards SET data=? WHERE id=?').bind(JSON.stringify(b.data).slice(0,200000),m[1]).run();return J({ok:true})}
  return J({ok:true,package:r.package,data:JSON.parse(r.data),photos:JSON.parse(r.photos)})}
 return J({error:'not found'},404)}};
