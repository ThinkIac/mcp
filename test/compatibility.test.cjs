'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const original=require('./reference/index.cjs'),candidate=require('..');
test('MCP API and observable tool behavior match original',async()=>{
 assert.deepEqual(Object.keys(candidate).sort(),Object.keys(original).sort());
 for(const api of [original,candidate]){
  const server=api.createMcpServer([{name:'ok',qualifiedName:'demo.ok',description:'Echo',inputSchema:{type:'object'},handler:(args,ctx)=>({args,ctx})},{name:'hidden',condition:{no:true},handler(){throw Error('hidden')}}],()=>({default:true}),async c=>!c.no);
  assert.deepEqual(await server.listTools(undefined,true),[{name:'ok',qualifiedName:'demo.ok',description:'Echo',inputSchema:{type:'object'}}]);
  assert.deepEqual(await server.callTool('ok',{a:1}),{args:{a:1},ctx:{default:true}});
  await assert.rejects(server.callTool('missing',{}),/Tool not found: missing/);
  await assert.rejects(server.callTool('ok',{},undefined,async()=>{throw Error('denied')}),/denied/);
 }
});
test('MCP transport preserves authentication, scopes, policy failure and session binding',async t=>{
 for(const api of [original,candidate]){
 const {server}=await api.createMcpHttpServer({port:0,bootstrap:async()=>api.createMcpServer([{name:'echo',handler:args=>args}]),createContext:x=>x,resolveConditions:async()=>true,auth:{authenticate:async token=>({credentialId:token,principal:{subject:'u'},expiresAt:Date.now()+60000,scopes:token==='noscope'?[]:['mcp:connect','mcp:tools:read']}),authorize:async(_identity,tool)=>{if(tool.name==='echo')return false;return true;}}});
 try{
 const base=`http://127.0.0.1:${server.address().port}`;
 assert.equal((await fetch(base+'/mcp')).status,401);
 assert.equal((await fetch(base+'/mcp',{headers:{authorization:'Bearer noscope'}})).status,403);
 const headers={authorization:'Bearer one','content-type':'application/json'};
 assert.equal((await fetch(base+'/mcp/call',{method:'POST',headers,body:'{}'})).status,401);
 const {sessionId}=await(await fetch(base+'/mcp/session',{method:'POST',headers})).json();
 const call=async(h,body)=>fetch(base+'/mcp/call',{method:'POST',headers:{...h,'mcp-session-id':sessionId},body:JSON.stringify(body)});
 assert.equal((await call({...headers,authorization:'Bearer two'},{name:'echo'})).status,401);
 assert.equal((await call(headers,{})).status,400);
 const denied=await call(headers,{name:'echo'});assert.equal(denied.status,403);assert.equal((await denied.json()).code,'TOOL_DENIED');
 assert.deepEqual(await(await fetch(base+'/mcp/tools',{headers})).json(),[]);
 }finally{await new Promise(r=>server.close(r));}
 }
});
test('MCP rejects remote binding and missing bootstrap',async()=>{
 for(const api of [original,candidate]){
 await assert.rejects(api.createMcpHttpServer({host:'0.0.0.0'}),/allowRemote/);
 await assert.rejects(api.createMcpHttpServer(),/MCP_BOOTSTRAP_REQUIRED/);
 }
});
test('provider preserves cached tool invalidation and lifecycle',async()=>{
 for(const api of [original,candidate]){
 const states=new Map(),listeners=new Map();let loads=0;
 const state=n=>{if(!states.has(n))states.set(n,new Map());return states.get(n)};
 const host={state,workspace:()=>'/unused',config:()=>({}),on:(n,f)=>listeners.set(n,f),loadTools:async()=>{loads++;return[{name:'echo',handler:x=>x}]},createContext:()=>({}),resolveConditions:async()=>true,log(){}};
 const mod=api.provideMcp(host);assert.equal(mod.name,'mcp');assert.deepEqual(mod.requires,['tools']);mod.install();await mod.start();
 await state('runtime').get('mcp').listTools();assert.equal(loads,1);
 listeners.get('package:added')();await state('runtime').get('mcp').listTools();assert.equal(loads,2);
 await mod.close();
 }
});
