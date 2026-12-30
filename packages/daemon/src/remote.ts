import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { base64url, exportJWK, importJWK } from './vendor/jose.js'
import { endpoint, newKeys, open, privateIPv4, seal, fingerprint, requireRemote as check, type Keys } from './remote-wire.js'
import { act, digestForDevice } from './remote-actions.js'
import type { Service } from './service.js'

type Config = {action:string; address:string; port:number; network?:boolean; id:string; write:boolean;
  url:string; key:string; mode?:'direct'|'ssh'|'relay'}
type Pending={id:string;name:string;expires:number}
const loop='127.0.0.1'

// Only authenticated desktop calls reach manage(). Nothing is created or listened on at launch.
export class Remote {
  private host?: Keys
  private server:Server|undefined
  private url=''
  private pending:Pending|undefined
  private invitation:{token:string;expires:number}|undefined
  private relay:AbortController|undefined
  private relayUrl=''
  private relayOnline=false
  private busy=false
  private closed=false
  constructor(private service:Service){}
  private get db(){return this.service.store.db}
  private async identity(){
    if(this.host)return this.host
    this.db.exec(`CREATE TABLE IF NOT EXISTS remote_host (id INTEGER PRIMARY KEY, keys TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS remote_devices (id TEXT PRIMARY KEY,name TEXT NOT NULL,writable INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS remote_seen (nonce TEXT PRIMARY KEY,expires INTEGER NOT NULL)`)
    const row=this.db.prepare('SELECT keys FROM remote_host WHERE id=1').get()
    if(!row){
      const k=await newKeys(true)
      this.db.prepare('INSERT INTO remote_host VALUES(1,?)').run(JSON.stringify({peer:k.peer,
        sign:await exportJWK(k.sign),box:await exportJWK(k.box)}))
      this.host=k
    }else{
      const saved=JSON.parse(String(row.keys))
      this.host={peer:saved.peer,sign:await importJWK(saved.sign,'ES256') as CryptoKey,
        box:await importJWK(saved.box,'ECDH-ES') as CryptoKey}
    }
    return this.host
  }
  get active() { return this.busy || !!this.server || !!this.relay }
  private status(){
    if(this.pending && this.pending.expires<Date.now())this.pending=undefined
    return {enabled:!!this.server,endpoint:this.url,relay:this.relayUrl,online:this.relayOnline,
      pending:this.pending,devices:this.host?this.db.prepare('SELECT id,name,writable FROM remote_devices').all():[]}
  }
  async manage(c:Config){
    check(!this.closed && !this.busy,'BUSY')
    this.busy=true
    try {
      switch(c.action){
        case 'status':break
        case 'stop':this.stop();break
        case 'start':{
          check(!this.server && (c.address===loop || (c.network===true && privateIPv4(c.address))) &&
            Number.isInteger(c.port) && (c.port===0 || c.port>=1024 && c.port<=65535),'INVALID_ADDRESS')
          await this.identity()
          const server=this.gateway(c.address===loop)
          server.listen(c.port,c.address)
          await once(server,'listening')
          if(this.closed){server.close();throw Error('CLOSED')}
          const bound=server.address();check(bound && typeof bound!=='string')
          this.server=server;this.url=`http://${c.address}:${bound.port}`
          break
        }
        case 'relay':{
          check(this.server && !this.relay && /^[a-f0-9]{64}$/.test(c.key),'INVALID_RELAY')
          this.relayUrl=endpoint(c.url,'relay');this.relay=new AbortController()
          void this.poll(this.relayUrl,c.key,this.relay.signal)
          break
        }
        case 'unrelay':this.disconnectRelay();break
        case 'invite':{
          check(this.server && this.host)
          const mode=c.mode??'direct'
          const url=mode==='relay'?this.relayUrl:mode==='ssh'?endpoint(c.url,'ssh'):c.url?endpoint(c.url):this.url
          check(url && (mode!=='ssh' || this.url.startsWith('http://127.0.0.1:')))
          this.pending=undefined
          const token=randomBytes(32).toString('hex'),expires=Date.now()+300000
          this.invitation={token,expires}
          return {invite:base64url.encode(JSON.stringify({host:this.host.peer,token,url,mode})),expires}
        }
        case 'cancel':this.invitation=this.pending=undefined;break
        case 'approve':{
          const p=this.pending
          check(this.server && p && p.expires>Date.now() && c.id===p.id && typeof c.write==='boolean')
          this.db.prepare('INSERT INTO remote_devices VALUES(?,?,?)').run(p.id,p.name,+c.write)
          this.pending=undefined;break
        }
        case 'revoke':check(this.host && this.db.prepare('DELETE FROM remote_devices WHERE id=?').run(c.id).changes===1);break
        default:throw Error('DENIED')
      }
      return this.status()
    } finally {this.busy=false}
  }
  private async exchange(frame:string,server:Server,signal?:AbortSignal){
    const host=this.host!
    const {id,peer,data}=await open(host,frame)
    const sender=await fingerprint(host.peer)
    check(server===this.server && !signal?.aborted && typeof data.nonce==='string' && /^[a-f0-9-]{36}$/.test(data.nonce))
    const reply={reply:data.nonce,sender}
    if(data.op==='join'){
      const inv=this.invitation
      check(inv && data.token===inv.token && inv.expires>Date.now() && typeof data.name==='string' &&
        /^[\p{L}\p{N} ._-]{1,32}$/u.test(data.name) && data.name.trim())
      this.invitation=undefined
      this.pending={id,name:data.name,expires:inv.expires}
      return seal(host,peer,{...reply,result:{pending:true}})
    }
    const device=this.db.prepare('SELECT writable FROM remote_devices WHERE id=?').get(id)
    check(device)
    this.db.prepare('DELETE FROM remote_seen WHERE expires<?').run(Date.now())
    check(this.db.prepare('INSERT OR IGNORE INTO remote_seen VALUES(?,?)').run(data.nonce,Date.now()+121000).changes===1)
    let answer
    try{
      const write=device.writable===1
      if(data.op==='read')answer=digestForDevice(this.service,write)
      else{
        check(write && data.op==='act')
        answer=await act(this.service,data.input,data.nonce)
      }
    }catch(error){
      return seal(host,peer,{...reply,error:error instanceof Error && error.message==='DENIED'?'DENIED':'STALE'})
    }
    const result=await seal(host,peer,{...reply,result:answer})
    check(result.length<=524288 && server===this.server && !signal?.aborted && this.db.prepare('SELECT 1 FROM remote_devices WHERE id=?').get(id))
    return result
  }
  private gateway(local:boolean){
    let active=0
    const server=createServer({requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
      res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https: http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
      try{
        // Never bootstrap privileged JS over unauthenticated LAN HTTP. Serve the static client
        // from trusted HTTPS (a local TLS reverse proxy) or the client's own loopback instead.
        if(local && req.method==='GET' && ['/', '/mobile.js','/mobile.css'].includes(req.url!)){
          const file=req.url==='/'?'index.html':req.url!.slice(1)
          res.setHeader('Content-Type',file.endsWith('js')?'text/javascript':file.endsWith('css')?'text/css':'text/html; charset=utf-8')
          return res.end(readFileSync(join(import.meta.dirname,'../mobile',file)))
        }
        if(req.url!=='/exchange' || req.method!=='POST')return res.writeHead(404).end()
        res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Content-Type','text/plain')
        if(active>=12)return res.writeHead(429).end()
        active++
        try {
          let frame='';req.setEncoding('utf8')
          for await (const chunk of req){frame+=chunk;check(frame.length<=32768)}
          res.end(await this.exchange(frame,server))
        }finally{active--}
      }catch{res.writeHead(403).end()}
    })
    server.maxConnections=48
    return server
  }
  private async poll(url:string,key:string,signal:AbortSignal){
    const server=this.server!
    const post=(path:string,body='')=>fetch(url+path,{method:'POST',body,headers:{authorization:'Bearer '+key},
      redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(18000)])})
    while(!signal.aborted){
      try{
        const response=await post('/next')
        check(response.ok && !signal.aborted)
        this.relayOnline=true
        if(response.status===204)continue
        const {id,frame}=await response.json() as {id:string;frame:string}
        check(/^[a-f0-9-]{36}$/.test(id) && typeof frame==='string' && frame.length<=32768)
        const out=await this.exchange(frame,server,signal).catch(()=>'')
        const ack=await post('/answer/'+id,out)
        await ack.body?.cancel()
      }catch{
        if(signal.aborted)return
        this.relayOnline=false
        await delay(1500,undefined,{signal}).catch(()=>{})
      }
    }
  }
  private disconnectRelay(){this.relay?.abort();this.relay=undefined;this.relayUrl='';this.relayOnline=false}
  private stop(){
    this.disconnectRelay();this.server?.close();this.server?.closeAllConnections()
    this.server=undefined;this.url='';this.invitation=this.pending=undefined
  }
  close(){this.closed=true;this.stop()}
}
