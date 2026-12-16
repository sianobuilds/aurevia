import {inflateSync,deflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
// Bounded decoder for browser canvas PNGs (8-bit, non-interlaced RGB/RGBA).
function decode(value){
 const fail=()=>{throw Error('가상 서명 PNG 형식 또는 크기가 올바르지 않습니다.');};
 if(typeof value!=='string'||!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value)||value.length>600000)fail();
 const b=Buffer.from(value.split(',')[1],'base64');
 if(b.length<45||b.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')fail();
 let w,h,n,parts=[],end=false,header=false;
 for(let p=8;p+12<=b.length;){const len=b.readUInt32BE(p),type=b.toString('ascii',p+4,p+8),start=p+8,stop=start+len;if(stop+4>b.length)fail();
 if(type==='IHDR'){if(header||p!==8||len!==13)fail();header=true;w=b.readUInt32BE(start);h=b.readUInt32BE(start+4);const ct=b[start+9];n=ct===6?4:ct===2?3:0;if(!w||!h||w>1200||h>400||!n||b[start+8]!==8||b[start+10]||b[start+11]||b[start+12])fail();}
 else if(type==='IDAT'){if(!header)fail();parts.push(b.subarray(start,stop));}
 else if(type==='IEND'){end=true;break;}p=stop+4;}
 if(!header||!end||!parts.length)fail();const stride=w*n;const expected=(stride+1)*h;const raw=inflateSync(Buffer.concat(parts),{maxOutputLength:expected});if(raw.length!==expected)fail();
 const rgb=Buffer.alloc(w*h),prev=Buffer.alloc(stride);let ink=0;
 const paeth=(a,b,c)=>{const p=a+b-c,aa=Math.abs(p-a),bb=Math.abs(p-b),cc=Math.abs(p-c);return aa<=bb&&aa<=cc?a:bb<=cc?b:c;};
 for(let y=0;y<h;y++){const f=raw[y*(stride+1)],row=Buffer.alloc(stride);if(f>4)fail();for(let x=0;x<stride;x++){const a=x>=n?row[x-n]:0,bb=prev[x],c=x>=n?prev[x-n]:0;row[x]=(raw[y*(stride+1)+1+x]+[0,a,bb,Math.floor((a+bb)/2),paeth(a,bb,c)][f])&255;}
 for(let x=0;x<w;x++){const i=x*n,a=n===4?row[i+3]/255:1,g=Math.round((.299*row[i]+.587*row[i+1]+.114*row[i+2])*a+255*(1-a));rgb[y*w+x]=g;if(g<210)ink++;}row.copy(prev);}
 if(ink<8)throw Error('빈 서명입니다. 임의의 선을 그려주세요.');return {w,h,bytes:deflateSync(rgb)};
}
const ascii=s=>String(s).replace(/[^\x20-\x7e]/g,'?').replace(/[\\()]/g,'\\$&');
const line=(x,y,size,text)=>`BT /F1 ${size} Tf ${x} ${y} Td (${ascii(text)}) Tj ET\n`;
function stream(data,extra=''){data=Buffer.isBuffer(data)?data:Buffer.from(data);return Buffer.concat([Buffer.from(`<< /Length ${data.length} ${extra} >>\nstream\n`),data,Buffer.from('\nendstream')]);}
export function buildContract(c){const d=c.document,img=decode(d.signatureImage);const snapshot={documentId:d.id,caseId:c.id,expertId:c.expertId,template:d.version,signedAt:d.signedAt,signatureHash:sha256(Buffer.from(d.signatureImage)),mode:'synthetic demo only'};const objects=[null, '<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [5 0 R 7 0 R] /Count 2 >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',stream(img.bytes,`/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`)];
 const pages=[['CONSENT TO COMMENCE WORK','This sample records the demonstration of an expert engagement workflow.','It does not authorize any actual insurance claim assessment.'],['LETTER OF AUTHORIZATION','This sample demonstrates a separate authorization document.','No authority, agency relationship or real contract is created.']];
 for(const [i,p] of pages.entries()){const iw=Math.min(440,130*img.w/img.h),ih=iw*img.h/img.w;let content='0.07 0.21 0.34 rg 0 756 595 86 re f\n1 1 1 rg\n'+line(45,790,25,'AUREVIA')+line(45,770,10,'CLAIMS & EXPERT NETWORK / DEMONSTRATION')+'0.07 0.21 0.34 rg\n'+line(45,710,22,p[0])+line(45,680,12,'SAMPLE ONLY - NO LEGAL EFFECT')+'0.82 0.88 0.92 RG 45 661 m 550 661 l S\n';
 for(const [j,t] of [`Document: ${d.id}`,`Case: ${c.id}`,`Expert reference: ${c.expertId}`,`Template: ${d.version}`,`Signed at (UTC): ${d.signedAt}`,'Signer: Synthetic customer',p[1],p[2],'Only synthetic information may be used in this demo.'].entries())content+=line(45,635-j*24,11,t);
 content+=line(45,375,12,'Demonstration signature mark')+`0.82 0.88 0.92 RG 45 205 505 145 re S\nq ${iw} 0 0 ${ih} 56 ${216+(123-ih)/2} cm /Sig Do Q\n`+line(45,180,9,'Signature data SHA-256:')+line(45,165,9,snapshot.signatureHash)+line(45,65,10,'This record is not a certified electronic signature.')+line(45,45,10,`${i+1} / 2  |  AUREVIA DEMO`);
 const pageId=5+i*2;objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> /XObject << /Sig 4 0 R >> >> /Contents ${pageId+1} 0 R >>`,stream(content));}
 const chunks=[Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n','latin1')],offsets=[0];let pos=chunks[0].length;for(let i=1;i<objects.length;i++){offsets.push(pos);const buf=Buffer.concat([Buffer.from(`${i} 0 obj\n`),Buffer.isBuffer(objects[i])?objects[i]:Buffer.from(objects[i]),Buffer.from('\nendobj\n')]);chunks.push(buf);pos+=buf.length;}
 chunks.push(Buffer.from(`xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`));const pdf=Buffer.concat(chunks);return {pdf,hash:sha256(pdf),snapshot};}
