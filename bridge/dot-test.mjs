import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import w from './worker.mjs'
const sql=new DatabaseSync(':memory:')
sql.exec(readFileSync('drizzle/0000_dot.sql','utf8'))
sql.exec(readFileSync('drizzle/0001_collection.sql','utf8'))
sql.exec(readFileSync('drizzle/0002_independent.sql','utf8'))
const DB={prepare:q=>({bind:(...a)=>({all:()=>({results:sql.prepare(q).all(...a)}),run:()=>({meta:sql.prepare(q).run(...a)}),first:()=>sql.prepare(q).get(...a)})}),batch:arr=>{sql.exec('BEGIN');try{const x=arr.map(s=>s.run());sql.exec('COMMIT');return x}catch(e){sql.exec('ROLLBACK');throw e}}}
const parentDocumentId='22222222-2222-4222-8222-222222222222',collectionId='11111111-1111-4111-8111-111111111111'
const env={OUTLINE_BASE_URL:'https://outline.invalid',OUTLINE_API_KEY:'test-marker',DB}
const hash='a'.repeat(64),other='b'.repeat(64),old='d'.repeat(64)
sql.prepare("INSERT INTO dot_jobs(hash,status,attempts,updated,expires) VALUES(?,'pending',1,1,1)").run(old)
const docs=new Map()
function put(id,fields={}){
 const d={id,collectionId,parentDocumentId:null,revision:1,updatedAt:'today',createdAt:new Date().toISOString(),title:id,text:'body',...fields}
 docs.set(id,d);return d
}
for(const x of [parentDocumentId,'B','D','memo','recover'])put(x)
put('other',{collectionId:'outside'})
let releases={},count=0,lost=false,denied=false
globalThis.fetch=async(url,o)=>{
 const b=JSON.parse(o.body),d=docs.get(b.id)
 assert(url.startsWith('https://outline.invalid/api/'))
 if(url.endsWith('.list'))return Response.json({data:[...docs.values()]})
 if(url.endsWith('.info'))return Response.json({data:d})
 if(denied)return Response.json({},{status:403})
 if(url.endsWith('.create')){
  const c=put('new'+(++count),b)
  if(lost)throw Error('simulated')
  return Response.json({data:c})
 }
 if(url.endsWith('.delete')){
  assert.equal(b.permanent,false);d.deletedAt='now';return Response.json({success:true})
 }
 assert.equal(b.lastRevision,d.revision)
 if(releases[b.id])await new Promise(resolve=>{releases[b.id]=resolve})
 if(b.text)d.text=b.text
 d.revision++
 return Response.json({data:d})
}
async function call(name,args={},error){
 const req=new Request('https://local/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})})
 const {result:r}=await (await w.fetch(req,env)).json()
 assert.equal(JSON.parse(r.content[0].text).error,error,name+' '+r.content[0].text)
 return r.structuredContent
}
const save=(action,p={},e)=>call('save_agent_state',{action,hash,...p},e)
const get=hash=>call('get_agent_state',{hash})
assert.equal((await get(old)).job.status,'failed')
assert.equal(sql.prepare('SELECT status FROM dot_jobs').get().status,'pending')
const {token}=await save('acquire')
await save('acquire',{},'JOB_RUNNING')
await save('acquire',{agent:'muse'})
await save('acquire',{hash:other})
await save('renew',{token})
await save('complete',{token:'bad'},'TOKEN_MISMATCH')
const job={hash,token},manual={approval:'user_confirmed'}
const create=(title,p={},e)=>call('create_document',{title,content:'text',parentDocumentId,...job,...p},e)
const edit=(id,p={},e)=>call('update_document',{id,content:'updated',revision:1,...job,...p},e)
const independent=(id,requestId,p={},e)=>edit(id,{hash:undefined,token:undefined,...manual,requestId,...p},e)
await independent('B','no',{approval:undefined},'APPROVAL_REQUIRED')
await edit('B',{token:undefined},'TOKEN_REQUIRED')
await edit('B',{token:'bad'},'TOKEN_MISMATCH')
await edit('other',{},'OUT_OF_SCOPE')
await create('bad',{parentDocumentId:'other'},'OUT_OF_SCOPE')
await edit('B',{revision:0},'DOCUMENT_CONFLICT')
const A=await create('A')
assert.equal((await create('A')).id,A.id)
assert.equal(count,1)
await edit('B')
const C=await create('C')
await edit(A.id)
await call('delete_document',{...job,id:'D',revision:1})
await edit('memo')
assert.equal((await get(hash)).job.operations.length,6)
assert.equal(sql.prepare("SELECT count(*) AS n FROM write_requests WHERE lease IS NOT NULL").get().n,0)
releases.B=true;releases[C.id]=true
const p1=independent('B','parallel1',{revision:2}),p2=independent(C.id,'parallel2')
for(let i=0;i<100&&Object.values(releases).includes(true);i++)await new Promise(f=>setTimeout(f,2))
assert.equal(typeof releases.B,'function');assert.equal(typeof releases[C.id],'function')
await independent('B','parallel3',{revision:2},'DOCUMENT_LOCKED')
await call('read_document',{id:'B'})
await call('read_document',{id:'memo'})
releases.B();releases[C.id]();await Promise.all([p1,p2]);releases={}
denied=true
await independent('B','again',{revision:3},'ACCESS_DENIED')
denied=false
await independent('B','again',{revision:3})
lost=true
await create('lost',{},'CREATE_UNCERTAIN')
lost=false
await independent('memo','memo2',{revision:2})
assert.equal((await create('lost')).id,'new3')
assert.equal(count,3)
await create('lost',{content:'different'},'REQUEST_ID_REUSED')
await save('complete',{token})
await save('acquire',{},'ALREADY_DONE')
sql.exec("UPDATE agent_jobs SET expires=1 WHERE status='running'")
await edit('recover',{hash:other},'JOB_EXPIRED')
const retry=await save('retry',{hash:other})
await save('fail',{hash:other,token:retry.token})
await save('retry',{hash:other},'RETRY_LATER')
sql.exec("UPDATE write_requests SET status='writing',lease='dead',reason='DISPATCHED',expires=1,result=NULL WHERE rid='again'")
assert.equal((await independent('B','again',{revision:3})).revision,4)
assert.equal(sql.prepare("SELECT count(*) AS n FROM write_requests WHERE lease IS NOT NULL").get().n,0)
console.log('Independent job, lease, scope, replay and recovery tests passed')
sql.exec("UPDATE write_requests SET status='writing',lease='crash',expires=1,reason=NULL WHERE rid='parallel3'")
await independent('B','parallel3',{revision:2},'DOCUMENT_CONFLICT')
assert.equal(sql.prepare("SELECT status FROM write_requests WHERE rid='parallel3'").get().status,'failed')
