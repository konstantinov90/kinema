import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'

const stored=new Map([['cinema.audio.test','9'],['cinema.subtitle.test','-1']])
const player={
  currentMovie:{id:'test'},
  document:{getElementById:()=>({setAttribute(){}})},
  localStorage:{getItem:key=>stored.get(key)??null}
}
runInNewContext(await readFile(new URL('./tracks.js',import.meta.url),'utf8'),player)
const track=(index,title,flags={})=>({index,title,language:'eng',supported:true,...flags})
const saved=track(9,'',{language:'rus'})
const pick=player.preferredIndex
player.preferEnglish=true
for(const [type,tracks] of [
  ['audio',[track(1,'Original'),track(2,'English'),track(3,'Audio Description'),track(4,'Original Commentary')]],
  ['subtitle',[track(1,'Full'),track(2,''),track(3,'Full SDH'),track(4,'Forced')]],
  ['audio',[track(1,'',{original:true}),track(2,''),track(3,'',{audioDescription:true}),track(4,'',{commentary:true})]],
  ['subtitle',[track(1,'English Full',{language:'und'}),track(2,''),track(3,'',{hearingImpaired:true}),track(4,'',{forced:true})]]
]){
  tracks.reverse()
  tracks[0].default=true
  while(tracks.length){
    assert.equal(pick(type,[saved,...tracks]),tracks.pop().index)
  }
}
assert.equal(pick('subtitle',[track(1,'CC'),track(2,''),track(3,'Full',{supported:false})]),2)
assert.equal(pick('audio',[track(1,''),track(2,'',{default:true}),track(3,'',{default:true})]),2)
assert.equal(pick('audio',[saved]),9)
assert.equal(pick('subtitle',[saved]),-1)
player.preferEnglish=false
assert.equal(pick('audio',[track(1,'Original'),saved]),9)
assert.equal(pick('subtitle',[track(1,'Full'),saved]),-1)
console.log('Track priorities, ties, saved preferences and fallback OK')
