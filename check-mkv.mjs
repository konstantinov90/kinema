// Run beside the server on this computer. The temporary MKV is visible during the test.
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import path from 'node:path'
import {loadConfig} from './config.mjs'
import {setTimeout as wait} from 'node:timers/promises'

const run=promisify(execFile)
const base='http://127.0.0.1:7777'
const dir=await mkdtemp(path.join((await loadConfig()).root,'Test-MKV-'))
const name='Проверка.mkv'
try{
  const sub=path.join(dir,'sample.srt')
  await writeFile(sub,'1\n00:00:00,000 --> 00:00:01,500\nПривет!\n\n2\n00:00:04,000 --> 00:00:05,500\nПосле перемотки\n')
  await run('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=320x180:d=6',
    '-f','lavfi','-i','sine=f=440:d=6','-f','lavfi','-i','sine=f=880:d=6','-i',sub,
    '-map','0:v','-map','1:a','-map','2:a','-map','3:s','-c:v','libx264','-g','25',
    '-b:v','10M','-minrate','10M','-maxrate','10M','-bufsize','2M','-x264-params','nal-hrd=cbr','-c:a','ac3','-c:s','srt',
    '-metadata:s:a:0','language=rus','-metadata:s:a:1','language=eng',path.join(dir,name)])
  const items=await (await fetch(base+'/movies')).json()
  const item=items.find(x=>x.name===path.basename(dir)+'/'+name)
  assert.ok(item)
  const endpoint=base+'/mkv/'+item.id
  const tracks=await (await fetch(endpoint+'/tracks')).json()
  assert.deepEqual(tracks.audio.map(t=>t.language),['rus','eng'])
  assert.equal(tracks.subtitles[0].supported,true)
  assert.equal((await fetch(endpoint+'/prepare/99.mp4')).status,404)
  async function prepare(track){
    for(let i=0;i<100;i++){
      const res=await fetch(endpoint+'/prepare/'+track)
      const result=await res.json()
      if(res.status===200)return base+result.url
      assert.equal(res.status,202,result.error)
      await wait(150)
    }
    assert.fail('FFmpeg timeout')
  }
  assert.equal((await fetch(endpoint+'/stream/99.mp4/0')).status,404)
  assert.equal((await fetch(endpoint+'/stream/1.mp4/900')).status,416)
  // Cross the server's 6 MiB window, as Firefox does after a pause.
  const paced=await fetch(endpoint+'/stream/'+tracks.audio[0].index+'.mp4/0',{
    headers:{'X-Stream-Window':'1'},signal:AbortSignal.timeout(15000)
  })
  const token=paced.headers.get('x-stream-id')
  assert.ok(token)
  let received=0,ack=0
  for await(const part of paced.body){
    received+=part.length
    if(received-ack>=2*1024*1024){
      const response=await fetch(base+'/stream-ack/'+token+'/'+received,{method:'POST'})
      assert.equal(response.status,204)
      ack=received
    }
  }
  assert.ok(received>6*1024*1024)
  const sounds=[]
  for(const t of tracks.audio){
    const live=endpoint+'/stream/'+t.index+'.mp4/'
    const response=await fetch(live+'4')
    assert.equal(response.status,200)
    const start=Number(response.headers.get('x-media-start'))
    assert.ok(start>0&&start<=4)
    const fragment=Buffer.from(await response.arrayBuffer())
    assert.ok(fragment.includes('moof')&&fragment.includes('mdat'))
    const decoded=await run('ffmpeg',['-v','error','-i',live+'0','-map','0:a','-f','hash','-'])
    sounds.push(decoded.stdout)
    const url=await prepare(t.index+'.mp4')
    const part=await fetch(url,{headers:{Range:'bytes=0-63'}})
    assert.equal(part.status,206)
    assert.equal((await part.arrayBuffer()).byteLength,64)
    const {stdout}=await run('ffprobe',['-v','error','-show_entries','stream=codec_name','-of','json',url])
    assert.deepEqual(JSON.parse(stdout).streams.map(s=>s.codec_name),['h264','aac'])

  }
  assert.notEqual(sounds[0],sounds[1])
  const subUrl=endpoint+'/stream/'+tracks.subtitles[0].index+'.vtt/'
  assert.equal((await fetch(subUrl+'900')).status,416)
  assert.equal((await fetch(endpoint+'/stream/1.vtt/0')).status,404)
  const first=await fetch(subUrl+'0')
  assert.match(first.headers.get('content-type'),/^text\/vtt/)
  assert.equal(Number(first.headers.get('x-caption-end')),tracks.duration)
  assert.match(await first.text(),/^WEBVTT[\s\S]*Привет!/)
  const afterSeek=await (await fetch(subUrl+'3')).text()
  assert.doesNotMatch(afterSeek,/Привет!/)
  assert.match(afterSeek,/00:04\.\d+ --> [^\n]+\nПосле перемотки/)
  const captions=await fetch(await prepare(tracks.subtitles[0].index+'.vtt'))
  assert.match(captions.headers.get('content-type'),/^text\/vtt/)
  assert.match(await captions.text(),/^WEBVTT[\s\S]*Привет!/)
  console.log('MKV: metadata, streaming, seek, track validation, range, two different AAC streams, WebVTT OK')
}finally{
  await rm(dir,{recursive:true,force:true})
}
