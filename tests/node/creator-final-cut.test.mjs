import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync,execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync,readFileSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const script=fileURLToPath(new URL('../../packages/creator/final-cut.mjs',import.meta.url))
const init=['initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}]
const ready=['notifications/initialized']
const call=args=>['tools/call',{name:'atlas_final_cut',arguments:args}]
function run(dir,...requests){
  const input=requests.map(([method,params],i)=>JSON.stringify({jsonrpc:'2.0',id:method.startsWith('notifications/')?undefined:i,method,params})).join('\n')+'\n'
  const p=spawnSync(process.execPath,[script,dir],{input,encoding:'utf8'})
  assert.equal(p.status,0,p.stderr)
  return p.stdout.trim().split('\n').map(x=>JSON.parse(x))
}
test('MCP handshake, local export and policy',t=>{
  const dir=mkdtempSync(join(tmpdir(),'atlas-fcp-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const [early,hello,list]=run(dir,['tools/list'],init,ready,['tools/list'])
  assert.ok(early.error)
  assert.equal(hello.result.protocolVersion,'2025-06-18')
  assert.equal(list.result.tools[0].name,'atlas_final_cut')
  symlinkSync(join(dir,'real.mov'),join(dir,'link.mov'))
  for(const video of ['../test.mov','link.mov','missing.mov','http://host.mov']){
    assert.equal(run(dir,init,ready,call({video}))[1].result.isError,true)
  }
  if(['ffmpeg','ffprobe'].some(x=>spawnSync(x,['-version']).status!==0)){
    t.diagnostic('media fixture needs ffmpeg and ffprobe')
    return
  }
  const make=(src,file)=>execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i',src,'-t','1',join(dir,file)])
  make('color=s=320x240:r=30','real.mov')
  make('sine=sample_rate=48000','voz & base.wav')
  const args={video:'real.mov',audio:'voz & base.wav',title:'A & B'}
  const [,one,two,link,denied]=run(dir,init,ready,call(args),call(args),call({video:'link.mov'}),call({...args,open:true}))
  const output=r=>JSON.parse(r.result.content[0].text)
  assert.notEqual(output(one).file,output(two).file)
  const xml=readFileSync(join(dir,output(one).file),'utf8')
  for(const s of ['A &amp; B','lane="-1"','30/30s','voz%20','frameDuration="1/30s"']) assert.ok(xml.includes(s),s)
  assert.equal(link.result.isError,true)
  assert.equal(denied.result.isError,true)
})
