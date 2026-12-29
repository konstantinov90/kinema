import {execFile, spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {Transform} from 'node:stream'
import {promisify} from 'node:util'
import {mkdtemp, stat, statfs, unlink} from 'node:fs/promises'
import {rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'

const run=promisify(execFile)
const cache=await mkdtemp(path.join(tmpdir(),'streams-mkv-'))
const live=new Set()
const jobs=new Map()
const probes=new Map()
const textCodecs=new Set(['subrip','ass','ssa','webvtt','text','mov_text'])
const input=file=>['-protocol_whitelist','file','-f','matroska','-i',file]

process.on('exit',()=>{
  for(const child of live)child.kill('SIGKILL')
  for(const job of jobs.values())job.child?.kill()
  rmSync(cache,{recursive:true,force:true})
})
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>process.exit(0))

async function probe(file){
  const {stdout}=await run('ffprobe',['-v','error',...input(file),'-show_streams','-show_format','-of','json'],
    {timeout:30000,maxBuffer:4*1024*1024})
  const {streams,format}=JSON.parse(stdout)
  const video=streams.find(s=>s.codec_type==='video'&&!s.disposition.attached_pic)
  if(!video&&(!/\.webm$/i.test(file)||!streams.some(s=>s.codec_type==='audio')))throw Error('Missing video')
  function tracks(type){
    return streams.filter(s=>s.codec_type===type).map(s=>({
      index:s.index,codec:s.codec_name,language:s.tags?.language||'und',
      title:s.tags?.title||'',default:!!s.disposition.default,
      original:!!s.disposition.original,commentary:!!s.disposition.comment,
      audioDescription:!!s.disposition.visual_impaired||!!s.disposition.descriptions,
      forced:!!s.disposition.forced,hearingImpaired:!!s.disposition.hearing_impaired,
      supported:type==='audio'||textCodecs.has(s.codec_name)
    }))
  }
  return {
    audio:tracks('audio'),subtitles:tracks('subtitle'),duration:Number(format.duration)||0,
    video:video?.index??null,copy:video?.codec_name==='h264'&&['yuv420p','yuvj420p'].includes(video.pix_fmt)
  }
}

async function metadata(item,file){
  const info=await stat(file)
  const version=[item.id,info.size,info.mtimeMs,info.ino].join('-')
  if(!probes.has(version)){
    if(probes.size>=64)probes.delete(probes.keys().next().value)
    probes.set(version,probe(file).catch(err=>{probes.delete(version);throw err}))
  }
  return {version,size:info.size,tracks:await probes.get(version)}
}

export async function webmAudio(item,file){
  const {tracks}=await metadata(item,file)
  if(tracks.video!==null)return null
  const track=tracks.audio.find(t=>t.default)||tracks.audio[0]
  return {index:track.index,codec:track.codec}
}

function json(res,status,body){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(body))
}

function movieArgs(tracks,index){
  const args=[]
  if(tracks.video===null)return ['-map','0:'+index,'-c:a','aac','-ac','2','-b:a','192k']
  args.push('-map','0:'+tracks.video)
  if(index!==-1)args.push('-map','0:'+index,'-c:a','aac','-ac','2','-b:a','192k')
  if(tracks.copy)args.push('-c:v','copy')
  else args.push('-c:v','libx264','-preset','veryfast','-crf','20','-pix_fmt','yuv420p',
    '-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-threads','4','-g','60')
  return args
}

// Firefox can drain an entire response into Fetch while the player is paused.
// Bound unconsumed bytes even when TCP backpressure is not propagated.
const windows=new Map()
function pacedOutput(res){
  const token=randomUUID()
  const limit=6*1024*1024
  let sent=0, consumed=0, resume
  const gate=new Transform({
    transform(chunk,encoding,done){
      sent+=chunk.length
      this.push(chunk)
      if(sent-consumed>=limit)resume=done
      else done()
    }
  })
  windows.set(token,bytes=>{
    if(bytes<=consumed||bytes>sent)return
    consumed=bytes
    if(resume&&sent-consumed<limit){
      const done=resume
      resume=null
      done()
    }
  })
  res.setHeader('X-Stream-Id',token)
  res.once('close',()=>{
    windows.delete(token)
    gate.destroy()
  })
  return gate
}
export function acknowledge(res,token,bytes){
  windows.get(token)?.(Number(bytes))
  res.writeHead(204).end()
}

// FFmpeg seeks to the preceding Matroska cue when copying H.264. Return
// its real timestamp so MSE can place these fragments on the movie timeline.
async function streamMovie(req,res,file,tracks,index,seconds){
  if(!tracks.duration||seconds>=tracks.duration)return res.writeHead(416).end()
  const at=Math.max(0,Math.floor(seconds)-1)
  let origin=at
  const seek=['-ss',String(at)]
  if(at&&tracks.copy){
    const {stdout}=await run('ffprobe',['-v','error','-select_streams',String(tracks.video),
      '-read_intervals',at+'%+#1','-show_entries','packet=pts_time','-of','csv=p=0',...input(file)],
      {timeout:15000})
    const first=parseFloat(stdout)
    if(!Number.isFinite(first)||first<0||first>seconds)throw Error('Missing MKV cue')
    origin=first
    seek.push('-noaccurate_seek')
  }
  if(res.destroyed)return
  if(live.size>=6)return res.writeHead(503).end()
  res.setHeader('Content-Type','video/mp4')
  res.setHeader('X-Media-Start',String(origin))
  if(req.method==='HEAD')return res.end()
  const child=spawn('ffmpeg',['-nostdin','-v','error',...seek,...input(file),
    ...movieArgs(tracks,index),'-map_chapters','-1','-map_metadata','-1',
    '-output_ts_offset',String(at-origin),'-avoid_negative_ts','disabled',
    '-movflags','+delay_moov+default_base_moof+frag_keyframe+skip_trailer',
    '-f','mp4','pipe:1'],{stdio:['ignore','pipe','pipe']})
  live.add(child)
  let error=''
  child.stderr.on('data',data=>{error=(error+data).slice(-600)})
  child.on('error',err=>{error=err.message})
  res.once('close',()=>{
    child.stdout.destroy()
    if(child.exitCode===null)child.kill('SIGKILL')
  })
  if(req.headers['x-stream-window']==='1'){
    child.stdout.pipe(pacedOutput(res)).pipe(res)
  }else child.stdout.pipe(res)
  child.once('close',code=>{
    live.delete(child)
    if(res.destroyed||code===0)return
    console.warn('MKV stream:',error)
    if(res.headersSent)res.destroy()
    else res.writeHead(500).end()
  })
}

// Keep absolute timestamps across windows. Flush each cue as it is decoded.
function streamCaptions(req,res,file,tracks,index,start){
  if(start>=tracks.duration)return res.writeHead(416).end()
  if(res.destroyed)return
  if(live.size>=6)return res.writeHead(503).end()
  const end=Math.min(start+120,tracks.duration)
  res.setHeader('Content-Type','text/vtt; charset=utf-8')
  res.setHeader('X-Caption-End',String(end))
  if(req.method==='HEAD')return res.end()
  const child=spawn('ffmpeg',['-nostdin','-v','error','-ss',String(start),'-copyts','-start_at_zero',
    ...input(file),'-map','0:'+index,'-to',String(end),'-c:s','webvtt',
    '-flush_packets','1','-f','webvtt','pipe:1'],{stdio:['ignore','pipe','ignore']})
  live.add(child)
  child.stdout.pipe(res,{end:false})
  res.once('close',()=>{
    if(child.exitCode===null)child.kill('SIGKILL')
  })
  child.on('error',err=>console.warn('Subtitle stream:',err.message))
  child.once('close',code=>{
    live.delete(child)
    if(res.destroyed)return
    if(code===0)res.end()
    else if(!res.headersSent)res.writeHead(500).end()
    else res.destroy()
  })
}

function startJob(id,file,tracks,index,subtitle){
  const output=path.join(cache,id)
  const args=['-nostdin','-v','error','-progress','pipe:1',...input(file)]
  if(subtitle){
    args.push('-map','0:'+index,'-c:s','webvtt')
  }else{
    args.push(...movieArgs(tracks,index))
    args.push('-movflags','+faststart')
  }
  args.push('-map_metadata','-1','-map_chapters','-1','-y',output)
  const child=spawn('ffmpeg',args,{stdio:['ignore','pipe','pipe']})
  const job={output,child,progress:0,used:Date.now(),subtitle}
  jobs.set(id,job)
  let error=''
  child.stderr.on('data',data=>{error=(error+data).slice(-600)})
  child.stdout.on('data',data=>{
    const time=/out_time_us=(\d+)/.exec(data)
    if(time&&tracks.duration)job.progress=Math.min(99,Math.floor(Number(time[1])/10000/tracks.duration))
  })
  child.on('error',err=>{error=err.message})
  child.on('close',code=>{
    job.child=null
    if(code===0){job.ready=true;return}
    if(!job.cancelled)console.warn('FFmpeg:',error)
    job.failed=true
    unlink(output).catch(()=>{})
  })
  return job
}

// A player polls while preparing. Stop work abandoned by a channel change.
setInterval(()=>{
  for(const [id,job] of jobs){
    if(job.child&&!job.subtitle){
      statfs(cache).then(disk=>{
        if(disk.bavail*disk.bsize<512*1024**2)job.child?.kill()
      }).catch(()=>{})
    }
    if(Date.now()-job.used<30000)continue
    if(job.child){
      job.cancelled=true
      job.child.kill()
    }else if(job.failed)jobs.delete(id)
  }
},5000).unref()

export async function serveMkv(req,res,item,file,action,stream){
  const {version,size,tracks}=await metadata(item,file)
  if(action==='tracks')return json(res,200,tracks)
  const match=/^(prepare|media|stream)\/(-?\d+)\.(mp4|vtt)(?:\/(\d{1,8}))?$/.exec(action)
  if(!match)return res.writeHead(404).end()
  const index=Number(match[2]),subtitle=match[3]==='vtt'
  if(tracks.video===null&&(subtitle||match[1]==='stream'))return res.writeHead(404).end()
  const choices=subtitle?tracks.subtitles:tracks.audio
  if(!choices.some(t=>t.index===index&&t.supported)&&!(index===-1&&!subtitle&&!choices.length))
    return res.writeHead(404).end()
  if(match[1]==='stream'&&match[4]){
    const send=subtitle?streamCaptions:streamMovie
    return send(req,res,file,tracks,index,Number(match[4]))
  }
  if(match[1]==='stream'||match[4])return res.writeHead(404).end()
  const id=version+'-'+index+'.'+match[3]
  if(match[1]==='media'){
    const job=jobs.get(id)
    if(!job?.ready)return res.writeHead(404).end()
    job.used=Date.now()
    const type=subtitle?'text/vtt; charset=utf-8':tracks.video===null?'audio/mp4':'video/mp4'
    return stream(req,res,{type},job.output)
  }
  if(!jobs.has(id)&&!subtitle){
    const disk=await statfs(cache)
    if(disk.bavail*disk.bsize<size+1024**3)
      return json(res,507,{error:'Недостаточно места для подготовки MP4 на сервере.'})
  }
  let job=jobs.get(id)
  if(!job){
    const same=[...jobs.entries()].filter(([,j])=>j.subtitle===subtitle)
    if(same.filter(([,j])=>j.child).length>=2)return json(res,202,{waiting:true})
    // Keep at most three MP4 variants and sixteen small subtitle files.
    const ready=same.filter(([,j])=>j.ready).sort((a,b)=>a[1].used-b[1].used)
    if(same.filter(([,j])=>!j.failed).length>=(subtitle?16:3)){
      const [old,entry]=ready[0]
      jobs.delete(old)
      unlink(entry.output).catch(()=>{})
    }
    job=startJob(id,file,tracks,index,subtitle)
  }
  job.used=Date.now()
  if(job.failed){
    jobs.delete(id)
    return json(res,500,{error:'FFmpeg не смог подготовить дорожку. Попробуйте другую.'})
  }
  if(!job.ready)return json(res,202,{progress:job.progress})
  return json(res,200,{url:'/mkv/'+item.id+'/media/'+index+'.'+match[3]})
}
