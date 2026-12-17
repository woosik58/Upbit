/* UPBIT SWING — 앱 화면 로직 (규칙과 계산은 engine.js) */
const E=SwingEngine, $=s=>document.querySelector(s), fmtP=E.fmtP;
const won=n=>(n<0?'-':'')+'₩'+Math.round(Math.abs(n)).toLocaleString('ko-KR');
const pct=(n,d=2)=>(n>0?'+':'')+(n*100).toFixed(d)+'%';
const cls=n=>n>0?'pos':n<0?'neg':'';
const store={get(k,d){try{const v=localStorage.getItem(k);return v==null?d:JSON.parse(v)}catch(e){return d}},
             set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){toast('저장 공간에 접근할 수 없습니다.')}}};
const toast=m=>{const t=$('#toast');t.textContent=m;t.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>t.classList.remove('show'),2600)};
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let cfg={...E.DEFAULTS,...store.get('cfg',{})};
let holdings=store.get('holdings',[]), journal=store.get('journal',[]);
let D=null, BT=null, BT0=null, TODAY=null, prices=new Map(), names=new Map();
const api=E.makeApi();

/* ---------- 일봉 저장(IndexedDB): 한 번 받은 일봉은 휴대폰에 보관하고, 다음부터는 최근 며칠치만 받음 ---------- */
const idb=(()=>{ let dbp=null;
  const open=()=>dbp||(dbp=new Promise((res,rej)=>{ try{ const q=indexedDB.open('upbit-swing',1);
    q.onupgradeneeded=()=>q.result.createObjectStore('days'); q.onsuccess=()=>res(q.result); q.onerror=()=>rej(q.error); }catch(e){rej(e)} }));
  const tx=(mode,fn)=>open().then(db=>new Promise((res,rej)=>{ const t=db.transaction('days',mode), st=t.objectStore('days'), r=fn(st);
    t.oncomplete=()=>res(r&&r.result); t.onerror=()=>rej(t.error); }));
  return { get:k=>tx('readonly',st=>st.get(k)).catch(()=>null), set:(k,v)=>tx('readwrite',st=>st.put(v,k)).catch(()=>null),
           clear:()=>tx('readwrite',st=>st.clear()).catch(()=>null) };
})();
const slim=x=>({candle_date_time_kst:x.candle_date_time_kst,candle_date_time_utc:x.candle_date_time_utc,opening_price:x.opening_price,
  high_price:x.high_price,low_price:x.low_price,trade_price:x.trade_price,candle_acc_trade_price:x.candle_acc_trade_price});
let cacheHits=0;
async function cachedDays(code,count=400){
  const today=E.candleDay(), c=await idb.get(code);
  if(c&&c.count>=count&&c.day===today&&Date.now()-c.at<3*3600e3){ cacheHits++; return c.cs; }   // 오늘 3시간 이내에 받은 것은 그대로 사용
  let cs;
  if(c&&c.count>=count&&c.cs.length){
    const recent=(await api.get(`/candles/days?market=${code}&count=15`)).reverse().map(slim);
    const from=recent[0].candle_date_time_kst;
    cs=c.cs.filter(x=>x.candle_date_time_kst<from).concat(recent).slice(-count);
    if(c.day!==today && (Date.parse(today)-Date.parse(c.day))/864e5>12) cs=(await api.days(code,count)).map(slim); // 너무 오래되면 전체 새로 받기
  } else cs=(await api.days(code,count)).map(slim);
  idb.set(code,{day:today,at:Date.now(),count,cs});
  return cs;
}
const capi={...api, days:cachedDays};
const nameOf=code=>names.get(code)||code.replace('KRW-','');
const sym=code=>code.replace('KRW-','');
const save=()=>{store.set('holdings',holdings);store.set('journal',journal)};

/* ---------- 탭 ---------- */
document.querySelectorAll('.bottom-nav a').forEach(a=>a.addEventListener('click',()=>showTab(a.dataset.tab)));
function showTab(t){
  document.querySelectorAll('.bottom-nav a').forEach(a=>a.classList.toggle('selected',a.dataset.tab===t));
  document.querySelectorAll('.tab').forEach(s=>s.classList.toggle('hidden',s.id!=='tab-'+t));
  if(t==='test') renderTest();
  if(t==='h1'){ if(!D) $('#h1Info').textContent='일봉 데이터를 먼저 불러오는 중입니다. 잠시 후 다시 열어 주세요.'; else loadHourly(); }
  window.scrollTo(0,0);
}

/* ---------- 이번 주 손실 한도 ---------- */
function weekState(){
  const wk=E.weekKey(E.kstToday());
  const pnl=journal.filter(j=>E.weekKey(j.sellDate)===wk).reduce((a,j)=>a+j.pnl,0);
  return {pnl, limit:-cfg.weeklyLossPct*cfg.capital, blocked:pnl<=-cfg.weeklyLossPct*cfg.capital};
}

/* ---------- 오늘 신호 ---------- */
function renderSignals(){
  if(!TODAY) return;
  const r=TODAY.regime, ws=weekState(), slots=cfg.maxPos-holdings.length;
  const canBuy=r&&r.ok&&!ws.blocked&&slots>0;
  $('#regime').innerHTML = !r ? '<span class="muted">비트코인 데이터가 부족합니다.</span>' : `
    <b class="big ${r.ok?'good':'bad'}">${r.ok?'🟢 신규 매수 가능한 장':'🔴 쉬는 장 — 신규 매수 안 함'}</b>
    <span class="muted small">비트코인 ${TODAY.date} 종가 ${fmtP(r.close)}원이 50일선(${fmtP(r.ma)}원)보다 ${pct(r.close/r.ma-1,1)} ${r.ok?'위':'아래'}에 있습니다.
    ${r.ok?'':'비트코인이 50일선 아래일 때는 알트코인 신호의 실패율이 높아 쉬는 것이 규칙입니다.'}</span>`;
  $('#statusRow').innerHTML=`
    <div class="stat"><span>보유 슬롯</span><b>${holdings.length} / ${cfg.maxPos}</b></div>
    <div class="stat"><span>이번 주 실현손익</span><b class="${cls(ws.pnl)}">${won(ws.pnl)}</b></div>
    <div class="stat"><span>주간 손실 한도</span><b class="${ws.blocked?'bad':''}">${ws.blocked?'도달 · 중지':won(ws.limit)}</b></div>`;
  const held=new Set(holdings.map(h=>h.code));
  const sigs=TODAY.sigs.filter(s=>!held.has(s.code));
  let reason='';
  if(!r||!r.ok) reason='오늘은 시장 국면상 쉬는 날입니다. 아래 후보는 참고용입니다.';
  else if(ws.blocked) reason='이번 주 손실 한도에 도달해 다음 주 월요일까지 신규 매수를 하지 않습니다.';
  else if(slots<=0) reason=`보유 종목이 최대(${cfg.maxPos}개)입니다. 기존 종목을 정리한 뒤 매수하세요.`;
  if(!sigs.length){ $('#sigList').innerHTML=`<div class="card muted small">${reason?reason+'<br>':''}오늘은 규칙을 만족하는 후보가 없습니다. 매수하지 않는 것도 매매입니다.</div>`; return; }
  $('#sigList').innerHTML=(reason?`<div class="callout">${reason}</div><div style="height:10px"></div>`:'')+sigs.slice(0,6).map((g,k)=>{
    const t=prices.get(g.code), cur=t?t.trade_price:g.close, gap=cur/g.close-1;
    const chase=gap>cfg.chaseLimit, active=canBuy&&k<slots&&!chase;
    const entry=Math.min(cur, g.close*(1+cfg.chaseLimit)), p=E.plan(entry,g.stopPct,cfg.capital,cfg);
    const st=BT&&BT.byType[g.type];
    const tags=[`<span class="tag type">${g.type}</span>`, ...g.why.map(w=>`<span class="tag">${esc(w)}</span>`)];
    if(chase) tags.push(`<span class="tag danger">추격 금지: 기준가보다 ${pct(gap,1)}</span>`);
    if(st&&st.n>=5) tags.push(`<span class="tag info">1년 검증 ${st.n}회 · 승률 ${(st.win*100).toFixed(0)}% · 평균 ${st.avgR>=0?'+':''}${st.avgR.toFixed(2)}R</span>`);
    return `<div class="card sig ${active?'':'off'}">
      <div class="sig-top"><div class="coin-icon">${esc(sym(g.code).slice(0,4))}</div>
        <div class="sig-name"><b>${esc(nameOf(g.code))}</b><small>${esc(sym(g.code))} · 기준가(어제 종가) ${fmtP(g.close)}원 · RSI ${g.rsi.toFixed(0)}</small></div>
        <div class="price">${fmtP(cur)}원<small class="${cls(gap)}">기준가 대비 ${pct(gap)}</small></div></div>
      <div class="tags">${tags.join('')}</div>
      <div class="grid3">
        <div><span>진입가 (지정가)</span><b>${fmtP(p.entry)}</b></div>
        <div><span>손절가 (-${(g.stopPct*100).toFixed(1)}%)</span><b class="neg">${fmtP(p.stop)}</b></div>
        <div><span>목표가 (+${(g.stopPct*cfg.targetR*100).toFixed(1)}%)</span><b class="pos">${fmtP(p.target)}</b></div>
        <div><span>수량</span><b>${p.qty>=10?Math.floor(p.qty).toLocaleString():p.qty.toFixed(4)}</b></div>
        <div><span>투자금</span><b>${won(p.amount)}</b></div>
        <div><span>손절 시 손실</span><b>${won(p.risk)}</b></div>
      </div>
      ${active?`<div class="btns"><button class="btn primary" data-buy="${g.code}" data-entry="${p.entry}" data-qty="${p.qty}" data-stop="${p.stop}" data-target="${p.target}">매수했어요 → 보유에 기록</button></div>`:''}
    </div>`;}).join('');
}
$('#sigList').addEventListener('click',e=>{
  const b=e.target.closest('[data-buy]'); if(!b) return;
  fillForm({code:sym(b.dataset.buy),price:+b.dataset.entry,qty:+b.dataset.qty,stop:+b.dataset.stop,target:+b.dataset.target,fromSignal:true});
  showTab('hold'); $('#fPrice').focus(); toast('실제 체결 가격과 수량으로 고친 뒤 추가하세요.');
});

/* ---------- 보유 ---------- */
let formFromSignal=false;
function fillForm(o){
  $('#fCode').value=o.code||''; $('#fPrice').value=o.price?+o.price.toPrecision(6):''; $('#fQty').value=o.qty?(o.qty>=10?Math.floor(o.qty):+o.qty.toFixed(4)):'';
  $('#fDate').value=E.kstToday(); $('#fStop').value=o.stop?+o.stop.toPrecision(5):''; $('#fTarget').value=o.target?+o.target.toPrecision(5):'';
  formFromSignal=!!o.fromSignal;
}
function autoStopPct(code){
  const s=D&&D.universe.concat([D.btc]).find(x=>x.code===code);
  if(!s) return 0.08;
  const i=E.lastClosedIndex(s); return Math.min(cfg.maxStopPct,Math.max(cfg.minStopPct,cfg.atrMult*s.atr[i]/s.c[i]));
}
$('#fAdd').addEventListener('click',()=>{
  const code='KRW-'+$('#fCode').value.trim().toUpperCase().replace('KRW-','');
  const entry=+$('#fPrice').value, qty=+$('#fQty').value, date=$('#fDate').value||E.kstToday();
  if(!$('#fCode').value.trim()||!(entry>0)||!(qty>0)){toast('코인, 매수가, 수량을 입력하세요.');return}
  if(names.size&&!names.has(code)){toast('업비트 원화마켓에 없는 코인입니다.');return}
  const sp=autoStopPct(code);
  const stop=+$('#fStop').value||entry*(1-sp), target=+$('#fTarget').value||entry*(1+(entry-stop)/entry*cfg.targetR);
  if(stop>=entry){toast('손절가는 매수가보다 낮아야 합니다.');return}
  const flags=[];
  const same=holdings.filter(h=>h.code===code);
  if(same.length){
    const down=same.some(h=>entry<h.entry);
    if(!confirm(`${nameOf(code)}을(를) 이미 보유 중입니다.\n${down?'더 낮은 가격에 추가 매수하는 것은 \'물타기\'로, 이 시스템의 규칙 위반입니다.':'같은 종목 추가 매수는 위험이 한 종목에 몰립니다.'}\n\n그래도 기록할까요? (매매일지에 규칙 위반으로 남습니다)`)) return;
    flags.push(down?'물타기':'추가매수');
  }
  if(holdings.length>=cfg.maxPos && !same.length){
    if(!confirm(`동시 보유 최대(${cfg.maxPos}개)를 넘습니다. 규칙 위반으로 기록할까요?`)) return;
    flags.push('보유 한도 초과');
  }
  holdings.push({id:Date.now(),code,entry,qty,date,stop,stop0:stop,target,fromSignal:formFromSignal,flags});
  save(); fillForm({}); renderHold(); renderSignals(); refreshPrices(); toast('보유 종목에 추가했습니다.');
});
function renderHold(){
  const today=E.kstToday();
  if(!holdings.length){ $('#holdList').innerHTML='<div class="card muted small">보유 중인 종목이 없습니다. 오늘 신호에서 매수했다면 아래에 기록하세요.</div>'; return; }
  let tot=0, totPnl=0;
  $('#holdList').innerHTML=holdings.map(h=>{
    const t=prices.get(h.code), cur=t?t.trade_price:null;
    const c=cur?E.checkHolding(h,cur,today,cfg):null;
    if(cur){ tot+=cur*h.qty; totPnl+=(cur-h.entry)*h.qty; }
    return `<div class="card">
      <div class="sig-top"><div class="coin-icon">${esc(sym(h.code).slice(0,4))}</div>
        <div class="sig-name"><b>${esc(nameOf(h.code))}</b><small>${esc(h.date)} 매수 · ${h.qty.toLocaleString()}개 · ${c?c.days+'일째':''}${h.fromSignal?' · 신호 매매':' · 임의 매매'}</small></div>
        <div class="price">${cur?fmtP(cur)+'원':'-'}<small class="${c?cls(c.pnl):''}">${c?pct(c.pnl)+' · '+(c.r>=0?'+':'')+c.r.toFixed(2)+'R':''}</small></div></div>
      <div class="grid3" style="margin-top:10px">
        <div><span>매수가</span><b>${fmtP(h.entry)}</b></div>
        <div><span>손절가</span><b class="neg">${fmtP(h.stop)}</b></div>
        <div><span>목표가</span><b class="pos">${fmtP(h.target)}</b></div>
      </div>
      ${h.flags&&h.flags.length?`<div class="tags">${h.flags.map(f=>`<span class="tag danger">규칙 위반: ${esc(f)}</span>`).join('')}</div>`:''}
      <div class="acts">${c?c.acts.map(a=>`<div class="act ${a.lv}">${esc(a.msg)}</div>`).join(''):'<div class="act ok">현재가 불러오는 중…</div>'}</div>
      <div class="btns"><button class="btn primary" data-sell="${h.id}">매도 기록</button><button class="btn" data-stop="${h.id}">손절가 수정</button><button class="btn danger" data-del="${h.id}">삭제</button></div>
    </div>`;}).join('') + (tot?`<div class="card small"><b>평가금액 ${won(tot)}</b> · 평가손익 <b class="${cls(totPnl)}">${won(totPnl)}</b></div>`:'');
}
$('#holdList').addEventListener('click',e=>{
  const b=e.target.closest('button'); if(!b) return;
  const id=+(b.dataset.sell||b.dataset.stop||b.dataset.del), h=holdings.find(x=>x.id===id); if(!h) return;
  if(b.dataset.del){ if(confirm('이 보유 기록을 삭제할까요? (매도 기록이 아니라 기록 자체를 지웁니다)')){holdings=holdings.filter(x=>x!==h);save();renderHold();renderSignals()} return; }
  if(b.dataset.stop){
    const v=prompt(`새 손절가를 입력하세요 (현재 ${fmtP(h.stop)}원).\n손절가는 올리기만 하세요. 내리는 것은 규칙 위반입니다.`, h.stop.toPrecision(5)); if(v==null) return;
    const n=+v; if(!(n>0)){toast('숫자를 입력하세요.');return}
    if(n<h.stop){ h.flags=(h.flags||[]).concat('손절가 하향'); toast('손절가를 내렸습니다. 규칙 위반으로 기록됩니다.'); }
    h.stop=n; save(); renderHold(); return;
  }
  const cur=prices.get(h.code)?.trade_price;
  const v=prompt(`${nameOf(h.code)} 매도 가격을 입력하세요.`, cur?cur.toPrecision(6):''); if(v==null) return;
  const px=+v; if(!(px>0)){toast('숫자를 입력하세요.');return}
  const today=E.kstToday(), days=Math.round((Date.parse(today)-Date.parse(h.date))/864e5)+1;
  const why = px<=h.stop*1.005 ? (h.stop>=h.entry?'본전':'손절') : px>=h.target*0.995 ? '목표' : days>=cfg.maxHold ? '기간' : '임의 매도';
  const flags=[...(h.flags||[])]; if(px<h.stop0*0.97) flags.push('손절가 무시');
  const pnl=h.qty*px*(1-cfg.fee)-h.qty*h.entry*(1+cfg.fee), R=(h.entry-h.stop0)*h.qty;
  journal.unshift({code:h.code,entry:h.entry,exit:px,qty:h.qty,buyDate:h.date,sellDate:today,days,pnl,r:R>0?pnl/R:0,why,fromSignal:h.fromSignal,flags});
  holdings=holdings.filter(x=>x!==h); save(); renderHold(); renderJournal(); renderSignals();
  toast(`매도 기록 완료: ${won(pnl)} (${why})`);
});

/* ---------- 매매일지 ---------- */
function stat(a){ if(!a.length) return null; const w=a.filter(j=>j.pnl>0).length;
  return {n:a.length, win:w/a.length, pnl:a.reduce((x,j)=>x+j.pnl,0), avgR:a.reduce((x,j)=>x+j.r,0)/a.length}; }
function renderJournal(){
  if(!journal.length){ $('#jourStats').innerHTML=''; $('#jourList').innerHTML='<div class="card muted small">아직 매도 기록이 없습니다. 보유 탭에서 \'매도 기록\'을 누르면 여기에 쌓입니다.</div>'; return; }
  const all=stat(journal), clean=stat(journal.filter(j=>j.fromSignal&&!j.flags.length)), dirty=stat(journal.filter(j=>!j.fromSignal||j.flags.length));
  const viol=journal.filter(j=>j.flags.length).length;
  const cell=(t,s)=>`<div class="metric"><span>${t}</span>${s?`<b class="${cls(s.avgR)}">${s.avgR>=0?'+':''}${s.avgR.toFixed(2)}R</b><small>${s.n}회 · 승률 ${(s.win*100).toFixed(0)}% · ${won(s.pnl)}</small>`:'<b>-</b><small>기록 없음</small>'}</div>`;
  let msg='';
  if(clean&&dirty&&clean.n>=3&&dirty.n>=3) msg = clean.avgR>dirty.avgR
    ? `<div class="callout ok">규칙을 지킨 매매가 평균 ${(clean.avgR-dirty.avgR).toFixed(2)}R 더 좋았습니다. 이 차이가 규칙을 지켜야 하는 이유입니다.</div>`
    : `<div class="callout">지금까지는 임의 매매 성적이 더 좋습니다. 표본이 쌓일 때까지 지켜보되, 운이 좋았던 것은 아닌지 점검해 보세요.</div>`;
  $('#jourStats').innerHTML=`<div class="card"><div class="metrics">
      <div class="metric"><span>총 실현손익</span><b class="${cls(all.pnl)}">${won(all.pnl)}</b><small>${all.n}회 · 승률 ${(all.win*100).toFixed(0)}%</small></div>
      <div class="metric"><span>규칙 위반</span><b class="${viol?'bad':''}">${viol}회</b><small>물타기·손절 무시·한도 초과 등</small></div>
      ${cell('규칙대로 한 신호 매매',clean)}${cell('임의·규칙 위반 매매',dirty)}
    </div>${msg}<p class="muted small" style="margin:10px 0 0">R = 처음 정한 손절폭 대비 손익. +2R은 '감수한 위험의 2배를 벌었다'는 뜻입니다.</p></div>`;
  $('#jourList').innerHTML=`<div class="card"><table><tr><th>종목</th><th>기간</th><th>손익</th><th>R</th><th>사유</th></tr>${journal.map(j=>`
    <tr><td>${esc(nameOf(j.code))}${j.flags.length?' <span class="tag danger">위반</span>':''}<br><span class="muted" style="font-size:10.5px">${j.buyDate.slice(5)}→${j.sellDate.slice(5)} · ${fmtP(j.entry)}→${fmtP(j.exit)}</span></td>
    <td>${j.days}일</td><td class="${cls(j.pnl)}">${won(j.pnl)}</td><td class="${cls(j.r)}">${j.r.toFixed(2)}</td><td>${esc(j.why)}</td></tr>`).join('')}</table></div>`;
}

/* ---------- 검증 ---------- */
function renderTest(){
  if(!BT){ return; }
  const b=BT, n0=BT0;
  const f=(x,d=1)=>(x*100).toFixed(d)+'%';
  const verdict = b.n<15 ? `<div class="callout">지난 1년 동안 매매가 ${b.n}회뿐이라 결과를 믿기 어렵습니다.</div>`
    : b.avgR>0.1&&b.pf>1.2 ? `<div class="callout ok">지난 1년 동안 이 규칙은 한 번 매매할 때마다 평균 ${b.avgR.toFixed(2)}R을 벌었습니다(수수료·슬리피지 포함). 앞으로도 그렇다는 보장은 없지만, 규칙을 지킬 이유는 있습니다.</div>`
    : `<div class="callout">지난 1년 동안 이 규칙의 성과는 매매당 평균 ${b.avgR.toFixed(2)}R로 뚜렷한 우위가 없었습니다. 이 결과를 보고 비중을 작게(1회 위험 0.5%) 운용하세요.</div>`;
  const types=Object.entries(b.byType).map(([k,v])=>`<tr><td>${k}</td><td>${v.n}</td><td>${(v.win*100).toFixed(0)}%</td><td class="${cls(v.avgR)}">${v.avgR>=0?'+':''}${v.avgR.toFixed(2)}R</td></tr>`).join('');
  const whys=Object.entries(b.byWhy).map(([k,v])=>`${k} ${v}회`).join(' · ');
  $('#testBody').innerHTML=`
    <div class="card"><div class="metrics">
      <div class="metric"><span>1년 수익률 (${b.from} ~ ${b.to})</span><b class="${cls(b.totalRet)}">${pct(b.totalRet,1)}</b><small>비트코인 보유 ${pct(b.btcRet,1)}</small></div>
      <div class="metric"><span>최대 낙폭 (고점 대비)</span><b class="neg">${f(b.mdd)}</b><small>가장 많이 빠졌던 구간</small></div>
      <div class="metric"><span>매매 횟수 · 승률</span><b>${b.n}회 · ${(b.win*100).toFixed(0)}%</b><small>평균 보유 ${b.avgDays.toFixed(1)}일</small></div>
      <div class="metric"><span>매매당 평균 · 손익비</span><b class="${cls(b.avgR)}">${b.avgR>=0?'+':''}${b.avgR.toFixed(2)}R</b><small>총이익/총손실 ${isFinite(b.pf)?b.pf.toFixed(2):'-'}</small></div>
    </div>${verdict}
    <canvas id="eqChart"></canvas>
    <div class="legend"><span><i style="background:#27d69b"></i>이 규칙</span><span><i style="background:#91a1b7"></i>비트코인 보유</span></div></div>
    <div class="card"><h3>유형별 성과</h3><table><tr><th>유형</th><th>횟수</th><th>승률</th><th>평균</th></tr>${types||'<tr><td colspan=4>매매 없음</td></tr>'}</table>
      <p class="muted small" style="margin:8px 0 0">매도 사유: ${whys||'-'}</p></div>
    <div class="card"><h3>비트코인 50일선 규칙의 효과</h3>
      <table><tr><th></th><th>수익률</th><th>최대낙폭</th><th>매매</th><th>평균</th></tr>
      <tr><td>규칙 적용 (현재)</td><td class="${cls(b.totalRet)}">${pct(b.totalRet,1)}</td><td>${f(b.mdd)}</td><td>${b.n}</td><td>${b.avgR.toFixed(2)}R</td></tr>
      <tr><td>규칙 없이 항상 매수</td><td class="${cls(n0.totalRet)}">${pct(n0.totalRet,1)}</td><td>${f(n0.mdd)}</td><td>${n0.n}</td><td>${n0.avgR.toFixed(2)}R</td></tr></table></div>
    <div class="card"><h3>최근 매매 (검증)</h3><table><tr><th>종목</th><th>유형</th><th>R</th><th>사유</th></tr>
      ${b.trades.slice(-12).reverse().map(t=>`<tr><td>${esc(nameOf(t.code))}<br><span class="muted" style="font-size:10.5px">${t.d0.slice(5)}→${t.d1.slice(5)}</span></td><td>${t.type}</td><td class="${cls(t.r)}">${t.r.toFixed(2)}</td><td>${t.why}</td></tr>`).join('')}</table></div>
    <div class="card small muted"><b style="color:var(--text)">검증 가정</b><br>
      전날 신호 → 다음 날 시가에 매수(기준가보다 3% 넘게 갭 상승하면 건너뜀) · 수수료 편도 0.05% · 슬리피지 편도 0.2% · 손절은 장중 손절가 도달 시(갭 하락이면 시가) · 한 날 손절·목표 동시 도달 시 손절로 계산 · 1회 위험 ${(cfg.riskPct*100).toFixed(1)}%, 동시 ${cfg.maxPos}종목, 주간 손실 한도 3%.<br><br>
      <b style="color:var(--text)">한계</b><br>
      분석 대상은 '현재' 거래대금 상위 코인이라, 그동안 상장폐지되거나 거래가 줄어든 코인은 빠져 있습니다(실제보다 결과가 좋게 나올 수 있음). 1년은 짧은 기간이고 시장 국면이 바뀌면 결과도 달라집니다.</div>`;
  drawEq(b);
}
function drawEq(b){
  const cv=$('#eqChart'); if(!cv) return; const dpr=devicePixelRatio||1, W=cv.clientWidth, H=cv.clientHeight; if(!W) return;
  cv.width=W*dpr; cv.height=H*dpr; const g=cv.getContext('2d'); g.scale(dpr,dpr);
  const A=b.curve.map(c=>c.eq), B=b.btcCurve.map(c=>c.eq), all=A.concat(B), mn=Math.min(...all), mx=Math.max(...all), n=A.length;
  const x=i=>6+i/(n-1||1)*(W-12), y=v=>6+(1-(v-mn)/((mx-mn)||1))*(H-22);
  g.strokeStyle='#26354a'; g.setLineDash([3,3]); g.beginPath(); g.moveTo(0,y(cfg.capital)); g.lineTo(W,y(cfg.capital)); g.stroke(); g.setLineDash([]);
  [[B,'#91a1b7',1.4],[A,'#27d69b',2.2]].forEach(([s,c,w])=>{g.strokeStyle=c;g.lineWidth=w;g.beginPath();s.forEach((v,i)=>i?g.lineTo(x(i),y(v)):g.moveTo(x(i),y(v)));g.stroke()});
  g.fillStyle='#91a1b7'; g.font='10px sans-serif'; g.fillText('점선: 시작 자금 '+won(cfg.capital), 6, H-4);
}

/* ---------- 설정 ---------- */
function renderSettings(){
  $('#sCapital').value=cfg.capital; $('#sRisk').value=String(cfg.riskPct); $('#sMax').value=String(cfg.maxPos);
  $('#sSummary').textContent=`1회 손절 시 최대 ${won(cfg.capital*cfg.riskPct)} · 한 종목 최대 ${won(cfg.capital*cfg.maxPosPct)} · 주간 손실 한도 ${won(cfg.capital*cfg.weeklyLossPct)}`;
}
function saveCfg(){ store.set('cfg',{capital:cfg.capital,riskPct:cfg.riskPct,maxPos:cfg.maxPos}); renderSettings();
  if(D){ BT=E.backtest(D.universe,D.btc,cfg); BT0=E.backtest(D.universe,D.btc,{...cfg,useFilter:false}); renderTest(); }
  renderSignals(); }
$('#sCapital').addEventListener('change',e=>{const v=Math.round(+e.target.value); if(v>=100000){cfg.capital=v;saveCfg();toast('운용 자금을 바꿨습니다.')}else{e.target.value=cfg.capital;toast('10만 원 이상 입력하세요.')}});
$('#sRisk').addEventListener('change',e=>{cfg.riskPct=+e.target.value;saveCfg()});
$('#sMax').addEventListener('change',e=>{cfg.maxPos=+e.target.value;saveCfg()});
$('#copyHold').addEventListener('click',async()=>{
  const txt=JSON.stringify(holdings.map(h=>({code:h.code,entry:h.entry,qty:h.qty,date:h.date,stop:h.stop,stop0:h.stop0,target:h.target})),null,2);
  try{ await navigator.clipboard.writeText(txt); toast('복사했습니다. GitHub의 holdings.json에 붙여넣으세요.'); }
  catch(e){ prompt('아래 내용을 복사하세요', txt); }
});
$('#bkOut').addEventListener('click',()=>{
  const blob=new Blob([JSON.stringify({v:1,cfg,holdings,journal},null,2)],{type:'application/json'});
  const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=`upbit-swing-backup-${E.kstToday()}.json`; a.click(); URL.revokeObjectURL(a.href);
});
$('#bkIn').addEventListener('change',async e=>{
  const f=e.target.files[0]; if(!f) return;
  try{ const o=JSON.parse(await f.text()); if(!Array.isArray(o.holdings)||!Array.isArray(o.journal)) throw 0;
    if(!confirm(`보유 ${o.holdings.length}건, 매매일지 ${o.journal.length}건으로 덮어쓸까요?`)) return;
    holdings=o.holdings; journal=o.journal; if(o.cfg) cfg={...E.DEFAULTS,...o.cfg}; save(); saveCfg(); renderHold(); renderJournal(); toast('백업을 불러왔습니다.');
  }catch(err){ toast('백업 파일 형식이 올바르지 않습니다.'); }
  e.target.value='';
});

/* ---------- 시세 갱신 ---------- */
async function refreshPrices(){
  const codes=[...new Set([...(TODAY?TODAY.sigs.map(s=>s.code):[]), ...holdings.map(h=>h.code)])];
  if(!codes.length) return;
  try{ const t=await api.tickers(codes); t.forEach(x=>prices.set(x.market,x));
    $('#live').classList.add('on'); $('#liveText').textContent='실시간 '+new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});
    renderSignals(); renderHold(); }
  catch(e){ $('#live').classList.remove('on'); $('#liveText').textContent='시세 연결 끊김'; }
}

/* ---------- 1시간봉 스캔 ---------- */
let H1=null, h1Busy=false, h1Filter='all', h1At=0;
const H1F=[['all','전체'],['star','⭐ 3조건'],['gc','골든크로스'],['align','정배열'],['cloud','구름 돌파 전']];
async function loadHourly(force){
  if(h1Busy||!D) return; if(!force&&H1&&Date.now()-h1At<5*60e3) return;
  h1Busy=true; $('#h1Refresh').disabled=true;
  const codes=[...new Set(['KRW-BTC',...D.universe.map(s=>s.code)])], out=[];
  try{
    for(const [k,code] of codes.entries()){
      $('#h1Info').textContent=`1시간봉 스캔 중… ${k+1}/${codes.length}`; $('#prog').style.width=((k+1)/codes.length*100)+'%';
      try{ const r=E.hourlyScan(code, await api.hours(code,200)); if(r) out.push(r); }catch(e){}
    }
    H1=out; h1At=Date.now();
    try{ (await api.tickers(codes)).forEach(t=>prices.set(t.market,t)); }catch(e){}
  } finally { h1Busy=false; $('#h1Refresh').disabled=false; $('#prog').style.width='0'; renderHourly(); }
}
function h1Score(r){ return (r.gc?1:0)+(r.align?1:0)+(r.cloud.before?1:0); }
function renderHourly(){
  if(!H1){ return; }
  const has={all:H1, star:H1.filter(r=>h1Score(r)===3), gc:H1.filter(r=>r.gc), align:H1.filter(r=>r.align), cloud:H1.filter(r=>r.cloud.before)};
  $('#h1Chips').innerHTML=H1F.map(([k,t])=>`<button class="chip ${h1Filter===k?'on':''}" data-f="${k}">${t} ${has[k].length}</button>`).join('');
  const t=new Date(h1At); $('#h1Info').textContent=`${String(t.getHours()).padStart(2,'0')}:${String(t.getMinutes()).padStart(2,'0')} 스캔 · ${H1.length}개 코인`;
  const swing=new Set(TODAY?TODAY.sigs.map(s=>s.code):[]);
  let list=has[h1Filter].slice();
  if(h1Filter==='all') list=list.filter(r=>h1Score(r)>0);
  list.sort((a,b)=>h1Score(b)-h1Score(a) || (a.cloud.before&&b.cloud.before ? a.cloud.toTop-b.cloud.toTop : 0) || (a.gc&&b.gc? a.gc.hoursAgo-b.gc.hoursAgo:0));
  if(!list.length){ $('#h1List').innerHTML='<div class="card muted small">지금은 이 조건에 맞는 코인이 없습니다.</div>'; return; }
  $('#h1List').innerHTML=list.map(r=>{
    const tk=prices.get(r.code), cur=tk?tk.trade_price:r.close, chg=tk?tk.signed_change_rate:null, cl=r.cloud, sc=h1Score(r);
    const tags=[];
    if(sc===3) tags.push('<span class="tag star">⭐ 3조건 동시</span>');
    if(swing.has(r.code)) tags.push('<span class="tag type">스윙 후보</span>');
    if(r.gc) tags.push(`<span class="tag hot">5·20 골든크로스 ${r.gc.hoursAgo===0?'(방금)':`(${r.gc.hoursAgo}시간 전)`}</span>`);
    if(r.align) tags.push(`<span class="tag ${r.align.hours<=6?'hot':''}">${r.align.hours<=6?`정배열 막 완성 (${r.align.hours}시간째)`:`정배열 ${r.align.hours}시간째`}</span>`);
    if(cl.pos==='inside') tags.push(`<span class="tag warn">구름 안 · 상단까지 ${pct(cl.toTop,1)}</span>`);
    else if(cl.pos==='below') tags.push(`<span class="tag ${cl.before?'warn':''}">구름 아래 · 하단까지 ${pct(cl.toBot,1)}</span>`);
    else tags.push('<span class="tag">구름 위 (통과 완료)</span>');
    if(cl.pos!=='above'){
      tags.push(`<span class="tag ${cl.thick<0.02?'info':''}">구름 두께 ${(cl.thick*100).toFixed(1)}%${cl.thick<0.02?' · 얇음':''}</span>`);
      if(cl.tkBull) tags.push('<span class="tag info">전환선 &gt; 기준선</span>');
      if(cl.futureBull) tags.push('<span class="tag info">앞쪽 구름 양운</span>');
    }
    if(r.align&&r.align.hours>=24) tags.push('<span class="tag danger">정배열 오래됨 · 추격 주의</span>');
    return `<div class="card">
      <div class="sig-top"><div class="coin-icon">${esc(sym(r.code).slice(0,4))}</div>
        <div class="sig-name"><b>${esc(nameOf(r.code))}</b><small>${esc(sym(r.code))} · MA5 ${fmtP(r.ma5)} · MA20 ${fmtP(r.ma20)}${cl.pos!=='above'?` · 구름 ${fmtP(cl.bot)}~${fmtP(cl.top)}`:''}</small></div>
        <div class="price">${fmtP(cur)}원<small class="${cls(chg)}">${chg==null?'':'오늘 '+pct(chg)}</small>
          <div class="score-dots">${[0,1,2].map(k=>`<i class="${k<sc?'on':''}"></i>`).join('')}</div></div></div>
      <div class="tags" style="margin-bottom:0">${tags.join('')}</div></div>`;
  }).join('');
}
$('#h1Chips').addEventListener('click',e=>{const b=e.target.closest('[data-f]'); if(!b) return; h1Filter=b.dataset.f; renderHourly();});
$('#h1Refresh').addEventListener('click',()=>loadHourly(true));
setInterval(()=>{ if(!$('#tab-h1').classList.contains('hidden')) loadHourly(); },60e3);

/* ---------- 시작 ---------- */
(async function init(){
  renderSettings(); fillForm({}); renderHold(); renderJournal();
  try{
    cacheHits=0;
    D=await E.loadAll(capi,{onProgress:(k,n)=>{ $('#prog').style.width=(k/n*100)+'%'; $('#loadText').textContent=`일봉 불러오는 중… ${k}/${n}`; }});
    D.markets.forEach(m=>names.set(m.market,m.korean_name));
    $('#codeList').innerHTML=D.markets.map(m=>`<option value="${esc(sym(m.market))}">${esc(m.korean_name)}</option>`).join('');
    D.tickers.forEach((t,k)=>prices.set(k,t));
    TODAY=E.todaySignals(D.universe,D.btc,cfg);
    BT=E.backtest(D.universe,D.btc,cfg); BT0=E.backtest(D.universe,D.btc,{...cfg,useFilter:false});
    $('#prog').style.width='0';
    renderSignals(); renderHold(); renderJournal(); renderTest();
    $('#live').classList.add('on'); $('#liveText').textContent='연결됨';
    setInterval(refreshPrices,20000);
    // 오전 9시가 지나 일봉이 바뀌면 다시 계산
    let day=E.kstToday(); setInterval(()=>{ if(E.kstToday()!==day){ location.reload(); } },60000);
  }catch(e){
    $('#prog').style.width='0'; $('#liveText').textContent='연결 오류';
    $('#sigList').innerHTML=`<div class="card small"><b>업비트 시세를 불러오지 못했습니다.</b><br><span class="muted">${esc(e.message)}${/한도/.test(e.message)?' — 업비트가 요청이 너무 많다고 거절했습니다. 1~2분 뒤 다시 시도하세요. 이미 받은 일봉은 저장되어 있어 다음엔 더 빨리 끝납니다.':' — 인터넷 연결을 확인하세요.'}</span>
      <div class="btns"><button class="btn primary" onclick="location.reload()">다시 시도</button></div></div>`;
  }
})();
if('serviceWorker' in navigator) addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));
