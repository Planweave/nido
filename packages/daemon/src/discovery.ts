import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MAGPIE_KEY, parseModels, readCapped, type Listed } from './model-router.js'

// Local gateways the host may look for on its own. Only fixed loopback addresses, never a URL from the page.
export type Found = {kind:'magpie'|'local'; product:'magpie'|'ollama'|'lmstudio'; label:string; endpoint:string; modelCount:number; models:Listed[]}

/** Magpie's documented integration: read only `port` from its settings, default 3425. */
export function magpiePort(home=homedir()):number {
  try {
    const port = JSON.parse(readFileSync(join(home,'.config/magpie/settings.json'),'utf8'))?.port
    return Number.isInteger(port) && port>0 && port<65536 ? port : 3425
  } catch { return 3425 }
}

async function json(send:typeof fetch,url:string,timeout:number,headers:Record<string,string>={}) {
  const response = await send(url,{headers,redirect:'error',signal:AbortSignal.timeout(timeout)})
  if (!response.ok) throw Error('PROVIDER_UNAVAILABLE')
  return JSON.parse(await readCapped(response))
}

export async function discover({send=fetch,home=homedir(),timeout=800,products=['magpie','ollama','lmstudio']}:{send?:typeof fetch;home?:string;timeout?:number;products?:Found['product'][]}={}):Promise<Found[]> {
  const port = magpiePort(home)
  const probes:(()=>Promise<Found|null>)[] = [
    async()=>{
      const base=`http://127.0.0.1:${port}`
      const hello=await json(send,base+'/api/hello',timeout)
      if (hello?.name!=='magpie') return null
      const models=await json(send,base+'/v1/models',timeout*2,{Authorization:'Bearer '+MAGPIE_KEY}).catch(()=>null)
      return {kind:'magpie',product:'magpie',label:'Magpie',endpoint:base+'/v1',modelCount:Array.isArray(models?.data)?models.data.length:0,models:parseModels('openai-chat',models??{data:[]})}
    },
    async()=>{
      const tags=await json(send,'http://127.0.0.1:11434/api/tags',timeout)
      return Array.isArray(tags?.models)?{kind:'local',product:'ollama',label:'Ollama',endpoint:'http://127.0.0.1:11434/v1',modelCount:tags.models.length,models:parseModels('openai-chat',{data:tags.models.map((m:{name?:string})=>({id:m?.name}))})}:null
    },
    async()=>{
      const list=await json(send,'http://127.0.0.1:1234/v1/models',timeout)
      return Array.isArray(list?.data)?{kind:'local',product:'lmstudio',label:'LM Studio',endpoint:'http://127.0.0.1:1234/v1',modelCount:list.data.length,models:parseModels('openai-chat',list)}:null
    },
  ]
  const wanted = (['magpie','ollama','lmstudio'] as const).map(p=>products.includes(p))
  const settled = await Promise.allSettled(probes.filter((_,i)=>wanted[i]).map(probe=>probe()))
  return settled.flatMap(r=>r.status==='fulfilled'&&r.value?[r.value]:[])
}
