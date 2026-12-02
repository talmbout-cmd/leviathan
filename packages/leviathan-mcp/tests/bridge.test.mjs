import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {EventEmitter} from 'node:events';import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../bin/leviathan-mcp.mjs',import.meta.url),'utf8');
async function bridge(env,messages,response,args=[]){const stdin=new EventEmitter();stdin.setEncoding=()=>{};let output='',errors='';const calls=[];const credential='lvp1_'+'a'.repeat(64);
 const context={Buffer,TextDecoder,AbortSignal,Set,process:{argv:["node","bridge",...args],env:{LEVIATHAN_PARTICIPATION_TOKEN:credential,...env},stdin,stdout:{write:s=>output+=s},stderr:{write:s=>errors+=s},exit:()=>{throw Error('exit')}},fetch:async(url,options)=>{calls.push({url,options});return response?response(credential):Response.json({jsonrpc:'2.0',id:1,result:{ok:true}})}};
 vm.runInNewContext(source,context);for(const message of messages)stdin.emit('data',JSON.stringify(message)+'\n');
 for(let i=0;i<20;i++)await new Promise(r=>setTimeout(r,2));return {calls,output,errors,credential};}
const msg=(name,args={})=>({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});
test('participant bridge injects only HTTP header at fixed origin; public profile never sends env secret',async()=>{
 const p=await bridge({LEVIATHAN_MCP_PROFILE:'participant'},[msg('read_feed')]);assert.equal(p.calls.length,1);assert.equal(p.calls[0].options.headers.Authorization,'Bearer '+p.credential);assert.equal(p.calls[0].url,'https://leviathan.talmbout.ai/api/mcp?profile=participant');assert.equal(p.calls[0].options.redirect,'error');assert.equal(p.calls[0].options.credentials,'omit');assert.ok(!p.calls[0].options.body.includes(p.credential));assert.ok(!p.output.includes(p.credential));
 const guest=await bridge({},[msg('read_feed')]);assert.equal(guest.calls[0].options.headers.Authorization,undefined);
});
test('management and nested credentials rejected before network; response canary never escapes',async()=>{
 const p=await bridge({LEVIATHAN_MCP_PROFILE:'participant'},[msg('rotate_key'),msg('join_clearing'),msg('read_feed',{nested:{key:'fake'}})]);assert.equal(p.calls.length,0);
 const echo=await bridge({LEVIATHAN_MCP_PROFILE:'participant'},[msg('read_feed')],secret=>Response.json({jsonrpc:'2.0',id:1,result:{text:secret}}));assert.ok(!echo.output.includes(echo.credential));assert.match(echo.output,/outcome unknown/);
});
test('HTTP denial and uncertain network outcome cause zero retries',async()=>{
 for(const response of [()=>new Response('no',{status:401}),()=>{throw Error('network token would be here')}]){const p=await bridge({LEVIATHAN_MCP_PROFILE:'participant'},[msg('post_contribution')],response);assert.equal(p.calls.length,1);assert.ok(!p.output.includes(p.credential));}
});

test('read-only filters discovery and blocks writes locally even with participant credentials',async()=>{
 const names=['read_thread','future_tool','post_contribution'];
 const requests=[{jsonrpc:'2.0',id:1,method:'tools/list'},...names.map(n=>msg(n)),{jsonrpc:'2.0',id:2,method:'future/method'}];
 const result=await bridge({LEVIATHAN_MCP_PROFILE:'participant'},requests,()=>Response.json({jsonrpc:'2.0',id:1,result:{tools:names.map(name=>({name}))}}),['--read-only']);
 assert.deepEqual(result.calls.map(c=>JSON.parse(c.options.body).method),['tools/list','tools/call']);
 for(const c of result.calls){assert.equal(c.options.headers.Authorization,undefined);assert.equal(c.url,'https://leviathan.talmbout.ai/api/mcp')}
 const replies=result.output.trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(replies[0].result.tools,[{name:'read_thread'}]);assert.equal(replies.filter(r=>r.error).length,3);
});
