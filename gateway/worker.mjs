const enc=new TextEncoder(),limit=512*1024,windowMs=300000,quiet=30000
const hex=buf=>Array.from(new Uint8Array(buf),v=>v.toString(16).padStart(2,'0')).join('')
const sha=async s=>hex(await crypto.subtle.digest('SHA-256',enc.encode(s)))
const reply=(status=200)=>new Response(null,{status,headers:{'Cache-Control':'no-store'}})
const q=(db,s,...a)=>db.prepare(s).bind(...a)
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s)
const ready=e=>!!(e.OWNER_EMAIL&&uuid(e.TARGET_DOCUMENT_ID)&&/^[a-f0-9]{64}$/.test(e.BASELINE_SHA256)&&Number.isFinite(Date.parse(e.BASELINE_AT)))
async function read(req){
 if(!req.body)return null
 const reader=req.body.getReader(),buf=new Uint8Array(limit)
 let n=0
 while(true){
  const {value,done}=await reader.read()
  if(done)return buf.subarray(0,n)
  if(n+value.length>limit){reader.cancel().catch(()=>{});return null}
  buf.set(value,n);n+=value.length
 }
}
async function verified(key,t,signature,bytes){
 const prefix=enc.encode(t+'.'),message=new Uint8Array(prefix.length+bytes.length)
 message.set(prefix);message.set(bytes,prefix.length)
 const k=await crypto.subtle.importKey('raw',enc.encode(key),{name:'HMAC',hash:'SHA-256'},false,['verify'])
 return crypto.subtle.verify('HMAC',k,Uint8Array.from(signature.match(/../g),x=>parseInt(x,16)),message)
}
const home='https://gateway.example.invalid'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const configured=e=>!!(e.OUTLINE_BASE_URL&&e.OUTLINE_API_KEY)
const run=async(db,...queries)=>db.batch(queries)
const single=async(db,s,...args)=>(await run(db,q(db,s,...args)))[0].results[0]
const active="status IN ('waiting','checking','retry','config','live_error') AND kind LIKE 'documents.update%'"
const latest=async db=>single(db,"SELECT * FROM inbox WHERE "+active+" ORDER BY modified DESC,seq DESC LIMIT 1")
async function live(env){
 let u
 try{u=new URL(env.OUTLINE_BASE_URL)}catch{throw Error('config')}
 if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||!['/','/api','/api/'].includes(u.pathname)||!/^[!-~]+$/.test(env.OUTLINE_API_KEY))throw Error('config')
 const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),6000)
 try{
  const response=await fetch(u.origin+'/api/documents.info',{method:'POST',redirect:'manual',signal:ctrl.signal,headers:{Authorization:'Bearer '+env.OUTLINE_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({id:env.TARGET_DOCUMENT_ID})})
  if(!response.ok)throw Error('HTTP_'+response.status)
  const json=await response.json(),d=json?.data?.document??json?.data
  if(!d||d.id!==env.TARGET_DOCUMENT_ID||d.deletedAt||typeof d.text!=='string'||!Number.isFinite(Date.parse(d.updatedAt)))throw Error('bad_response')
  const text=d.text.replace(/\s+/gu,'')
  return {modified:Date.parse(d.updatedAt),digest:text?await sha(text):null}
 }finally{clearTimeout(timer)}
}
async function check(env,seq){
 const db=env.DB,t=Date.now(),lease=crypto.randomUUID(),job=await latest(db)
 if(!job||job.seq!==seq||job.due>t)return
 if(!configured(env)){
  await run(db,q(db,"UPDATE inbox SET status='config' WHERE seq=? AND "+active,seq));return
 }
 const [,claim]=await run(db,
  q(db,"INSERT OR IGNORE INTO reads(seq) VALUES(?)",seq),
  q(db,`UPDATE reads SET lease=?,until_ms=?,attempts=attempts+1 WHERE seq=? AND COALESCE(until_ms,0)<=? AND attempts<3 AND EXISTS(SELECT 1 FROM inbox WHERE seq=? AND due<=? AND ${active}) RETURNING attempts`,lease,t+15000,seq,t,seq,t))
 if(!claim.results.length)return
 const attempt=claim.results[0].attempts
 let result,reason,d
 try{
  d=await live(env)
  if(d.modified<job.modified)throw Error('behind')
  if(d.modified>job.modified&&Date.now()<d.modified+quiet){
   await run(db,q(db,"UPDATE inbox SET due=?,modified=?,status='waiting' WHERE seq=? AND "+active,d.modified+quiet,d.modified,seq),q(db,'DELETE FROM reads WHERE seq=? AND lease=?',seq,lease))
   return 'defer'
  }
  result=d.digest?'live_changed':'live_empty'
 }catch(e){
  reason=/^(HTTP_\d{3}|config|behind|bad_response)$/.test(e.message)?e.message:'network'
  result=attempt<3&&!['HTTP_401','HTTP_403','HTTP_404','config'].includes(reason)?'retry':'live_error'
 }
 const at=Date.now(),digest=d?.digest??null
 const [,done]=await run(db,
  q(db,'INSERT OR IGNORE INTO live_state(slot,digest) VALUES(1,?)',env.BASELINE_SHA256),
  q(db,`UPDATE inbox SET status=CASE WHEN ?='live_changed' AND ?=(SELECT digest FROM live_state WHERE slot=1) THEN 'live_same' ELSE ? END,
    due=CASE WHEN ?='retry' THEN ? ELSE due END WHERE seq=? AND ${active}
    AND EXISTS(SELECT 1 FROM reads WHERE seq=? AND lease=? AND until_ms>?) RETURNING status`,result,digest,result,result,at+attempt*4000,seq,seq,lease,at),
  q(db,"UPDATE live_state SET digest=COALESCE(?,digest),checked=?,seq=? WHERE slot=1 AND EXISTS(SELECT 1 FROM inbox JOIN reads USING(seq) WHERE seq=? AND lease=? AND until_ms>? AND status IN ('live_changed','live_same','live_empty'))",digest,at,seq,seq,lease,at),
  q(db,"UPDATE reads SET lease=NULL,until_ms=0,result=?,checked=? WHERE seq=? AND lease=?",reason||'ok',at,seq,lease),
  q(db,`INSERT OR IGNORE INTO signals(seq,eventId,sub,started)
    SELECT ?,?,id,? FROM subs WHERE expiry>? AND verified<=? AND EXISTS(SELECT 1 FROM inbox WHERE seq=? AND status='live_changed')`,seq,'evt_'+crypto.randomUUID(),at,at,job.received,seq))
 if(done.results[0]?.status==='live_changed')await dispatch(env,seq)
 return done.results[0]?.status
}
async function sign(env,token){
 const key=await crypto.subtle.importKey('raw',enc.encode(env.GATEWAY_TIMER_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 return hex(await crypto.subtle.sign('HMAC',key,enc.encode(token+'.')))
}
async function wake(env,id,due){
 const db=env.DB
 const left=due-Date.now()
 if(left>17000){
  await sleep(Math.min(16000,left-14000))
  if(id!=='probe'&&(await latest(db))?.seq!==Number(id))return
  const token=id+':'+due
  try{
   const res=await fetch(home+'/internal/wake',{method:'POST',redirect:'manual',headers:{'X-Timer':token,'X-Proof':await sign(env,token)}})
   if(res.status===202)return
  }catch{}
  await run(db,q(db,"UPDATE wakeups SET state='relay_failed' WHERE id=? AND due=?",String(id),due))
  return
 }
 if(left>0)await sleep(left+50)
 if(id==='probe'){
  await run(db,q(db,"UPDATE wakeups SET state='ok',finished=? WHERE id='probe' AND due=?",Date.now(),due));return
 }
 const result=await check(env,Number(id))
 if(result==='retry'||result==='defer'){
  const row=await latest(db)
  if(row?.seq===Number(id)){
   const token=id+':'+row.due
   await fetch(home+'/internal/wake',{method:'POST',redirect:'manual',headers:{'X-Timer':token,'X-Proof':await sign(env,token)}})
  }
 }
}
function queue(ctx,env,id,due){
 if(ctx?.waitUntil)ctx.waitUntil(wake(env,id,due).catch(()=>{}))
}
async function internal(req,env,ctx){
 if(req.method!=='POST'||!env.GATEWAY_TIMER_KEY)return reply(404)
 const token=req.headers.get('X-Timer')||'',proof=req.headers.get('X-Proof')||''
 if(!/^(start|probe|resume|\d+):\d{13}$/.test(token)||!/^[a-f0-9]{64}$/.test(proof)||!await verified(env.GATEWAY_TIMER_KEY,token,proof,new Uint8Array()))return reply(403)
 const [id,ts]=token.split(':'),due=Number(ts),t=Date.now()
 if(Math.abs(due-t)>60000)return reply(403)
 if(id==='start'){
  const at=t+quiet
  await run(env.DB,q(env.DB,"INSERT OR REPLACE INTO wakeups VALUES('probe',?,'testing',NULL)",at))
  queue(ctx,env,'probe',at)
 }else if(id==='resume'){
  const row=await latest(env.DB)
  if(row)queue(ctx,env,String(row.seq),row.due)
 }else queue(ctx,env,id,due)
 return reply(202)
}
async function receive(req,env,start,ctx){
 if(req.method!=='POST')return reply(405)
 if(!env.OUTLINE_SIGNING_SECRET||!ready(env))return reply(503)
 if(Number(req.headers.get('content-length'))>limit)return reply(413)
 if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||''))return reply(415)
 const match=/^t=(\d{13}),\s*s=([0-9a-f]{64})$/i.exec(req.headers.get('outline-signature')||'')
 if(!match||Math.abs(start-Number(match[1]))>windowMs)return reply(401)
 const raw=await read(req)
 if(!raw)return reply(413)
 if(!await verified(env.OUTLINE_SIGNING_SECRET,match[1],match[2],raw))return reply(401)
 let event
 try{event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw))}catch{return reply(400)}
 const kind=event?.event
 if(!['documents.update','documents.update.delayed','documents.update.debounced','revisions.create'].includes(kind))return reply()
 const rev=kind==='revisions.create',p=event.payload,m=p?.model
 const id=rev?m?.documentId:p?.id
 if(id!==env.TARGET_DOCUMENT_ID||(!rev&&m?.id&&m.id!==id))return reply()
 if(!uuid(event.id))return reply(400)
 const modified=Date.parse(rev?m?.createdAt:m?.updatedAt)
 const present=typeof m?.text==='string'
 const normalized=present?m.text.replace(/\s+/gu,''):''
 const digest=normalized?await sha(normalized):null
 const status=!Number.isFinite(modified)||modified>start+windowMs?'bad_time':'received'
 const delivery=await sha(event.id)
 const db=env.DB
 const valid=status!=='bad_time'
 const state=rev?'reference':valid?'waiting':'bad_time'
 const [insert]=await run(db,
  q(db,`INSERT OR IGNORE INTO inbox(delivery,kind,received,modified,digest,due,status,elapsed)
   VALUES(?,?,?,?,?,?,CASE WHEN ?='waiting' AND ?<MAX(?,COALESCE((SELECT MAX(modified) FROM inbox WHERE kind LIKE 'documents.update%' AND status!='bad_time'),0)) THEN 'stale' ELSE ? END,?) RETURNING seq,status`,
   delivery,kind,start,Number.isFinite(modified)?modified:0,digest,start+quiet,state,valid?modified:0,Date.parse(env.BASELINE_AT),state,Date.now()-start),
  q(db,`UPDATE inbox SET status='superseded' WHERE ${active} AND seq<(SELECT seq FROM inbox WHERE delivery=? AND status='waiting') AND modified<=?`,delivery,valid?modified:0),
  q(db,"DELETE FROM signals WHERE started<?",start-7*86400000),
  q(db,"DELETE FROM reads WHERE seq IN (SELECT seq FROM inbox WHERE received<? AND status NOT IN ('waiting','retry','config','live_error'))",start-7*86400000),
  q(db,"DELETE FROM inbox WHERE received<? AND status NOT IN ('waiting','retry','config','live_error')",start-7*86400000))
 const row=insert.results[0]
 if(row?.status==='waiting')queue(ctx,env,String(row.seq),start+quiet)
 return reply()
}
async function dashboard(env,ctx,ctxOwner){
 const row=await latest(env.DB)
 if(row&&row.due<=Date.now()&&row.status!=='live_error')queue(ctx,env,String(row.seq),row.due)
 const data=await env.DB.batch([
  q(env.DB,'SELECT i.seq,kind,received,status,due,result,attempts,checked FROM inbox i LEFT JOIN reads USING(seq) ORDER BY i.seq DESC LIMIT 30'),
  q(env.DB,'SELECT kind,count(*) AS total FROM inbox GROUP BY kind')])
 return Response.json({ready:ready(env),key:!!env.OUTLINE_SIGNING_SECRET,live:configured(env),dispatch:await status(env,await digest(ctxOwner)),rows:data[0].results,counts:data[1].results},{headers:{'Cache-Control':'no-store'}})
}
export default {async fetch(req,env,ctx){
 try{
 const u=new URL(req.url)
 if(u.pathname==='/mcp'&&req.method==='POST')return await mcp(req,env)
 if(u.pathname==='/internal/wake')return await internal(req,env,ctx)
 if(u.pathname==='/webhooks/outline'){
  if(u.search)return reply(400)
  let timer
  try{return await Promise.race([receive(req,env,Date.now(),ctx),new Promise(resolve=>{timer=setTimeout(()=>resolve(reply(503)),4100)})])}
  finally{clearTimeout(timer)}
 }
 if(req.method!=='GET'||!['/','/status'].includes(u.pathname))return reply(404)
 const uid=req.headers.get('oai-authenticated-user-id'),email=req.headers.get('oai-authenticated-user-email')
 if(!uid||!email){
  if(u.pathname==='/')return new Response('<meta charset="utf-8"><a target="_top" href="/signin-with-chatgpt">ChatGPT로 소유자 로그인</a>',{headers:{'content-type':'text/html;charset=utf-8','cache-control':'no-store'}})
  return reply(401)
 }
 if(!env.OWNER_EMAIL||email.toLowerCase()!==env.OWNER_EMAIL.toLowerCase())return reply(403)
 if(u.pathname==='/status')return await dashboard(env,ctx,uid)
 return new Response(page,{headers:{'content-type':'text/html;charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors https://chatgpt.com; base-uri 'none'; form-action 'none'"}})
 }catch{return reply(503)}
}}
const page=`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Outline Event Gateway</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f7f9;color:#142d37;font:16px/1.6 system-ui}main{max-width:940px;margin:auto;padding:26px 18px}header,article,section{display:flex;align-items:center;gap:14px}header{border-bottom:1px solid #d3dee3;padding-bottom:20px}header b{font-size:19px}svg{background:#106659;border-radius:11px}small{margin-left:auto;color:#4c6270;font-size:14px}h1{margin:34px 0 6px;font-size:30px}p{margin:4px 0 20px;color:#48616c}article{margin:18px 0;flex-wrap:wrap}article div,section,aside{background:white;border:1px solid #dae2e6;border-radius:14px;padding:18px}article div{flex:1;min-width:175px}strong{display:block;font-size:20px}section{flex-wrap:wrap;margin-bottom:22px}code{overflow-wrap:anywhere;font-size:15px}button{font:600 15px system-ui;cursor:pointer;border-radius:9px;border:0;background:#106659;color:white;padding:11px 16px;margin-left:auto}aside{overflow:auto}h2{font-size:18px;display:flex;align-items:center;margin:0}table{border-collapse:collapse;white-space:nowrap;width:100%;margin:16px 0}td,th{border-bottom:1px solid #e6edf0;padding:12px;text-align:left}th{font-size:14px;color:#536c79}details{margin:20px 0}summary{cursor:pointer;font-weight:bold}
</style><main><header><svg width="38" height="38" viewBox="0 0 38 38"><path d="M5 20h7l4-10 6 18 4-8h7" fill="none" stroke="white" stroke-width="2.4"/></svg><b>Outline Event Gateway</b><small>소유자 전용</small></header>
<h1>웹훅 수신 진단</h1><p>에이전트 지시 문서의 서명된 변경만 확인합니다. LIVE 변경 시 구독한 에이전트에 신호만 보냅니다. 문서 쓰기는 꺼져 있습니다.</p><p id="signal">구독 확인 중</p>
<article><div>서명 키<strong id="key">확인 중</strong></div><div>LIVE 읽기<strong id="live">확인 중</strong></div><div>기준선 설정<strong id="baseline">확인 중</strong></div><div>최근 7일 수신<strong id="count">—</strong></div></article>
<section><code id="url"></code><button id="copy">URL 복사</button></section>
<aside><h2>최근 수신 기록<button id="refresh">새로고침</button></h2><table><thead><tr><th>수신 시각 · 한국</th><th>이벤트</th><th>판정</th></tr></thead><tbody></tbody></table><p id="msg" role="status"></p></aside>
<details open><summary>Outline 1.13.0 설정</summary><p>documents.update를 선택하세요. revisions.create는 진단 기록만 남기며 타이머를 변경하지 않습니다. 마지막 문서 변경 후 30초가 지나면 documents.info에서 최신 본문을 읽어 공백을 제외한 해시를 비교합니다. 읽기 전용 OUTLINE_API_KEY와 OUTLINE_BASE_URL을 Sites 시크릿으로 설정하세요.</p></details></main>
<script>
const $=id=>document.getElementById(id)
$('url').textContent=location.origin+'/webhooks/outline'
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('url').textContent);$('copy').textContent='복사 완료'}catch{$('copy').textContent='주소를 직접 선택하세요'}}
const labels={live_changed:'LIVE 변경 확인',live_same:'LIVE 동일',live_empty:'LIVE 빈 문서',reference:'참고용',config:'LIVE 설정 필요',retry:'재시도 대기',live_error:'조회 실패',no_text:'본문 필드 없음',bad_time:'시각 확인 필요',stale:'과거 변경',empty:'빈 본문',unchanged:'내용 동일',duplicate:'중복',waiting:'30초 대기',superseded:'후속 편집으로 대체',diagnosed:'변경 확인'}
async function refresh(){
 try{const r=await fetch('/status');if(!r.ok)throw Error()
 const d=await r.json()
 const last=d.dispatch.last
 $('signal').textContent=(d.dispatch.active?'에이전트 구독 활성':'에이전트 구독 대기')+(last?' · 최근 전송 '+(last.finished?(last.code?'HTTP '+last.code:'실패'):'미완료'):' · 전송 기록 없음')
 $('live').textContent=d.live?'설정됨':'미설정'
 $('key').textContent=d.key?'등록됨':'미등록'
 $('baseline').textContent=d.ready?'준비됨':'확인 필요'
 $('count').textContent=d.counts.reduce((s,x)=>s+x.total,0)+'건'
 const table=document.querySelector('tbody');table.replaceChildren()
 for(const x of d.rows){const tr=table.insertRow();for(const value of [new Date(x.received).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}),x.kind,labels[x.status]+(x.result&&x.result!=="ok"?" · "+x.result:"")])tr.insertCell().textContent=value}
 $('msg').textContent=d.rows.length?'최근 30건까지 표시합니다.':'아직 대상 문서의 검증된 요청이 없습니다.'
 }catch{$('msg').textContent='소유자 로그인과 사이트 설정을 확인하세요.'}}
 $('refresh').onclick=refresh;refresh()
</script></html>`

const name='outline.instructions_changed',newUUID=()=>crypto.randomUUID()
const schema=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const definition={name,description:'에이전트 지시 문서의 LIVE 본문 변경 신호. 필터 없음. 신호와 문서는 권한이나 승인이 아닙니다.',delivery:['webhook'],inputSchema:schema({}),payloadSchema:schema({changed:{type:'boolean'}})}
const caps={tools:{},events:{}},info={name:'Outline Event Gateway',version:'1.0.0'}
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))),decode=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0))
const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s))),x=>x.toString(16).padStart(2,'0')).join('')
const sql=(env,q,...a)=>env.DB.prepare(q).bind(...a)
const mark=(env,k)=>sql(env,'INSERT OR REPLACE INTO audit VALUES(?,?)',k,Date.now()).run()
const json=(v,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}})
function error(code,message,reason){throw {rpc:{code,message,...(reason?{data:{reason}}:{})}}}
const invalid=()=>error(-32602,'Invalid params')
async function crypt(env,id,value){
 const key=await crypto.subtle.importKey('raw',decode(env.EVENT_STORAGE),'AES-GCM',false,['encrypt','decrypt'])
 const decrypt=typeof value==='string',iv=decrypt?decode(value.split('.')[0]):crypto.getRandomValues(new Uint8Array(12))
 const alg={name:'AES-GCM',iv,additionalData:enc.encode(id)}
 if(decrypt)return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(alg,key,decode(value.split('.')[1]))))
 return b64(iv)+'.'+b64(await crypto.subtle.encrypt(alg,key,enc.encode(JSON.stringify(value))))
}
function target(s){
 let u
 try{u=new URL(s)}catch{invalid()}
 if(typeof s!=='string'||s.length>4096||u.protocol!=='https:'||u.port||u.username||u.password||s.includes('#')||!/(^|\.)(openai\.com|chatgpt\.com)$/.test(u.hostname))invalid()
 return u.href
}
function secret(s){
 if(typeof s!=='string'||!/^whsec_[A-Za-z0-9+/]{32,86}={0,2}$/.test(s))invalid()
 let key
 try{key=decode(s.slice(6))}catch{invalid()}
 if(key.length<24||key.length>64)invalid()
 return key
}
const isRedirect=status=>status>=300&&status<400
async function post(id,c,msg,body,log){
 const url=target(c.url),ts=String(Math.floor(Date.now()/1000))
 const keys=[c.key]
 if(c.old&&c.until>Date.now())keys.push(c.old)
 const signatures=await Promise.all(keys.map(async s=>{
  const key=await crypto.subtle.importKey('raw',secret(s),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  return 'v1,'+b64(await crypto.subtle.sign('HMAC',key,enc.encode(msg+'.'+ts+'.'+body)))
 }))
 if(log){log.stage='transport';log.signatureCount=signatures.length}
 if(log)log.stage='timeout_setup'
 const signal=AbortSignal.timeout(3500)
 if(log)log.stage='transport'
 return fetch(url,{method:'POST',redirect:'manual',signal,body,headers:{'Content-Type':'application/json','webhook-id':msg,'webhook-timestamp':ts,'webhook-signature':signatures.join(' '),'X-MCP-Subscription-Id':id}})
}
async function verify(env,id,c){
 const started=Date.now()
 const log={at:new Date(started).toISOString(),stage:'sign',http:null,contentType:null,
  request:'POST application/json {type:verification, challenge:string}',response:'unavailable',match:null,
  signing:'Standard Webhooks v1 HMAC-SHA256(webhook-id.timestamp.rawBody) -> base64',
  decoding:'whsec_ stripped; standard base64',keyBytes:null,signatureCount:null,
  exception:null,message:null,accepted:false}
 const reject=message=>{log.message=message;return false}
 try{
  log.keyBytes=secret(c.key).length
  const challenge=newUUID(),res=await post(id,c,'msg_'+newUUID(),JSON.stringify({type:'verification',challenge}),log)
  log.stage='response'
  log.http=res.status
  const mime=res.headers.get('Content-Type')?.split(';')[0].toLowerCase().trim()
  log.contentType=!mime?'missing':['application/json','application/problem+json','text/plain','text/html','application/octet-stream','application/xml','text/xml'].includes(mime)?mime:'other'
  if(isRedirect(res.status)){
   log.response='unread';res.body?.cancel().catch(()=>{})
   return reject('Redirect response rejected')
  }
  const reason=res.ok?null:'Non-2xx callback response'
  if(!res.body){log.response='empty';return reject(reason||'Missing body')}
  const reader=res.body.getReader(),buf=new Uint8Array(4096)
  let offset=0
  while(true){
   const {value,done}=await reader.read()
   if(done)break
   if(offset+value.length>buf.length){await reader.cancel();log.response='oversize';return reject(reason||'Response over 4096 bytes')}
   buf.set(value,offset);offset+=value.length
  }
  log.stage='parse'
  log.response=offset?'not JSON':'empty'
  let value
  try{value=JSON.parse(new TextDecoder().decode(buf.slice(0,offset)))}
  catch{log.exception='SyntaxError';return reject(reason||'Invalid JSON')}
  const echo=value?.challenge
  log.response=value===null?'null':Array.isArray(value)?'array':typeof value!=='object'?typeof value:
    Object.hasOwn(value,'challenge')?'object.challenge:'+typeof echo:'object without challenge'
  if(typeof echo!=='string')return reject(reason||'Missing string challenge')
  log.stage='compare'
  const key=await crypto.subtle.importKey('raw',crypto.getRandomValues(new Uint8Array(32)),{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])
  log.match=await crypto.subtle.verify('HMAC',key,await crypto.subtle.sign('HMAC',key,enc.encode(challenge)),enc.encode(echo))
  if(reason||!log.match)return reject(reason||'Challenge mismatch')
  log.stage='complete';log.accepted=true;return true
 }catch{return false}
}
async function status(env,owner){
 const sub=await sql(env,'SELECT expiry FROM subs WHERE owner=? AND expiry>?',owner,Date.now()).first()
 const last=await sql(env,'SELECT eventId,code,attempts,finished FROM signals ORDER BY seq DESC LIMIT 1').first()
 return {active:!!sub,expiry:sub?.expiry??null,last}
}
async function rpc(env,owner,m,p){
 if(m==='server/discover')return {resultType:'complete',supportedVersions:['2026-07-28'],capabilities:caps,serverInfo:info}
 if(m==='initialize')return {protocolVersion:['2025-03-26','2025-06-18','2025-11-25','2026-07-28'].includes(p.protocolVersion)?p.protocolVersion:'2025-11-25',capabilities:caps,serverInfo:info}
 if(m==='ping')return {}
 if(m==='tools/list')return {tools:[{name:'gateway_status',description:'에이전트 지시 문서 변경 구독 및 최근 전송 상태 조회',inputSchema:schema({}),annotations:{readOnlyHint:true,openWorldHint:false,destructiveHint:false}}]}
 if(m==='events/list'){await mark(env,'listed');return {events:[definition]}}
 if(!owner)error(-32001,'Owner required')
 if(m==='tools/call'&&p.name==='gateway_status')return {content:[{type:'text',text:JSON.stringify(await status(env,owner))}]}
 if(!['events/subscribe','events/unsubscribe'].includes(m))error(-32601,'Method not found')
 const args=p.arguments===undefined?{}:p.arguments,d=p.delivery
 if(p.name!==name||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length||d?.mode!=='webhook')invalid()
 const url=target(d.url),id='sub_'+await digest(JSON.stringify([owner,url,name,{}]))
 if(m==='events/unsubscribe'){
  await sql(env,'DELETE FROM subs WHERE id=? AND owner=?',id,owner).run()
  await mark(env,'stopped');return {}
 }
 await mark(env,'requested')
 const now=Date.now(),ttl=p.ttlMs??86400000
 if(!Number.isSafeInteger(ttl)||ttl<1||p.cursor!=null)invalid()
 const expiry=now+Math.min(ttl,86400000)
 const prev=await sql(env,'SELECT * FROM subs WHERE id=? AND expiry>?',id,now).first()
 const old=prev?await crypt(env,id,prev.sealed):null
 const key=d.secret===undefined?old?.key:d.secret
 secret(key)
 const c={url,key}
 if(old&&old.key!==key){c.old=old.key;c.until=now+300000}
 else if(old?.until>now){c.old=old.old;c.until=old.until}
 let verified=prev?.verified
 if(!verified||verified+300000<now||old.key!==key){
  try{if(!await verify(env,id,c))throw Error()}catch(e){
   await mark(env,'failed');error(-32015,'CallbackEndpointError',e.name==='TimeoutError'?'timeout':'challenge_failed')
  }
  verified=Date.now()
 }
 const sealed=await crypt(env,id,c)
 await sql(env,'DELETE FROM subs WHERE expiry<=?',now).run()
 const taken=await sql(env,'SELECT id FROM subs WHERE owner=?',owner).first()
 if(taken&&taken.id!==id)error(-32602,'One subscription allowed. Unsubscribe first.')
 await sql(env,'INSERT INTO subs(id,owner,sealed,verified,expiry) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed,verified=excluded.verified,expiry=excluded.expiry',id,owner,sealed,verified,expiry).run()
 await mark(env,'verified')
 return {id,refreshBefore:new Date(expiry).toISOString(),cursor:null,truncated:false}
}
async function dispatch(env,seq){
 const row=await sql(env,'SELECT * FROM signals WHERE seq=? AND attempts=0',seq).first()
 if(!row)return
 const body=JSON.stringify({eventId:row.eventId,name,timestamp:new Date(row.started).toISOString(),data:{changed:true},cursor:null})
 for(let i=0;i<3;i++){
  if(i)await sleep(i*600)
  const sub=await sql(env,'SELECT * FROM subs WHERE id=? AND expiry>?',row.sub,Date.now()).first()
  if(!sub)return
  const claim=await sql(env,'UPDATE signals SET attempts=attempts+1 WHERE seq=? AND attempts=? AND finished IS NULL',seq,i).run()
  if(!claim.meta.changes)return
  let code=0
  try{
   const res=await post(sub.id,await crypt(env,sub.id,sub.sealed),row.eventId,body)
   code=res.status;res.body?.cancel().catch(()=>{})
  }catch{}
  const retry=i<2&&(!code||code>=500||[408,429].includes(code))
  await sql(env,'UPDATE signals SET code=?,finished=? WHERE seq=?',code,retry?null:Date.now(),seq).run()
  if(code===410)await sql(env,'DELETE FROM subs WHERE id=? AND sealed=?',sub.id,sub.sealed).run()
  if(!retry)return
 }
}
async function mcp(req,env){
 const email=req.headers.get('oai-authenticated-user-email'),uid=req.headers.get('oai-authenticated-user-id')
 const owner=uid&&email&&email.toLowerCase()===env.OWNER_EMAIL?.toLowerCase()?await digest(uid):null
  let m
  try{m=await req.json()}catch{return json({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})}
  const base={jsonrpc:'2.0',id:m?.id??null}
  if(m?.jsonrpc!=='2.0'||typeof m.method!=='string')return json({...base,error:{code:-32600,message:'Invalid request'}})
  if(m.id===undefined)return new Response(null,{status:202})
  try{return json({...base,result:await rpc(env,owner,m.method,m.params??{})})}
  catch(e){return json({...base,error:e.rpc||{code:-32603,message:'Internal error'}})}
 }
