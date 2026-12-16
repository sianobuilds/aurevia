import {DurableObject} from 'cloudflare:workers';
import {randomBytes} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {createRoute} from './routes.mjs';
const sessionPattern=/(?:^|;\s*)aurevia_session=([a-f0-9]{64})(?:;|$)/;
const json=(obj,status=200)=>Response.json(obj,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const pages=new Set(['/','/index.html','/engineering.html','/payment-lab.html','/contract-center.html','/operations.html']);
export class AureviaWorkspace extends DurableObject {
 constructor(ctx,env){super(ctx,env);this.route=createRoute(ctx.storage);}
 async fetch(request){
  const url=new URL(request.url),session=request.headers.get('cookie')?.match(sessionPattern)?.[1];
  if(!session)return json({error:'Missing demo session'},400);
  const headers=Object.fromEntries(request.headers);const chunks=[];let size=0;
  if(request.body){const reader=request.body.getReader();try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1000000){await reader.cancel();return json({error:'Request too large'},413);}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}}
  const req={url:url.pathname+url.search,origin:url.origin,session,method:request.method,headers,async *[Symbol.asyncIterator](){yield* chunks;}};
  let status=200,body=null;const h=new Headers();const res={setHeader(k,v){h.set(k,v)},writeHead(code,more){status=code;for(const [k,v] of Object.entries(more||{}))h.set(k,v)},end(v){body=v??null}};
  await this.route(req,res);return new Response(body,{status,headers:h});
 }
}
export default {async fetch(request,env){
 const url=new URL(request.url);const path=url.pathname;
 if(request.method==='POST'&&request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return json({error:'Origin mismatch'},403);
 if(path==='/api/health'&&request.method==='GET')return json({status:'ok',storage:'Cloudflare Durable Objects / SQLite',mode:'isolated synthetic demo',version:1});
 const original=request.headers.get('cookie')?.match(sessionPattern)?.[1];
 const session=original||randomBytes(32).toString('hex');
 let response;
 if(path.startsWith('/api/')){
  const headers=new Headers(request.headers);headers.set('cookie',`aurevia_session=${session}`);
  const forwarded=new Request(request.url,{method:request.method,headers,redirect:'manual',...(['GET','HEAD'].includes(request.method)?{}:{body:request.body,duplex:'half'})});
  response=await env.WORKSPACES.get(env.WORKSPACES.idFromName(session)).fetch(forwarded);
 }else{
  if(!['GET','HEAD'].includes(request.method))return json({error:'Method not allowed'},405);
  if(path==='/'){url.pathname='/index.html';response=await env.ASSETS.fetch(new Request(url,request));}
  else response=await env.ASSETS.fetch(request);
 }
 const headers=new Headers(response.headers);headers.set('X-Content-Type-Options','nosniff');headers.set('X-Frame-Options','DENY');headers.set('Referrer-Policy','no-referrer');
 if(!original&&(pages.has(path)||path.startsWith('/api/'))){headers.append('Set-Cookie',`aurevia_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${url.protocol==='https:'?'; Secure':''}`);headers.set('Cache-Control','no-store');}
 return new Response(response.body,{status:response.status,headers});
}};
