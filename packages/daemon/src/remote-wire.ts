// Shared by the trusted browser client and the host. No desktop bearer crosses this boundary.
import { CompactEncrypt, CompactSign, compactDecrypt, compactVerify, exportJWK, generateKeyPair,
  importJWK, base64url, type JWK } from './vendor/jose.js'

const enc = new TextEncoder(), dec = new TextDecoder()
const alg = 'ECDH-ES', sig = 'ES256', cipher = 'A256GCM'
const bytes = (value: unknown) => enc.encode(JSON.stringify(value))
export function requireRemote(ok: unknown, code = 'DENIED'): asserts ok {
  if (!ok) throw Error(code)
}
export type Peer = { sign: JWK; box: JWK }
export type Keys = { peer: Peer; sign: CryptoKey; box: CryptoKey }
export async function newKeys(extractable = false): Promise<Keys> {
  const sign = await generateKeyPair(sig, { extractable }), box = await generateKeyPair(alg, { extractable })
  return { sign: sign.privateKey, box: box.privateKey,
    peer: { sign: await exportJWK(sign.publicKey), box: await exportJWK(box.publicKey) } }
}
export async function fingerprint(peer: Peer) {
  for (const key of [peer.sign,peer.box]) requireRemote(key.kty==='EC' && key.crv==='P-256' &&
    !key.d && [key.x,key.y].every(c=>typeof c==='string' && /^[\w-]{43}$/.test(c)))
  return base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes([
    peer.sign.x,peer.sign.y,peer.box.x,peer.box.y,
  ]))))
}
export async function seal(self: Keys, to: Peer, data: unknown) {
  const signed = await new CompactSign(bytes({ to:await fingerprint(to), at:Date.now(), data }))
    .setProtectedHeader({alg:sig,typ:'nido-1',jwk:self.peer.sign}).sign(self.sign)
  return new CompactEncrypt(bytes({signed,peer:self.peer})).setProtectedHeader({alg,enc:cipher})
    .encrypt(await importJWK(to.box,alg))
}
export async function open(self: Keys, frame: string) {
  requireRemote(frame.length<=524288)
  const {plaintext}=await compactDecrypt(frame,self.box,{keyManagementAlgorithms:[alg],contentEncryptionAlgorithms:[cipher]})
  const {signed,peer}=JSON.parse(dec.decode(plaintext)) as {signed:string;peer:Peer}
  const id=await fingerprint(peer)
  const {payload,protectedHeader}=await compactVerify(signed,await importJWK(peer.sign,sig),{algorithms:[sig]})
  const {to,at,data}=JSON.parse(dec.decode(payload))
  requireRemote(protectedHeader.typ==='nido-1' && to===await fingerprint(self.peer) && data.sender===id &&
    Number.isSafeInteger(at) && Math.abs(Date.now()-at)<60000)
  return {id,peer,data}
}
export function endpoint(value:string,mode='direct') {
  const u=new URL(value)
  requireRemote(value===u.origin && (u.protocol==='https:' || u.protocol==='http:' &&
    (u.hostname==='127.0.0.1' || mode==='direct' && privateIPv4(u.hostname))), 'INVALID_ENDPOINT')
  requireRemote(mode!=='ssh' || u.hostname==='127.0.0.1','LOOPBACK_ONLY')
  return value
}
export function privateIPv4(value:string) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(value) || value.split('.').some(x=>String(+x)!==x || +x>255)) return false
  const [a,b]=value.split('.').map(Number)
  return a===10 || a===192 && b===168 || a===172 && b!>=16 && b!<=31 || a===100 && b!>=64 && b!<=127
}
export type Route = 'direct'|'ssh'|'relay'
export type SavedDevice = {keys:Keys;host:Peer;id:string;endpoint:string;original:string;mode:Route}
export class Device {
  constructor(readonly saved:SavedDevice) {}
  get id(){return this.saved.id}
  get endpoint(){return this.saved.endpoint}
  static async join(invite:string,name:string) {
    const {host,url,token,mode}=JSON.parse(dec.decode(base64url.decode(invite)))
    const keys=await newKeys()
    const d=new Device({keys,id:await fingerprint(keys.peer),host,endpoint:endpoint(url,mode),original:url,mode})
    await d.call({op:'join',name,token})
    return d
  }
  private async call(body:object,url=this.endpoint) {
    const nonce=crypto.randomUUID(), {keys,host}=this.saved
    const request=await seal(keys,host,{...body,sender:this.id,nonce})
    const res=await fetch(url+'/exchange',{method:'POST',body:request,credentials:'omit',redirect:'error',
      referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(15000)})
    requireRemote(res.ok,'OFFLINE')
    const {id,data}=await open(keys,await res.text())
    requireRemote(id===await fingerprint(host) && data.reply===nonce,'WRONG_HOST')
    requireRemote(!data.error,data.error)
    return data.result
  }
  read(){return this.call({op:'read'})}
  async act(input:object){
    await this.call({op:'act',input})
    return this.read() // never acknowledge a disconnected or unverified write
  }
  async switchTo(mode:Route,url:string) {
    const result=await this.call({op:'read'},endpoint(url,mode))
    this.saved.endpoint=url
    this.saved.mode=mode
    return result
  }
  restore(){return this.switchTo('direct',this.saved.original)}
}
