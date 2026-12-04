// Supplier statement data, independent of booked expenses.
const integer=(v)=>Number.isSafeInteger(v)&&Math.abs(v)<=999999999999;
const fields=['box','ea','supply','vat','subtotal','container','empty','total'];
const sum=(a,k)=>a.reduce((n,r)=>n+r[k],0);
function assert(ok,msg){if(!ok)throw Error(msg);}
function validDate(s){return typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;}
export function validatePurchaseLedger(input){
 assert(input&&input.version===1&&typeof input.supplier==='string'&&input.supplier.trim().length>0&&input.supplier.length<=100&&Array.isArray(input.days)&&input.days.length>0&&input.days.length<=3000,'매입원장 형식 오류');
 let previous=null, count=0;
 const days=input.days.map(d=>{
  assert(d&&validDate(d.date)&&Array.isArray(d.items)&&d.items.length<=1000&&['net','cash','containers','paid','balance'].every(k=>integer(d[k]))&&typeof d.note==='string'&&d.note.length<=300,'일계 형식 오류');
  assert(!previous||previous.date<d.date,'거래일 중복 또는 순서 오류: '+d.date);
  assert(d.cash+d.containers===d.paid,'입금 합계 불일치: '+d.date);
  const items=d.items.map(i=>{
   assert(i&&typeof i.name==='string'&&i.name.trim().length>0&&i.name.length<=200&&typeof i.spec==='string'&&i.spec.length<=40&&fields.every(k=>integer(i[k])),'품목 형식 오류: '+d.date);
   assert(i.supply+i.vat===i.subtotal&&i.subtotal+i.container+i.empty===i.total,'품목 금액 불일치: '+d.date);
   return {name:i.name.trim(),spec:i.spec.trim(),...Object.fromEntries(fields.map(k=>[k,i[k]]))};
  });
  count+=items.length;assert(count<=20000,'품목 수 제한 초과');
  assert(sum(items,'total')===d.net,'일계 매입액 불일치: '+d.date);
  assert(!previous||previous.balance+d.net-d.paid===d.balance,'누적 잔액 불일치: '+d.date);
  previous={date:d.date,items,net:d.net,cash:d.cash,containers:d.containers,paid:d.paid,balance:d.balance,note:d.note};
  return previous;
 });
 return {version:1,supplier:input.supplier.trim(),days};
}
export function mergePurchaseLedger(old,incoming){
 const next=validatePurchaseLedger(incoming);
 if(!old)return next;
 const before=validatePurchaseLedger(old);
 assert(before.supplier===next.supplier,'거래처명이 기존 원장과 다릅니다.');
 const map=new Map(before.days.map(d=>[d.date,d]));
 for(const d of next.days){
  const existing=map.get(d.date);
  assert(!existing||JSON.stringify(existing)===JSON.stringify(d),'기존 거래와 다른 기록: '+d.date+' (원장 확인 필요)');
  map.set(d.date,d);
 }
 return validatePurchaseLedger({version:1,supplier:before.supplier,days:[...map.values()].sort((a,b)=>a.date.localeCompare(b.date))});
}
export function purchaseSummary(days){
 const items=days.flatMap(d=>d.items),gross=items.reduce((n,i)=>n+Math.max(0,i.total),0),returns=items.reduce((n,i)=>n-Math.min(0,i.total),0);
 return {gross,returns,net:sum(days,'net'),cash:sum(days,'cash'),containers:sum(days,'containers'),paid:sum(days,'paid'),count:items.length,balance:days.at(-1)?.balance??0};
}
