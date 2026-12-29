// Feed fragmented MP4 to one MediaSource. A distant seek replaces the
// FFmpeg pipe, not the video element, so fullscreen and text tracks survive.
function openMovieStream(url,duration,position,hasAudio,fallback){
  var mime='video/mp4; codecs="avc1.640029'+(hasAudio?', mp4a.40.2':'')+'"'
  if(!duration||!window.MediaSource||!MediaSource.isTypeSupported(mime)||
    !window.fetch||!window.ReadableStream||!window.AbortController)return null

  var source=new MediaSource(), objectURL=URL.createObjectURL(source)
  var buffer, controller, stopped=false, target=position, loading=false
  var requestId=0, timer
  function stop(){
    if(stopped)return
    stopped=true
    requestId++
    clearTimeout(timer)
    if(controller)controller.abort()
    film.removeEventListener('seeking',onSeek)
    film.removeEventListener('error',fail)
    URL.revokeObjectURL(objectURL)
  }
  function fail(err){
    if(stopped)return
    console.warn('MKV streaming failed',err)
    stop()
    fallback()
  }
  function hasTime(t){
    var ranges=film.buffered
    for(var i=0;i<ranges.length;i++){
      if(t>=ranges.start(i)&&t<ranges.end(i))return true
    }
    return false
  }
  function onSeek(){
    var t=film.currentTime
    if(stopped||!buffer||hasTime(t)||(loading&&Math.abs(target-t)<0.2))return
    target=t
    loading=true
    requestId++
    if(controller)controller.abort()
    clearTimeout(timer)
    // Coalesce CH auto-repeats before launching another FFmpeg process.
    if(hold&&hold.repeating)timer=setTimeout(request,450)
    else request()
  }
  function idle(){
    if(!buffer.updating)return Promise.resolve()
    return new Promise(function(resolve){
      buffer.addEventListener('updateend',resolve,{once:true})
    })
  }
  async function request(){
    var id=++requestId
    loading=true
    controller=new AbortController()
    try{
      var signal=controller.signal
      var response=await fetch(url+'/'+Math.floor(Math.min(target,duration-0.01)),{
        signal:signal,headers:{'X-Stream-Window':'1'}
      })
      if(id!==requestId)return
      if(!response.ok||!response.body)throw Error('HTTP '+response.status)
      var reader=response.body.getReader(), trimmed=-1
      var token=response.headers.get('X-Stream-Id')
      var bytes=0, acknowledged=0, pending=null, offset=0
      await idle()
      if(id!==requestId)return
      if(source.readyState==='open')buffer.abort()
      if(buffer.buffered.length){
        buffer.remove(0,Infinity)
        await idle()
        if(id!==requestId)return
      }
      source.duration=duration
      buffer.timestampOffset=Number(response.headers.get('X-Media-Start'))
      while(id===requestId){
        var ranges=buffer.buffered
        var now=loading||resumePending?target:film.currentTime
        if(ranges.length&&now-ranges.start(0)>25&&now-trimmed>10){
          trimmed=now
          buffer.remove(0,now-12)
          await idle()
          continue
        }
        if(ranges.length&&ranges.end(ranges.length-1)-now>25){
          await new Promise(function(resolve){setTimeout(resolve,300)})
          continue
        }
        if(!pending){
          var chunk=await reader.read()
          if(id!==requestId)return
          if(chunk.done){
            loading=false
            source.endOfStream()
            return
          }
          pending=chunk.value
          offset=0
        }
        // Fetch chunks are not MP4 fragments. Never append a large burst at once.
        var part=pending.subarray(offset,offset+512*1024)
        try{
          buffer.appendBuffer(part)
        }catch(error){
          if(error.name!=='QuotaExceededError')throw error
          // Keep this exact slice for retry after freeing played frames.
          if(ranges.length&&now-ranges.start(0)>14){
            buffer.remove(0,now-12)
            await idle()
          }else if(hasTime(now)&&ranges.end(ranges.length-1)-now>1){
            await new Promise(function(resolve){setTimeout(resolve,300)})
          }else throw error
          continue
        }
        await idle()
        if(id!==requestId)return
        offset+=part.length
        if(offset===pending.length)pending=null
        bytes+=part.length
        if(token&&bytes-acknowledged>=2*1024*1024){
          var ack=await fetch('/stream-ack/'+token+'/'+bytes,{method:'POST',signal:signal})
          if(id!==requestId)return
          if(!ack.ok)throw Error('Stream acknowledgement failed')
          acknowledged=bytes
        }
        if(loading&&hasTime(target))loading=false
      }
    }catch(err){
      if(id===requestId)fail(err)
    }
  }
  source.addEventListener('sourceopen',function(){
    if(stopped||buffer)return
    try{
      buffer=source.addSourceBuffer(mime)
      buffer.addEventListener('error',fail)
      source.duration=duration
      request()
    }catch(err){fail(err)}
  })
  film.addEventListener('error',fail)
  film.addEventListener('seeking',onSeek)
  film.src=objectURL
  return stop
}
