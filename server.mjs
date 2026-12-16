import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const QRCode=require('./vendor/qr/index.js');
const QRLevel=require('./vendor/qr/QRErrorCorrectLevel.js');
import * as D from './domain.js';
import {buildContract,sha256} from './contract-pdf.mjs';
import {simulateProvider,verifyProvider} from './payment-adapter.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const dbPath=process.env.AUREVIA_DB || join(homedir(),'.aurevia-corporate','aurevia.sqlite');
mkdirSync(dirname(dbPath),{recursive:true});
const db=new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS workspace(id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0, identity INTEGER NOT NULL, rule_version INTEGER NOT NULL, policy TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS expert(workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(workspace_id,id));
CREATE TABLE IF NOT EXISTS diagnosis_rule(workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(workspace_id,id));
CREATE TABLE IF NOT EXISTS claim_case(workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,id TEXT NOT NULL,expert_id TEXT NOT NULL,status TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(workspace_id,id),FOREIGN KEY(workspace_id,expert_id) REFERENCES expert(workspace_id,id));
CREATE TABLE IF NOT EXISTS review(workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,id TEXT NOT NULL,case_id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(workspace_id,id),UNIQUE(workspace_id,case_id),FOREIGN KEY(workspace_id,case_id) REFERENCES claim_case(workspace_id,id));
CREATE TABLE IF NOT EXISTS audit_event(workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,seq INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(workspace_id,seq));
CREATE TABLE IF NOT EXISTS notification(workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,seq INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(workspace_id,seq));
CREATE INDEX IF NOT EXISTS case_expert_status ON claim_case(workspace_id,expert_id,status);
CREATE TABLE IF NOT EXISTS policy_history(workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,version INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(workspace_id,version));
CREATE TABLE IF NOT EXISTS rule_history(workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,version INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(workspace_id,version));`);
const json=JSON.stringify, parse=JSON.parse;
const assert=D.requireThat;
const roles=['consumer','expert','admin','review'];
const roleActions={consumer:['identity','request','book','pay','refund','sign','message','submit-review','report','account-kind'],expert:['accept','reject','complete','message','expert-save','reverify'],admin:['verify','save-rule','add-rule','policy-save','settle','moderate','listing-save'],review:[]};
const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}};
function put(id,s,rev){
 db.prepare('UPDATE workspace SET revision=?,identity=?,rule_version=?,policy=? WHERE id=?').run(rev,+s.identity,s.ruleVersion,json(s.policy),id);
 // Snapshot projections are written atomically, preserving referential integrity.
 for(const t of ['review','claim_case','expert','diagnosis_rule','audit_event','notification'])db.prepare(`DELETE FROM ${t} WHERE workspace_id=?`).run(id);
 for(const e of s.experts)db.prepare('INSERT INTO expert VALUES(?,?,?)').run(id,e.id,json(e));
 for(const r of s.rules)db.prepare('INSERT INTO diagnosis_rule VALUES(?,?,?)').run(id,r.id,json(r));
 for(const c of s.cases)db.prepare('INSERT INTO claim_case VALUES(?,?,?,?,?)').run(id,c.id,c.expertId,c.status,json(c));
 for(const r of s.reviews)db.prepare('INSERT INTO review VALUES(?,?,?,?)').run(id,r.id,r.caseId,json(r));
 for(const [i,a] of s.audit.entries())db.prepare('INSERT INTO audit_event VALUES(?,?,?)').run(id,i,json(a));
 for(const [i,n] of s.notifications.entries())db.prepare('INSERT INTO notification VALUES(?,?,?)').run(id,i,json(n));
 db.prepare('INSERT OR IGNORE INTO policy_history VALUES(?,?,?)').run(id,s.policy.version,json(s.policy));
 db.prepare('INSERT OR IGNORE INTO rule_history VALUES(?,?,?)').run(id,s.ruleVersion,json(s.rules));
}
function load(id){const w=db.prepare('SELECT * FROM workspace WHERE id=?').get(id);assert(w,'세션이 만료되었습니다.');const rows=(t,order='rowid')=>db.prepare(`SELECT payload FROM ${t} WHERE workspace_id=? ORDER BY ${order}`).all(id).map(r=>parse(r.payload));return {revision:w.revision,state:{version:1,identity:!!w.identity,ruleVersion:w.rule_version,policy:parse(w.policy),experts:rows('expert'),rules:rows('diagnosis_rule'),cases:rows('claim_case'),reviews:rows('review'),audit:rows('audit_event','seq'),notifications:rows('notification','seq')}};}
function newWorkspace(){const id=randomBytes(32).toString('hex');tx(()=>{db.prepare('INSERT INTO workspace VALUES(?,?,?,?,?,?)').run(id,0,0,1,'{}',new Date().toISOString());put(id,D.seed(),0)});return id;}
const text=(v,max=500)=>{assert(typeof v==='string'&&v.length<=max,'입력값이 올바르지 않습니다.');return v;};
const number=(v,min,max)=>{assert(typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max,'숫자 범위를 확인하세요.');return v;};
const one=(v,items)=>{assert(items.includes(v),'선택값이 올바르지 않습니다.');return v;};
const cats=D.categories.map(c=>c[0]);
function apply(s,p){
 const {role,action,arg='',expertId,caseId}=p; const data=p.data||{};
 assert(roles.includes(role),'잘못된 시연 역할입니다.');
 assert(roleActions[role].includes(action),'해당 역할에 허용되지 않은 작업입니다.');
 const expert=id=>{const e=s.experts.find(e=>e.id===id);assert(e,'전문가를 찾을 수 없습니다.');return e;};
 const claim=id=>{const c=s.cases.find(c=>c.id===id);assert(c,'사건을 찾을 수 없습니다.');if(role==='expert')assert(c.expertId===expertId,'담당 사건만 처리할 수 있습니다.');return c;};
 const review=id=>{const r=s.reviews.find(r=>r.id===id);assert(r,'후기를 찾을 수 없습니다.');return r;};
 const event=(name,target)=>D.log(s,role,name,target);
 switch(action){
 case 'identity':assert(data.consent===true,'동의가 필요합니다.');s.identity=true;event('MOCK_IDENTITY_VERIFIED','DEMO-CUSTOMER');break;
 case 'request':{const e=expert(arg);let d={category:e.category,detail:'전문가 직접 탐색',outcome:'review',version:s.ruleVersion};if(data.diagnosis){const x=data.diagnosis;one(x.category,[e.category]);one(x.detail,D.categories.find(c=>c[0]===x.category)[2]);one(x.stage,D.stages);d={category:x.category,detail:x.detail,stage:x.stage,insurer:one(x.insurer,['손해보험','생명보험']),sampleDoc:x.sampleDoc===true,...D.diagnose(s,x.category,x.stage)};}return D.createCase(s,arg,d).id;}
 case 'accept':case 'reject':{const c=claim(caseId);if(action==='accept')assert(expert(expertId).verification==='approved','인증 승인 필요');D.transition(c,['requested'],action==='accept'?'accepted':'rejected');event(action==='accept'?'MATCH_ACCEPTED':'MATCH_REJECTED',c.id);break;}
 case 'book':D.book(s,claim(caseId),text(data.slot,40));break;
 case 'pay':D.pay(s,claim(caseId));break;
 case 'refund':D.refund(s,claim(caseId));break;
 case 'sign':{const c=claim(caseId);assert(data.consent===true,'서명 동의가 필요합니다.');const img=text(data.png,600000);assert(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img),'가상 서명선 형식 오류');D.sign(s,c,img);break;}
 case 'complete':{const c=claim(caseId);D.transition(c,['signed'],'completed');event('CASE_COMPLETED',c.id);break;}
 case 'message':{const c=claim(caseId);const message=text(data.text).trim();assert(message&&['accepted','paid','signed','completed'].includes(c.status),'채팅할 수 없는 상태입니다.');c.messages.push({sender:role,text:message,at:new Date().toISOString()});event('MESSAGE_SENT',c.id);break;}
 case 'submit-review':D.submitReview(s,claim(caseId),number(data.rating,1,5),text(data.text,300).trim());break;
 case 'report':{const r=review(arg);assert(!r.reported,'이미 신고되었습니다.');r.reported=true;event('REVIEW_REPORTED',arg);break;}
 case 'moderate':{const r=review(arg);r.hidden=!r.hidden;event(r.hidden?'REVIEW_HIDDEN':'REVIEW_RESTORED',arg);break;}
 case 'expert-save':{const e=expert(expertId);e.price=Math.round(number(data.price,0,1000000));e.category=one(data.category,cats);event('EXPERT_PROFILE_UPDATED',expertId);break;}
 case 'reverify':expert(expertId).verification='pending';event('VERIFICATION_REQUESTED',expertId);break;
 case 'verify':{const [id,status]=text(arg,80).split(':');expert(id).verification=one(status,['approved','rejected','pending','suspended']);event('VERIFICATION_'+status.toUpperCase(),id);break;}
 case 'save-rule':{const r=s.rules.find(r=>r.id===arg);assert(r,'규칙이 없습니다.');Object.assign(r,{category:one(data.category,['all',...cats]),stage:one(data.stage,['all',...D.stages]),outcome:one(data.outcome,Object.keys(D.outcomes)),priority:number(data.priority,0,1000),enabled:data.enabled===true});s.ruleVersion++;event('RULE_VERSION_'+s.ruleVersion,arg);break;}
 case 'add-rule':{const id=D.uid('R');s.rules.push({id,category:'all',stage:'all',outcome:'review',priority:0,enabled:false});s.ruleVersion++;event('RULE_CREATED',id);break;}
 case 'policy-save':{const type=one(data.type,['none','fixed','percent']);s.policy={version:s.policy.version+1,type,value:type==='none'?0:number(data.value,0,type==='percent'?100:1000000),pg:number(data.pg,0,100),refund:number(data.refund,0,100),activeAt:new Date().toISOString()};event('BILLING_POLICY_UPDATED','v'+s.policy.version);break;}
 case 'settle':{const c=claim(arg);assert(c.status==='completed'&&c.booking?.payment==='paid'&&!c.settled,'정산할 수 없는 상태입니다.');c.settled=true;event('MOCK_PAYOUT_CONFIRMED',c.id);break;}
 }
 return null;
}
// STEP 03: append-only mock financial event journal, isolated by workspace.
db.exec(`CREATE TABLE IF NOT EXISTS payment_event (
 workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
 event_id TEXT NOT NULL, case_id TEXT NOT NULL, booking_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('APPROVAL','REFUND','PAYOUT')),
 amount INTEGER NOT NULL CHECK(amount>=0), policy_version INTEGER NOT NULL,
 snapshot TEXT NOT NULL, occurred_at TEXT NOT NULL,
 PRIMARY KEY(workspace_id,event_id), UNIQUE(workspace_id,booking_id,kind));
 CREATE TABLE IF NOT EXISTS idempotency_request (
 workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
 request_key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
 created_at TEXT NOT NULL, PRIMARY KEY(workspace_id,request_key));
 CREATE INDEX IF NOT EXISTS payment_event_case ON payment_event(workspace_id,case_id);`);
db.exec(`CREATE TABLE IF NOT EXISTS payment_attempt (
 workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
 event_id TEXT NOT NULL, booking_id TEXT NOT NULL, case_id TEXT NOT NULL,
 amount INTEGER NOT NULL CHECK(amount>=0), status TEXT NOT NULL CHECK(status IN ('APPROVED','DECLINED','TIMEOUT')),
 occurred_at TEXT NOT NULL, PRIMARY KEY(workspace_id,event_id));
 CREATE INDEX IF NOT EXISTS payment_attempt_booking ON payment_attempt(workspace_id,booking_id);`);
function paymentAttempt(id,state,p){
 assert(p.role==='consumer','소비자 역할만 결제 가능합니다.');
 const c=state.cases.find(c=>c.id===p.caseId);
 assert(c?.status==='accepted'&&c.booking?.payment==='pending','결제 가능한 예약이 아닙니다.');
 const b=c.booking;
 assert(Date.parse(b.slot)>Date.now(),'예약 시간이 지났습니다.');
 const scenario=one(p.data?.scenario??'success',['success','decline','timeout']);
 const event=verifyProvider(simulateProvider({bookingId:b.id,amount:b.amount,scenario}));
 assert(event.bookingId===b.id&&event.amount===b.amount,'공급사 거래 정보 불일치');
 const result=db.prepare('INSERT OR IGNORE INTO payment_attempt VALUES(?,?,?,?,?,?,?)').run(id,event.eventId,b.id,c.id,b.amount,event.status,event.occurredAt);
 assert(result.changes===1,'이미 처리한 이벤트입니다.');
 b.lastAttempt={status:event.status,eventId:event.eventId,at:event.occurredAt};
 if(event.status==='APPROVED'){D.pay(state,c);journal(id,c,'APPROVAL');}
 else D.log(state,'consumer','MOCK_PAYMENT_'+event.status,c.id);
 return {paymentStatus:event.status,eventId:event.eventId};
}
function journal(id,c,kind,at=new Date().toISOString(),source='live'){
 const b=c.booking;if(!b?.paymentId)return;
 const l=D.ledger(b.amount,b.policy,b.refund||0);
 const amount=kind==='APPROVAL'?b.amount:kind==='REFUND'?l.refund:l.net;
 db.prepare('INSERT OR IGNORE INTO payment_event VALUES(?,?,?,?,?,?,?,?,?)').run(id,b.paymentId+':'+kind,c.id,b.id,kind,amount,b.policy.version,json({paymentId:b.paymentId,policy:b.policy,ledger:kind==='APPROVAL'?D.ledger(b.amount,b.policy,0):l,source}),at);
}
// Migrate historical mock transactions without changing the original cases.
tx(()=>{for(const w of db.prepare('SELECT id FROM workspace').all()){
 for(const c of load(w.id).state.cases){const b=c.booking;if(!b?.paymentId)continue;
 journal(w.id,c,'APPROVAL',b.paidAt||c.created,'migration');
 if(b.payment==='refunded')journal(w.id,c,'REFUND',load(w.id).state.audit.find(a=>a.target===c.id&&a.event==='MOCK_REFUND')?.at||b.paidAt||c.created,'migration');
 if(c.settled)journal(w.id,c,'PAYOUT',load(w.id).state.audit.find(a=>a.target===c.id&&a.event==='MOCK_PAYOUT_CONFIRMED')?.at||b.paidAt||c.created,'migration');
 }} });
function ledgerView(id){const events=db.prepare('SELECT event_id,case_id,booking_id,kind,amount,policy_version,snapshot,occurred_at FROM payment_event WHERE workspace_id=? ORDER BY occurred_at,event_id').all(id).map(e=>({...e,snapshot:parse(e.snapshot)}));
 const {state}=load(id);const rows=state.cases.filter(c=>c.booking?.paymentId).map(c=>{const b=c.booking;const l=D.ledger(b.amount,b.policy,b.refund||0);const es=events.filter(e=>e.booking_id===b.id);const sums=k=>es.filter(e=>e.kind===k).reduce((a,e)=>a+e.amount,0);const valid=sums('APPROVAL')===l.amount&&sums('REFUND')===l.refund&&sums('PAYOUT')===(c.settled?l.net:0);return {caseId:c.id,bookingId:b.id,policyVersion:b.policy.version,...l,paidOut:sums('PAYOUT'),status:!valid?'MISMATCH':c.settled?'SETTLED':b.payment==='refunded'&&l.net>0?'MANUAL_REVIEW':b.payment==='refunded'?'REFUNDED':'PENDING',valid};});
 return {mode:'mock only',events,rows,summary:{approved:events.filter(e=>e.kind==='APPROVAL').reduce((a,e)=>a+e.amount,0),refunded:events.filter(e=>e.kind==='REFUND').reduce((a,e)=>a+e.amount,0),paidOut:events.filter(e=>e.kind==='PAYOUT').reduce((a,e)=>a+e.amount,0),mismatches:rows.filter(r=>!r.valid).length,manualReview:rows.filter(r=>r.status==='MANUAL_REVIEW').length}};}
function schemaView(){return db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(t=>({name:t.name,ddl:t.sql,columns:db.prepare('PRAGMA table_info('+t.name+')').all(),foreignKeys:db.prepare('PRAGMA foreign_key_list('+t.name+')').all()}));}
db.exec(`CREATE TABLE IF NOT EXISTS contract_document (
 workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
 document_id TEXT NOT NULL,case_id TEXT NOT NULL,template_version TEXT NOT NULL,
 signed_at TEXT NOT NULL,pdf BLOB NOT NULL,sha256 TEXT NOT NULL,snapshot TEXT NOT NULL,
 PRIMARY KEY(workspace_id,document_id), UNIQUE(workspace_id,case_id));`);
function storeContract(id,c){const doc=buildContract(c);db.prepare('INSERT INTO contract_document VALUES(?,?,?,?,?,?,?,?)').run(id,c.document.id,c.id,c.document.version,c.document.signedAt,doc.pdf,doc.hash,json(doc.snapshot));return doc.hash;}
// Preserve old case records. Valid legacy canvas marks are migrated; malformed ones remain flagged.
tx(()=>{for(const w of db.prepare('SELECT id FROM workspace').all()){for(const c of load(w.id).state.cases){if(!c.document||db.prepare('SELECT 1 FROM contract_document WHERE workspace_id=? AND case_id=?').get(w.id,c.id))continue;try{storeContract(w.id,c);}catch(e){console.warn('Legacy demo document not migrated:',c.id);}}}});
function documentView(id){const rows=db.prepare('SELECT document_id,case_id,template_version,signed_at,pdf,sha256 FROM contract_document WHERE workspace_id=? ORDER BY signed_at DESC').all(id);const docs=rows.map(({pdf,...r})=>({...r,bytes:pdf.length,integrity:sha256(pdf)===r.sha256}));return {documents:docs,legacyMissing:load(id).state.cases.filter(c=>c.document&&!docs.some(d=>d.case_id===c.id)).map(c=>c.id)};}
// Release: demo role grants, account and listing configuration. No real identity claims.
db.exec(`CREATE TABLE IF NOT EXISTS demo_account(workspace_id TEXT PRIMARY KEY REFERENCES workspace(id) ON DELETE CASCADE,kind TEXT NOT NULL CHECK(kind IN ('individual','business')),updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS expert_listing(workspace_id TEXT NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,expert_id TEXT NOT NULL,enabled INTEGER NOT NULL,until_at TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(workspace_id,expert_id));`);
const roleSecret=randomBytes(32);
function grant(id,role,expertId){one(role,roles);if(role==='expert')assert(load(id).state.experts.some(e=>e.id===expertId),'전문가 없음');const payload=Buffer.from(json({id,role,expertId:role==='expert'?expertId:null,exp:Date.now()+15*60*1000})).toString('base64url');return payload+'.'+createHmac('sha256',roleSecret).update(payload).digest('base64url');}
function roleValid(token,id,p){try{const [payload,sig,extra]=String(token||'').split('.');if(extra||!payload||!sig||payload.length>1024)return false;const want=createHmac('sha256',roleSecret).update(payload).digest();const got=Buffer.from(sig,'base64url');if(got.length!==want.length||!timingSafeEqual(got,want))return false;const t=parse(Buffer.from(payload,'base64url').toString());return t.id===id&&t.role===p.role&&t.exp>Date.now()&&(p.role!=='expert'||t.expertId===p.expertId);}catch{return false;}}
function publicOrigin(req){const host=String(req.headers.host||'');assert(/^[A-Za-z0-9.-]+(?::[0-9]+)?$/.test(host),'Host 오류');const https=process.env.AUREVIA_PUBLIC==='1'||req.headers['x-forwarded-proto']==='https'||req.headers['cf-visitor']==='{\"scheme\":\"https\"}';return (https?'https://':'http://')+host;}
function extraView(id){const s=load(id).state;const account=db.prepare('SELECT kind,updated_at FROM demo_account WHERE workspace_id=?').get(id)||{kind:'individual',updated_at:null};const listings=db.prepare('SELECT expert_id,enabled,until_at,updated_at FROM expert_listing WHERE workspace_id=?').all(id);return {account,listings,counts:{cases:s.cases.length,accepted:s.cases.filter(c=>['accepted','paid','signed','completed'].includes(c.status)).length,completed:s.cases.filter(c=>c.status==='completed').length,approved:s.experts.filter(e=>e.verification==='approved').length,pending:s.experts.filter(e=>e.verification==='pending').length,reports:s.reviews.filter(r=>r.reported&&!r.hidden).length,bookings:s.cases.filter(c=>c.booking&&c.status!=='cancelled').length},caseStates:Object.entries(D.statusNames).map(([status,label])=>({status,label,count:s.cases.filter(c=>c.status===status).length})),policyVersion:s.policy.version,ruleVersion:s.ruleVersion,calendar:s.cases.filter(c=>c.booking&&c.status!=='cancelled').map(c=>({caseId:c.id,expertId:c.expertId,slot:c.booking.slot,status:c.status})),experts:s.experts.map(({id,name,category,verification,price})=>({id,name,category,verification,price})),financial:ledgerView(id).summary,contracts:documentView(id).documents.map(({integrity})=>({integrity}))};}
const files={'/operations.html':'operations.html','/operations.js':'operations.js','/contract-center.html':'contract-center.html','/contract-center.js':'contract-center.js','/payment-lab.html':'payment-lab.html','/payment-lab.js':'payment-lab.js','/engineering.html':'engineering.html','/engineering.js':'engineering.js','/openapi.json':'openapi.json','/':'index.html','/index.html':'index.html','/app.js':'app.js','/domain.js':'domain.js','/review.js':'review.js','/style.css':'style.css','/assets/hero.jpg':'assets/hero.jpg','/assets/consulting.jpg':'assets/consulting.jpg','/assets/architecture.svg':'assets/architecture.svg','/favicon.svg':'favicon.svg'};
const mime={json:'application/json; charset=utf-8',html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',jpg:'image/jpeg',svg:'image/svg+xml'};
function respond(res,status,body){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(json(body));}
async function body(req){let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>1000000)throw Error('요청 크기 제한을 초과했습니다.');chunks.push(chunk);}return parse(Buffer.concat(chunks).toString());}
function workspace(req,res){const id=(req.headers.cookie||'').match(/(?:^|;\s*)aurevia_session=([a-f0-9]{64})(?:;|$)/)?.[1];if(id&&db.prepare('SELECT 1 FROM workspace WHERE id=?').get(id))return id;const newId=newWorkspace();res.setHeader('Set-Cookie',`aurevia_session=${newId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${process.env.AUREVIA_PUBLIC==='1'||req.headers['x-forwarded-proto']==='https'?'; Secure':''}`);return newId;}
const server=http.createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://localhost');const path=url.pathname;
 res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
 if(req.method==='POST'&&req.headers.origin&&req.headers.origin!==publicOrigin(req))return respond(res,403,{error:'허용되지 않는 출처'});
 if(path==='/api/demo-role'&&req.method==='POST'){if(!(req.headers['content-type']||'').startsWith('application/json'))return respond(res,415,{error:'JSON 요청만 허용'});const p=await body(req);return respond(res,200,{token:grant(workspace(req,res),p.role,p.expertId),mode:'freely switchable demo role; not identity authentication'});}
 if(path==='/api/operations'&&req.method==='GET')return respond(res,200,extraView(workspace(req,res)));
 if(path==='/api/expert-qr'&&req.method==='GET'){const id=workspace(req,res);const e=load(id).state.experts.find(e=>e.id===url.searchParams.get('id')&&e.verification==='approved');if(!e)return respond(res,404,{error:'승인 전문가만 QR 제공'});const dest=publicOrigin(req)+'/?expert='+encodeURIComponent(e.id);const qr=new QRCode(-1,QRLevel.M);qr.addData(dest);qr.make();const n=qr.getModuleCount();let d='';for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(qr.isDark(y,x))d+=`M${x+4} ${y+4}h1v1h-1z`;res.writeHead(200,{'Content-Type':'image/svg+xml','Cache-Control':'no-store'});return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n+8} ${n+8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="${d}" fill="#173656"/></svg>`);}

 if(path==='/api/health'&&req.method==='GET')return respond(res,200,{status:'ok',storage:'SQLite',mode:'isolated synthetic demo',version:1});
 if(path==='/api/schema'&&req.method==='GET')return respond(res,200,{tables:schemaView()});
 if(path==='/api/payment-attempts'&&req.method==='GET')return respond(res,200,{mode:'mock provider only',attempts:db.prepare('SELECT event_id,booking_id,case_id,amount,status,occurred_at FROM payment_attempt WHERE workspace_id=? ORDER BY occurred_at DESC').all(workspace(req,res))});
 if(path==='/api/ledger'&&req.method==='GET')return respond(res,200,ledgerView(workspace(req,res)));
 if(path==='/api/contracts'&&req.method==='GET')return respond(res,200,documentView(workspace(req,res)));
 const docMatch=path.match(/^\/api\/contracts\/([A-Za-z0-9_-]+)\/pdf$/);
 if(docMatch&&req.method==='GET'){const id=workspace(req,res);const d=db.prepare('SELECT pdf,sha256 FROM contract_document WHERE workspace_id=? AND document_id=?').get(id,docMatch[1]);if(!d)return respond(res,404,{error:'현재 세션의 PDF가 없습니다.'});if(sha256(d.pdf)!==d.sha256)return respond(res,409,{error:'문서 무결성 검증 실패'});res.writeHead(200,{'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="${docMatch[1]}.pdf"`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});return res.end(Buffer.from(d.pdf));}
 if(path==='/api/state' &&req.method==='GET')return respond(res,200,load(workspace(req,res)));
 if(path==='/api/action'&&req.method==='POST'){
  // Browser requests must be same-origin; no CORS support.
  // Origin checked above for HTTP and HTTPS deployment.
  if(!(req.headers['content-type']||'').startsWith('application/json'))return respond(res,415,{error:'JSON 요청만 허용됩니다.'});
  const p=await body(req);const id=workspace(req,res);if(!roleValid(req.headers['x-demo-role'],id,p))return respond(res,403,{error:'시연 역할 토큰이 없거나 만료되었습니다. 화면을 새로고침하세요.'});
  const result=tx(()=>{const current=load(id);
 const key=p.requestKey; if(key!==undefined)assert(typeof key==='string'&&/^[a-zA-Z0-9_-]{8,100}$/.test(key),'멱등성 키 형식 오류');
 const hash=createHash('sha256').update(json([p.action,p.arg,p.role,p.expertId,p.caseId,p.data])).digest('hex');
 if(key){const previous=db.prepare('SELECT fingerprint,result FROM idempotency_request WHERE workspace_id=? AND request_key=?').get(id,key);if(previous){assert(previous.fingerprint===hash,'동일 요청 키에 다른 요청을 사용할 수 없습니다.');return {...current,result:parse(previous.result),replayed:true};}}
 if(p.revision!==current.revision)return {...current,conflict:true};
 if(p.action==='reset'){for(const t of ['policy_history','rule_history','payment_event','idempotency_request','payment_attempt','contract_document','demo_account','expert_listing'])db.prepare(`DELETE FROM ${t} WHERE workspace_id=?`).run(id);current.state=D.seed();current.result=null;}
 else if(p.action==='diagnose'){one(p.data.category,cats);one(p.data.stage,D.stages);return {...current,result:D.diagnose(current.state,p.data.category,p.data.stage)};}
 else if(p.action==='account-kind'){assert(p.role==='consumer','소비자 역할 필요');const kind=one(p.data?.kind,['individual','business']);db.prepare('INSERT INTO demo_account VALUES(?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET kind=excluded.kind,updated_at=excluded.updated_at').run(id,kind,new Date().toISOString());D.log(current.state,'consumer','DEMO_ACCOUNT_KIND',kind);current.result=null;}
 else if(p.action==='listing-save'){assert(p.role==='admin','관리자 역할 필요');const e=current.state.experts.find(e=>e.id===p.arg);assert(e,'전문가 없음');const enabled=p.data?.enabled===true;assert(!enabled||e.verification==='approved','승인 전문가만 등재 가능');const until=text(p.data?.until,10);assert(/^\d{4}-\d{2}-\d{2}$/.test(until)&&Number.isFinite(Date.parse(until)),'종료일 오류');if(enabled)assert(Date.parse(until+'T23:59:59+09:00')>Date.now(),'미래 종료일 필요');db.prepare('INSERT INTO expert_listing VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,expert_id) DO UPDATE SET enabled=excluded.enabled,until_at=excluded.until_at,updated_at=excluded.updated_at').run(id,e.id,+enabled,until,new Date().toISOString());D.log(current.state,'admin','DEMO_LISTING_UPDATED',e.id);current.result=null;}
 else if(p.action==='pay'){current.result=paymentAttempt(id,current.state,p);}
 else {current.result=apply(current.state,p);if(p.action==='sign'){const c=current.state.cases.find(c=>c.id===p.caseId);storeContract(id,c);D.log(current.state,'consumer','DEMO_PDF_SEALED',c.id);}if(['refund','settle'].includes(p.action)){const c=current.state.cases.find(c=>c.id===(p.action==='settle'?p.arg:p.caseId));journal(id,c,({pay:'APPROVAL',refund:'REFUND',settle:'PAYOUT'})[p.action]);}}
 current.revision++;put(id,current.state,current.revision);
 if(key)db.prepare('INSERT INTO idempotency_request VALUES(?,?,?,?,?)').run(id,key,hash,json(current.result??null),new Date().toISOString());return current;});
  return respond(res,result.conflict?409:200,result);
 }
 if(req.method!=='GET'||!Object.hasOwn(files,path))return respond(res,404,{error:'Not found'});
 const filename=files[path];const data=readFileSync(join(root,filename));res.writeHead(200,{'Content-Type':mime[filename.split('.').pop()]||'application/octet-stream','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(data);
 }catch(e){respond(res,400,{error:e.message||'요청 실패'});}});
const port=Number(process.env.PORT||5181);server.listen(port,process.env.HOST||'127.0.0.1',()=>console.log(`AUREVIA API + SQLite: http://127.0.0.1:${port}`));

