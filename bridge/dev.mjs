import http from 'node:http'
import worker from './worker.mjs'
http.createServer(async(req,res)=>{
const r=await worker.fetch(new Request('http://localhost'+req.url,{method:req.method,body:req.method==='POST'?req:undefined,duplex:'half'}))
res.writeHead(r.status,Object.fromEntries(r.headers));res.end(await r.text())
}).listen(Number(process.env.PORT||process.argv[process.argv.indexOf('--port')+1])||5173,'0.0.0.0')
