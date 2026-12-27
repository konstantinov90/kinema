import dgram from 'node:dgram'
import {createHash} from 'node:crypto'
import {posix as path} from 'node:path'
import os from 'node:os'


const uuid='uuid:c7f811b0-4ba7-4e31-b17c-ad0175306173'
const device='urn:schemas-upnp-org:device:MediaServer:1'
const services=['ContentDirectory','ConnectionManager']
const urn=s=>'urn:schemas-upnp-org:service:'+s+':1'
const group='239.255.255.250'
const name='Домашнее кино'
const xml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const protocol=type=>'http-get:*:'+type+':*'

export function discover(host,base,local) {
  const socket=dgram.createSocket({type:'udp4',reuseAddr:true})
  const targets=['upnp:rootdevice',uuid,device,...services.map(urn)]
  let timer
  function fail(err) {
    console.warn('DLNA недоступен:',err.message)
    clearInterval(timer)
    try {socket.close()} catch {}
  }
  socket.on('error',fail)
  function send(target,peer) {
    const lines=peer ? ['HTTP/1.1 200 OK','EXT:','ST: '+target] :
      ['NOTIFY * HTTP/1.1','HOST: '+group+':1900','NT: '+target,'NTS: ssdp:alive']
    lines.push('CACHE-CONTROL: max-age=900','LOCATION: '+base+'/upnp/device.xml',
      `SERVER: ${os.type()}/${os.release()} UPnP/1.0 HomeCinema/1.0`,'USN: '+uuid+(target===uuid?'':'::'+target),'','')
    socket.send(lines.join('\r\n'),peer?.port||1900,peer?.address||group)
  }
  socket.on('message',(buf,peer)=>{
    if (!local(peer.address) || buf.length>4096) return
    const msg=buf.toString()
    if (!msg.startsWith('M-SEARCH ') || !/ssdp:discover/i.test(msg)) return
    const st=msg.match(/^ST:\s*([^\s]+)/im)?.[1]
    for (const t of targets) if (st==='ssdp:all'||st===t) send(t,peer)
  })
  socket.bind(1900,()=>{
    try {
      socket.setMulticastInterface(host)
      socket.setMulticastTTL(1)
      socket.addMembership(group,host)
      const announce=()=>targets.forEach(t=>send(t))
      announce()
      timer=setInterval(announce,420000)
      console.log('DLNA — '+name)
    } catch (err) {fail(err)}
  })
}

function description() {
  const list=services.map(s=>`<service><serviceType>${urn(s)}</serviceType><serviceId>urn:upnp-org:serviceId:${s}</serviceId><SCPDURL>/upnp/${s}.xml</SCPDURL><controlURL>/upnp/${s}</controlURL><eventSubURL>/upnp/events</eventSubURL></service>`).join('')
  return `<root xmlns="urn:schemas-upnp-org:device-1-0"><specVersion><major>1</major><minor>0</minor></specVersion><device><deviceType>${device}</deviceType><friendlyName>${name}</friendlyName><manufacturer>Home</manufacturer><modelName>Home Cinema</modelName><UDN>${uuid}</UDN><serviceList>${list}</serviceList></device></root>`
}
const actions={
  ContentDirectory:{
    Browse:['ObjectID BrowseFlag Filter StartingIndex RequestedCount SortCriteria','Result NumberReturned TotalMatches UpdateID'],
    GetSystemUpdateID:['','Id'], GetSortCapabilities:['','SortCaps'], GetSearchCapabilities:['','SearchCaps']
  },
  ConnectionManager:{GetProtocolInfo:['','Source Sink'],GetCurrentConnectionIDs:['','ConnectionIDs']}
}
function schema(service) {
  const vars=new Set()
  const list=Object.entries(actions[service]).map(([action,args])=>{
    const params=args.map((names,i)=>names.split(' ').filter(Boolean).map(key=>{
      vars.add(key)
      return `<argument><name>${key}</name><direction>${i?'out':'in'}</direction><relatedStateVariable>${key}</relatedStateVariable></argument>`
    }).join('')).join('')
    return `<action><name>${action}</name><argumentList>${params}</argumentList></action>`
  }).join('')
  const states=[...vars].map(key=>{
    const type=['StartingIndex','RequestedCount','NumberReturned','TotalMatches','UpdateID','Id'].includes(key)?'ui4':'string'
    return `<stateVariable sendEvents="no"><name>${key}</name><dataType>${type}</dataType></stateVariable>`
  }).join('')
  return `<scpd xmlns="urn:schemas-upnp-org:service-1-0"><specVersion><major>1</major><minor>0</minor></specVersion><actionList>${list}</actionList><serviceStateTable>${states}</serviceStateTable></scpd>`
}
function browse(body,base,{folders,movies}) {
  const get=key=>body.match(new RegExp('<(?:[\\w-]+:)?'+key+'[^>]*>([^<]*)<'))?.[1].trim()
  const id=get('ObjectID')||'0'
  const metadata=get('BrowseFlag')==='BrowseMetadata'
  const root={id:'0',parentID:'-1',title:name,children:[]}
  const objects=new Map([['0',root]]), dirs=new Map([['.',root]])
  for (const dir of folders) {
    const folder={id:'f'+createHash('sha256').update(dir).digest('hex').slice(0,32),
      title:path.basename(dir),children:[]}
    dirs.set(dir,folder)
    objects.set(folder.id,folder)
  }
  for (const entry of [...folders,...movies]) {
    const file=typeof entry==='string'?entry:entry.name
    const parent=dirs.get(path.dirname(file))
    const item=typeof entry==='string'?dirs.get(file):{...entry,title:path.basename(file)}
    item.parentID=parent.id
    parent.children.push(item)
    objects.set(item.id,item)
  }
  const object=objects.get(id)
  const items=metadata&&object?[object]:object?.children||[]
  const total=items.length
  const start=Number(get('StartingIndex'))||0
  const subset=items.slice(start,start+(Number(get('RequestedCount'))||total))
  const count=subset.length
  const result=subset.map(item=>{
    const attrs=`id="${item.id}" parentID="${item.parentID}" restricted="1"`
    const title=`<dc:title>${xml(item.title)}</dc:title>`
    if(item.children)return `<container ${attrs} childCount="${item.children.length}">${title}<upnp:class>object.container.storageFolder</upnp:class></container>`
    const kind=item.audio?'audioItem.musicTrack':'videoItem'
    return `<item ${attrs}>${title}<upnp:class>object.item.${kind}</upnp:class><res protocolInfo="${protocol(item.type)}" size="${item.size}">${base+item.url}</res></item>`
  }).join('')
  const didl=`<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">${result}</DIDL-Lite>`
  return {Result:didl,NumberReturned:count,TotalMatches:total,UpdateID:1}
}
export async function upnp(req,res,route,base,catalog) {
  function reply(value) {
    const data='<?xml version="1.0" encoding="utf-8"?>'+value
    res.writeHead(200,{'Content-Type':'text/xml; charset="utf-8"','Content-Length':Buffer.byteLength(data)}).end(data)
  }
  if (route==='/upnp/device.xml') return reply(description())
  const service=services.find(s=>route==='/upnp/'+s || route==='/upnp/'+s+'.xml')
  if (!service) return res.writeHead(404).end()
  if (route.endsWith('.xml')) return reply(schema(service))
  const action=req.headers.soapaction?.match(/#(\w+)/)?.[1]
  if (req.method!=='POST'||!Object.hasOwn(actions[service],action)) return res.writeHead(400).end()
  let body=''
  for await (const chunk of req) {
    body+=chunk
    if (body.length>65536) return res.writeHead(413).end()
  }
  const values={GetSystemUpdateID:{Id:1},GetSortCapabilities:{SortCaps:''},GetSearchCapabilities:{SearchCaps:''},GetCurrentConnectionIDs:{ConnectionIDs:'0'}}
  if (action==='Browse') values.Browse=browse(body,base,await catalog())
  if (action==='GetProtocolInfo') values.GetProtocolInfo={Source:[...new Set((await catalog()).movies.map(x=>protocol(x.type)))].join(','),Sink:''}
  const fields=Object.entries(values[action]).map(([key,v])=>'<'+key+'>'+xml(v)+'</'+key+'>').join('')
  reply(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action}Response xmlns:u="${urn(service)}">${fields}</u:${action}Response></s:Body></s:Envelope>`)
}
