// One host per instance. In-memory rendezvous only; terminate HTTPS outside this process.
import {createServer} from 'node:http'
import {randomUUID,timingSafeEqual} from 'node:crypto'
import {once} from 'node:events'
import {pathToFileURL} from 'node:url'

async function ciphertext(req,limit) {
  const chunks=[];let size=0
  for await (const chunk of req){
    if((size+=chunk.length)>limit)throw Error()
    chunks.push(chunk)
  }
  const frame=Buffer.concat(chunks).toString()
  if(!/^[\w-]+\.\.[\w-]+\.[\w-]+\.[\w-]+$/.test(frame))throw Error()
  return frame
}
export async function relay(key,port=47819){
  if(!/^[a-f0-9]{64}$/.test(key??''))throw Error('Set NIDO_RELAY_KEY to 32 random bytes in lowercase hex')
  const expected=Buffer.from('Bearer '+key)
  const waiting=new Map(),queue=[]
  let poll
  function deliver(){
    if(!poll || !queue.length)return
    const entry=queue.shift(), res=poll
    poll=undefined
    res.end(JSON.stringify({id:entry.id,frame:entry.frame}))
  }
  const server=createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Type','text/plain')
    res.setHeader('X-Content-Type-Options','nosniff')
    const fail=(code=400)=>res.writeHead(code).end()
    if(req.method!=='POST')return fail(404)
    try {
      if(req.url==='/exchange'){
        res.setHeader('Access-Control-Allow-Origin','*')
        const frame=await ciphertext(req,32768)
        if(!poll && !waiting.size)return fail(503)
        if(waiting.size>=16)return fail(429)
        const id=randomUUID(),entry={id,frame,res}
        const timer=setTimeout(()=>fail(504),12000)
        res.on('close',()=>{
          clearTimeout(timer);waiting.delete(id)
          const idx=queue.indexOf(entry);if(idx>=0)queue.splice(idx,1)
        })
        waiting.set(id,entry);queue.push(entry);deliver();return
      }
      const auth=Buffer.from(req.headers.authorization??'')
      if(auth.length!==expected.length || !timingSafeEqual(auth,expected))return fail(403)
      if(req.url==='/next'){
        if(poll)return fail(409)
        poll=res
        const timer=setTimeout(()=>fail(204),10000)
        res.on('close',()=>{clearTimeout(timer);if(poll===res)poll=undefined})
        deliver();return
      }
      if(req.url.startsWith('/answer/')){
        const entry=waiting.get(req.url.slice(8))
        if(!entry || queue.includes(entry))return fail(404)
        try { entry.res.end(await ciphertext(req,524288)) }
        catch { entry.res.writeHead(403).end() }
        return res.end()
      }
      fail(404)
    } catch {fail()}
  })
  server.maxConnections=64
  server.listen(port,'127.0.0.1');await once(server,'listening');return server
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const server=await relay(process.env.NIDO_RELAY_KEY,Number(process.env.PORT??47819))
  console.log('Nido relay listening on 127.0.0.1:'+server.address().port)
}
