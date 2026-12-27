import { serveMkv, acknowledge, webmAudio } from './mkv.mjs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, catalogName, selectNetwork } from './config.mjs'
import { stat, open, readFile, readdir, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { discover, upnp } from './dlna.mjs'

const {root,interfaceName}=await loadConfig()
console.log('Папка фильмов — '+root)
const page = await readFile(new URL('./index.html', import.meta.url))
const playerScript = await readFile(new URL('./mkv-player.js', import.meta.url))
const trackScript = await readFile(new URL('./tracks.js', import.meta.url))
const remoteTest = await readFile(new URL('./remote-test.html', import.meta.url))
const formats = new Map(Object.entries({
  mp4:'video/mp4', m4v:'video/mp4', mkv:'video/x-matroska', webm:'video/webm',
  mov:'video/quicktime', avi:'video/x-msvideo', mpg:'video/mpeg', mpeg:'video/mpeg',
  ts:'video/mp2t', m2ts:'video/mp2t'
}))
function hash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0,32)
}
async function catalog(mediaId) {
  const movies=[], folders=[], ids=new Set()
  async function visit(dir) {
    for (const entry of await readdir(dir,{withFileTypes:true})) {
      if (entry.name.startsWith('.')) continue
      const file=path.join(dir,entry.name)
      const name=catalogName(root,file)
      if (entry.isDirectory()) {
        folders.push(name)
        await visit(file)
        continue
      }
      const ext=path.extname(file).slice(1).toLowerCase()
      if (!entry.isFile() || !formats.has(ext)) continue
      const {ino,birthtimeNs,size}=await stat(file,{bigint:true})
      // An in-volume move keeps the file identity and all browser preferences.
      let id=hash(ino+':'+birthtimeNs)
      const legacyId=hash(name)
      if (ids.has(id)) id=legacyId
      ids.add(id)
      const item={id,legacyId,name,size:Number(size),ext,type:formats.get(ext),url:'/video/'+id+'.'+ext}
      if(ext==='webm'&&(!mediaId||mediaId===id||mediaId===legacyId)){
        const audio=await webmAudio(item,file).catch(()=>null)
        if(audio)Object.assign(item,{type:'audio/webm',audio})
      }
      movies.push(item)
    }
  }
  await visit(root)
  // Older TV clients may first load this version after a root movie has moved.
  const counts=new Map()
  for (const {name} of movies) {
    const leaf=path.basename(name)
    counts.set(leaf,(counts.get(leaf)||0)+1)
  }
  for (const movie of movies) {
    const leaf=path.basename(movie.name)
    if (leaf!==movie.name && counts.get(leaf)===1) movie.legacyRootId=hash(leaf)
  }
  const compare=(a,b)=>a.localeCompare(b,'ru',{numeric:true})
  movies.sort((a,b)=>compare(a.name,b.name))
  folders.sort(compare)
  return {movies,folders}
}

async function stream(req,res,item,file) {
  const handle = await open(file)
  let transferred = false
  try {
    const {size} = await handle.stat()
    const headers = {
      'Content-Type':item.type, 'Accept-Ranges':'bytes',
      'transferMode.dlna.org':'Streaming',
      'contentFeatures.dlna.org':'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000'
    }
    let start = 0, end = size-1
    const range = req.headers.range
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
      if (match?.[1]) {
        start = Number(match[1])
        if (match[2]) end = Math.min(end,Number(match[2]))
      } else if (match?.[2]) start = Math.max(0,size-Number(match[2]))
      else start = size
      if (start > end) return res.writeHead(416,{'Content-Range':'bytes */'+size}).end()
      headers['Content-Range'] = 'bytes '+start+'-'+end+'/'+size
    }
    headers['Content-Length'] = end-start+1
    res.writeHead(range ? 206 : 200,headers)
    if (req.method==='HEAD' || !size) return res.end()
    const input = handle.createReadStream({start,end})
    transferred = true
    if(res.destroyed)input.destroy()
    res.on('close',()=>input.destroy())
    input.on('error',()=>res.destroy()).pipe(res)
  } finally {
    if (!transferred) await handle.close()
  }
}

function subnet(nic) {
  const mask = nic.netmask.split('.')
  const parts = nic.address.split('.')
  return ip => ip.split('.').every((v,i)=>(v & mask[i])===(parts[i] & mask[i]))
}
async function serve(req,res,base) {
  res.setHeader('Cache-Control','no-store')
  try {
    const route = req.url.split('?')[0]
    const ack=/^\/stream-ack\/([a-f0-9-]{36})\/(\d{1,15})$/.exec(route)
    if(req.method==='POST'&&ack)return acknowledge(res,ack[1],ack[2])
    if (route.startsWith('/upnp/')) return await upnp(req,res,route,base,catalog)
    if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end()
    if (route==='/') return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page)
    if (route==='/mkv-player.js') return res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'}).end(playerScript)
    if (route==='/tracks.js') return res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'}).end(trackScript)
    if (route==='/test'||route==='/test/') return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(remoteTest)
    if (route==='/catalog') return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(await catalog()))
    if (route==='/movies') return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify((await catalog()).movies))
    const mkv=/^\/mkv\/([0-9a-f]{32})\/(.+)$/.exec(route)
    if (mkv || route.startsWith('/video/')) {
      const mediaId=mkv?mkv[1]:route.slice(7,39)
      const item = (await catalog(mediaId)).movies.find(x=>mkv
        ? (x.id===mkv[1]||x.legacyId===mkv[1]) && (x.ext==='mkv'||x.audio)
        : x.url===route||route==='/video/'+x.legacyId+'.'+x.ext)
      if (item) {
        const file=path.join(root,item.name)
        if(await realpath(file)!==file)return res.writeHead(404).end()
        if(mkv)return await serveMkv(req,res,item,file,mkv[2],stream)
        return await stream(req,res,item,file)
      }
    }
    res.writeHead(404).end()
  } catch (err) {
    console.error(err.message)
    if (!res.headersSent) res.writeHead(err.code==='ENOENT'?404:500)
    res.end()
  }
}

const port = 7777
function listen(host, local, aliases = []) {
  const base = 'http://'+host+':'+port
  const allowed = [host,...aliases].flatMap(h=>[h,h+':'+port])
  const server = http.createServer((req,res)=>{
    if (!local(req.socket.remoteAddress) || (req.headers.host && !allowed.includes(req.headers.host)))
      return res.writeHead(403).end()
    return serve(req,res,base)
  })
  server.on('error',err=>{
    console.error(base,err.message)
    if(host==='127.0.0.1')process.exit(1)
  })
  server.listen(port,host,()=>{
    if (aliases.includes('localhost')) {
      console.log('На компьютере — http://localhost:'+port)
    } else {
      console.log('Для ТВ — '+base)
      discover(host,base,local)
    }
  })
}

listen('127.0.0.1',ip=>ip==='127.0.0.1',['localhost'])
const requested=process.argv[2]||interfaceName
if(requested!=='--local'){
  // At Windows boot DHCP can finish after the scheduled task has started.
  function connectLAN(first){
    const nic=selectNetwork(os.networkInterfaces(),requested)
    if(nic){
      console.log('Сетевой интерфейс — '+nic.name)
      listen(nic.address,subnet(nic))
      return
    }
    if(first)console.log('Жду частный IPv4-адрес ('+requested+'). Проверьте INTERFACE в .config.')
    setTimeout(connectLAN,5000).unref()
  }
  connectLAN(true)
}
