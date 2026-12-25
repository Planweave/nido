import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import net from 'node:net'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import ssh from 'ssh2'
import {fixture,mock,v1Node as node,meta} from './fixture.mjs'
import {Device} from '../../../dist/connect/app/daemon/remote-wire.js'
import {rmSync} from 'node:fs'

// Real SSH on two ephemeral loopback ports. Not a shell, not the system sshd, no account or key files.
test('pinned SSH local forwarding, same device authorization and restore', {timeout:15000},async t=>{
  const f=await fixture(mock([node('制作邀请函')]))
  t.after(()=>{f.close();rmSync(f.dir,{recursive:true,force:true})})
  const {endpoint}=await f.ui.remote({action:'start',address:'127.0.0.1',port:0})
  const {invite}=await f.ui.remote({action:'invite'})
  const d=await Device.join(invite,'电脑')
  await f.ui.remote({action:'approve',id:d.id,write:true})
  await f.ui.confirm(await f.ui.plan('【模拟】邀请函',meta()),meta())
  await f.wait(p=>p.cards.some(c=>c.kind==='signoff'))
  const target=Number(new URL(endpoint).port),host='127.0.0.1'
  const hostKey=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs1',format:'pem'})
  const pin=ssh.utils.parseKey(hostKey).getPublicSSH(),password=randomBytes(32).toString('hex')
  const sshd=new ssh.Server({hostKeys:[hostKey]},conn=>{
    conn.on('authentication',ctx=>ctx.method==='password' && ctx.password===password?ctx.accept():ctx.reject())
    conn.on('tcpip',(accept,reject,info)=>{
      if(info.destIP!==host || info.destPort!==target)return reject()
      const channel=accept(),socket=net.connect(target,host)
      channel.on('close',()=>socket.destroy());socket.on('error',()=>channel.destroy())
      channel.pipe(socket).pipe(channel)
    })
  })
  sshd.listen(0,host);await once(sshd,'listening');t.after(()=>sshd.close())
  const client=new ssh.Client()
  client.connect({host,port:sshd.address().port,username:'fixture',password,hostVerifier:key=>key.equals(pin)})
  t.after(()=>client.end());await once(client,'ready')
  const tunnel=net.createServer(socket=>client.forwardOut(host,0,host,target,(err,stream)=>{
    if(err)return socket.destroy()
    stream.pipe(socket).pipe(stream);socket.on('close',()=>stream.destroy());stream.on('close',()=>socket.destroy())
  }))
  tunnel.listen(0,host);await once(tunnel,'listening');t.after(()=>tunnel.close())
  await assert.rejects(d.switchTo('ssh','http://192.168.1.30:47800'),/LOOPBACK_ONLY|INVALID_ENDPOINT/)
  const view=await d.switchTo('ssh','http://127.0.0.1:'+tunnel.address().port)
  await d.act({...view.plans[0].items[0].ref,action:'sign'})
  assert.equal((await f.read()).stage,'signed')
  await d.restore();assert.equal(d.endpoint,endpoint)
  assert.equal((await d.read()).plans[0].items.length,0)
})
