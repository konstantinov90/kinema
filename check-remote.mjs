// Exercise the real key handlers with a paused video and a deterministic clock.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'

const html=await readFile(new URL('./index.html',import.meta.url),'utf8')
const script=html.split('<script>')[1].split('</script>')[0]
const elements={}, handlers={}, timers=new Map(), switches=[]
let now=10000
const el=id=>elements[id]??={classList:{add(){},remove(){}},addEventListener(){}}
const film=Object.assign(el('film'),{currentTime:600,duration:7200,paused:true})
const app={
  el,document:{body:el('body'),addEventListener(){},fullscreenElement:film},
  window:{addEventListener(type,fn){handlers[type]=fn}},
  navigator:{userAgent:'Tizen SmartTV'},location:{search:''},
  XMLHttpRequest:class{open(){} send(){}},
  trackPanel:{hidden:true},tracks:null,direct:null,
  movieTime:()=>film.currentTime,movieDuration:()=>film.duration,
  Date:{now:()=>now},clearTimeout:id=>timers.delete(id),
  setTimeout(fn,delay){const id=Symbol();timers.set(id,{fn,time:now+delay});return id}
}
runInNewContext(script,app)
app.changeMovie=step=>switches.push(step)
function tick(ms){
  const end=now+ms
  while(timers.size){
    const [id,next]=[...timers].sort((a,b)=>a[1].time-b[1].time)[0]
    if(next.time>end)break
    timers.delete(id)
    now=next.time
    next.fn()
  }
  now=end
}
function key(type,keyCode=428,repeat=false){
  handlers[type]({type,keyCode,repeat,preventDefault(){}})
}
function tap(){key('keydown');key('keyup')}

key('keydown')
assert.equal(film.currentTime,590,'first step on keydown')
key('wheel',0)
key('keydown',255)
key('keyup')
tick(400)
assert.equal(film.currentTime,590,'unrelated TV event during tap')
tap()
tick(400)
assert.equal(film.currentTime,580)
key('keydown')
tick(800)
assert.equal(film.currentTime,570,'lost release')
key('keyup')
tick(400)
assert.equal(film.currentTime,570,'late release')
tap()
tick(120)
tap()
tick(500)
assert.deepEqual(switches,[-1])
assert.equal(film.currentTime,560,'double tap seeks exactly once before switching')
key('keydown')
for(let i=0;i<20;i++){tick(100);key('keydown',428,true)}
const position=film.currentTime
assert.ok(position<540)
key('keyup')
key('keydown',428,true)
tick(800)
assert.equal(film.currentTime,position,'stale repeat after release')
tap()
tick(400)
assert.equal(film.currentTime,position-10,'single tap after hold')
tick(100)
key('keydown',428,true)
key('keyup')
tick(400)
assert.equal(film.currentTime,position-20,'new tap flagged as repeat after idle')
console.log('CH− taps, double tap, repeats and missing keyup OK')
