import {pickRangeDay} from '../date-range.mjs';
import {receiptPaidAmount,reimbursementAmount,EXPENSE_PAYMENT_METHODS,expensePaymentMethod,isPaidOnBehalf,matchesExpenseFilters,ACCOUNTS,accountDefinitions,selectableAccounts,paymentMethodDefinitions,selectablePaymentMethods,paymentMethodLabel,personalCardSummary,allocatePersonalReimbursement,SALE_CHANNELS,saleChannel,CATEGORIES,expenseCategoryOptions,TYPE_NAMES,localDate,shiftDate,monthRange,inRange,validateEntry,addPayment,paidAmount,outstanding,paymentStatus,makeEmpty,validateWorkspace,saveDayClosing,dayClosed,saleMethodName,savedVendors} from './core.js?v=20261119-private-receipts';
import {NAV,escape as esc,money,icon,shortDate,accountName,statusPill,renderOverview,renderLedger,expensePreview,renderPersonalCardDashboard,renderPayroll,renderFunds,renderClosing} from './views.js?v=20261121-interface';
import {buildReport,assertReportReady,reportSheets,closingLabel} from './report-data.js?v=20261121-interface';
import {renderReport,reportBreakdown,reportExpenses} from './report-view.js?v=20261121-interface';
import {markedDates,datePickerHtml} from './calendar.js?v=20261121-interface';
import {fetchPayrollSnapshot} from './payroll-cache.js?v=20261104-d1';
import {createReceiptPanel,receiptFileInput} from './receipts.js?v=20261121-interface';
import {startWorkspaceSync} from '../workspace-sync.mjs';
import {updateLedgerSearchResults} from './search-update.js?v=20261124-ime';
// Memory-only cache: survives navigating between workspace panels, never
// persists payroll or bank data in localStorage/sessionStorage.
let sharedPayrollCache=null;
export function mountOperations(root,workspaceOptions={}) {
const controller=new AbortController();let disposed=false;
const listen=(type,callback)=>root.addEventListener(type,callback,{signal:controller.signal});
const $=s=>root.querySelector(s),today=localDate();
let state=makeEmpty(today),serverState=makeEmpty(today),revision=0,serverReady=false,saving=false,loading=false,pendingSave=null,payrollData=sharedPayrollCache;
let reportSnapshot=null,reportExporting=false,expenseExporting=false;
const operatingDay=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',hour12:false}).format(new Date()))<12?shiftDate(today,-1):today;
const ui={page:NAV.some(n=>n.id===workspaceOptions.page)?workspaceOptions.page:'overview',period:'month',day:operatingDay,month:operatingDay.slice(0,7),start:shiftDate(today,-6),end:today,fundsView:'cash',expenseView:'ledger',expenseSelection:null,expenseFiltersOpen:false,filters:{search:'',status:'',method:''}};
let editorEntry=null,editorId,editorPaymentId,editorType='sale',toastTimer,confirmCallback;
let calendarField=null,calendarMonth=ui.month,closingDirty=false;
let rangeSelection={start:ui.start,end:ui.end,pickingEnd:false};
const uid=()=>crypto.randomUUID();
const options=(values,selected)=>values.map(([v,l])=>`<option value="${esc(v)}" ${v===selected?'selected':''}>${esc(l)}</option>`).join('');
function periodMode(){return ui.page==='closing'?'day':ui.period;}
function getRange(){const mode=periodMode();return mode==='day'?{start:ui.day,end:ui.day}:mode==='month'?monthRange(ui.month):{start:ui.start,end:ui.end};}
function toast(text){if(disposed)return;$('#toast').textContent=text;$('#toast').classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.remove('visible'),3200);}
const receipts=createReceiptPanel(root,{
 entries:()=>state.entries, range:getRange, showDialog, toast, signal:controller.signal,
 changed:()=>{if(!disposed&&ui.page==='receipts')renderContent();},
 preparePdf:workspaceOptions.prepareReceiptPdf
});
let merged=false;
async function prepareWorkspace(){if(merged)return;for(let n=0;n<1000;n++){const response=await workspaceOptions.apiFetch('/api/workspace/merge',{method:'POST',signal:controller.signal});const value=await response.json();if(!response.ok)throw Error(value.error||'운영자료를 통합하지 못했습니다. 다시 연결해 주세요.');if(value.phase==='active'){merged=true;return;}$('#save-status').textContent='운영자료 통합 중 · '+(value.completed||0)+' / '+(value.total||0);}throw Error('통합을 이어서 진행하려면 새로고침해 주세요.');}
async function jsonFetch(path,init={}) {
 const response=await workspaceOptions.apiFetch(path.replace('/api/operations/','/api/suite/operations/'),{...init,signal:init.signal??controller.signal,headers:{...(init.body?{'Content-Type':'application/json'}:{}),...init.headers}});
 let body;try{body=await response.json();}catch{throw Error('서버 연결을 확인해 주세요.');}
 if(!response.ok)throw Object.assign(Error(body.error||'서버 요청에 실패했습니다.'),{status:response.status});return body;
}

function attachPayroll(value){return {...value,payroll:payrollData?.payroll||[],integration:payrollData?{demo:false,stale:!!payrollData.stale,fetchedAt:payrollData.fetchedAt,sourceUpdatedAt:payrollData.sourceUpdatedAt,revision:payrollData.revision}:{demo:false,error:true}};}
function updateConnectionBanner(){if(disposed)return;$('#refresh-server').textContent=loading?'연결 중…':'서버 새로고침';$('#save-status').textContent=serverReady?'서버 연결됨 · 장부 버전 '+revision:'서버 연결 확인 중';}
async function fetchCurrentPayroll(){
 const result=await fetchPayrollSnapshot(jsonFetch,sharedPayrollCache);
 sharedPayrollCache=result;
 return result;
}
async function refreshServer(quiet=false){
 if(loading||saving||reportExporting)return;
 loading=true;updateConnectionBanner();
 try{await prepareWorkspace();}
 catch(e){if(disposed)return;loading=false;serverReady=false;toast(e.message);$('#save-status').textContent=e.message;renderContent();return;}
 const results=await Promise.allSettled([
  jsonFetch('/api/operations/state'),
  fetchCurrentPayroll()
 ]);
 const [ledger,payroll]=results;
 if(disposed)return;
 if(payroll.status==='fulfilled')payrollData=payroll.value;
 else if(payrollData)payrollData={...payrollData,stale:true};
 if(ledger.status==='fulfilled'){
  revision=ledger.value.revision;
  serverState=ledger.value.state;
  serverReady=true;
  state=attachPayroll(serverState);
 }else{if(!quiet)toast(ledger.reason.message);serverReady=false;}
 if(payroll.status==='rejected'&&!quiet&&serverReady)toast(payroll.reason.message);
 loading=false;updateConnectionBanner();renderPeriod();renderContent();
}
function canCheckForChanges(){
 return !disposed&&serverReady&&!loading&&!saving&&!reportExporting&&!expenseExporting&&!closingDirty&&!calendarField&&!receipts.busy()
  &&!root.querySelector('dialog[open]')&&!root.activeElement?.matches('input,select,textarea');
}
async function refreshChangedRecords({signal,canApply}){
 const {ledgerRevision,payrollRevision}=await jsonFetch('/api/operations/state?revisionOnly=1',{signal});
 if(!canApply())return;
 const previousRevision=revision,previousPayroll=payrollData;
 const ledgerChanged=ledgerRevision>previousRevision;
 const payrollChanged=!previousPayroll||previousPayroll.stale||payrollRevision>previousPayroll.revision;
 if(!ledgerChanged&&!payrollChanged)return;
 const [ledger,payroll]=await Promise.allSettled([
  ledgerChanged?jsonFetch('/api/operations/state',{signal}):null,
  payrollChanged?fetchPayrollSnapshot(path=>jsonFetch(path,{signal}),previousPayroll):null
 ]);
 if(!canApply()||revision!==previousRevision||payrollData!==previousPayroll)return;
 const nextLedger=ledger.status==='fulfilled'?ledger.value:null;
 const nextPayroll=payroll.status==='fulfilled'?payroll.value:null;
 if(!nextLedger&&!nextPayroll)return;
 if(nextLedger?.revision>revision){revision=nextLedger.revision;serverState=nextLedger.state;}
 if(nextPayroll){payrollData=nextPayroll;sharedPayrollCache=nextPayroll;}
 state=attachPayroll(serverState);
 updateConnectionBanner();renderPeriod();renderContent();
}
async function persist(next,label='장부 저장'){
 if(saving){toast('저장 중입니다. 잠시만 기다려 주세요.');return false;}
 if(!serverReady){toast('서버 연결 후 저장할 수 있습니다. 서버 새로고침을 눌러 주세요.');return false;}
 try{
  const clean=validateWorkspace(next,serverState);

  saving=true;root.querySelectorAll('button[type="submit"]').forEach(b=>b.disabled=true);
  const serialized=JSON.stringify(clean);if(!pendingSave||pendingSave.serialized!==serialized)pendingSave={serialized,requestId:uid()};
  const result=await jsonFetch('/api/operations/state',{method:'POST',body:JSON.stringify({revision,state:clean,requestId:pendingSave.requestId,label})});
  revision=result.revision;serverState=result.state;state=attachPayroll(serverState);pendingSave=null;renderPeriod();renderContent();return true;
 }catch(error){toast(error.message);return false;}finally{saving=false;root.querySelectorAll('button[type="submit"]').forEach(b=>b.disabled=false);updateConnectionBanner();}
}
function renderPeriod(){if(disposed)return;
 const mode=periodMode();
 root.querySelectorAll('[data-period]').forEach(button=>{
  const selected=button.dataset.period===mode;
  button.classList.toggle('active',selected);
  button.setAttribute('aria-pressed',String(selected));
 });
 const input=$('#period-inputs');
 input.classList.toggle('custom',mode==='custom');
 const counts=markedDates(state);
 const picker=(field,value)=>datePickerHtml({field,value,opened:calendarField===field,viewMonth:calendarMonth,counts,today,range:ui,selection:rangeSelection});
 input.innerHTML=mode==='custom'
  ?picker('range',ui.start)
  :'<button class="date-step" data-shift="-1" aria-label="이전 '+(mode==='day'?'날':'달')+'">‹</button>'+
   picker(mode==='day'?'day':'month',mode==='day'?ui.day:ui.month)+
   '<button class="date-step" data-shift="1" aria-label="다음 '+(mode==='day'?'날':'달')+'">›</button>'+
   '<button class="text-btn" data-action="period-today">'+(mode==='day'?'오늘':'이번 달')+'</button>';
}
function chooseCalendarDate(field,date){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return;
 const next=field==='month'?date.slice(0,7):date;
 if(field==='start'&&next>ui.end||field==='end'&&next<ui.start){toast('시작일은 종료일보다 늦을 수 없습니다.');return;}
 if(!['day','month','start','end'].includes(field))return;
 ui[field]=next;
 calendarField=null;
 renderPeriod();
 renderContent();
}
function renderContent(preserveSearch=false){if(disposed)return;closingDirty=false;const r=getRange();
 const heading=$('.workspace-heading');
 heading.querySelector('[data-receipt-action="attach"]').hidden=ui.page!=='receipts'||!serverReady;
 heading.querySelector('[data-sales-pdf]').hidden=ui.page!=='sales'||!serverReady;
 heading.querySelector('[data-expense-pdf]').hidden=ui.page!=='expenses'||!serverReady;
 $('#period-note').textContent=ui.page==='receipts'?'구매일 기준':ui.page==='funds'?(ui.fundsView==='accrual'?'영업일 기준':'실제 입출금일 기준'):'영업일 기준';if(!serverReady){$('#page-content').innerHTML='<div class="panel loading-state">'+(loading?'장부와 급여를 불러오고 있습니다…':'서버에 연결하지 못했습니다. <button type="button" class="text-btn" data-action="refresh-server">다시 연결</button>')+'</div>';return;}if(ui.page==='receipts'){$('#page-content').innerHTML=receipts.pageHtml();return;}const markup=(state.integration?.error?'<div class="integration-warning">급여 자료를 불러오지 못해 현재 집계에 인건비가 반영되지 않았습니다. 서버 새로고침으로 다시 조회해 주세요.</div>':state.integration?.stale?'<div class="integration-warning">급여를 다시 불러오지 못해 마지막 조회 자료를 표시합니다.</div>':'')+(ui.page==='report'?renderReport(state,r,{period:ui.period,dailyOpen:$('#report-daily')?.open}):ui.page==='closing'?renderClosing(state,ui.day):ui.page==='overview'?renderOverview(state,r,operatingDay):ui.page==='sales'?('<div class="funds-view-switch"><span>하루 매출 합계는 일마감에서 입력합니다.</span><button class="secondary-btn" type="button" data-action="today-closing">오늘 영업일 마감</button></div><p class="form-error" role="alert" data-sales-pdf-error></p>'+renderLedger(state,r,ui.page,ui.filters)):ui.page==='expenses'?('<div class="funds-view-switch expense-views"><div class="funds-view-buttons" role="group" aria-label="지출 조회 종류"><button type="button" data-expense-view="ledger" aria-pressed="'+(ui.expenseView==='ledger')+'" class="'+(ui.expenseView==='ledger'?'active':'')+'">전체 지출</button><button type="button" data-expense-view="personal" aria-pressed="'+(ui.expenseView==='personal')+'" class="'+(ui.expenseView==='personal'?'active':'')+'">대납 관리 · '+money(personalCardSummary(state).outstanding)+'원</button></div></div>'+(ui.expenseView==='personal'?renderPersonalCardDashboard(state):renderLedger(state,r,ui.page,ui.filters,ui.expenseSelection,ui.expenseFiltersOpen))):ui.page==='payroll'?renderPayroll(state,r,ui.filters,ui.period):renderFunds(state,r,ui.fundsView));
 const content=$('#page-content');
 if(preserveSearch){
  const next=document.createElement('template');
  next.innerHTML=markup;
  if(updateLedgerSearchResults(content,next.content,ui.page,root.activeElement))return;
 }
 content.innerHTML=markup;
}
function renderPage(){if(disposed)return;
 calendarField=null;
 if(ui.page==='receipts'&&window.WINDMOON_CONFIG?.receiptGoogleClientId)receipts.prepareConnection();
 const n=NAV.find(n=>n.id===ui.page);$('#page-title').textContent=n.name;$('#page-tools').open=false;$('#period-note').textContent=ui.page==='receipts'?'구매일 기준':ui.page==='funds'?(ui.fundsView==='accrual'?'영업일 기준':'실제 입출금일 기준'):'영업일 기준';
 const button=$('#new-entry');button.hidden=['closing','payroll','receipts'].includes(ui.page);button.innerHTML=icon(ui.page==='report'?'arrowDown':'plus',15)+(ui.page==='report'?'내보내기':ui.page==='expenses'?'지출 등록':ui.page==='sales'?'매출 등록':'거래 등록');
 renderPeriod();root.querySelectorAll('[data-period]').forEach(b=>b.classList.toggle('hidden',ui.page==='closing'&&b.dataset.period!=='day'));renderContent();
}
function navigate(page){ui.page=page;ui.filters={search:'',status:'',method:''};workspaceOptions.onNavigate?.(page);renderPage();window.scrollTo({top:0,behavior:'instant'});}
function syncDialogs(){workspaceOptions.onDialogChange?.(!!root.querySelector('dialog[open]'));}
function showDialog(id){const d=$('#'+id);if(!d.open){workspaceOptions.onDialogChange?.(true);try{d.showModal();}finally{syncDialogs();}}}
function openBatchReimbursement(){
 const {open}=personalCardSummary(state);
 if(!open.length)return;
 open.sort((a,b)=>a.businessDate.localeCompare(b.businessDate)||a.id.localeCompare(b.id));
 $('#detail-title').textContent='대납 한 번에 정산';
 $('#detail-footer').replaceChildren();
 $('#detail-body').innerHTML=`<form id="reimbursement-form"><p>돌려받은 금액을 선택한 건 중 오래된 날짜부터 배분합니다. 모자라면 마지막 건은 일부만 정산합니다.</p><div class="report-lines">${open.map(e=>`<label class="report-line"><span><input type="checkbox" name="expenseId" value="${esc(e.id)}" checked> ${shortDate(e.businessDate)} · ${esc(e.title)}</span><strong>${money(outstanding(e))}원</strong></label>`).join('')}</div><div class="field-row"><label class="field"><span>실제 지급일</span><input name="date" type="date" value="${today}" required></label><label class="field"><span>출금 계좌</span><select name="accountId" required>${accountSelectOptions('bank')}</select></label><label class="field"><span>돌려받은 금액</span><input type="number" name="amount" min="1" step="1" inputmode="numeric" required></label></div><div class="form-error" role="alert" id="reimbursement-error"></div><button type="submit" class="primary-btn">정산 저장</button></form>`;
 showDialog('detail');
}
listen('submit',async event=>{
 const form=event.target;
 if(form.id!=='reimbursement-form')return;
 event.preventDefault();
 if(saving)return;
 const data=new FormData(form);
 try{
  const allocations=allocatePersonalReimbursement(state,data.getAll('expenseId'),Number(data.get('amount')));
  const batchId=uid(),accounts=accountDefinitions(state);
  const changed=new Map(allocations.map(({entry,amount})=>[entry.id,addPayment(entry,{
   id:uid(),batchId,date:data.get('date'),amount,accountId:data.get('accountId'),fee:0,
  },accounts)]));
  if(await persist({...state,entries:state.entries.map(e=>changed.get(e.id)||e)},'대납 일괄 정산')){
   $('#detail').close();
   toast(allocations.length+'건에 정산액을 배분했습니다.');
  }
 }catch(error){$('#reimbursement-error').textContent=error.message;}
});
function openReportDay(date){
 const report=buildReport(state,{start:date,end:date});
 $('#report-day-title').textContent=shortDate(date)+' 세부내역';
 $('#report-day-body').innerHTML=`<div class="report-day-meta"><span>영업일 기준 · 단위: 원</span><span>${report.daily[0]?closingLabel(report.daily[0]):'등록 내역 없음'}</span></div>${reportExpenses(report)}<details class="panel report-breakdown"><summary>결제수단별 매출 · 비용 상세</summary>${reportBreakdown(report)}</details><div class="report-day-totals"><span>운영손익</span><strong>${money(report.payrollUnavailable?null:report.summary.profit)}원</strong></div>`;
 showDialog('report-day');
}
function openReportExport(){
 if(reportExporting||loading||saving){toast('연결·저장이 끝난 뒤 내보내 주세요.');return;}
 if(!serverReady){toast('서버 새로고침 후 내보내 주세요.');return;}
 try{
  reportSnapshot=buildReport(state,getRange());assertReportReady(reportSnapshot);
  $('#report-export-period').textContent=reportSnapshot.period;
  $('#report-export-warning').textContent=[reportSnapshot.demo?'예시 자료로 내보냅니다.':'',reportSnapshot.unclosed?'미마감 '+reportSnapshot.unclosed+'일이 포함되어 있습니다. 입력된 금액까지만 반영됩니다.':'',reportSnapshot.stale?'마지막으로 연결한 급여 자료가 반영됩니다.':''].filter(Boolean).join(' ');
  $('#report-export-error').textContent='';showDialog('report-export');
 }catch(error){toast(error.message);}
}
async function saveLedgerPdf(report,filename){
 const filters=[];
 if(report.mode!=='personal'){
  if(ui.filters.search)filters.push('검색어 '+(ui.filters.search.length>160?ui.filters.search.slice(0,160)+'…':ui.filters.search));
  for(const [key,selector,label] of [['status','#ledger-status','상태'],['method','#ledger-method','결제수단'],['reimbursement','#ledger-reimbursement','구분']]){
   if(ui.filters[key]&&$(selector))filters.push(label+' '+$(selector).selectedOptions[0].textContent);
  }
 }
 if(workspaceOptions.saveLedgerPdf){
  await workspaceOptions.saveLedgerPdf({...report,filters,issued:localDate()},filename);
 }else{
  const exporter=await import('./expense-export.js?v=20261119-private-receipts');
  exporter.downloadExpensePdf(await exporter.createExpensePdf(report),filename+'.pdf');
 }
}
async function exportSalesPdf(){
 if(expenseExporting)return;
 expenseExporting=true;
 const btn=$('[data-sales-pdf]'),old=btn?.textContent,notice=$('[data-sales-pdf-error]');
 if(notice)notice.textContent='';
 if(btn){btn.disabled=true;btn.textContent='PDF 준비 중…';}
 try{
  const range=getRange();
  const rows=state.entries.filter(e=>['sale','refund'].includes(e.type)&&inRange(e.businessDate,range))
   .filter(e=>(!ui.filters.search||[e.title,e.partner,e.category,e.note].join(' ').toLowerCase().includes(ui.filters.search.toLowerCase()))
    &&(!ui.filters.status||paymentStatus(e)===ui.filters.status)
    &&(!ui.filters.method||(e.type==='refund'?ui.filters.method==='refund':saleChannel(e)===ui.filters.method)))
   .map(e=>({date:e.businessDate,title:e.title,partner:e.partner||'',
    category:e.type==='refund'?'매출 환불':saleMethodName(e),
    amount:(e.type==='refund'?-1:1)*e.amount,
    settled:(e.type==='refund'?-1:1)*paidAmount(e),
    outstanding:(e.type==='refund'?-1:1)*outstanding(e)}));
  const total=rows.reduce((n,e)=>n+e.amount,0),settled=rows.reduce((n,e)=>n+e.settled,0),
   outstandingTotal=rows.filter(e=>e.amount>0).reduce((n,e)=>n+Math.max(0,e.outstanding),0);
  const period=range.start===range.end?range.start:range.start+' ~ '+range.end;
  await saveLedgerPdf({mode:'sales',period,rows,total,settled,outstanding:outstandingTotal,demo:false},'WINDMOON_매출관리_'+range.start+(range.start===range.end?'':'_'+range.end));
  toast('매출 PDF를 저장했습니다.');
 }catch(error){const message='매출 PDF 내보내기 실패: '+(error?.message||String(error)||'알 수 없는 오류');if(notice&&notice.isConnected)notice.textContent=message;toast(message);}
 finally{expenseExporting=false;if(btn&&btn.isConnected){btn.disabled=false;btn.textContent=old;}}
}
async function exportExpensePdf(){
 if(expenseExporting)return;
 expenseExporting=true;
 const btn=$('[data-expense-pdf]'),old=btn?.textContent;
 if(btn){btn.disabled=true;btn.textContent='PDF 준비 중…';}
 try{
  const range=getRange(),personal=ui.expenseView==='personal';
  const entries=state.entries.filter(e=>e.type==='expense'&&(personal?isPaidOnBehalf(e):inRange(e.businessDate,range))).filter(e=>personal||matchesExpenseFilters(e,ui.filters));
  const rows=entries.map(e=>({
   date:e.businessDate,title:e.title,partner:e.partner||'',category:e.category,method:paymentMethodLabel(e,state),paidOnBehalf:isPaidOnBehalf(e),
   amount:e.amount,receiptPaid:receiptPaidAmount(e),points:e.personalPoints||0,voucher:e.personalVoucherAmount||0,settled:paidAmount(e),outstanding:outstanding(e)
  }));
  const total=rows.reduce((n,e)=>n+e.amount,0),settled=rows.reduce((n,e)=>n+e.settled,0);
  const label=personal?'대납정산내역서':'지출관리_'+range.start+(range.start===range.end?'':'_'+range.end);
  await saveLedgerPdf({mode:personal?'personal':'expenses',period:range.start===range.end?range.start:range.start+' ~ '+range.end,rows,total,settled,outstanding:total-settled,demo:false},'WINDMOON_'+label);
  toast('지출 PDF를 저장했습니다.');
 }catch(error){toast('PDF 내보내기 실패: '+(error.message||'다시 시도해 주세요.'));}
 finally{expenseExporting=false;if(btn&&btn.isConnected){btn.disabled=false;btn.textContent=old;}}
}
async function exportReport(format){
 if(reportExporting||!reportSnapshot||!['pdf','xlsx'].includes(format))return;
 reportExporting=true;
 const snapshot=reportSnapshot,includeDaily=$('#report-export-daily').checked;
 $('#report-export-error').textContent='';
 const buttons=[...$('#report-export').querySelectorAll('button')];buttons.forEach(button=>{button.disabled=true;});
 const clicked=$(`[data-report-format="${format}"]`),label=clicked.textContent;clicked.textContent='준비 중…';
 try{
  assertReportReady(snapshot);
  const exporter=await import('./assets/report-export-JNJZXLBP.js');
  const filename='WINDMOON_운영보고서_'+(snapshot.demo?'예시_':'')+snapshot.range.start+(snapshot.range.start===snapshot.range.end?'':'_'+snapshot.range.end);
  const bytes=format==='pdf'?await exporter.createReportPdf({...snapshot,daily:snapshot.daily.map(day=>({...day,closingLabel:closingLabel(day)}))},{includeDaily}):exporter.createReportWorkbook(reportSheets(snapshot));
  exporter.downloadReport(bytes,filename+'.'+format,format==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  $('#report-export').close();toast((format==='pdf'?'PDF':'엑셀')+' 보고서를 저장했습니다.');
 }catch(error){$('#report-export-error').textContent=error.message||'보고서를 만들지 못했습니다. 다시 시도해 주세요.';}
 finally{reportExporting=false;buttons.forEach(button=>{button.disabled=false;});clicked.textContent=label;}
}
$('#report-export').addEventListener('cancel',event=>{if(reportExporting)event.preventDefault();});
function confirmAction(title,copy,action,label='삭제하기'){$('#confirm-title').textContent=title;$('#confirm-body').innerHTML=`<p style="font-size:12px;color:#849775;line-height:1.9;margin:0">${esc(copy)}</p>`;$('#confirm-ok').textContent=label;confirmCallback=action;showDialog('confirm-dialog');}
function readCategory(f){if(editorType==='sale'){const channel=SALE_CHANNELS.find(c=>c.id===f.elements.saleChannel?.value);return channel?.name||'';}const choice=f.elements.categoryChoice;return choice?(choice.value==='__custom__'?f.elements.category?.value.trim()||'':choice.value.trim()):(f.elements.category?.value||'').trim();}
function categoryControl(type,e,cats){
 if(type==='sale'){
  const selected=e.category?saleChannel(e):'';
  return `<select name="saleChannel" id="entry-sale-channel" required><option value="">매출 구분 선택</option>${['점포 매출','인포 매출'].map(group=>`<optgroup label="${group}">${SALE_CHANNELS.filter(c=>c.group===group).map(c=>`<option value="${c.id}" ${c.id===selected?'selected':''}>${c.name}</option>`).join('')}</optgroup>`).join('')}</select>`;
 }
 if(type!=='expense')return `<input name="category" list="category-options" maxlength="50" value="${esc(e.category||CATEGORIES[type][0])}" placeholder="선택하거나 직접 입력"><datalist id="category-options">${cats.map(c=>`<option value="${esc(c)}"></option>`).join('')}</datalist>`;
 return `<select name="categoryChoice" id="entry-category-choice" required><option value="">지출항목 선택</option>${options(cats.map(c=>[c,c]),e.category||'')}<option value="__custom__">+ 직접 입력</option></select><input name="category" id="entry-category-custom" class="hidden" maxlength="50" placeholder="새 지출항목 입력" autocomplete="off">`;
}
function methodOptionsFor(type,selected){const methods=type==='sale'?[{id:'card',name:'카드'},{id:'cash',name:'현금'},{id:'bank',name:'계좌이체'}]:EXPENSE_PAYMENT_METHODS;return options(methods.map(m=>[m.id,m.name]),selected);}
function accountSelectOptions(selected){return options(accountDefinitions(state).filter(a=>a.active!==false||a.id===selected).map(a=>[a.id,a.name]),selected);}
function transactionDateInput(name,value,required=false){
 return '<span class="transaction-date-input"><input type="date" name="'+name+'" value="'+esc(value)+'"'+(required?' required':'')+'></span>';
}
function draftFromForm(){const f=$('#entry-form');return {title:f.elements.title?.value||'',amount:f.elements.amount?.value||'',personalPoints:f.elements.personalPoints?.value||'',personalVoucherAmount:f.elements.personalVoucherAmount?.value||'',businessDate:f.elements.businessDate?.value||today,category:readCategory(f),method:f.elements.method?.value||'bank',paidOnBehalf:!!f.elements.paidOnBehalf?.checked,partner:f.elements.partner?.value||'',note:f.elements.note?.value||''};}
function openEditor(type='sale',entry=null,draft=null,requestedDate=null){
 if(entry?.closingDate){ui.day=entry.businessDate;navigate('closing');toast('일마감 매출은 일마감 화면에서 수정해 주세요.');return;}
 const r=getRange(),defaultDate=requestedDate||(periodMode()==='day'?ui.day:operatingDay>=r.start&&operatingDay<=r.end?operatingDay:r.end);
 if((entry||type!=='expense')&&dayClosed(state,entry?.businessDate||draft?.businessDate||defaultDate)){toast('마감된 영업일입니다. 일마감에서 다시 열어 주세요.');return;}
 if(!draft){editorId=entry?.id||uid();editorPaymentId=uid();}
 editorEntry=entry;editorType=type;
 const e={...(draft||entry||{title:'',amount:'',businessDate:defaultDate,category:['expense','sale'].includes(type)?'':CATEGORIES[type][0],method:type==='sale'?'card':type==='expense'?'card':'bank',partner:'',note:'',paidOnBehalf:type==='expense'&&ui.page==='expenses'&&ui.expenseView==='personal'})};
 if(type==='expense'){e.paidOnBehalf=isPaidOnBehalf({...e,type:'expense'});e.method=expensePaymentMethod(e);}
 $('#editor-title').textContent=entry?'거래 수정':'거래 등록';
 if(type==='expense'&&entry&&!draft)e.amount=receiptPaidAmount(entry);
 const types=['sale','expense','funding','transfer','refund'];
 const cats=type==='expense'?[...new Set([...expenseCategoryOptions(state),...(e.category?[e.category]:[])])]:[...new Set([...(CATEGORIES[type]||[]),...(state.customCategories||[]),...state.entries.filter(x=>x.type===type).map(x=>x.category)])];
 const partners=[...new Set(state.entries.map(x=>x.partner).filter(Boolean))],vendors=savedVendors(state);
 const partnerField=type==='expense'?`<label class='field vendor-field'><span>거래처</span><select name='partnerPreset' id='partner-preset' aria-label='고정 거래처 선택'><option value=''>직접 입력</option>${options(vendors.map(v=>[v,v]),vendors.includes(e.partner)?e.partner:'')}</select><input name='partner' id='partner-value' maxlength='60' value='${esc(e.partner)}' ${vendors.includes(e.partner)?'readonly':''} placeholder='일회성 거래처명을 직접 입력'><button class='text-btn' type='button' data-action='save-vendor' ${vendors.includes(e.partner)?'disabled':''}>${icon('plus',13)} 현재 거래처를 고정 목록에 추가</button></label>`:`<label class='field'><span>거래처 · 대상</span><input name='partner' list='partner-options' maxlength='60' value='${esc(e.partner)}' placeholder='직접 입력 또는 선택'><datalist id='partner-options'>${partners.map(p=>`<option value='${esc(p)}'></option>`).join('')}</datalist></label>`;
 $('#editor-body').innerHTML=`<div class="type-selector">${types.map(t=>`<button type="button" data-editor-type="${t}" class="${type===t?'active':''}" ${entry&&t!==type?'disabled':''}>${TYPE_NAMES[t]}</button>`).join('')}</div><label class="field amount-field"><span id="entry-amount-label">거래 금액 · 원</span><input name="amount" type="number" min="1" max="99999999999" step="1" inputmode="numeric" required placeholder="0" value="${esc(e.amount)}"></label>${type==='expense'?`<div id="entry-points" class="receipt-points"><label class="field"><span>개인 포인트 · P</span><input name="personalPoints" type="number" min="0" max="99999999999" step="1" inputmode="numeric" placeholder="0" value="${esc(e.personalPoints||'')}"><small>1P = 1원 · 사용한 개인 포인트만 입력</small></label><div>대납액 <strong id="entry-claim-total" aria-live="polite"></strong></div><details class="receipt-voucher" ${e.personalVoucherAmount?'open':''}><summary>유상 상품권·쿠폰 사용</summary><label class="field"><span>사비로 구매한 상품권 사용액 · 원</span><input name="personalVoucherAmount" type="number" min="0" max="99999999999" step="1" inputmode="numeric" placeholder="0" value="${esc(e.personalVoucherAmount||'')}"><small>유상 구매분에 실제 사용한 사비를 입력하세요. 무료 쿠폰 할인은 실결제액에 이미 반영됩니다.</small></label></details></div>`:''}<label class="field"><span>거래 내용</span><input name="title" maxlength="100" required placeholder="예: 주류 추가 발주 / 카드 매출 일마감" value="${esc(e.title)}"></label><div class="field-row"><label class="field"><span>영업일</span>${transactionDateInput('businessDate',e.businessDate,true)}<small>자정 이후 거래도 해당 영업일로 지정</small></label><label class="field"><span>${type==='expense'?'지출항목':type==='sale'?'매출 구분':'분류'}</span>${categoryControl(type,e,cats)}</label></div>${type==='transfer'?`<div class="field-row"><label class="field"><span>출금 위치</span><select name="fromAccount">${accountSelectOptions(entry?.fromAccount||'cash')}</select></label><label class="field"><span>입금 위치</span><select name="toAccount">${accountSelectOptions(entry?.toAccount||'bank')}</select></label></div><label class="field"><span>실제 이동일</span>${transactionDateInput('paymentDate',entry?.paymentDate||e.businessDate,true)}</label><div class="inline-note">자금 이동은 현금·계좌 잔액에만 반영하며, 매출과 비용에는 포함하지 않습니다.</div>`:`<div class="field-row">${type==='sale'?`<input type="hidden" name="method" value="${esc(e.method)}">`:`<div class="expense-method-field"><label class="field"><span>결제수단</span><select name="method">${methodOptionsFor(type,e.method)}</select></label>${type==='expense'?`<label class="checkbox-line expense-reimbursement"><input name="paidOnBehalf" id="entry-paid-on-behalf" type="checkbox" aria-label="대납" ${e.paidOnBehalf?'checked':''}>대납</label><small class="reimbursement-help">다른 사람이 대신 결제한 건입니다. 실제로 돌려준 금액은 정산 내역에 기록합니다.</small>`:''}</div>`}${partnerField}</div>${entry?`<div class="inline-note">기존 입출금 ${entry.payments.length}건 · 합계 ${money(paidAmount(entry))}원은 유지됩니다.<br>입금·지급 내역은 상세 화면에서 추가하거나 삭제할 수 있습니다.</div>`:`<hr class="field-divider"><label class="checkbox-line"><input id="record-payment" name="recordPayment" type="checkbox" ${(type==='sale'&&e.method==='card'||type==='expense'&&(e.paidOnBehalf||!['cash','bank'].includes(e.method)))?'':'checked'}><span id="initial-payment-label">${type==='expense'&&e.paidOnBehalf?'대납금 정산도 함께 기록':'실제 입금·지급도 함께 기록'}</span></label><div id="initial-payment-fields" ${(type==='sale'&&e.method==='card'||type==='expense'&&(e.paidOnBehalf||!['cash','bank'].includes(e.method)))?'class="hidden"':''}><div class="field-row"><label class="field"><span>실제 입출금일</span>${transactionDateInput('paidDate',e.businessDate)}</label><label class="field"><span>입출금 위치</span><select name="accountId">${accountSelectOptions(e.method==='cash'?'cash':'bank')}</select></label></div><div class="field-row"><label class="field"><span>입금·지급액 · 원</span><input name="paidAmount" type="number" min="1" step="1" inputmode="numeric" placeholder="비우면 거래금액 전체"></label>${type==='sale'?'<label class="field"><span>카드 정산 수수료 · 원</span><input name="fee" type="number" min="0" step="1" inputmode="numeric" value="0"><small>매출 입금 시 실제 차감된 수수료</small></label>':''}</div></div><div class="inline-note">${type==='sale'?'카드 매출은 정산 입금 후 입금 내역을 기록합니다.':type==='funding'?'매출에 포함되지 않는 입금입니다.':'미지급 건은 정산 시 입출금 내역을 추가합니다.'}</div>`}`}
 ${type==='expense'?receiptFileInput('entryReceipts'):''}<details class="entry-extra" ${e.note?'open':''}><summary>비고</summary><label class="field"><textarea aria-label="비고" name="note" maxlength="500" placeholder="필요한 내용을 남겨 주세요.">${esc(e.note)}</textarea></label></details><div id="entry-error" class="form-error" role="alert"></div>`;
 updatePointFields();
 showDialog('editor');
}
function updatePointFields(){
 const f=$('#entry-form');
 if(!f.elements.personalPoints)return;
 const on=f.elements.paidOnBehalf.checked;
 $('#entry-points').hidden=!on;
 f.elements.personalPoints.disabled=!on;
 f.elements.personalVoucherAmount.disabled=!on;
 f.elements.amount.min=on?'0':'1';
 $('#entry-amount-label').textContent=on?'영수증 실결제액 · 원':'거래 금액 · 원';
 const total=Number(f.elements.amount.value)+Number(f.elements.personalPoints.value)+Number(f.elements.personalVoucherAmount.value);
 $('#entry-claim-total').textContent=Number.isSafeInteger(total)&&total>=0?money(total)+'원':'—';
}
function syncVendorOptions(){
 const f=$('#entry-form');if(!f.elements.partnerPreset)return;
 const current=f.elements.partner.value.trim(),vendors=savedVendors(state),known=vendors.includes(current);
 f.elements.partnerPreset.innerHTML='<option value="">직접 입력</option>'+options(vendors.map(v=>[v,v]),known?current:'');
 f.elements.partner.readOnly=known;f.querySelector('[data-action="save-vendor"]').disabled=known;
}
async function registerVendor(){
 const f=$('#entry-form'),name=f.elements.partner.value.trim();
 if(!name){$('#entry-error').textContent='고정 목록에 추가할 거래처명을 직접 입력해 주세요.';f.elements.partner.focus();return;}
 if(savedVendors(state).includes(name)){toast('이미 등록한 거래처입니다.');return;}
 if(await persist({...state,vendors:[...(state.vendors||[]),name]},'고정 거래처 추가')){syncVendorOptions();$('#entry-error').textContent='';toast('고정 거래처 목록에 추가했습니다.');}
}
async function submitEntry(event){
 event.preventDefault();const f=event.currentTarget;
 try{
  const selectedCategory=readCategory(f);if(editorType==='expense'&&!selectedCategory)throw new Error('지출항목을 선택하거나 직접 입력해 주세요.');
  const chosenSale=editorType==='sale'?SALE_CHANNELS.find(c=>c.id===f.elements.saleChannel.value):null;
  if(editorType==='sale'&&!chosenSale)throw Error('매출 구분을 선택해 주세요.');
  const e={...editorEntry,id:editorId,type:editorType,title:f.elements.title.value.trim(),amount:Number(f.elements.amount.value),businessDate:f.elements.businessDate.value,category:chosenSale?(editorEntry&&chosenSale.id===saleChannel(editorEntry)?editorEntry.category:chosenSale.name):selectedCategory||CATEGORIES[editorType][0],partner:f.elements.partner?.value.trim()||'',note:f.elements.note.value.trim(),method:f.elements.method?.value||'bank',payments:editorEntry?.payments||[]};
  const files=Array.from(f.elements.entryReceipts?.files||[]);
  if(editorType==='expense'){
   e.paidOnBehalf=!!f.elements.paidOnBehalf.checked;
   const points=e.paidOnBehalf?Number(f.elements.personalPoints.value):0;
   const voucher=e.paidOnBehalf?Number(f.elements.personalVoucherAmount.value):0;
   if(e.paidOnBehalf)e.amount=reimbursementAmount(e.amount,points,voucher);
   if(voucher)e.personalVoucherAmount=voucher;else delete e.personalVoucherAmount;
   if(points)e.personalPoints=points;else delete e.personalPoints;
  }
  if(chosenSale){e.method=chosenSale.method;e.saleLocation=chosenSale.saleLocation;}
  if(editorType==='transfer'){e.fromAccount=f.elements.fromAccount.value;e.toAccount=f.elements.toAccount.value;e.paymentDate=f.elements.paymentDate.value;}
  else if(!editorEntry&&f.elements.recordPayment.checked){e.payments=addPayment({...e,payments:[]},{id:editorPaymentId,date:f.elements.paidDate.value,amount:f.elements.paidAmount.value?Number(f.elements.paidAmount.value):e.amount,accountId:f.elements.accountId.value,fee:editorType==='sale'?Number(f.elements.fee.value||0):0},accountDefinitions(state)).payments;}
  validateEntry(e,accountDefinitions(state));
  const entries=editorEntry?state.entries.map(x=>x.id===e.id?e:x):[...state.entries,e];
  const freshCategory=editorType==='expense'&&f.elements.categoryChoice?.value==='__custom__'&&!expenseCategoryOptions(state).includes(e.category);
  const next= freshCategory?{...state,entries,expenseCategories:[...expenseCategoryOptions(state),e.category]}:{...state,entries};
  if(await persist(next)){$('#editor').close();if(files.length){receipts.attach(e,files,true);return;}const visible=inRange(e.businessDate,getRange());toast(editorEntry?'거래를 수정했습니다.':visible?'거래를 등록했습니다.':'거래를 등록했습니다. 현재 조회 기간 밖의 거래입니다.');}
 }catch(error){$('#entry-error').textContent=error.message;}
}
function paymentRows(entry,readonly=false){return entry.payments.length?entry.payments.map(p=>`<div class="payment-row"><span>${shortDate(p.date)} · ${accountName(p.accountId,state)}${p.kind==='advance'?' · 선지급':''}${p.fee?`<br><small>수수료 ${money(p.fee)}원 차감 · 실입금 ${money(p.amount-p.fee)}원</small>`:''}</span><span><strong>${money(p.amount)}원</strong>${readonly?'':` <button class="icon-btn" style="display:inline-grid;width:23px;height:23px;font-size:15px;vertical-align:middle" data-delete-payment="${esc(p.id)}" data-entry-id="${esc(entry.id)}" aria-label="${shortDate(p.date)} 입출금 기록 삭제">×</button>`}</span></div>`).join(''):'<div class="inline-note">기록된 실제 입출금이 없습니다.</div>';}
function openEntryDetail(id){
 const e=state.entries.find(e=>e.id===id);if(!e)return;
 $('#detail-title').textContent=e.title;
 const transfer=e.type==='transfer',owed=outstanding(e),isIncoming=e.type==='sale'||e.type==='funding';
 $('#detail-body').innerHTML=`<div style="display:flex;gap:8px;align-items:center"><span class="type-pill">${TYPE_NAMES[e.type]}</span>${statusPill(e)}</div><div class="detail-amount">${money(e.amount)}<small>원</small></div><dl class="detail-meta"><dt>영업일</dt><dd>${shortDate(e.businessDate)}</dd><dt>분류</dt><dd>${esc(e.category)}</dd><dt>거래처 · 대상</dt><dd>${esc(e.partner||'—')}</dd>${transfer?`<dt>자금 이동</dt><dd>${accountName(e.fromAccount,state)} → ${accountName(e.toAccount,state)}</dd><dt>실제 이동일</dt><dd>${shortDate(e.paymentDate)}</dd>`:`<dt>결제수단</dt><dd>${esc(e.type==='sale'?saleMethodName(e):paymentMethodLabel(e,state))}</dd>${e.type==='expense'?`<dt>대납 여부</dt><dd>${isPaidOnBehalf(e)?'대납':'일반 지출'}</dd>${isPaidOnBehalf(e)?`<dt>영수증 실결제액</dt><dd>${money(receiptPaidAmount(e))}원</dd><dt>개인 포인트</dt><dd>${money(e.personalPoints||0)}P</dd>${e.personalVoucherAmount?`<dt>유상 상품권</dt><dd>${money(e.personalVoucherAmount)}원</dd>`:''}`:''}`:''}<dt>${isIncoming?'입금 기록액':'지급 기록액'}</dt><dd>${money(paidAmount(e))}원</dd><dt>${isIncoming?'받을 금액':'지급할 금액'}</dt><dd><strong>${money(owed)}원</strong></dd>`}<dt>비고</dt><dd style="white-space:pre-wrap">${esc(e.note||'—')}</dd></dl>${transfer?'<div class="inline-note">계좌 간 이동으로 매출·비용에는 반영하지 않습니다.</div>':`<h3 class="detail-section-title">입출금 기록</h3>${paymentRows(e)}${owed>0?`<form id="settlement-form" class="payment-form" data-entry-id="${esc(e.id)}" novalidate><h3>${isPaidOnBehalf(e)?'대납금 정산 처리':isIncoming?'입금·정산':'지급'} 기록 추가</h3><div class="field-row"><label class="field"><span>금액 · 원</span><input name="amount" type="number" min="1" max="${owed}" step="1" inputmode="numeric" value="${owed}"></label><label class="field"><span>실제 입출금일</span><input name="date" type="date" value="${today}"></label></div><div class="field-row"><label class="field"><span>입출금 위치</span><select name="accountId">${accountSelectOptions(e.method==='cash'?'cash':'bank')}</select></label>${e.type==='sale'?'<label class="field"><span>정산 수수료 · 원</span><input name="fee" type="number" min="0" step="1" inputmode="numeric" value="0"></label>':''}</div><div id="settlement-error" class="form-error" role="alert"></div><button class="primary-btn" type="submit">${isPaidOnBehalf(e)?'정산 처리':isIncoming?'입금':'지급'} 내역 기록</button></form>`:'<div class="soft-callout">거래금액 전체의 입출금이 기록되었습니다.</div>'}`}`;
 $('#detail-footer').innerHTML=`${e.type==='expense'?`<button class="secondary-btn" data-receipt-attach="${esc(e.id)}">내 영수증 첨부</button>`:''}${e.purchaseOrderId?'<button class="primary-btn" data-open-purchases>발주관리에서 수정</button>':`<button class="danger-text" data-delete-entry="${esc(e.id)}">거래 삭제</button><button class="primary-btn" data-edit-entry="${esc(e.id)}">수정하기</button>`}<button class="secondary-btn" data-close="detail">닫기</button>`;showDialog('detail');
}
function openPayrollDetail(id){const e=state.payroll.find(e=>e.id===id);if(!e)return;$('#detail-title').textContent=e.employee+' · 급여';$('#detail-body').innerHTML=`${statusPill(e)}<div class="detail-amount">${money(e.amount)}<small>원</small></div><dl class="detail-meta"><dt>영업일</dt><dd>${shortDate(e.businessDate)}</dd><dt>소속</dt><dd>${esc(e.team)} · ${esc(e.role)}</dd><dt>지급액</dt><dd>${money(paidAmount(e))}원</dd><dt>남은 급여</dt><dd>${money(outstanding(e))}원</dd></dl><h3 class="detail-section-title">지급 내역 · 선지급 포함</h3>${paymentRows(e,true)}<div class="soft-callout">공제 후 지급대상액을 기준으로 합니다. 선지급과 잔금은 동일 급여의 지급 내역으로 합산합니다. 선지급은 영업일 기준으로 반영합니다.</div>`;$('#detail-footer').innerHTML=`<button class="secondary-btn" data-close="detail">닫기</button>`;showDialog('detail');}
function openPending(kind){
 const r=getRange(),pay=kind==='payroll',entries=(pay?state.payroll:state.entries).filter(e=>inRange(e.businessDate,r)&&outstanding(e)>0&&(pay||kind==='sales'&&e.type==='sale'||kind==='expenses'&&(e.type==='expense'||e.type==='refund')));
 $('#detail-title').textContent=kind==='sales'?'미수 매출':kind==='expenses'?'미지급 비용':'미지급 급여';$('#detail-body').innerHTML=entries.length?`<div class="pending-list">${entries.map(e=>`<button class="pending-item" ${pay?`data-payroll="${esc(e.id)}"`:`data-entry="${esc(e.id)}"`}><span>${esc(pay?e.employee:e.title)}<br><small>${shortDate(e.businessDate)} · ${esc(pay?e.team:e.partner)}</small></span><strong>${money(outstanding(e))}원</strong></button>`).join('')}</div>`:'<div class="empty-note">선택한 기간에 남은 금액이 없습니다.</div>';$('#detail-footer').innerHTML='<button class="primary-btn" data-close="detail">닫기</button>';showDialog('detail');
}
function settingsAccountRow(account){
 return `<div class="field-row" data-account-row data-id="${esc(account.id)}"><label class="field"><span>입출금 위치명</span><input data-account-name maxlength="50" value="${esc(account.name)}" required></label><label class="field"><span>기초 잔액 · 원</span><input data-account-opening type="number" step="1" inputmode="numeric" value="${Number(state.openingBalances[account.id]||0)}"></label><label class="field"><span>상태</span><span class="checkbox-line"><input type="checkbox" data-account-active ${account.active!==false?'checked':''} ${['cash','bank'].includes(account.id)?'disabled':''}>사용</span></label><button class="secondary-btn" type="button" data-action="remove-account" data-id="${esc(account.id)}">삭제</button></div>`;
}
function openSettings(){
 $('#settings-body').innerHTML=`<h3 class="settings-section">기초 잔액</h3><label class="field"><span>기초 잔액 기준일 · 해당 날짜 시작 시점</span><input name="openingDate" type="date" value="${state.openingDate||today.slice(0,7)+'-01'}"><small>기준일 이후의 입출금부터 잔액에 반영합니다.</small></label><div id="account-settings-list">${accountDefinitions(state).map(settingsAccountRow).join('')}</div><button type="button" class="secondary-btn" data-action="add-account">+ 입출금 위치 추가</button><h3 class="settings-section">결제수단</h3><p>카드 · 현금 · 계좌이체 · 기타</p><h3 class="settings-section">고정 거래처 목록</h3><label class="field"><span>한 줄에 거래처 하나씩 입력</span><textarea name="vendors" rows="4" maxlength="6100" placeholder="예: 풍월주류&#10;시설관리업체">${esc((state.vendors||[]).join('\n'))}</textarea></label><h3 class="settings-section">지출항목 관리</h3><label class="field"><span>한 줄에 하나씩 입력</span><textarea name="expenseCategories" rows="7" maxlength="3500" placeholder="예: 주류 매입&#10;공과금">${esc(expenseCategoryOptions(state).join('\n'))}</textarea><small>목록 변경은 기존 거래에 영향을 주지 않습니다.</small></label><h3 class="settings-section">기타 거래의 추가 분류</h3><label class="field"><span>쉼표로 구분해 입력</span><input name="categories" maxlength="500" placeholder="예: 장비 수리, 행사비" value="${esc((state.customCategories||[]).join(', '))}"></label><div id="settings-error" class="form-error" role="alert"></div>`;showDialog('settings');
}
async function submitClosing(status='closed'){
 const f=$('#closing-form');if(!f)return;
 try{const next=saveDayClosing(state,ui.day,{card:f.elements.card.value,cash:f.elements.cash.value,bank:f.elements.bank.value,infoCard:f.elements.infoCard.value,infoBank:f.elements.infoBank.value,actualCash:f.elements.actualCash.value,note:f.elements.note.value,status});if(await persist(next,ui.day+' 일마감 '+(status==='closed'?'완료':'임시 저장')))toast(status==='closed'?'일마감을 완료했습니다.':'마감을 임시 저장했습니다.');}
 catch(error){$('#closing-error').textContent=error.message;}
}
function syncInitialPaymentDate(event){
 const f=$('#entry-form'),paidDate=f?.elements.paidDate;
 if(!paidDate)return;
 if(event.target===paidDate){paidDate.dataset.manuallyEdited='true';return;}
 if(event.target===f.elements.businessDate&&paidDate.dataset.manuallyEdited!=='true')paidDate.value=f.elements.businessDate.value;
}
$('#entry-form').addEventListener('submit',submitEntry);
$('#entry-form').addEventListener('input',syncInitialPaymentDate);
$('#entry-form').addEventListener('change',syncInitialPaymentDate);
$('#settings-form').addEventListener('submit',async event=>{event.preventDefault();try{
 const f=event.currentTarget,openingBalances={};
 const accounts=[...f.querySelectorAll('[data-account-row]')].map(row=>{
  const id=row.dataset.id,name=row.querySelector('[data-account-name]').value.trim(),value=Number(row.querySelector('[data-account-opening]').value);
  if(!name||!Number.isSafeInteger(value))throw Error('입출금 위치 이름과 기초 잔액을 확인해 주세요.');
  openingBalances[id]=value;
  const original=accountDefinitions(state).find(a=>a.id===id);
  return {id,name,short:original?.short||name,icon:original?.icon||'bank',active:['cash','bank'].includes(id)||row.querySelector('[data-account-active]').checked};
 });
 const paymentMethods=paymentMethodDefinitions(state);
 if(new Set(accounts.map(a=>a.name)).size!==accounts.length)throw Error('입출금 위치 이름이 중복됐습니다.');
 const expenseCategories=[...new Set(f.elements.expenseCategories.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean))];
 const customCategories=[...new Set(f.elements.categories.value.split(',').map(x=>x.trim()).filter(Boolean))],vendors=[...new Set(f.elements.vendors.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean))];
 if(await persist({...state,openingDate:f.elements.openingDate.value,openingBalances,accounts,paymentMethods,expenseCategories,customCategories,vendors},'결제수단·계좌·지출 설정 저장')){$('#settings').close();toast('설정을 저장했습니다.');}
 }catch(error){$('#settings-error').textContent=error.message;}});
listen('submit',async event=>{if(event.target.id!=='settlement-form')return;event.preventDefault();const f=event.target,e=state.entries.find(e=>e.id===f.dataset.entryId);try{const next=addPayment(e,{id:uid(),date:f.elements.date.value,amount:Number(f.elements.amount.value),accountId:f.elements.accountId.value,fee:Number(f.elements.fee?.value||0)},accountDefinitions(state));if(await persist({...state,entries:state.entries.map(x=>x.id===e.id?next:x)})){openEntryDetail(e.id);toast('실제 입출금 내역을 기록했습니다.');}}catch(error){$('#settlement-error').textContent=error.message;}});
$('#new-entry').addEventListener('click',()=>{if(ui.page==='report')openReportExport();else if(ui.page!=='payroll'&&ui.page!=='closing')openEditor(ui.page==='expenses'?'expense':'sale');});
$('#settings-button').addEventListener('click',openSettings);
// The account and page tools share native disclosures and keyboard dismissal.
document.addEventListener('click',event=>{
 for(const menu of root.querySelectorAll('.workspace-menu[open]')){
  const path=event.composedPath();
  if(!path.includes(menu)||path.some(node=>node instanceof HTMLButtonElement&&menu.contains(node))){
   menu.open=false;
   if(menu.contains(root.activeElement))menu.querySelector('summary').focus({preventScroll:true});
  }
 }
},{signal:controller.signal});
listen('keydown',event=>{
 const menu=event.target.closest('.workspace-menu[open]');
 if(menu&&event.key==='Escape'){event.preventDefault();menu.open=false;menu.querySelector('summary').focus({preventScroll:true});}
});
listen('click',async event=>{
 const button=event.target.closest('button,[data-entry],[data-payroll]');if(!button)return;
 if(button.dataset.close){if(button.dataset.close.startsWith('receipt-')&&receipts.busy())return;if(button.dataset.close==='report-export'&&reportExporting)return;$('#'+button.dataset.close).close();return;}
 if(button.dataset.reportDay){openReportDay(button.dataset.reportDay);return;}
 if(button.dataset.reportFormat){await exportReport(button.dataset.reportFormat);return;}
 if(button.dataset.page){navigate(button.dataset.page);return;}
 if(button.dataset.new){openEditor(button.dataset.new);return;}
 if(button.dataset.salesPdf){await exportSalesPdf();return;}
 if(button.dataset.expensePdf){await exportExpensePdf();return;}
 if(button.hasAttribute('data-expense-filters')){
  ui.expenseFiltersOpen=!ui.expenseFiltersOpen;
  button.setAttribute('aria-expanded',String(ui.expenseFiltersOpen));
  $('#expense-filters').classList.toggle('is-open',ui.expenseFiltersOpen);
  return;
 }
 if(button.dataset.expenseView){if(!['ledger','personal'].includes(button.dataset.expenseView))return;ui.expenseView=button.dataset.expenseView;renderContent();return;}
 if(button.dataset.settlePersonal){openEntryDetail(button.dataset.settlePersonal);return;}
 if(button.dataset.fundsView){if(!['cash','accrual'].includes(button.dataset.fundsView))return;ui.fundsView=button.dataset.fundsView;renderContent();return;}
 if(button.dataset.calendarToggle){
  const field=button.dataset.calendarToggle;
  calendarField=calendarField===field?null:field;
  if(calendarField){
   if(field==='range')rangeSelection={start:ui.start,end:ui.end,pickingEnd:false};
   calendarMonth=(field==='range'?ui.start:ui[field]).slice(0,7);
  }
  renderPeriod();return;
 }
 if(button.dataset.calendarClose){calendarField=null;renderPeriod();return;}
 if(button.dataset.calendarNav){const [year,month]=calendarMonth.split('-').map(Number);calendarMonth=new Date(Date.UTC(year,month-1+Number(button.dataset.calendarNav),1)).toISOString().slice(0,7);renderPeriod();return;}
 if(button.dataset.calendarDay){
  const day=button.dataset.calendarDay;
  if(calendarField==='range'){
   rangeSelection=pickRangeDay(rangeSelection,day);
   calendarMonth=day.slice(0,7);renderPeriod();
   root.querySelector('[data-calendar-day="'+day+'"]')?.focus({preventScroll:true});
  }else chooseCalendarDate(calendarField,day);
  return;
 }
 if(button.hasAttribute('data-calendar-apply-range')){
  if(!rangeSelection.start||!rangeSelection.end||rangeSelection.start>rangeSelection.end){toast('조회 시작일과 종료일을 확인해 주세요.');return;}
  ui.start=rangeSelection.start;ui.end=rangeSelection.end;calendarField=null;renderPeriod();renderContent();
  root.querySelector('[data-calendar-toggle="range"]')?.focus({preventScroll:true});return;
 }
 if(button.dataset.calendarApplyMonth){chooseCalendarDate('month',calendarMonth+'-01');return;}
 if(button.dataset.period){calendarField=null;if(ui.page!=='closing')ui.period=button.dataset.period;renderPeriod();renderContent();return;}
 if(button.dataset.shift){calendarField=null;const step=Number(button.dataset.shift);if(periodMode()==='day')ui.day=shiftDate(ui.day,step);else{const [year,month]=ui.month.split('-').map(Number);ui.month=new Date(Date.UTC(year,month-1+step,1)).toISOString().slice(0,7);}renderPeriod();renderContent();return;}
 if(button.dataset.editorType){const type=button.dataset.editorType;if(type===editorType)return;const draft=draftFromForm();draft.category=['sale','expense'].includes(type)?'':CATEGORIES[type][0];openEditor(type,editorEntry,draft);return;}
 if(button.hasAttribute('data-open-purchases')){$('#detail').close();workspaceOptions.onNavigate?.('purchases');return;}
 if(button.dataset.editEntry){const e=state.entries.find(e=>e.id===button.dataset.editEntry);$('#detail').close();openEditor(e.type,e);return;}
 if(button.dataset.deleteEntry){const id=button.dataset.deleteEntry;confirmAction('거래를 삭제할까요?','연결된 입출금 내역도 함께 삭제되며, 잔액과 집계가 다시 계산됩니다.',async ()=>{if(await persist({...state,entries:state.entries.filter(e=>e.id!==id)})){$('#detail').close();toast('거래를 삭제했습니다.');}});return;}
 if(button.dataset.deletePayment){
  const id=button.dataset.entryId,pid=button.dataset.deletePayment;
  const batchId=state.entries.find(e=>e.id===id)?.payments.find(p=>p.id===pid)?.batchId;
  confirmAction(batchId?'일괄 정산 전체를 취소할까요?':'입출금 기록을 삭제할까요?',
   batchId?'같은 지급 건에 배분된 금액이 모두 미정산으로 돌아갑니다.':'이 금액은 미입금·미지급 상태로 돌아가고 잔액을 다시 계산합니다.',
   async ()=>{
    const entries=state.entries.map(e=>{
     const previous=e.payments||[];
     const payments=previous.filter(p=>batchId?p.batchId!==batchId:e.id!==id||p.id!==pid);
     return payments.length===previous.length?e:{...e,payments};
    });
    if(await persist({...state,entries})){
     openEntryDetail(id);
     toast(batchId?'일괄 정산을 취소했습니다.':'입출금 기록을 삭제했습니다.');
    }
   },batchId?'정산 취소':'삭제하기');
  return;
 }
 if(button.dataset.expenseSelect){
  const id=button.dataset.expenseSelect,pane=$('.expense-preview');
  if(!pane?.getClientRects().length){openEntryDetail(id);return;}
  const entry=state.entries.find(e=>e.id===id);
  if(!entry)return;
  ui.expenseSelection=id;
  root.querySelectorAll('[data-expense-select][aria-current="true"]').forEach(el=>el.setAttribute('aria-current','false'));
  button.setAttribute('aria-current','true');
  pane.innerHTML=expensePreview(entry,state);
  return;
 }
 if(button.dataset.entry){openEntryDetail(button.dataset.entry);return;}
 if(button.dataset.payroll){openPayrollDetail(button.dataset.payroll);return;}
 if(button.dataset.closingDate){ui.day=button.dataset.closingDate;navigate('closing');return;}
 const action=button.dataset.action;
 if(action==='today-expenses'){ui.day=operatingDay;ui.period='day';ui.expenseView='ledger';navigate('expenses');return;}
 if(action==='today-receipts'){ui.month=operatingDay.slice(0,7);ui.period='month';navigate('receipts');return;}
 if(action==='new-expense'){openEditor('expense',null,null,operatingDay);return;}
 if(action==='today-closing'){ui.day=operatingDay;navigate('closing');return;}
 if(action==='batch-reimburse'){openBatchReimbursement();return;}
 if(action==='settings'){openSettings();return;}
 if(action==='personal-card'){navigate('expenses');ui.expenseView='personal';renderContent();return;}
 if(action==='add-account'){
  const list=$('#account-settings-list');list.insertAdjacentHTML('beforeend',settingsAccountRow({id:'ac-'+uid(),name:'',active:true}));list.lastElementChild.querySelector('[data-account-name]').focus();return;
 }
 if(action==='remove-account'){
  const row=button.closest('[data-account-row]'),id=row?.dataset.id;
  const used=state.entries.some(e=>e.fromAccount===id||e.toAccount===id||(e.payments||[]).some(p=>p.accountId===id))||(state.payroll||[]).some(e=>(e.payments||[]).some(p=>p.accountId===id))||Number(state.openingBalances[id]||0)!==0;
  if(['cash','bank'].includes(id)||used){toast(used?'자금 기록이 있으므로 삭제할 수 없습니다. 사용 체크를 해제해 주세요.':'기본 현금·운영계좌는 삭제할 수 없습니다.');return;}
  row?.remove();return;
 }
 if(action==='save-vendor'){await registerVendor();return;}
 if(action==='refresh-server'){await refreshServer();return;}

 if(action==='draft-closing'){await submitClosing('draft');return;}
 if(action==='reopen-closing'){confirmAction('마감을 다시 열까요?','해당 영업일의 매출과 지출을 다시 수정할 수 있습니다.',async()=>{const closings={...state.closings,[ui.day]:{...state.closings[ui.day],status:'draft',reopenedAt:new Date().toISOString()}};if(await persist({...state,closings},ui.day+' 마감 다시 열기'))toast('마감을 다시 열었습니다.');},'다시 열기');return;}

 if(action?.startsWith('pending-'))openPending(action.slice(8));if(action==='period-today'){
  const fromCalendar=!!button.closest('.operations-calendar-popover');
  if(periodMode()==='day')ui.day=operatingDay;else ui.month=operatingDay.slice(0,7);
  calendarField=null;renderPeriod();renderContent();
  if(fromCalendar)$('[data-calendar-toggle]')?.focus({preventScroll:true});
 }
});
listen('keydown',event=>{if((event.key==='Enter'||event.key===' ')&&event.target.matches('tr[data-entry],tr[data-payroll]')){event.preventDefault();event.target.click();}});
listen('change',event=>{
 const el=event.target;
 if(el.matches('[data-calendar-year],[data-calendar-month]')){const year=Number(root.querySelector('[data-calendar-year]')?.value),month=Number(root.querySelector('[data-calendar-month]')?.value);if(year>=1900&&year<=2100&&month>=1&&month<=12)calendarMonth=year+'-'+String(month).padStart(2,'0');renderPeriod();return;}if(el.id==='partner-preset'){const f=$('#entry-form');f.elements.partner.value=el.value;f.elements.partner.readOnly=!!el.value;f.querySelector('[data-action="save-vendor"]').disabled=!!el.value;if(!el.value)f.elements.partner.focus();}
 if(el.id==='entry-sale-channel'){
  const selected=SALE_CHANNELS.find(c=>c.id===el.value),f=$('#entry-form');
  if(selected){
   f.elements.method.value=selected.method;
   const description=$('#sale-method-description');
   if(description)description.textContent=selected.group+' · '+selected.name;
   if(!editorEntry&&f.elements.recordPayment){
    const isCard=selected.method==='card';
    f.elements.recordPayment.checked=!isCard;
    $('#initial-payment-fields').classList.toggle('hidden',isCard);
    f.elements.accountId.value=selected.method==='cash'?'cash':'bank';
   }
  }
 }
 if(el.id==='entry-category-choice'){const custom=$('#entry-category-custom');custom.classList.toggle('hidden',el.value!=='__custom__');custom.required=el.value==='__custom__';if(el.value==='__custom__')custom.focus();}
 if(el.id==='record-payment')$('#initial-payment-fields').classList.toggle('hidden',!el.checked);
 if((el.name==='method'||el.id==='entry-paid-on-behalf')&&$('#entry-form')?.contains(el)){
  const f=$('#entry-form'),method=f.elements.method.value;
  updatePointFields();
  if(f.elements.recordPayment&&!editorEntry&&editorType==='expense'){
   const label=$('#initial-payment-label');if(label)label.textContent=f.elements.paidOnBehalf?.checked?'대납금 정산도 함께 기록':'실제 입금·지급도 함께 기록';
   const settleLater=!!f.elements.paidOnBehalf?.checked||!['cash','bank'].includes(method);
   f.elements.recordPayment.checked=!settleLater;
   $('#initial-payment-fields').classList.toggle('hidden',settleLater);
   f.elements.accountId.value=method==='cash'?'cash':'bank';
  }
 }
 if(el.id==='ledger-reimbursement'){ui.filters.reimbursement=el.value;renderContent();}
 if(el.id==='ledger-status'||el.id==='ledger-method'){ui.filters[el.id==='ledger-status'?'status':'method']=el.value;renderContent();}
 if(el.id==='period-value'){if(!el.value)return;ui[periodMode()==='day'?'day':'month']=el.value;calendarField=null;renderPeriod();renderContent();}
 if(el.id==='period-start'||el.id==='period-end'){
  rangeSelection[el.id==='period-start'?'start':'end']=el.value;
  rangeSelection.pickingEnd=false;
  const help=$('.range-apply [role="status"]');
  if(help)help.textContent=rangeSelection.start&&rangeSelection.end&&rangeSelection.start<=rangeSelection.end?'기간 적용을 누르세요':'시작일과 종료일을 확인하세요';
 }
});
listen('pointerdown',event=>{if(calendarField&&!event.target.closest('#period-inputs')){calendarField=null;renderPeriod();}});
listen('keydown',event=>{if(calendarField&&event.key==='Escape'){event.preventDefault();calendarField=null;renderPeriod();root.querySelector('[data-calendar-toggle]')?.focus({preventScroll:true});}});
listen('input',event=>{if(['personalPoints','personalVoucherAmount','amount'].includes(event.target.name)&&event.target.closest('#entry-form'))updatePointFields();if(event.target.id==='ledger-search'){ui.filters.search=event.target.value;renderContent(true);}});
$('#confirm-ok').addEventListener('click',()=>{const action=confirmCallback;confirmCallback=null;$('#confirm-dialog').close();action?.();});$('#confirm-cancel').addEventListener('click',()=>$('#confirm-dialog').close());
for(const dialog of root.querySelectorAll('dialog')){dialog.addEventListener('close',syncDialogs,{signal:controller.signal});dialog.addEventListener('click',event=>{if(event.target===dialog){if(dialog.id.startsWith('receipt-')&&receipts.busy())return;const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();}});}

listen('submit',event=>{if(event.target.id==='closing-form'){event.preventDefault();submitClosing('closed');}});
listen('input',event=>{
 const f=event.target.closest('#closing-form');if(!f)return;
 closingDirty=true;
 const summary=state.entries.filter(e=>e.type==='refund'&&e.businessDate===ui.day).reduce((n,e)=>n+e.amount,0);
 const values=['card','cash','bank'].map(k=>Number(f.elements[k].value)||0),storeTotal=values.reduce((a,b)=>a+b,0),infoTotal=(Number(f.elements.infoCard.value)||0)+(Number(f.elements.infoBank.value)||0);$('#closing-total').textContent=money(storeTotal+infoTotal-summary)+'원';
 $('#closing-store').textContent=money(storeTotal)+'원';$('#closing-info').textContent=money(infoTotal)+'원';
 const currentCash=state.closings?.[ui.day]?.expectedCash;
 let expectedCash;try{const next=saveDayClosing(state,ui.day,{card:values[0],cash:values[1],bank:values[2],infoCard:f.elements.infoCard.value,infoBank:f.elements.infoBank.value,actualCash:'',note:'',status:'draft'});expectedCash=next.closings[ui.day].expectedCash;}catch{expectedCash=currentCash;}
 $('#closing-expected').textContent=money(expectedCash)+'원';$('#closing-difference').textContent=f.elements.actualCash.value===''||expectedCash==null?'미입력':money(Number(f.elements.actualCash.value)-expectedCash)+'원';
});

renderPage();updateConnectionBanner();refreshServer();
const stopSync=startWorkspaceSync({canCheck:canCheckForChanges,check:refreshChangedRecords});
return {navigate(page){if(NAV.some(n=>n.id===page)&&ui.page!==page){ui.page=page;ui.filters={search:'',status:'',method:''};renderPage();}},canLeave(){return !saving&&!reportExporting&&!receipts.busy()&&(!root.querySelector('dialog[open]')||window.confirm('열려 있는 입력 창을 닫고 이동할까요?'));},refresh:refreshServer,destroy(){disposed=true;stopSync();controller.abort();receipts.destroy();for(const dialog of root.querySelectorAll('dialog[open]'))dialog.close();workspaceOptions.onDialogChange?.(false);clearTimeout(toastTimer);}};
}

