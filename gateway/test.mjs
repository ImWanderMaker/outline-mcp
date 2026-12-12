import worker from './worker.mjs'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {createHash,createHmac,randomUUID,randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
const sql=new DatabaseSync(':memory:')
sql.exec(readFileSync('drizzle/0000_gateway.sql','utf8'))
sql.exec(readFileSync("drizzle/0003_events.sql","utf8"))
sql.exec(readFileSync("drizzle/0001_live.sql","utf8"))
const DB={prepare:q=>({bind:(...args)=>Object.assign(()=>({results:sql.prepare(q).all(...args)}),{first:()=>sql.prepare(q).get(...args),run:()=>({meta:sql.prepare(q).run(...args)})})}),batch:list=>{sql.exec('BEGIN');try{const results=list.map(f=>f());sql.exec('COMMIT');return results}catch(e){sql.exec('ROLLBACK');throw e}}}
let clock=Date.now();Date.now=()=>clock
const owner={'oai-authenticated-user-email':'owner@example.invalid','oai-authenticated-user-id':'abc'}
const env={DB,OWNER_EMAIL:owner['oai-authenticated-user-email'],TARGET_DOCUMENT_ID:randomUUID(),BASELINE_SHA256:createHash('sha256').update('기준선').digest('hex'),BASELINE_AT:new Date(clock-2000).toISOString(),OUTLINE_SIGNING_SECRET:randomBytes(32).toString('hex')}
const path='https://lab.invalid',hook=path+'/webhooks/outline'
const fetch=(req,e=env)=>worker.fetch(req,e)
const read=async()=>await (await fetch(new Request(path+'/status',{headers:owner}))).json()
const doc=(text,id=env.TARGET_DOCUMENT_ID)=>({id:randomUUID(),event:'documents.update',payload:{id,model:{id,text,updatedAt:new Date(clock).toISOString()}}})
const revision=text=>({id:randomUUID(),event:'revisions.create',payload:{id:randomUUID(),model:{text,documentId:env.TARGET_DOCUMENT_ID,createdAt:new Date(clock).toISOString()}}})
async function post(d,status=200,time=clock,alter=false,e=env){
 const body=JSON.stringify(d,null,2),signature=createHmac('sha256',env.OUTLINE_SIGNING_SECRET).update(time+'.'+body).digest('hex')
 const r=await fetch(new Request(hook,{method:'POST',body:body+(alter?' ':''),headers:{'Content-Type':'application/json','Outline-Signature':'t='+time+',s='+signature}}),e)
 assert.equal(r.status,status);assert.equal(await r.text(),'')
}
assert.equal((await fetch(new Request(path+'/status'))).status,401)
assert.equal((await fetch(new Request(path,{headers:{...owner,'oai-authenticated-user-email':'other'}}))).status,403)
new Function((await (await fetch(new Request(path,{headers:owner}))).text()).split('<script>')[1].split('</script>')[0])
await post(doc('X'),503,clock,false,{...env,OUTLINE_SIGNING_SECRET:''})
await post(doc('X'),401,clock,true)
await post(doc('X'),401,clock-300001)
await post(doc('X'),401,clock+300001)
await post(doc('x'.repeat(524288)),413)
await post(doc('private',randomUUID()))
await post({...revision('private'),payload:{id:env.TARGET_DOCUMENT_ID,model:{documentId:randomUUID()}}})
assert.equal((await read()).rows.length,0)
const d=doc('first')
await post(d);await post(d)
assert.equal((await read()).rows.length,1)
clock+=5000
await post(doc('second'));await post(revision('third'))
const drain=async()=>{
 const jobs=[]
 await worker.fetch(new Request(path+'/status',{headers:owner}),env,{waitUntil:p=>jobs.push(p)})
 await Promise.all(jobs)
 return (await read()).rows
}
clock+=29999
assert.deepEqual((await drain()).map(x=>x.status),['reference','waiting','superseded'])
clock++
assert.equal((await drain())[1].status,'config')
Object.assign(env,{OUTLINE_BASE_URL:'https://example.invalid',OUTLINE_API_KEY:'test'})
let body='기준 선',code=200,calls=0
globalThis.fetch=async(url,opt)=>{
 assert.equal(url,env.OUTLINE_BASE_URL+'/api/documents.info')
 assert.equal(opt.redirect,'manual')
 calls++
 return Response.json({data:{id:env.TARGET_DOCUMENT_ID,text:body,updatedAt:new Date(clock-30000).toISOString()}},{status:code})
}
await Promise.all([drain(),drain()])
assert.equal(calls,1)
assert.equal((await read()).rows[1].status,'live_same')
for(const [value,http,status] of [['new',200,'live_changed'],['new',200,'live_same'],[' ',200,'live_empty'],['x',503,'retry'],['x',401,'live_error']]){
 body=value;code=http
 await post(doc('untrusted'));clock+=30000
 assert.equal((await drain())[0].status,status)
}
assert.ok(!JSON.stringify(await read()).includes('untrusted'))
console.log('ok')
const api=globalThis.fetch
env.GATEWAY_TIMER_KEY=randomBytes(32).toString('hex')
const pending=[],ctx={waitUntil:p=>pending.push(p)}
const realTimer=globalThis.setTimeout
globalThis.setTimeout=(cb,ms)=>{clock+=ms;cb()}
globalThis.fetch=async(url,opt)=>worker.fetch(new Request(url,opt),env,ctx)
const token='start:'+clock
const proof=createHmac('sha256',env.GATEWAY_TIMER_KEY).update(token+'.').digest('hex')
assert.equal((await globalThis.fetch(path+'/internal/wake',{method:'POST',headers:{'X-Timer':token,'X-Proof':proof}})).status,202)
while(pending.length)await pending.shift()
assert.equal(sql.prepare("SELECT state FROM wakeups").get().state,'ok')
globalThis.setTimeout=realTimer
sql.exec(readFileSync('drizzle/0002_resume.sql','utf8'))
env.EVENT_STORAGE=randomBytes(32).toString('base64')
const rpc=async(method,params={},headers=owner)=>(await fetch(new Request(path+'/mcp',{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',method,id:1,params})}))).json()
const key=randomBytes(32),p={name:'outline.instructions_changed',arguments:{},delivery:{mode:'webhook',url:'https://chatgpt.com/mock',secret:'whsec_'+key.toString('base64')}}
let bad=true,events=0,checks=0
globalThis.fetch=async(url,{headers:h,body,redirect})=>{
 assert.equal(redirect,'manual')
 const v=JSON.parse(body),id=h['webhook-id']
 assert.equal(h['webhook-signature'],'v1,'+createHmac('sha256',key).update(id+'.'+h['webhook-timestamp']+'.'+body).digest('base64'))
 if(v.type){checks++;return Response.json({challenge:bad?'bad':v.challenge})}
 assert.equal(v.eventId,id);assert.equal(v.data.changed,true);assert.equal(v.name,p.name);events++;return new Response(null,{status:204})
}
assert.equal((await rpc('events/list')).result.events[0].name,p.name)
assert.equal((await rpc('events/subscribe',p,{})).error.code,-32001)
assert.equal((await rpc('events/subscribe',p)).error.code,-32015)
bad=false
const sub=(await rpc('events/subscribe',p)).result.id
assert.equal((await rpc('events/subscribe',p)).result.id,sub)
const hookFetch=globalThis.fetch
globalThis.fetch=(u,o)=>u.includes('documents.info')?api(u,o):hookFetch(u,o)
code=200;body='new signal'
await post(doc(body));clock+=30000
await Promise.all([drain(),drain()])
assert.equal(events,1)
assert.equal((await read()).dispatch.last.code,204)
await post(doc(body));clock+=30000;await drain()
assert.equal(events,1)
await rpc('events/unsubscribe',p)
body='unsubscribed'
await post(doc(body));clock+=30000;await drain()
assert.equal(events,1)
console.log('event checks passed')
