import assert from 'node:assert/strict'
import w from './worker.mjs'
const env={OUTLINE_BASE_URL:'https://wiki.example.org',OUTLINE_API_KEY:'test-only-marker'},mock={OUTLINE_MODE:'mock'}
async function run(name,args={},config=env,error){
 const r=await w.fetch(new Request('https://site/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),config)
 const {result}=await r.json()
 assert(!JSON.stringify(result).includes(env.OUTLINE_API_KEY))
 const value=JSON.parse(result.content[0].text)
 if(error){assert(result.isError);assert.equal(value.error,error)}
 else{assert.equal(result.isError,false,JSON.stringify(value));assert.deepEqual(result.structuredContent,value)}
 return value
}
let count=0
const doc={id:'doc-1',title:'Title',createdBy:{name:'Author'},text:'# Heading'}
globalThis.fetch=async(url,init)=>{
 count++
 assert.equal(init.redirect,'manual')
 assert.equal(init.headers.Authorization,'Bearer '+env.OUTLINE_API_KEY)
 assert.equal(init.method,'POST')
 assert(url.startsWith(env.OUTLINE_BASE_URL+'/api/'))
 const data={'auth.info':{user:{id:'1'}},'collections.list':[{id:'1',name:'Test'}],'documents.list':[doc],'documents.search':[{document:doc}],'documents.info':doc}[url.split('/').pop()]
 return Response.json({data,pagination:{total:2,nextPath:'https://other.invalid'}})
}
assert.equal((await run('ping',{},{})).mode,'unconfigured')
await run('list_documents',{},{},'SECRETS_REQUIRED')
await run('check_outline_connection',{},mock,'MOCK_MODE')
for(const id of ['pickle','muse','dot'])assert((await run('read_document',{id},mock)).content)
await run('list_documents',{limit:101},env,'INVALID_INPUT')
await run('list_documents',{url:'https://other.invalid'},env,'INVALID_INPUT')
await run('purge_document',{},env,'UNKNOWN_TOOL')
await run('list_documents',{},{...env,OUTLINE_BASE_URL:'http://wiki.example.org'},'INVALID_BASE_URL')
assert.equal(count,0)
assert((await run('check_outline_connection')).authenticated)
assert.equal((await run('list_collections',{limit:1})).nextOffset,1)
assert.equal((await run('list_documents',{limit:1,offset:1})).nextOffset,null)
assert.equal((await run('search_documents',{query:'test'})).documents[0].title,doc.title)
assert.equal((await run('read_document',{id:doc.id})).content,doc.text)
assert.equal(count,5)
for(const [status,code] of [[302,'REDIRECT_BLOCKED'],[401,'AUTH_FAILED'],[403,'ACCESS_DENIED'],[429,'RATE_LIMITED'],[500,'HTTP_500']]){
 globalThis.fetch=async()=>new Response(env.OUTLINE_API_KEY,{status})
 await run('list_documents',{},env,code)
}
globalThis.fetch=async()=>Response.json({data:{...doc,text:env.OUTLINE_API_KEY}})
await run('read_document',{id:doc.id},env,'SENSITIVE_RESPONSE')
globalThis.fetch=async()=>{throw Error(env.OUTLINE_API_KEY)}
await run('list_documents',{},env,'NETWORK_OR_TLS_ERROR')
const timer=globalThis.setTimeout
globalThis.setTimeout=(fn,ms)=>timer(fn,5)
globalThis.fetch=(_,init)=>new Promise((_,reject)=>init.signal.addEventListener('abort',reject))
await run('list_documents',{},env,'TIMEOUT')
globalThis.setTimeout=timer
const html=await (await w.fetch(new Request('https://site/'),env)).text()
assert(!html.includes(env.OUTLINE_API_KEY))
new Function(html.split('<script>')[1].split('</script>')[0])
console.log('All bridge checks passed')
