import assert from 'node:assert/strict'
import {copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {catalogName, loadConfig, selectNetwork} from './config.mjs'

const tmp=await mkdtemp(path.join(os.tmpdir(),'kinema-'))
try{
  const file=path.join(tmp,'.config')
  await copyFile(new URL('./.config.example',import.meta.url),file+'.example')
  const defaults=await loadConfig(tmp)
  assert.equal(defaults.root,await realpath(path.join(tmp,'movies')))
  assert.equal(defaults.interfaceName,'auto')
  const name='Мои фильмы #1'
  await mkdir(path.join(tmp,name))
  const root=await realpath(path.join(tmp,name))
  const custom='\uFEFF# comment\r\nMOVIES_DIR = "'+name+'"\r\nINTERFACE=Wi-Fi\r\n'
  await writeFile(file,custom)
  assert.deepEqual(await loadConfig(tmp),{root,interfaceName:'Wi-Fi'})
  assert.equal(await readFile(file,'utf8'),custom)
  await writeFile(file,'MOVIES_DIR='+root)
  assert.equal((await loadConfig(tmp)).root,root)
  for(const value of ['','.', 'missing','movies\nMOVIES_DIR=movies']){
    await writeFile(file,'MOVIES_DIR='+value)
    await assert.rejects(loadConfig(tmp),/MOVIES_DIR/)
  }
}finally{
  await rm(tmp,{recursive:true,force:true})
}
assert.equal(catalogName('D:\\Video','D:\\Video\\Сезон 1\\Серия 1.mkv',path.win32),'Сезон 1/Серия 1.mkv')
const lan=address=>[{address,family:'IPv4',internal:false}]
const networks={utun1:lan('10.0.0.1'),'vEthernet (WSL)':lan('172.21.1.1'),en0:lan('169.254.0.1'),
  'Wi-Fi':lan('192.168.1.100'),Ethernet:lan('10.1.1.1')}
assert.equal(selectNetwork(networks,'auto').name,'Wi-Fi')
assert.equal(selectNetwork(networks,'Ethernet').address,'10.1.1.1')
assert.equal(selectNetwork(networks,'--local'),undefined)
assert.equal(selectNetwork(networks,'missing'),undefined)
assert.equal(selectNetwork({en0:lan('8.8.8.8'),utun1:lan('10.1.1.1')},'auto'),undefined)
console.log('Config, Windows paths and network selection OK')
