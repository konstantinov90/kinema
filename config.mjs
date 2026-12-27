import path from 'node:path'
import {constants} from 'node:fs'
import {copyFile, lstat, mkdir, readFile, realpath} from 'node:fs/promises'

// Paths are literal, including Windows backslashes, spaces and # characters.
export async function loadConfig(directory=import.meta.dirname) {
  const file=path.join(directory,'.config')
  try {
    await copyFile(path.join(directory,'.config.example'),file,constants.COPYFILE_EXCL)
  } catch (error) {
    if(error.code!=='EEXIST')throw error
  }
  const settings=new Map()
  for(const raw of (await readFile(file,'utf8')).split(/\r?\n/)){
    const line=raw.trim()
    if(!line||line.startsWith('#'))continue
    const match=/^(MOVIES_DIR|INTERFACE)\s*=\s*(.*)$/.exec(line)
    if(!match||settings.has(match[1]))throw Error('Проверьте строки MOVIES_DIR и INTERFACE в '+file)
    const value=match[2].replace(/^"(.*)"$/,'$1')
    if(!value.trim())throw Error('Пустое значение '+match[1]+' в '+file)
    settings.set(match[1],value)
  }
  const folder=settings.get('MOVIES_DIR')
  if(!folder)throw Error('Укажите MOVIES_DIR в '+file)
  const root=path.resolve(directory,folder)
  if(root===path.parse(root).root||root===directory||directory.startsWith(root+path.sep))
    throw Error('Укажите в MOVIES_DIR отдельную папку фильмов в '+file)
  if(root===path.join(directory,'movies'))await mkdir(root,{recursive:true})
  const info=await lstat(root).catch(error=>{
    if(error.code==='ENOENT')throw Error('Папка не найдена. Проверьте MOVIES_DIR в '+file+' — '+root)
    throw error
  })
  if(!info.isDirectory())throw Error('MOVIES_DIR должна указывать на обычную папку — '+root)
  return {root:await realpath(root),interfaceName:settings.get('INTERFACE')||'auto'}
}

export function catalogName(root,file,paths=path){
  return paths.relative(root,file).split(paths.sep).join('/')
}

export function selectNetwork(networks,requested){
  if(requested==='--local')return
  const auto=requested==='auto'
  const candidates=[]
  for(const [name,addresses] of Object.entries(networks)){
    if(!auto&&name!==requested)continue
    if(auto&&/^(utun|tun|tap|wg|docker|br-|veth|vEthernet|vmnet|vbox|tailscale|zerotier)|VPN|VirtualBox|VMware|WireGuard|loopback/i.test(name))continue
    const nic=addresses?.find(n=>!n.internal&&n.family==='IPv4'&&
      /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address))
    if(nic)candidates.push({...nic,name})
  }
  return candidates.find(n=>/^(en0|Ethernet|Wi-Fi|Беспроводная сеть)$/i.test(n.name))||candidates[0]
}
