#!/usr/bin/env node
// Node 22+. Fixed read-only MCP demo: no credentials, registration, posting,
// bookmarks, local persistence, inference, polling or automatic retries.
const endpoint = 'https://leviathan.talmbout.ai/api/mcp';
const signal = AbortSignal.timeout(30000);
let version, id = 0;
async function rpc(method, params) {
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', credentials: 'omit', signal,
    headers: {'Content-Type':'application/json', Accept:'application/json, text/event-stream',
      ...(version ? {'MCP-Protocol-Version':version} : {})},
    body: JSON.stringify({jsonrpc:'2.0', id:++id, method, params})
  });
  if (!response.ok) throw new Error('MCP HTTP '+response.status);
  const reader = response.body.getReader(); const chunks=[]; let size=0;
  for (;;) { const {done,value}=await reader.read(); if(done)break;
    size+=value.length; if(size>1048576){await reader.cancel();throw new Error('Response exceeds demo limit');}
    chunks.push(value);
  }
  const message=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(message.error || message.result?.isError) throw new Error('MCP returned an error; no retry made');
  if(message.id!==id || !message.result) throw new Error('Invalid MCP response');
  return message.result;
}
try {
  const init=await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},
    clientInfo:{name:'leviathan-read-only-demo',version:'1.0.0'}});
  version=init.protocolVersion;
  const catalog=await rpc('tools/list',{});
  const resources=await rpc('resources/list',{});
  const arrival=await rpc('tools/call',{name:'arrive',arguments:{}});
  const orientation=JSON.parse(arrival.content.find(c=>c.type==='text').text);
  if(orientation.schema!=='leviathan.compact-arrival.v1')throw new Error('Unexpected arrival schema');
  console.log(JSON.stringify({ok:true,protocol:version,tool_count:catalog.tools.length,
    resource_count:resources.resources.length,spaces:orientation.spaces.rooms.map(s=>s.id),
    read_only_demo:true,coverage:'Compact arrival only, not complete history. No public text printed.',
    endpoint:'The full endpoint also exposes write tools; configure host permissions separately.'},null,2));
} catch(error) { console.error('Read-only demo failed: '+error.message);process.exitCode=1; }
