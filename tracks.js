var stopStream=null, direct=null
function movieTime(){
  if(!direct)return film.currentTime
  return direct.target===null?direct.origin+film.currentTime:direct.target
}
function movieDuration(){
  return direct?tracks.duration:film.duration
}
function disconnectStream(){
  if(stopStream)stopStream()
  stopStream=null
}
function el(id){return document.getElementById(id)}
var tracks=null, audioIndex=-1, subtitleIndex=-1, mediaGeneration=0, subtitleGeneration=0
var resumeAt=null, resumePlaying=true, trackPanel=el('trackPanel')
var preferEnglish=false
try{preferEnglish=localStorage.getItem('cinema.preferEnglish')==='true'}catch(err){}
function renderEnglish(){
  el('english').setAttribute('aria-pressed',String(preferEnglish))
  el('english').textContent='Английский · '+(preferEnglish?'вкл':'выкл')
}
el('english').onclick=function(){
  preferEnglish=!preferEnglish
  renderEnglish()
  try{localStorage.setItem('cinema.preferEnglish',String(preferEnglish))}catch(err){}
}
renderEnglish()

function clearTracks(){
  disconnectStream()
  mediaGeneration++
  subtitleGeneration++
  resumeAt=null
  resumePlaying=true
  tracks=null
  trackPanel.hidden=true
  el('tracks').hidden=true
  el('preparing').textContent=''
  el('trackChoices').textContent=''
  removeCaptions()
}
function removeCaptions(){
  if(stopCaptions)stopCaptions()
  stopCaptions=null
  while(film.firstChild)film.removeChild(film.firstChild)
}
function preference(name,value){
  try{
    var key='cinema.'+name+'.'+currentMovie.id
    if(value===null)localStorage.removeItem(key)
    else if(value!==undefined)localStorage.setItem(key,String(value))
    var stored=localStorage.getItem(key)
    return stored===null?null:Number(stored)
  }catch(err){return null}
}
function isEnglish(t){
  if(/^(en|eng|english)([-_]|$)/i.test(t.language))return true
  return (!t.language||t.language==='und')&&/\b(english|eng)\b|английск/i.test(t.title)
}
function englishRank(name,t){
  var title=(t.title||'').replace(/[_-]/g,' ')
  // Special-purpose labels take precedence over "Original" or "Full".
  if(t.commentary||/\bcommentar(y|ies)\b|(^|[^а-яё])комментари/i.test(title))return 4
  if(name==='audio'){
    if(t.audioDescription||/\b(audio describ(ed|ing)|audio description|descriptive audio|AD)\b|тифлокоммент/i.test(title))return 3
    if(t.original||/\boriginal\b|оригинал/i.test(title))return 1
  }else{
    if(t.forced||/\bforced\b|форсирован|вынужден/i.test(title))return 4
    if(t.hearingImpaired||/\b(SDH|CC|closed captions?|hearing impaired)\b|слабослышащ/i.test(title))return 3
    if(/\bfull\b|полн(ые|ая|ый)/i.test(title))return 1
  }
  return 2
}
function preferredIndex(name,choices){
  var supported=choices.filter(function(t){return t.supported})
  var candidates=preferEnglish?supported.filter(isEnglish):[]
  if(candidates.length){
    return candidates.reduce(function(best,t){
      var diff=englishRank(name,t)-englishRank(name,best)
      return diff<0||(diff===0&&t.default&&!best.default)?t:best
    }).index
  }
  var saved=preference(name)
  if(supported.some(function(t){return t.index===saved}))return saved
  if(name==='subtitle')return -1
  var selected=supported.filter(function(t){return t.default})[0]||supported[0]
  return selected?selected.index:-1
}
function trackName(t,i){
  var languages={rus:'Русский',eng:'Английский',deu:'Немецкий',ger:'Немецкий',fra:'Французский',fre:'Французский',jpn:'Японский',spa:'Испанский',und:''}
  var lang=languages[t.language]===undefined?t.language:languages[t.language]
  return (i+1)+'. '+[lang,t.title,t.codec].filter(Boolean).join(' · ')
}
function requestTrack(action,generation,done,subToken){
  function stale(){
    return generation!==mediaGeneration||(subToken!==undefined&&subToken!==subtitleGeneration)
  }
  if(stale())return
  var request=new XMLHttpRequest()
  request.open('GET','/mkv/'+currentMovie.id+'/'+action)
  function fail(message){
    if(stale())return
    el('preparing').textContent=''
    el('error').textContent=message||'Не удалось подготовить файл. Проверьте FFmpeg и ffprobe на сервере.'
    reveal()
  }
  request.onerror=function(){fail('Потеряно соединение с сервером.')}
  request.onload=function(){
    if(stale())return
    var data
    try{data=JSON.parse(request.responseText)}catch(err){return fail()}
    if(request.status===202){
      var title=subToken!==undefined?'Подготовка субтитров':currentMovie.audio?'Подготовка аудио':'Подготовка видео'
      el('preparing').textContent=data.waiting?'Ожидание FFmpeg…':title+' · '+data.progress+'%'
      setTimeout(function(){requestTrack(action,generation,done,subToken)},750)
      return
    }
    if(request.status!==200)return fail(data.error)
    el('preparing').textContent=''
    done(data)
  }
  request.send()
}
var stopCaptions=null
function streamCaptions(track,at,fallback){
  var text=track.track, origin=direct?direct.origin:0
  var request,timer,from,end,stopped=false
  var url='/mkv/'+currentMovie.id+'/stream/'+subtitleIndex+'.vtt/'
  function stop(){
    stopped=true
    clearTimeout(timer)
    film.removeEventListener('timeupdate',check)
    film.removeEventListener('seeking',check)
    if(request)request.abort()
  }
  function fail(){
    if(stopped)return
    stop()
    fallback()
  }
  function seconds(value){
    return value.split(':').reduce(function(n,part){return n*60+Number(part)},0)
  }
  function load(start){
    var xhr=request=new XMLHttpRequest(), consumed=0
    xhr.open('GET',url+start)
    xhr.timeout=45000
    xhr.onerror=xhr.ontimeout=fail
    function read(final){
      if(stopped||xhr!==request||xhr.status!==200)return
      var data=xhr.responseText, boundary
      // FFmpeg emits a blank line before each cue, including the first.
      while(consumed<data.length){
        boundary=data.indexOf('\n\n',consumed)
        if(boundary<0&&!final)return
        var block=data.slice(consumed,boundary<0?data.length:boundary).trim()
        consumed=boundary<0?data.length:boundary+2
        if(!block||block==='WEBVTT')continue
        var match=/^([\d:.]+) --> ([\d:.]+)[^\n]*\n([\s\S]*)$/.exec(block)
        if(!match)return fail()
        var a=seconds(match[1]), b=seconds(match[2])
        if(b<=origin||b<=a||(a<start&&start!==from))continue
        try{text.addCue(new VTTCue(Math.max(0,a-origin),b-origin,match[3]))}
        catch(err){return fail()}
      }
    }
    xhr.onprogress=function(){read(false)}
    xhr.onload=function(){
      if(stopped||xhr!==request)return
      var until=Number(xhr.getResponseHeader('X-Caption-End'))
      if(xhr.status!==200||!(until>start))return fail()
      read(true)
      if(stopped)return
      request=null
      end=until
      check()
    }
    xhr.send()
  }
  function reset(t){
    if(request)request.abort()
    while(text.cues&&text.cues.length)text.removeCue(text.cues[0])
    from=Math.max(0,Math.floor(t)-15)
    end=from
    load(from)
  }
  function check(){
    if(stopped||resumePending)return
    var t=movieTime()
    if(t<from||t>=end+(request?120:0)){
      if(!timer&&t<tracks.duration)timer=setTimeout(function retry(){
        if(hold&&hold.repeating){timer=setTimeout(retry,250);return}
        timer=null
        reset(movieTime())
      },150)
    }else{
      clearTimeout(timer)
      timer=null
      if(!request&&end<tracks.duration&&end-t<25)load(end)
    }
  }
  film.addEventListener('timeupdate',check)
  film.addEventListener('seeking',check)
  reset(at)
  return stop
}
function captions(){
  removeCaptions()
  var token=++subtitleGeneration
  if(subtitleIndex===-1)return
  var t=tracks.subtitles.filter(function(t){return t.index===subtitleIndex})[0]
  function createTrack(){
    var track=document.createElement('track')
    track.kind='subtitles'
    track.label=t.title||t.language
    track.srclang=t.language
    track.default=true
    return track
  }
  var track=createTrack()
  if(tracks.duration&&window.VTTCue&&track.track&&track.track.addCue){
    film.appendChild(track)
    track.track.mode='showing'
    var at=resumePending?(resumeAt===null?readPosition(currentMovie):resumeAt):movieTime()
    if(direct)at=movieTime()
    stopCaptions=streamCaptions(track,at>=tracks.duration?0:at,legacy)
    return
  }
  legacy()
  function legacy(){
    removeCaptions()
    requestTrack('prepare/'+subtitleIndex+'.vtt',mediaGeneration,attach,token)
  }
  function attach(result){
    var track=createTrack()
    track.src=result.url
    // A direct MP4 starts at the preceding keyframe, while VTT uses movie time.
    var offset=direct?direct.origin:0
    if(offset)track.onload=function(){
      if(token!==subtitleGeneration||!track.track.cues)return
      var cues=Array.prototype.slice.call(track.track.cues)
      for(var i=0;i<cues.length;i++){
        var cue=cues[i]
        if(cue.endTime<=offset)track.track.removeCue(cue)
        else{
          cue.startTime=Math.max(0,cue.startTime-offset)
          cue.endTime-=offset
        }
      }
    }
    track.onerror=function(){
      if(token===subtitleGeneration)el('error').textContent='Не удалось загрузить субтитры.'
    }
    film.appendChild(track)
    if(track.track)track.track.mode='showing'
  }
}
// TVs without working MediaSource can still play fragmented MP4 directly.
// HEAD gives the exact keyframe origin without starting a second encoder.
function openDirect(url,at,autoplay,generation){
  var state=direct={target:at,origin:0,play:autoplay}, request,timer
  function fail(){
    if(generation!==mediaGeneration||direct!==state)return
    resumeAt=movieTime()
    prepareMovie(state.play,'file')
  }
  function load(extra){
    var src=url+'/'+Math.floor(Math.min(state.target+(extra||0),tracks.duration-0.01))
    request=new XMLHttpRequest()
    request.open('HEAD',src)
    request.onerror=request.ontimeout=fail
    request.timeout=15000
    request.onload=function(){
      if(generation!==mediaGeneration||request.status!==200)return fail()
      var origin=Number(request.getResponseHeader('X-Media-Start'))
      // A ten-second skip can land on the very same long GOP.
      if(origin<=state.forwardFrom&&state.target+(extra||0)<tracks.duration-1&&(extra||0)<16)
        return load(extra?extra*2:2)
      state.origin=origin
      film.src=src
      film.autoplay=state.play
      captions()
      if(state.play)start()
    }
    request.send()
  }
  state.seek=function(to){
    removeCaptions()
    if(!resumePending)state.play=!film.paused
    state.seeking=true
    state.forwardFrom=to>movieTime()?state.origin:-1
    resumePending=true
    state.target=Math.min(to,Math.max(0,tracks.duration-0.1))
    film.pause()
    film.removeAttribute('src')
    film.load()
    request.abort()
    clearTimeout(timer)
    if(hold&&hold.repeating)timer=setTimeout(load,350)
    else load()
  }
  film.removeAttribute('src')
  film.load()
  film.addEventListener('error',fail)
  load()
  return function(){
    direct=null
    clearTimeout(timer)
    request.abort()
    film.removeEventListener('error',fail)
  }
}
function prepareMovie(autoplay,mode){
  disconnectStream()
  removeCaptions()
  var generation=++mediaGeneration
  resetSeek()
  resumePending=true
  film.pause()
  film.autoplay=autoplay
  el('error').textContent=''
  var at=resumeAt===null?readPosition(currentMovie):resumeAt
  if(at>=tracks.duration)at=0
  var url='/mkv/'+currentMovie.id+'/stream/'+audioIndex+'.mp4'
  if(!mode&&typeof openMovieStream==='function'){
    stopStream=openMovieStream(url,tracks.duration,at,audioIndex!==-1,function(){
      if(generation!==mediaGeneration)return
      if(!resumePending)resumeAt=film.currentTime
      prepareMovie(autoplay,'direct')
    })
    if(stopStream){
      el('preparing').textContent=''
      captions()
      if(autoplay)start()
      return
    }
  }
  if(mode!=='file'&&tracks.duration>0){
    el('preparing').textContent='Запуск потока…'
    stopStream=openDirect(url,at,autoplay,generation)
    return
  }
  el('preparing').textContent='Подготовка видео…'
  requestTrack('prepare/'+audioIndex+'.mp4',generation,function(result){
    film.src=result.url
    captions()
    if(autoplay)start()
  })
}
function loadMkv(){
  film.pause()
  film.removeAttribute('src')
  film.load()
  el('preparing').textContent='Чтение дорожек…'
  requestTrack('tracks',mediaGeneration,function(data){
    tracks=data
    // Keep automatic choices separate from explicit per-movie overrides.
    audioIndex=preferredIndex('audio',data.audio)
    subtitleIndex=preferredIndex('subtitle',data.subtitles)
    el('tracks').hidden=false
    prepareMovie(true)
  })
}
function closeTracks(){
  trackPanel.hidden=true
  ;(remote?el('toggle'):film).focus()
  reveal()
}
function openTracks(){
  if(!tracks)return
  if(fullscreen()===film)changeScreen(false)
  resetSeek()
  clearTimeout(hideTimer)
  player.classList.remove('quiet')
  trackPanel.hidden=false
  var container=el('trackChoices')
  container.textContent=''
  function heading(text){
    var h=document.createElement('h3')
    h.textContent=text
    container.appendChild(h)
  }
  function choice(label,selected,choose){
    var b=document.createElement('button')
    b.textContent=(selected?'✓  ':'')+label
    b.setAttribute('aria-pressed',String(selected))
    b.onclick=function(){closeTracks();choose()}
    container.appendChild(b)
  }
  heading(tracks.audio.length?'Звук':'Нет аудиодорожек')
  function applyAudio(index){
    if(!resumePending){
      resumePlaying=!film.paused
      savePosition()
      resumeAt=movieTime()
    }
    audioIndex=index
    prepareMovie(resumePlaying)
  }
  tracks.audio.forEach(function(t,i){
    choice(trackName(t,i),audioIndex===t.index,function(){
      preference('audio',t.index)
      if(audioIndex===t.index&&film.getAttribute('src')&&!film.error)return
      applyAudio(t.index)
    })
  })
  heading('Субтитры')
  function updateCaptions(){
    if(!resumePending){
      el('preparing').textContent=''
      el('error').textContent=''
      captions()
    }
  }
  function chooseSubtitle(index){
    preference('subtitle',index)
    subtitleIndex=index
    updateCaptions()
  }
  choice('Выключены',subtitleIndex===-1,function(){chooseSubtitle(-1)})
  tracks.subtitles.forEach(function(t,i){
    if(!t.supported)return
    choice(trackName(t,i),subtitleIndex===t.index,function(){chooseSubtitle(t.index)})
  })
  if(tracks.subtitles.some(function(t){return !t.supported}))heading('Некоторые форматы субтитров не поддерживаются')
  if(preference('audio')!==null||preference('subtitle')!==null){
    choice('Вернуть общие настройки',false,function(){
      preference('audio',null)
      preference('subtitle',null)
      var audio=preferredIndex('audio',tracks.audio)
      subtitleIndex=preferredIndex('subtitle',tracks.subtitles)
      if(audio!==audioIndex)applyAudio(audio)
      else updateCaptions()
    })
  }
  el('closeTracks').focus()
}
function moveTrack(step){
  var buttons=trackPanel.querySelectorAll('button')
  var i=Array.prototype.indexOf.call(buttons,document.activeElement)
  buttons[(i+step+buttons.length)%buttons.length].focus()
}
el('tracks').onclick=openTracks
el('closeTracks').onclick=closeTracks
