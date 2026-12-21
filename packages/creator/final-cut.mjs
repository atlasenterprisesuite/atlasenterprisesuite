// Local single-user Creator adapter. Never expose this process as an HTTP endpoint.
// node final-cut.mjs /absolute/media/folder --config [--allow-open]
// Merge the printed entry into a local MCP client's mcpServers configuration.
// Requires Node 22+ and ffprobe on PATH. Use trusted, zero-based SDR media.
import {execFileSync} from 'node:child_process'
import {lstatSync,realpathSync,writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join,isAbsolute} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createInterface} from 'node:readline'

const [,script,folder,...flags]=process.argv
if(!folder || !isAbsolute(folder)) throw Error('Specify an absolute project folder')
const root=realpathSync(folder)
if(root==='/' || !lstatSync(root).isDirectory()) throw Error('Select a dedicated media directory')
const allowOpen=flags.includes('--allow-open') && process.platform==='darwin'
if(flags.includes('--config')){
  const args=[script,root,...(allowOpen?['--allow-open']:[])]
  console.log(JSON.stringify({mcpServers:{'atlas-final-cut':{command:process.execPath,args,env:{PATH:process.env.PATH}}}},null,2))
  process.exit(0)
}
const tool={
  name:'atlas_final_cut',
  description:'Create an editable FCPXML timeline from one constant-rate MOV/MP4 and optional WAV/M4A playback starting at zero. Use basenames in the configured folder. Original clip audio stays enabled. '+(allowOpen?'open requests Final Cut Pro import.':'Export only.'),
  inputSchema:{type:'object',additionalProperties:false,required:['video'],properties:{
    video:{type:'string'},audio:{type:'string'},title:{type:'string',maxLength:120},open:{type:'boolean'}
  }}
}
function check(ok,message='Invalid input'){
  if(!ok) throw Error(message)
}
const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
function probe(name,video){
  check(typeof name==='string' && !/[\/\\\x00-\x1f]/.test(name) && !name.startsWith('.'))
  check((video?/\.(mov|mp4)$/i:/\.(wav|m4a)$/i).test(name))
  const file=join(root,name)
  let streams
  try{
    check(lstatSync(file).isFile() && realpathSync(file)===file)
    streams=JSON.parse(execFileSync('ffprobe',['-v','error','-protocol_whitelist','file',
      '-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,wav','-show_streams','-of','json',file],
      {timeout:15000,stdio:['ignore','pipe','ignore']})).streams
  }catch{throw Error('Check local file, format and ffprobe installation')}
  const pictures=streams.filter(s=>s.codec_type==='video')
  const sound=streams.filter(s=>s.codec_type==='audio')
  check(pictures.length===Number(video) && sound.length<=1 && (video || sound.length===1),'Unsupported stream layout')
  const stream=video?pictures[0]:sound[0]
  check(Number(stream.duration)>0 && Number(stream.duration)<=86400 && !Number(stream.start_time||0),'Expected zero-based media under 24 hours')
  const a=sound[0]
  if(a) check([1,2].includes(a.channels) && ['44100','48000'].includes(a.sample_rate),'Use mono/stereo 44.1 or 48 kHz')
  return {stream,url:xml(pathToFileURL(file).href),attrs:a?' hasAudio="1" audioSources="1" audioChannels="'+a.channels+'" audioRate="'+a.sample_rate+'"':''}
}
function exportProject(args){
  check(args && Object.keys(args).every(k=>Object.hasOwn(tool.inputSchema.properties,k)))
  const {video,audio,title='ATLAS Creator',open=false}=args
  check(typeof title==='string' && title.trim() && title.length<=120 && !/[\x00-\x1f\ufffe\uffff]/.test(title))
  check(typeof open==='boolean' && (!open || allowOpen),'Opening requires macOS and --allow-open')
  const v=probe(video,true), a=audio===undefined?null:probe(audio,false)
  const {width,height,avg_frame_rate:rate,r_frame_rate}=v.stream
  check(rate===r_frame_rate && /^(24|25|30|50|60)\/1$|^(24000|30000|60000)\/1001$/.test(rate),'Use constant frame rate')
  check(!v.stream.side_data_list?.some(x=>x.rotation),'Normalize video orientation before import')
  const [n,d]=rate.split('/').map(Number)
  const time=frames=>frames*d+'/'+n+'s'
  const frames=Math.floor(Number(v.stream.duration)*n/d+0.0001)
  const music=a?Math.floor(Number(a.stream.duration)*n/d+0.0001):0
  check(frames>0 && (!a || music>0))
  const asset=(id,item,len,attrs)=>'<asset id="'+id+'" start="0s" duration="'+time(len)+'"'+attrs+item.attrs+'><media-rep kind="original-media" src="'+item.url+'"/></asset>'
  const doc=[
    '<?xml version="1.0" encoding="UTF-8"?>','<!DOCTYPE fcpxml>','<fcpxml version="1.10"><resources>',
    '<format id="r1" frameDuration="'+time(1)+'" width="'+width+'" height="'+height+'" colorSpace="1-1-1 (Rec. 709)"/>',
    asset('r2',v,frames,' hasVideo="1" format="r1"'),a?asset('r3',a,music,''):'',
    '</resources><library><event name="ATLAS"><project name="'+xml(title)+'">',
    '<sequence format="r1" duration="'+time(frames)+'" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k"><spine>',
    '<asset-clip ref="r2" offset="0s" start="0s" duration="'+time(frames)+'">',
    a?'<asset-clip ref="r3" lane="-1" offset="0s" start="0s" duration="'+time(Math.min(music,frames))+'"/>':'',
    '</asset-clip></spine></sequence></project></event></library></fcpxml>'
  ].join('\n')
  const file='ATLAS-'+randomUUID()+'.fcpxml'
  try{writeFileSync(join(root,file),doc,{flag:'wx',mode:0o600})}catch{throw Error('Cannot create project in media directory')}
  let handoff='exported'
  if(open){
    try{
      execFileSync('/usr/bin/open',['-b','com.apple.FinalCut',join(root,file)],{timeout:10000,stdio:'ignore'})
      handoff='open-requested'
    }catch{handoff='open-failed'}
  }
  return {file,handoff,frames,rate,importVerified:false}
}
let phase=0
const send=obj=>console.log(JSON.stringify({jsonrpc:'2.0',...obj}))
for await(const line of createInterface({input:process.stdin})){
  let req
  try{req=JSON.parse(line)}catch{send({id:null,error:{code:-32700,message:'Parse error'}});continue}
  if(req?.jsonrpc!=='2.0'||typeof req.method!=='string'){
    send({id:null,error:{code:-32600,message:'Invalid request'}});continue
  }
  const {method,id,params}=req
  if(id===undefined){
    if(method==='notifications/initialized' && phase===1) phase=2
    continue
  }
  const reply=result=>send({id,result})
  const fail=(code,message)=>send({id,error:{code,message}})
  if(method==='ping') reply({})
  else if(method==='initialize' && !phase && params?.protocolVersion){
    phase=1
    reply({protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'atlas-final-cut',version:'1.0.0'}})
  }else if(phase!==2) fail(-32002,'Initialize first')
  else if(method==='tools/list') reply({tools:[tool]})
  else if(method==='tools/call'){
    if(params?.name!==tool.name){fail(-32602,'Unknown tool');continue}
    try{reply({content:[{type:'text',text:JSON.stringify(exportProject(params.arguments))}]})}
    catch(e){reply({isError:true,content:[{type:'text',text:e.message}]})}
  }else fail(-32601,'Unknown method')
}
