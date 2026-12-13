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
async function call(name,args={},error){
 const req=new Request('https://local/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})})
 const {result:r}=await (await w.fetch(req,env)).json()
 assert.equal(JSON.parse(r.content[0].text).error,error,name+' '+r.content[0].text)
 return r.structuredContent
}
const action='upload_attachment'
let scenario='',uploads=0,created=0,updates=0,aid
globalThis.fetch=async(url,o)=>{
 assert.equal(o.redirect,'manual')
 assert(url.startsWith(env.OUTLINE_BASE_URL+'/api/'))
 if(url.endsWith('/files.create')){
  assert(!o.headers?.Authorization)
  assert.equal(o.body.get('sig'),'private-form')
  assert.equal(await o.body.get('file').text(),'첨부 예시')
  uploads++
  if(scenario==='conflict')docs.get('B').revision++
  return Response.json({success:true})
 }
 assert.equal(o.headers.Authorization,'Bearer test-marker')
 const b=JSON.parse(o.body)
 if(url.endsWith('/documents.info'))return Response.json({data:docs.get(b.id)})
 if(url.endsWith('/attachments.create')){
  created++
  aid=b.id
  assert.equal(b.size,13)
  return Response.json({data:{mode:'post',uploadUrl:scenario==='outside'?'https://evil.invalid':'/api/files.create',attachment:{id:aid},form:{key:'uploads/user/'+aid+'/file',sig:'private-form'}}})
 }
 assert(url.endsWith('/documents.update'))
 const d=docs.get(b.id)
 assert.equal(b.editMode,'append')
 assert.equal(b.lastRevision,d.revision)
 d.text+=b.text;d.revision++;updates++
 if(scenario==='lost')throw Error('connection')
 return Response.json({data:d})
}
const args={id:'memo',revision:1,filename:'예시.txt',text:'첨부 예시',requestId:'file-1',approval:'user_confirmed'}
for(const [changes,error] of [[{id:'other'},'OUT_OF_SCOPE'],[{revision:0},'DOCUMENT_CONFLICT'],[{filename:'../a.txt'},'INVALID_FILENAME'],[{filename:'a.html'},'UNSUPPORTED_FILE'],[{text:undefined,base64:'!!'},'INVALID_BASE64'],[{approval:undefined},'INVALID_INPUT'],[{text:'test-marker'},'SENSITIVE_INPUT']])await call(action,{...args,...changes},error)
assert.equal(created,0)
const receipt=await call(action,args)
assert(docs.get('memo').text.startsWith('body'))
assert(docs.get('memo').text.includes(receipt.link))
assert(!JSON.stringify(receipt).includes('private-form'))
assert.deepEqual(await call(action,args),receipt)
await call(action,{...args,text:'different'},'REQUEST_ID_REUSED')
assert.equal(created,1)
scenario='outside'
await call(action,{...args,id:'D',requestId:'other'},'STORAGE_NOT_ALLOWED')
assert.equal(uploads,1)
scenario='conflict'
await call(action,{...args,id:'B',requestId:'race'},'DOCUMENT_CONFLICT')
assert.equal(updates,1)
scenario='lost'
const lostArgs={...args,id:'recover',requestId:'lost'}
await call(action,lostArgs,'ATTACHMENT_REVIEW_REQUIRED')
assert.equal((await call(action,lostArgs)).attachmentId,aid)
assert.equal(updates,2)
scenario=''
const ui={...args,id:parentDocumentId,requestId:'ui',text:undefined,base64:Buffer.from(args.text).toString('base64')}
const post=origin=>w.fetch(new Request('https://local/attachment',{method:'POST',body:JSON.stringify(ui),headers:{origin,'oai-authenticated-user-id':'owner','sec-fetch-site':'same-origin','X-Bridge-Action':'attach'}}),env)
assert.equal((await post('https://evil.invalid')).status,403)
assert.equal((await (await post('https://local')).json()).structuredContent.size,13)
assert.equal(updates,3)
console.log('Attachments OK')
const rpc=async path=>(await (await w.fetch(new Request('https://local/'+path,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:path==='test'?'tools/call':'tools/list',params:{name:action,arguments:args}})}),env)).json())
assert.equal((await rpc('test')).error.code,-32601)
const tool=(await rpc('mcp')).result.tools.find(t=>t.name===action)
assert(tool.inputSchema.required.includes('approval'))
assert(tool.outputSchema.required.every(key=>Object.hasOwn(receipt,key)))
assert.equal(tool.annotations.readOnlyHint,false)
const fid=crypto.randomUUID(),fid2=crypto.randomUUID()
let deleted=0,simulateLoss=false
const prev=globalThis.fetch
globalThis.fetch=async(url,o)=>{
 const b=JSON.parse(o.body)
 if(url.endsWith('/attachments.list')){
  assert.equal(b.documentId,'memo')
  const items=[fid,fid2].map(id=>({id,name:'보고서.pdf',userId:'hidden',documentId:'memo',size:'123',contentType:'application/pdf',url:'secret-url'}))
  return Response.json({data:items.slice(b.offset,b.offset+b.limit),pagination:{total:2}})
 }
 if(url.endsWith('/attachments.delete')){
  assert.deepEqual(Object.keys(b),['id'])
  assert([fid,fid2].includes(b.id))
  deleted++
  if(simulateLoss)throw Error()
  return Response.json({success:true})
 }
 return prev(url,o)
}
const listing=await call('list_attachments',{id:'memo',limit:1})
assert.equal(listing.nextOffset,1)
assert.equal(listing.attachments[0].size,123)
assert(!JSON.stringify(listing).includes('secret-url'))
assert.equal((await call('list_attachments',{id:'memo',offset:1})).attachments[0].attachmentId,fid2)
await call('list_attachments',{id:'other'},'OUT_OF_SCOPE')
const del={id:'memo',attachmentId:fid,revision:listing.revision,requestId:'del-test',approval:'user_confirmed'}
const removeFile='delete_attachment'
for(const [diff,err] of [[{approval:undefined},'INVALID_INPUT'],[{id:'other'},'OUT_OF_SCOPE'],[{revision:0},'DOCUMENT_CONFLICT'],[{attachmentId:crypto.randomUUID()},'ATTACHMENT_NOT_FOUND']])await call(removeFile,{...del,...diff,requestId:crypto.randomUUID()},err)
assert.equal(deleted,0)
const removed=await call(removeFile,del)
assert(removed.deleted&&!removed.documentEdited)
assert.deepEqual(await call(removeFile,del),removed)
await call(removeFile,{...del,attachmentId:fid2},'REQUEST_ID_REUSED')
assert.equal(deleted,1)
simulateLoss=true
const lostDelete={...del,attachmentId:fid2,requestId:'lost-delete'}
for(let i=0;i<2;i++)await call(removeFile,lostDelete,'ATTACHMENT_DELETE_UNCERTAIN')
assert.equal(deleted,2)
assert.equal((await w.fetch(new Request('https://local/attachment/delete',{method:'POST',body:JSON.stringify(del)}),env)).status,403)
const schemas=(await rpc('mcp')).result.tools
assert.equal(schemas.filter(t=>t.name.includes('attachment')).length,3)
assert(schemas.find(t=>t.name===removeFile).annotations.destructiveHint)
assert(schemas.find(t=>t.name==='list_attachments').annotations.readOnlyHint)
console.log('Attachment listing, filtering, deletion, replay and failure checks passed')
