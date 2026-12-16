from pathlib import Path
import re, shutil
root=Path(__file__).resolve().parent.parent
out=root/'cloudflare'
s=(root/'server.mjs').read_text()
for required in ['function paymentAttempt(', 'function storeContract(', 'function roleValid(', 'function extraView(', 'const server=http.createServer', 'const roleSecret=randomBytes(32);']:
    if required not in s: raise SystemExit('Final release required: missing '+required)
# Keep the existing domain functions, SQL DDL, transaction logic and routes. Adapt transport and storage only.
start=s.index('db.exec(`PRAGMA')
end=s.index('const port=Number(process.env.PORT')
s=s[start:end]
s=s.replace('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;','')
s=s.replace("const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}};",'const tx=fn=>storage.transactionSync(fn);')
s=s.replace("function newWorkspace(){const id=randomBytes(32).toString('hex');",'function newWorkspace(id){')
s=re.sub(r'const roleSecret=randomBytes\(32\);', '''db.exec('CREATE TABLE IF NOT EXISTS demo_signing_key(id INTEGER PRIMARY KEY, secret TEXT NOT NULL);');
let keyRow=db.prepare('SELECT secret FROM demo_signing_key WHERE id=1').get();
if(!keyRow){const secret=randomBytes(32).toString('hex');db.prepare('INSERT INTO demo_signing_key VALUES(1,?)').run(secret);keyRow={secret};}
const roleSecret=Buffer.from(keyRow.secret,'hex');''', s, count=1)
s=re.sub(r'function publicOrigin\(req\)\{.*?\}\nfunction extraView', 'function publicOrigin(req){return req.origin;}\nfunction extraView', s, count=1, flags=re.S)
s=re.sub(r'const files=\{.*?\};\nconst mime=\{.*?\};\n', '', s, count=1, flags=re.S)
s=re.sub(r'function workspace\(req,res\)\{.*?\}\nconst server=http.createServer\(async\(req,res\)=>\{try\{', '''function workspace(req,res){const id=req.session;if(!db.prepare('SELECT 1 FROM workspace WHERE id=?').get(id))newWorkspace(id);return id;}
return async function route(req,res){try{''', s, count=1, flags=re.S)
s=s.replace("storage:'SQLite',mode:","storage:'Cloudflare Durable Objects / SQLite',mode:")
s=s.replace("if(req.method!=='GET'||!Object.hasOwn(files,path))return respond(res,404,{error:'Not found'});\n const filename=files[path];const data=readFileSync(join(root,filename));res.writeHead(200,{'Content-Type':mime[filename.split('.').pop()]||'application/octet-stream','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});res.end(data);", "return respond(res,404,{error:'Not found'});")
s=s.replace("}catch(e){respond(res,400,{error:e.message||'요청 실패'});}});", "}catch(e){respond(res,400,{error:e.message||'요청 실패'});}};")
s=s.replace("const result=tx(()=>{const current=load(id);", "const result=tx(()=>{const current=load(id);assert(current.revision<300||p.action==='reset'||p.action==='diagnose','데모 사용량 제한: 초기화 후 다시 시도하세요.');if(p.action==='request')assert(current.state.cases.length<20,'데모 사건은 최대 20건입니다.');")
s=s.replace("name NOT LIKE 'sqlite_%' ORDER BY name", "name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name!='demo_signing_key' ORDER BY name")
for forbidden in ['process.env','http.createServer','readFileSync','BEGIN IMMEDIATE','newWorkspace()']:
    if forbidden in s: raise SystemExit('Unexpected source: '+forbidden)
header='''// Generated from the local release. Do not edit; run prepare.py.
import {randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';
import QRCode from '../vendor/qr/index.js';
import QRLevel from '../vendor/qr/QRErrorCorrectLevel.js';
import * as D from '../domain.js';
import {buildContract,sha256} from '../contract-pdf.mjs';
import {simulateProvider,verifyProvider} from './mock-payment.mjs';
export function createRoute(storage){
 const sql=storage.sql;
 const bind=v=>ArrayBuffer.isView(v)?v.buffer.slice(v.byteOffset,v.byteOffset+v.byteLength):v;
 const row=r=>Object.fromEntries(Object.entries(r).map(([k,v])=>[k,v instanceof ArrayBuffer?Buffer.from(v):v]));
 const db={exec(q){for(const statement of q.split(';').map(x=>x.trim()).filter(Boolean))sql.exec(statement).toArray();},prepare(q){return {all(...args){return sql.exec(q,...args.map(bind)).toArray().map(row)},get(...args){const r=sql.exec(q,...args.map(bind)).toArray()[0];return r?row(r):undefined;},run(...args){const cursor=sql.exec(q,...args.map(bind));cursor.toArray();return {changes:Number(cursor.rowsWritten>0)};}};}};
'''
(out/'routes.mjs').write_text(header+s+'\n}\n')
payment=(root/'payment-adapter.mjs').read_text().replace('const secret=randomBytes(32);','let secret;').replace("createHmac('sha256',secret)","createHmac('sha256',secret??=randomBytes(32))")
(out/'mock-payment.mjs').write_text(payment)
# Publish only browser assets; source files, private DB and credentials cannot be served.
public=out/'public'
public.mkdir(exist_ok=True)
for f in public.iterdir():
    if f.is_dir(): shutil.rmtree(f)
    else: f.unlink()
for name in ['index.html','app.js','domain.js','review.js','style.css','favicon.svg','engineering.html','engineering.js','payment-lab.html','payment-lab.js','contract-center.html','contract-center.js','operations.html','operations.js','openapi.json']:
    shutil.copy2(root/name,public/name)
(public/'assets').mkdir()
for name in ['hero.jpg','consulting.jpg','architecture.svg']:
    src=root/'assets'/name
    if src.is_file(): shutil.copy2(src,public/'assets'/name)
    else: print('Optional image missing:', name)
p=public/'review.js'
p.write_text(p.read_text().replace('Node.js REST API와 SQLite를 사용하며','Cloudflare Workers REST API와 Durable Objects SQLite를 사용하며').replace('Node.js REST API 및 SQLite에 연결됩니다','Cloudflare Workers REST API 및 Durable Objects SQLite에 연결됩니다'))
p=public/'app.js'
p.write_text(p.read_text().replace('API 서버를 실행해 주세요 (5181 포트).','클라우드 API 연결 상태를 확인해 주세요.'))
print('Cloudflare source and allowlisted assets prepared.')
