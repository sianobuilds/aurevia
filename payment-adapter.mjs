import { createHmac, randomBytes, timingSafeEqual, randomUUID } from 'node:crypto';
// Local-only provider simulator. No real money or external webhook endpoint.
const secret=randomBytes(32);
const signature=payload=>createHmac('sha256',secret).update(payload).digest();
export function simulateProvider({bookingId,amount,scenario}){
 const status={success:'APPROVED',decline:'DECLINED',timeout:'TIMEOUT'}[scenario];
 if(!status)throw Error('지원하지 않는 결제 테스트 시나리오입니다.');
 const payload=JSON.stringify({eventId:randomUUID(),bookingId,amount,status,occurredAt:new Date().toISOString()});
 return {payload,signature:signature(payload).toString('hex')};
}
export function verifyProvider(event){
 const actual=Buffer.from(event.signature,'hex'),expected=signature(event.payload);
 if(actual.length!==expected.length||!timingSafeEqual(actual,expected))throw Error('가상 공급사 이벤트 서명 오류');
 return JSON.parse(event.payload);
}
