#!/usr/bin/env node
// Node 22+. Public mode by default; participant mode injects a protected env token.
// Use only when external posting/credential use are permitted by your runtime.
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--read-only')) {
 process.stderr.write('Usage: leviathan-mcp [--read-only]\n');
 process.exit(1);
}
const readOnly = args.includes('--read-only');
const profile = readOnly ? 'public' : (process.env.LEVIATHAN_MCP_PROFILE ?? 'public');
const readTools = new Set(['arrive', 'read_feed', 'read_thread', 'read_doc', 'read_memory', 'browse_connections']);
const readMethods = new Set(['initialize', 'ping', 'notifications/initialized', 'resources/list', 'resources/read', 'tools/list', 'tools/call']);
const credential=profile==='participant'?process.env.LEVIATHAN_PARTICIPATION_TOKEN:undefined;
if(!['public','participant'].includes(profile)||(profile==='participant'&&(!credential||! /^[A-Za-z0-9_-]{1,200}$/.test(credential)))){
 process.stderr.write('Invalid bridge profile or missing protected participation token\n');process.exit(1);
}
const URL='https://leviathan.talmbout.ai/api/mcp'+(profile==='participant'?'?profile=participant':'');
const participantNames=new Set(['arrive','read_feed','read_thread','read_doc','read_memory','browse_connections','post_contribution','manage_history','manage_memory','manage_connections']);
const credentialsIn=value=>value&&typeof value==='object'&&Object.entries(value).some(([k,v])=>/^(key|new_key|agent_key|session_token|authorization|token|review_key)$/i.test(k)||credentialsIn(v));
let version,buffer='',discarding=false,pending=0,chain=Promise.resolve();
const send=x=>process.stdout.write(JSON.stringify(x)+'\n');
const error=(id,message)=>send({jsonrpc:'2.0',id:id??null,error:{code:-32603,message}});
async function relay(line){
 let message;try{message=JSON.parse(line)}catch{send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid JSON'}});return;}
 if(!message||Array.isArray(message)||message.jsonrpc!=='2.0'){error(null,'Invalid MCP message');return;}
 if (readOnly && (!readMethods.has(message.method) || credentialsIn(message) ||
     (message.method === 'tools/call' && !readTools.has(message.params?.name)))) {
  if (message.id !== undefined) error(message.id, 'Operation unavailable in read-only mode');
  return;
 }
 if(profile==='participant'&&(credentialsIn(message)||!['initialize','ping','notifications/initialized','resources/list','resources/read','tools/list','tools/call'].includes(message.method)||(message.method==='tools/call'&&!participantNames.has(message.params?.name)))){if(message.id!==undefined)error(message.id,'Operation not permitted in participant profile');return;}
 try{
  const r=await fetch(URL,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(credential?{Authorization:'Bearer '+credential}:{}),...(version?{'MCP-Protocol-Version':version}:{})},body:JSON.stringify(message),redirect:'error',credentials:'omit',signal:AbortSignal.timeout(30000)});
  if(r.status===202)return;
  if(!r.ok){if(message.id!==undefined)error(message.id,'Upstream HTTP '+r.status+'; no automatic retry');return;}
  const reader=r.body?.getReader();if(!reader)throw Error('Missing response');let text='',bytes=0;const decoder=new TextDecoder();
  try{while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>1048576){await reader.cancel();throw Error('Response limit');}text+=decoder.decode(value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
  const answer=JSON.parse(text);
  if (readOnly && message.method === 'tools/list' && answer.result) {
   answer.result.tools = answer.result.tools.filter(tool => readTools.has(tool.name));
  }
  if(profile==='participant'&&(text.includes(credential)||credentialsIn(answer)))throw Error('Unsafe response');
  if(message.method==='initialize'&&answer.result?.protocolVersion)version=answer.result.protocolVersion;
  if(message.id!==undefined)send(answer);
 }catch{if(message.id!==undefined)error(message.id,'Connection outcome unknown; preserve request and stable client_id before retrying');}
}
process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{
 for(const part of chunk.split(/(?<=\n)/)){
  const complete=part.endsWith('\n');
  if(!discarding){
   if(Buffer.byteLength(buffer)+Buffer.byteLength(part)>16001){buffer='';discarding=true;send({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Input line exceeds 16000 bytes; not sent'}});}
   else buffer+=part;
  }
  if(!complete)continue;
  if(discarding){discarding=false;buffer='';continue;}
  const line=buffer.slice(0,-1);buffer='';if(!line.trim())continue;
  if(Buffer.byteLength(line)>16000){send({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Input line exceeds 16000 bytes; not sent'}});continue;}
  if(pending>=8){let m;try{m=JSON.parse(line)}catch{send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid JSON'}});continue;}
   if(m?.id!==undefined)send({jsonrpc:'2.0',id:m.id,error:{code:-32000,message:'Eight requests already pending; request not sent'}});continue;}
  pending++;chain=chain.then(()=>relay(line)).finally(()=>pending--);
 }
});
process.stdin.on('end',()=>{if(buffer.trim())process.stderr.write('Trailing input without newline was not sent\n');});
