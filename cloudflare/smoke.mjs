import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const base=process.argv[2]?.replace(/\/$/,'');if(!base)throw Error('Usage: node cloudflare/smoke.mjs https://...workers.dev');
let cookie='',revision=0;
 async function req(path,data,token,headers={},session=cookie){const r=await fetch(base+path,{redirect:'manual',method:data===undefined?'GET':'POST',headers:{...(session?{Cookie:session}:{}),...(data===undefined?{}:{'Content-Type':'application/json'}),...(token?{'X-Demo-Role':token}:{}),...headers},...(data===undefined?{}:{body:JSON.stringify(data)})});if(!cookie&&r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];if(r.status>=300)console.log('HTTP',data===undefined?'GET':'POST',path,r.status,(await r.clone().text()).slice(0,400),r.headers.get('location')||'');return r;}
 async function get(path){const r=await req(path);assert.equal(r.status,200,path);return r.json();}
 async function token(role,expertId='E01'){const r=await req('/api/demo-role',{role,expertId});assert.equal(r.status,200);return (await r.json()).token;}
 async function action(role,action,arg='',data={},caseId='',expertId='E01',key=crypto.randomUUID()){const t=await token(role,expertId);const r=await req('/api/action',{role,action,arg,data,caseId,expertId,revision,requestKey:key},t);const j=await r.json();assert.equal(r.status,200,`${action}: ${JSON.stringify(j.error)}`);revision=j.revision;return j;}
 assert.equal((await fetch(base+'/api/health')).status,200);
 const initial=await get('/api/state');revision=initial.revision;assert.equal(initial.state.experts.length,6);
 assert.equal((await req('/api/action',{role:'admin',action:'reset',revision})).status,403);
 const consumer=await token('consumer');assert.equal((await req('/api/action',{role:'admin',action:'reset',revision},consumer)).status,403);
 assert.equal((await req('/api/demo-role',{role:'admin'},null,{Origin:'https://evil.invalid'})).status,403);
 assert.equal((await req('/api/demo-role',{role:'consumer'},null,{Origin:base})).status,200);
 await action('consumer','account-kind','',{kind:'business'});assert.equal((await get('/api/operations')).account.kind,'business');
 await action('consumer','identity','',{consent:true});const c=(await action('consumer','request','E01')).result;
 const bad=await req('/api/action',{role:'expert',action:'accept',caseId:c,expertId:'E02',revision},await token('expert','E02'));assert.equal(bad.status,400);
 await action('expert','accept','',{},c);const slot=new Date(Date.now()+86400000).toISOString();await action('consumer','book','',{slot},c);
 await action('consumer','pay','',{scenario:'decline'},c);let state=(await get('/api/state')).state;assert.equal(state.cases[0].booking.payment,'pending');
 await action('consumer','pay','',{scenario:'success'},c);state=(await get('/api/state')).state;assert.equal(state.cases[0].booking.payment,'paid');
 await action('admin','policy-save','',{type:'percent',value:10,pg:3,refund:100});assert.equal((await get('/api/state')).state.cases[0].booking.policy.version,1);
 await action('consumer','sign','',{consent:true,png:readFileSync(new URL('../tests/signature.txt',import.meta.url),'utf8')},c);
 const docs=await get('/api/contracts');assert.equal(docs.documents.length,1);assert(docs.documents[0].integrity);const pdf=await req('/api/contracts/'+docs.documents[0].document_id+'/pdf');assert.equal(pdf.status,200);assert((await pdf.text()).startsWith('%PDF-'));
 await action('expert','complete','',{},c);await action('consumer','submit-review','',{rating:5,text:'가상 거래 후기'},c);await action('admin','settle',c);assert.equal((await get('/api/ledger')).summary.mismatches,0);assert.equal((await get('/api/ledger')).summary.paidOut,37830);
 await action('admin','listing-save','E01',{enabled:true,until:new Date(Date.now()+86400000*30).toISOString().slice(0,10)});const ops=await get('/api/operations');assert.equal(ops.listings[0].enabled,1);assert.equal(ops.counts.completed,1);assert.equal(ops.calendar.length,1);
 const qr=await req('/api/expert-qr?id=E01');assert.equal(qr.status,200);assert((await qr.text()).includes('<svg'));assert.equal((await req('/api/expert-qr?id=E06')).status,404);
 const other=await req('/api/state',undefined,null,{},'');assert.equal((await other.json()).state.cases.length,0);const otherCookie=other.headers.get('set-cookie').split(';')[0];assert.equal((await req('/api/contracts/'+docs.documents[0].document_id+'/pdf',undefined,null,{},otherCookie)).status,404);assert.equal((await req('/api/action',{role:'consumer',action:'reset',revision:0},consumer,{},otherCookie)).status,403);
 for(const path of ['/','/engineering.html','/payment-lab.html','/contract-center.html','/operations.html','/openapi.json'])assert.equal((await req(path)).status,200,path);
 assert.equal((await req('/server.mjs')).status,404);assert.equal((await req('/api/schema')).status,200);assert.equal((await req('/app.js')).status,200);await action('consumer','reset');assert.equal((await get('/api/operations')).listings.length,0);assert.equal((await get('/api/contracts')).documents.length,0);

console.log('PASS: public API, workflow, payment, PDF, ledger, QR, session isolation and static pages');
