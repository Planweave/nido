import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import type { Model } from '../adapters/planner/model.js'
import { languageModel } from './providers.js'
import { APICallError, Output, jsonSchema, streamText } from './vendor/ai.js'

export const MAGPIE_KEY = 'magpie-hive'
export const purposes = ['default','chat','plan','compose','judge','review','code'] as const
export const protocols = ['openai-chat','openai-responses','anthropic','google'] as const
export const kinds = ['custom','preset','magpie','local'] as const
type Purpose = typeof purposes[number]
type Protocol = typeof protocols[number]
type Kind = typeof kinds[number]
export type Provider = {id:string; label:string; endpoint:string; protocol:Protocol; enabled:boolean; kind:Kind; presetId:string|null}
type Meta = {displayName?:string; contextWindow?:number|null; maxOutput?:number|null; reasoningLevels?:string[]; pricing?:unknown; ownedBy?:string; source?:'catalog'|'preset'|'manual'}
type Entry = {id:string; providerId:string; remoteId:string; capabilities:string[]; enabled:boolean; meta:Meta|null}
type Settings = {providers:Provider[]; models:Entry[]; routes:Partial<Record<Purpose,string>>}
export type Secrets = (provider:Provider) => Promise<string>
export type CredentialStatus = (provider:Provider) => Promise<'saved'|'missing'>
export type Listed = {id:string; displayName:string; capabilities:string[]|null; meta:Meta}
function requireValue(ok:unknown, code='INVALID_SETTINGS'): asserts ok { if (!ok) throw Error(code) }
const idOK = (s:unknown) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(s) && !Object.hasOwn(Object.prototype,s)
const labelOK = (s:unknown) => typeof s === 'string' && s.trim() && s.length<=180 && !/[\x00-\x1f]/.test(s)
const capabilityNames = ['json','tools','reasoning','vision']
const metaKeys = ['displayName','contextWindow','maxOutput','reasoningLevels','pricing','ownedBy','source']
export const local = (p:{kind:Kind}) => p.kind==='magpie' || p.kind==='local'

/** Older saves used protocol 'chat' and had no kind or metadata. Accept them as the same settings. */
function normalize(s:Settings):Settings {
  requireValue(Array.isArray(s?.providers) && Array.isArray(s.models) && s.routes && !Array.isArray(s.routes) && typeof s.routes==='object')
  return {
    providers:s.providers.map(p=>{
      const {credential:_ignored,...rest}=p as Provider&{credential?:unknown}
      return {...rest,protocol:(rest.protocol as string)==='chat'?'openai-chat':rest.protocol,kind:rest.kind??'custom',presetId:rest.presetId??null}
    }),
    models:s.models.map(m=>({...m,meta:m.meta??null})),
    routes:s.routes,
  }
}

export function endpointOK(p:{endpoint:string;kind:Kind}) {
  let u:URL
  try { u=new URL(p.endpoint) } catch { return false }
  const loopback = u.protocol==='http:' && ['127.0.0.1','localhost'].includes(u.hostname) && !!u.port
  return (local(p) ? loopback : u.protocol==='https:') && !u.username && !u.password && !u.search && !u.hash && p.endpoint===u.origin+u.pathname.replace(/\/$/,'') && !p.endpoint.endsWith('/')
}

function validate(s:Settings) {
  for (const p of s.providers) {
    requireValue(idOK(p.id) && labelOK(p.label) && typeof p.enabled==='boolean' && protocols.includes(p.protocol) && kinds.includes(p.kind) && (p.presetId===null || idOK(p.presetId)) && Object.keys(p).every(k=>['id','label','enabled','protocol','endpoint','kind','presetId'].includes(k)))
    requireValue(typeof p.endpoint==='string' && endpointOK(p),'INVALID_ENDPOINT')
  }
  requireValue(new Set(s.providers.map(p=>p.id)).size===s.providers.length)
  for (const m of s.models) {
    requireValue(idOK(m.id) && labelOK(m.remoteId) && typeof m.enabled==='boolean' && s.providers.some(p=>p.id===m.providerId) && Array.isArray(m.capabilities) && m.capabilities.every(c=>capabilityNames.includes(c)) && Object.keys(m).every(k=>['id','providerId','remoteId','enabled','capabilities','meta'].includes(k)))
    requireValue(m.meta===null || typeof m.meta==='object' && !Array.isArray(m.meta) && Object.keys(m.meta).every(k=>metaKeys.includes(k)) && JSON.stringify(m.meta).length<=4096)
  }
  for (const [key,id] of Object.entries(s.routes)) {
    const m=s.models.find(x=>x.id===id)
    requireValue(purposes.includes(key as Purpose) && m?.capabilities.includes('json') && (key!=='code'||m.capabilities.includes('tools')),'ROUTE_UNAVAILABLE')
  }
}

const num = (n:unknown) => Number.isSafeInteger(n) && Number(n)>0 ? Number(n) : null
/** Read the models a service lists. Magpie adds tool_call, reasoning_levels, context_window and pricing. */
export function parseModels(protocol:Protocol, body:any):Listed[] {
  const google = protocol==='google'
  const list = google ? body?.models : body?.data
  requireValue(Array.isArray(list),'INVALID_RESPONSE')
  const out:Listed[] = []
  for (const x of list) {
    const id = google ? String(x?.name ?? '').replace(/^models\//,'') : x?.id
    if (!labelOK(id) || out.some(o=>o.id===id)) continue
    if (google && Array.isArray(x.supportedGenerationMethods) && !x.supportedGenerationMethods.includes('generateContent')) continue
    const displayName = [x.display_name, x.displayName].find(labelOK) ?? id
    const levels = Array.isArray(x.reasoning_levels) ? x.reasoning_levels.filter(labelOK).slice(0,8) : []
    const tool = typeof x.tool_call==='boolean' ? x.tool_call : null
    const meta:Meta = {displayName:String(displayName).slice(0,180), source:'catalog'}
    const context = num(x.context_window ?? x.inputTokenLimit ?? x.context_length), output=num(x.max_output_tokens ?? x.outputTokenLimit)
    if (context) meta.contextWindow=context
    if (output) meta.maxOutput=output
    if (levels.length) meta.reasoningLevels=levels
    if (labelOK(x.owned_by)) meta.ownedBy=x.owned_by
    if (x.pricing && typeof x.pricing==='object' && JSON.stringify(x.pricing).length<600) meta.pricing=x.pricing
    out.push({id, displayName:meta.displayName!, capabilities: tool===null ? null : ['json',...(tool?['tools']:[]),...(levels.length?['reasoning']:[])], meta})
    if (out.length>=500) break
  }
  return out
}

export async function readCapped(response:Response,c?:AbortController){
  const reader=response.body?.getReader();requireValue(reader,'EMPTY_RESPONSE')
  let size=0;const chunks:Uint8Array[]=[]
  while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>4194304){const e=Error('RESPONSE_TOO_LARGE');c?.abort(e);void reader.cancel().catch(()=>{});throw e}chunks.push(part.value)}
  return Buffer.concat(chunks).toString()
}

/** AI SDK errors in Hive's codes (§4.2). Hive's own codes from the fetch guard pass through. */
export function failure(e:unknown,signal:AbortSignal):string{
  const reason=signal.reason
  if(signal.aborted)return reason instanceof Error&&/^[A-Z_]+$/.test(reason.message)?reason.message:'CALL_INTERRUPTED'
  if(e instanceof Error&&/^[A-Z_]+$/.test(e.message))return e.message
  if(APICallError.isInstance(e)){
    const status=e.statusCode
    if(status===401||status===403)return 'CREDENTIAL_REQUIRED'
    if(status===429)return 'RATE_LIMITED'
    return status===undefined?'PROVIDER_UNAVAILABLE':'PROVIDER_ERROR'
  }
  const name=e instanceof Error?e.name:''
  if(name==='AI_InvalidResponseDataError'&&/stream ended/i.test((e as Error).message))return 'STREAM_INTERRUPTED'
  if(['AI_NoObjectGeneratedError','AI_TypeValidationError','AI_JSONParseError','AI_NoOutputGeneratedError','AI_InvalidResponseDataError'].includes(name))return 'INVALID_RESPONSE'
  if(name==='AbortError')return 'CALL_INTERRUPTED'
  if(e instanceof TypeError)return 'PROVIDER_UNAVAILABLE'
  return 'PROVIDER_ERROR'
}

// Only the host can bind a planner key to a configuration. Grants never survive restart.
export class Router {
  private grants=new Map<string,number>()
  private running=new Set<AbortController>()
  private scoped=new Map<string,{key:string;controller:AbortController}>()
  callsFor(key:string){return [...this.scoped].filter(([,call])=>call.key===key).map(([id])=>id)}
  get active(){return this.running.size}
  stopCall(key:string,callId:string){
    const call=this.scoped.get(callId)
    requireValue(call && call.key===key && !call.controller.signal.aborted,'STALE_CALL')
    call.controller.abort()
  }
  constructor(private db:DatabaseSync, private secret:Secrets, private send:typeof fetch=fetch, private status?:CredentialStatus) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS ai_schema(version INTEGER PRIMARY KEY);
      INSERT OR IGNORE INTO ai_schema VALUES(1);
      CREATE TABLE IF NOT EXISTS ai_settings(singleton INTEGER PRIMARY KEY,revision INTEGER);
      INSERT OR IGNORE INTO ai_settings VALUES(1,0);
      CREATE TABLE IF NOT EXISTS ai_providers(id TEXT PRIMARY KEY,label TEXT,protocol TEXT,endpoint TEXT,secretRef TEXT,enabled INTEGER);
      CREATE TABLE IF NOT EXISTS ai_models(id TEXT PRIMARY KEY,providerId TEXT,remoteId TEXT,capabilities TEXT,enabled INTEGER,UNIQUE(providerId,remoteId));
      CREATE TABLE IF NOT EXISTS ai_routes(purpose TEXT PRIMARY KEY,modelId TEXT);
      CREATE TABLE IF NOT EXISTS ai_updates(id TEXT PRIMARY KEY,hash TEXT,result TEXT);
      CREATE TABLE IF NOT EXISTS ai_calls(callId TEXT PRIMARY KEY,planId TEXT,nodeId TEXT,runId TEXT,purpose TEXT,providerId TEXT,modelId TEXT,remoteId TEXT,revision INTEGER,state TEXT,usage TEXT,cost REAL,errorCode TEXT);
      UPDATE ai_calls SET state='interrupted' WHERE state='running'; COMMIT;`)
    // ai_schema v2: provider kind and preset, model metadata, protocol names. Idempotent.
    const columns=(table:string)=>db.prepare(`PRAGMA table_info(${table})`).all().map(c=>String(c.name))
    db.exec('BEGIN IMMEDIATE')
    try {
      if(!columns('ai_providers').includes('kind'))db.exec("ALTER TABLE ai_providers ADD COLUMN kind TEXT NOT NULL DEFAULT 'custom'")
      if(!columns('ai_providers').includes('presetId'))db.exec('ALTER TABLE ai_providers ADD COLUMN presetId TEXT')
      if(!columns('ai_models').includes('meta'))db.exec('ALTER TABLE ai_models ADD COLUMN meta TEXT')
      db.exec("UPDATE ai_providers SET protocol='openai-chat' WHERE protocol='chat'; INSERT OR IGNORE INTO ai_schema VALUES(2); COMMIT")
    } catch(e){db.exec('ROLLBACK');throw e}
  }
  get revision(){return Number(this.db.prepare('SELECT revision FROM ai_settings WHERE singleton=1').get()!.revision)}
  snapshot(){
    const providers=this.db.prepare('SELECT id,label,protocol,endpoint,enabled,kind,presetId FROM ai_providers ORDER BY rowid').all().map(p=>({...p,enabled:!!p.enabled})) as Provider[]
    const models=this.db.prepare('SELECT id,providerId,remoteId,capabilities,enabled,meta FROM ai_models ORDER BY rowid').all().map(m=>({...m,enabled:!!m.enabled,capabilities:JSON.parse(String(m.capabilities)),meta:m.meta?JSON.parse(String(m.meta)):null})) as Entry[]
    const routes=Object.fromEntries(this.db.prepare('SELECT * FROM ai_routes').all().map(r=>[r.purpose,r.modelId])) as Settings['routes']
    const resolved=purposes.map(purpose=>{
      const m=models.find(x=>x.id===(routes[purpose]??routes.default)),p=providers.find(x=>x.id===m?.providerId)
      const error=!m||!p?'MODEL_REQUIRED':!m.enabled||!p.enabled?'MODEL_DISABLED':!m.capabilities.includes('json')||purpose==='code'&&!m.capabilities.includes('tools')?'CAPABILITY_REQUIRED':null
      return {purpose, inherited:!routes[purpose],model:m,provider:p,error}
    })
    return {revision:this.revision,providers,models,routes,resolved,diagnostics:resolved.filter(r=>r.error).map(r=>[r.purpose,r.error])}
  }
  async planningStatus(){
    const {resolved,revision}=this.snapshot()
    const route=resolved.find(r=>r.purpose==='plan')
    if(!route?.model || !route.provider)return '未配置'
    if(route.error)return '不可用'
    const p=route.provider
    if(!local(p) && this.status){
      const status=await this.status(p).catch(()=>'unavailable')
      if(status!=='saved' || revision!==this.revision)return '不可用'
    }
    const call=this.db.prepare("SELECT state FROM ai_calls WHERE purpose='plan' AND revision=? ORDER BY rowid DESC LIMIT 1").get(revision)
    return call?.state==='done'?'上次已接通':call?.state==='failed'?'上次调用失败':call?.state==='running'?'正在连接':'已配置，尚未验证'
  }
  /** Only whether a key exists. The value is never read for this. */
  async credentials():Promise<Record<string,'saved'|'missing'|'not-needed'|'unavailable'>>{
    const out:Record<string,'saved'|'missing'|'not-needed'|'unavailable'>={}
    await Promise.all(this.snapshot().providers.map(async p=>{
      if(local(p)){out[p.id]='not-needed';return}
      try{out[p.id]=this.status?await this.status(p):'unavailable'}catch{out[p.id]='unavailable'}
    }))
    return out
  }
  update(raw:Settings & {requestId:string;expectedRevision:number}):ReturnType<Router['snapshot']>{
    requireValue(idOK(raw?.requestId))
    const hash=createHash('sha256').update(JSON.stringify(raw)).digest('hex')
    const old=this.db.prepare('SELECT * FROM ai_updates WHERE id=?').get(raw.requestId)
    if(old){requireValue(old.hash===hash,'REQUEST_COLLISION');return JSON.parse(String(old.result))}
    requireValue(raw.expectedRevision===this.revision,'STALE_SETTINGS')
    const change=normalize(raw)
    validate(change)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.exec('DELETE FROM ai_routes; DELETE FROM ai_models; DELETE FROM ai_providers; UPDATE ai_settings SET revision=revision+1')
      for(const p of change.providers)this.db.prepare('INSERT INTO ai_providers(id,label,protocol,endpoint,secretRef,enabled,kind,presetId) VALUES(?,?,?,?,?,?,?,?)').run(p.id,p.label,p.protocol,p.endpoint,`${p.id}@${p.endpoint}`,+p.enabled,p.kind,p.presetId)
      for(const m of change.models)this.db.prepare('INSERT INTO ai_models(id,providerId,remoteId,capabilities,enabled,meta) VALUES(?,?,?,?,?,?)').run(m.id,m.providerId,m.remoteId,JSON.stringify(m.capabilities),+m.enabled,m.meta?JSON.stringify(m.meta):null)
      for(const [purpose,id] of Object.entries(change.routes))this.db.prepare('INSERT INTO ai_routes VALUES(?,?)').run(purpose,id)
      const result=this.snapshot()
      this.db.prepare('INSERT INTO ai_updates VALUES(?,?,?)').run(raw.requestId,hash,JSON.stringify(result))
      this.db.exec('COMMIT')
      this.cancel()
      return result
    } catch(e){this.db.exec('ROLLBACK');throw e}
  }
  cancel(){this.grants.clear();for(const c of this.running)c.abort()}
  authorize(key:string,revision?:number){requireValue(revision===this.revision,'AUTHORIZATION_REQUIRED');this.grants.set(key,revision)}
  revoke(key:string){this.grants.delete(key)}
  /** Magpie on this Mac accepts any key; "magpie-hive" files the usage under Hive. */
  private async token(p:Provider,signal:AbortSignal){
    requireValue(endpointOK(p),'INVALID_ENDPOINT')
    if(p.kind==='magpie'){
      try {
        const response=await this.send(new URL(p.endpoint).origin+'/api/hello',{
          redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(1600)]),
        })
        if(!response.ok || JSON.parse(await readCapped(response))?.name!=='magpie') throw Error()
      }catch{throw Error(signal.aborted?'CALL_INTERRUPTED':'PROVIDER_UNAVAILABLE')}
      return MAGPIE_KEY
    }
    return p.kind==='local'?'local':await this.secret(p)
  }
  private headers(p:Provider,token:string):Record<string,string>{
    if(p.protocol==='anthropic')return {'x-api-key':token,'anthropic-version':'2023-06-01'}
    if(p.protocol==='google')return {'x-goog-api-key':token}
    return {Authorization:`Bearer ${token}`}
  }
  /** The model list (GET <base>/models). Not part of the AI SDK, so it stays a plain capped request. */
  private async request(p:Provider,revision:number){
    const c=new AbortController();this.running.add(c)
    const timer=setTimeout(()=>c.abort(),15000)
    try {
      const token=await this.token(p,c.signal)
      requireValue(token,'CREDENTIAL_REQUIRED')
      requireValue(!c.signal.aborted && revision===this.revision,'AUTHORIZATION_REQUIRED')
      const response=await this.send(p.endpoint+'/models',{method:'GET',headers:this.headers(p,token),redirect:'error',signal:c.signal}).catch(()=>{throw Error(c.signal.aborted?'CALL_INTERRUPTED':'PROVIDER_UNAVAILABLE')})
      requireValue(response.ok,[401,403].includes(response.status)?'CREDENTIAL_REQUIRED':response.status === 429?'RATE_LIMITED':[404,405].includes(response.status)?'INVALID_RESPONSE':'PROVIDER_ERROR')
      const raw=await readCapped(response,c)
      requireValue(!c.signal.aborted && revision===this.revision,'CALL_INTERRUPTED')
      try{return JSON.parse(raw)}catch{throw Error('INVALID_RESPONSE')}
    } finally {clearTimeout(timer);this.running.delete(c)}
  }
  /**
   * The fetch handed to the AI SDK. Hive's own limits live here: one revision, redirect:'error', 4 MB, cancellation.
   * A service that ignores stream:true and answers with one JSON completion is replayed as the equivalent stream.
   */
  private guard(p:Provider,c:AbortController,revision:number,completion:{done:boolean}):typeof fetch{
    return (async(url:string|URL|Request,init?:RequestInit)=>{
      requireValue(!c.signal.aborted && revision===this.revision,'CALL_INTERRUPTED')
      const response=await this.send(url,{...init,redirect:'error',signal:c.signal}).catch(()=>{throw Error(c.signal.aborted?'CALL_INTERRUPTED':'PROVIDER_UNAVAILABLE')})
      if(!response.body)return response
      if(response.ok&&p.protocol==='openai-chat'&&!response.headers.get('content-type')?.startsWith('text/event-stream')){
        let body:any
        try{body=JSON.parse(await readCapped(response,c))}catch(e){if(e instanceof Error&&e.message==='RESPONSE_TOO_LARGE')throw e;throw Error('INVALID_RESPONSE')}
        const choice=body?.choices?.[0]
        requireValue(typeof choice?.message?.content==='string','INVALID_RESPONSE')
        const chunk=(x:object)=>'data: '+JSON.stringify({id:body.id??'hive',object:'chat.completion.chunk',created:body.created??0,model:body.model??'',...x})+'\n\n'
        const sse=chunk({choices:[{index:0,delta:{role:'assistant',content:choice.message.content},finish_reason:choice.finish_reason??'stop'}]})+(body.usage?chunk({choices:[],usage:body.usage}):'')+'data: [DONE]\n\n'
        return new Response(sse,{status:200,headers:{'content-type':'text/event-stream'}})
      }
      let size=0, tail=''
      const capped=response.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
        transform(part,out){
          size+=part.byteLength
          if(size>4194304){const e=Error('RESPONSE_TOO_LARGE');c.abort(e);out.error(e);return}
          // Some compatible providers send a final [DONE] event without finish_reason.
          if(p.protocol==='openai-chat' && response.ok)
            tail=(tail+Buffer.from(part.subarray(-128)).toString('latin1')).slice(-128)
          out.enqueue(part)
        },
        flush(){completion.done=/(?:^|\n)data:[ \t]*\[DONE\]\s*$/.test(tail)},
      }))
      return new Response(capped,{status:response.status,statusText:response.statusText,headers:response.headers})
    }) as typeof fetch
  }
  /** Models the service lists, with whatever metadata it reports. Falls back to manual entry on failure. */
  async list({providerId,revision}:{providerId:string;revision:number}):Promise<Listed[]>{
    const p=this.snapshot().providers.find(x=>x.id===providerId)
    requireValue(p?.enabled && revision===this.revision,'STALE_SETTINGS')
    return parseModels(p.protocol,await this.request(p,revision))
  }
  model:Model=async(prompt,schema,_tier,note,ctx)=>{
    requireValue(ctx?.key && this.grants.get(ctx.key)===this.revision,'AUTHORIZATION_REQUIRED')
    if(ctx.purpose==='code'||ctx.purpose==='chat')this.grants.delete(ctx.key)
    const {resolved,revision}=this.snapshot(), route=resolved.find(r=>r.purpose===ctx.purpose)
    requireValue(route?.model && route.provider && !route.error,route?.error??'MODEL_REQUIRED')
    const {model:m,provider:p}=route
    this.db.prepare('INSERT INTO ai_calls VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(ctx.callId,ctx.planId??null,ctx.nodeId??null,ctx.runId??null,ctx.purpose,p.id,m.id,m.remoteId,revision,'running',null,null,null)
    const c=new AbortController();this.running.add(c);this.scoped.set(ctx.callId,{key:ctx.key,controller:c})
    const abort=()=>c.abort();ctx.signal?.addEventListener('abort',abort)
    const timer=setTimeout(abort,180000)
    const seen:unknown[]=[]
    try {
      const token=await this.token(p,c.signal)
      requireValue(token,'CREDENTIAL_REQUIRED')
      requireValue(!ctx.signal?.aborted && !c.signal.aborted && revision===this.revision,'AUTHORIZATION_REQUIRED')
      // Magpie can group requests by session; nothing else about the task is sent in headers.
      const headers:Record<string,string>=p.kind==='magpie'&&ctx.planId&&idOK(ctx.planId)?{'X-Magpie-Session':ctx.planId}:{}
      let connected=false
      const completion={done:false}
      const result=streamText({
        model:languageModel(p,m,token,this.guard(p,c,revision,completion),headers),
        prompt,
        output:Output.object({schema:jsonSchema(schema as Parameters<typeof jsonSchema>[0])}),
        abortSignal:c.signal,
        // Anthropic needs max_tokens; for ids it does not know the SDK falls back to 4096, too short for a plan.
        ...(num(m.meta?.maxOutput)?{maxOutputTokens:num(m.meta?.maxOutput)!}:{}),
        maxRetries:0,
        onChunk:()=>{if(!connected){connected=true;note?.('已连接，正在接收回复')}},
        onError:({error})=>{seen.push(error)},
      })
      let value:unknown
      try{value=await result.output}catch(e){throw Error(failure(seen[0]??e,c.signal))}
      for(const error of seen){
        const code=failure(error,c.signal)
        if(code!=='STREAM_INTERRUPTED' || !completion.done)throw Error(code)
      }
      requireValue(!c.signal.aborted && revision===this.revision,'CALL_INTERRUPTED')
      const u=await Promise.resolve(result.usage).catch(()=>null),valid=(n:unknown)=>Number.isSafeInteger(n)&&Number(n)>=0
      const cached=u?.inputTokenDetails?.cacheReadTokens
      const usage=u&&valid(u.inputTokens)&&valid(u.outputTokens)?{input_tokens:u.inputTokens!,output_tokens:u.outputTokens!,cached_input_tokens:valid(cached)?Math.min(u.inputTokens!,cached!):0}:null
      this.db.prepare("UPDATE ai_calls SET state='done',usage=? WHERE callId=?").run(JSON.stringify(usage),ctx.callId)
      return {value,model:m.remoteId,session:null,cost:null,usage}
    } catch(e){
      const code=e instanceof Error && /^[A-Z_]+$/.test(e.message)?e.message:failure(e,c.signal)
      this.db.prepare("UPDATE ai_calls SET state='failed',errorCode=? WHERE callId=?").run(code,ctx.callId)
      throw Error(code)
    } finally {this.scoped.delete(ctx.callId);clearTimeout(timer);ctx.signal?.removeEventListener('abort',abort);this.running.delete(c)}
  }
}
