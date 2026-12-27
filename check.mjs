import {writeFile,unlink} from 'node:fs/promises'
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import path from 'node:path'
import {loadConfig} from './config.mjs'
const host=process.argv[2]
const base='http://'+host+':7777'
const name='Проверка & '+Date.now()+'.mp4'
const file=path.join((await loadConfig()).root,name)
await writeFile(file,'0123456789',{flag:'wx'})
try {
  assert.match(await (await fetch(base)).text(),/Домашнее кино/)
  const list=await (await fetch(base+'/movies')).json()
  const url=base+list.find(x=>x.name===name).url
  for (const [range,status,data] of [['',200,'0123456789'],['bytes=2-4',206,'234'],['bytes=6-',206,'6789'],['bytes=-3',206,'789'],['bytes=10-',416,'']]) {
    const r=await fetch(url,{headers:range?{range}:{}})
    assert.equal(r.status,status)
    assert.equal(await r.text(),data)
  }
  assert.equal((await fetch(url,{method:'HEAD'})).headers.get('content-length'),'10')
  console.log('HTTP OK')
  const description=await (await fetch(base+'/upnp/device.xml')).text()
  assert.match(description,/MediaServer:1/)
  const browse=await fetch(base+'/upnp/ContentDirectory',{method:'POST',headers:{SOAPAction:'"urn:schemas-upnp-org:service:ContentDirectory:1#Browse"'},body:'<ObjectID>0</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag>'})
  assert.ok((await browse.text()).includes(url))
  console.log('Browse OK')
  const socket=dgram.createSocket('udp4')
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('SSDP timeout')),3000)
      socket.on('message',buf=>{
        if(buf.toString().includes(base+'/upnp/device.xml')){clearTimeout(timer);resolve()}
      })
      socket.bind(0,host,()=>{
        socket.setMulticastInterface(host)
        socket.send('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:schemas-upnp-org:device:MediaServer:1\r\n\r\n',1900,'239.255.255.250')
      })
    })
    console.log('SSDP OK')
  } finally {socket.close()}
} finally {await unlink(file)}
