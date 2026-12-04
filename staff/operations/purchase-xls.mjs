import {validatePurchaseLedger} from './purchase-ledger.mjs';
// BIFF8 OLE statement importer. Fail closed for unsupported variants, never
// treat a partially parsed statement as valid. JSON is the portable fallback.
export function parsePurchaseXls(buffer,supplier){
 const b=new Uint8Array(buffer), dv=new DataView(buffer);
 const fail=m=>{throw Error(m);}, u=(x,o)=>new DataView(x.buffer,x.byteOffset,x.byteLength).getUint32(o,true), h=(x,o)=>new DataView(x.buffer,x.byteOffset,x.byteLength).getUint16(o,true);
 if(b.length<512||b.length>10000000||u(b,0)!==0xe011cfd0||u(b,4)!==0xe11ab1a1)fail('이 원장은 BIFF8 .xls 파일이어야 합니다. JSON 변환본도 지원합니다.');
 const sz=2**h(b,30),end=0xfffffffa;if(![512,4096].includes(sz))fail('지원하지 않는 XLS 섹터');
 const sec=n=>{if(!Number.isInteger(n)||n<0||(n+2)*sz>b.length)fail('XLS 섹터 오류');return b.subarray((n+1)*sz,(n+2)*sz);};
 const fat=[];for(let i=0;i<109;i++){const n=u(b,76+i*4);if(n<end){const x=sec(n);for(let j=0;j<sz;j+=4)fat.push(u(x,j));}}
 if(u(b,72)!==0)fail('확장 FAT XLS는 변환본을 사용해 주세요.');
 const chain=n=>{const parts=[],seen=new Set();while(n<end){if(seen.has(n)||n>=fat.length)fail('XLS 체인 오류');seen.add(n);parts.push(sec(n));n=fat[n];}const out=new Uint8Array(parts.length*sz);parts.forEach((x,i)=>out.set(x,i*sz));return out;};
 const dir=chain(u(b,48)),utf=new TextDecoder('utf-16le');let workbook=null;
 for(let i=0;i+128<=dir.length;i+=128){const e=dir.subarray(i,i+128),len=h(e,64);if(len<2||len>64)continue;const name=utf.decode(e.subarray(0,len-2));if(name==='Workbook'||name==='Book'){const size=u(e,120);if(size<4096)fail('소형 XLS는 JSON 변환본을 사용해 주세요.');workbook=chain(u(e,116)).subarray(0,size);break;}}
 if(!workbook)fail('워크북을 찾지 못했습니다.');
 const records=[];for(let i=0;i+4<=workbook.length;){const t=h(workbook,i),n=h(workbook,i+2);if(i+4+n>workbook.length)fail('XLS 레코드 오류');records.push({t,x:workbook.subarray(i+4,i+4+n)});i+=4+n;}
 const si=records.findIndex(r=>r.t===0xfc);if(si<0||records[si+1]?.t===0x3c)fail('문자열이 분할된 XLS는 JSON 변환본을 사용해 주세요.');
 if(records.filter(r=>r.t===0x85).length!==1)fail('원장 시트 1개만 지원합니다.');
 const s=records[si].x,strings=[];let p=8;for(let i=0;i<u(s,4);i++){const n=h(s,p),f=s[p+2];p+=3;const rich=f&8?h(s,p):0;p+=f&8?2:0;const ext=f&4?u(s,p):0;p+=f&4?4:0;const w=f&1?2:1;if(p+n*w+rich*4+ext>s.length)fail('문자열 오류');strings.push(w===2?utf.decode(s.subarray(p,p+n*w)):Array.from(s.subarray(p,p+n),c=>String.fromCharCode(c)).join(''));p+=n*w+rich*4+ext;}
 const rows=new Map(),set=(r,c,v)=>{if(!rows.has(r))rows.set(r,[]);rows.get(r)[c]=v;};
 const rk=v=>{let a;if(v&2)a=v>>2;else{const t=new DataView(new ArrayBuffer(8));t.setUint32(4,v&0xfffffffc,true);a=t.getFloat64(0,true);}return v&1?a/100:a;};
 for(const {t,x} of records){if(t===0xfd)set(h(x,0),h(x,2),strings[u(x,6)]);if(t===0x203)set(h(x,0),h(x,2),new DataView(x.buffer,x.byteOffset,x.byteLength).getFloat64(6,true));if(t===0x27e)set(h(x,0),h(x,2),rk(u(x,6)));if(t===0xbd)for(let j=4;j<x.length-2;j+=6)set(h(x,0),h(x,2)+(j-4)/6,rk(u(x,j+2)));}
 if(rows.get(0)?.[3]!=='일자'||rows.get(0)?.[13]!=='총계'||rows.get(0)?.[17]!=='채권잔액'||rows.get(1)?.[4]!=='품목명')fail('기존 주류 원장과 열 구조가 다릅니다.');
 let date='',items=[],days=[],grand=null;const num=(r,k)=>{if(!Number.isSafeInteger(r[k]))fail('숫자 셀 오류: '+date+' / '+k);return r[k];};
 for(const [idx,r] of [...rows].sort((a,b)=>a[0]-b[0])){
  if(idx<2)continue;
  if(/^\d{4}-\d{2}-\d{2}$/.test(r[3]||''))date=r[3];
  if(r[3]==='거래처계'){grand=r;continue;}
  if(r[4]==='일계'){days.push({date,items,net:num(r,13),cash:num(r,14),containers:num(r,15),paid:num(r,16),balance:num(r,17),note:String(r[18]??'')});items=[];}
  else if(r[4])items.push({name:String(r[4]).trim(),spec:String(r[5]??''),box:num(r,6),ea:num(r,7),supply:num(r,8),vat:num(r,9),subtotal:num(r,10),container:num(r,11),empty:num(r,12),total:num(r,13)});
 }
 const result=validatePurchaseLedger({version:1,supplier,days});
 if(items.length||!grand||[[13,'net'],[14,'cash'],[15,'containers'],[16,'paid']].some(([i,k])=>num(grand,i)!==days.reduce((n,d)=>n+d[k],0))||num(grand,17)!==days.at(-1).balance)fail('거래처계와 상세 원장이 일치하지 않습니다.');
 return result;
}
