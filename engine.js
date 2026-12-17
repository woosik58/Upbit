/* SWING ENGINE — 앱(브라우저)과 텔레그램 알림(Node, GitHub Actions)이 함께 쓰는 핵심 규칙
   모든 판단은 '마감된 일봉' 기준입니다. 업비트 일봉은 매일 오전 9시(KST)에 바뀝니다. */
(function(root){
'use strict';

const DEFAULTS = {
  capital: 5000000,   // 운용 자금
  riskPct: 0.01,      // 1회 매매에서 손절 시 잃는 돈 = 자금의 1%
  maxPos: 3,          // 동시 보유 최대 종목 수
  maxPosPct: 0.25,    // 한 종목 최대 투자금 = 자금의 25%
  fee: 0.0005,        // 업비트 원화마켓 수수료 (편도)
  slip: 0.002,        // 슬리피지 가정 (편도 0.2%)
  atrMult: 1.5,       // 손절폭 = ATR(14) × 1.5
  minStopPct: 0.03,   // 손절폭 최소 3%
  maxStopPct: 0.12,   // 손절폭 최대 12% (이보다 크면 변동성이 과해 매매하지 않음)
  targetR: 2,         // 목표가 = 손절폭의 2배
  maxHold: 10,        // 최대 보유 10일
  weeklyLossPct: 0.03,// 한 주 실현손실이 자금의 3%에 닿으면 그 주는 신규 매수 중지
  btcMa: 50,          // 비트코인이 50일선 위일 때만 신규 매수
  minValue: 1e9,      // 최근 20일 평균 거래대금 10억 원 이상 종목만
  minListedDays: 120, // 상장 120일 미만 신규 코인 제외
  chaseLimit: 0.03,   // 기준가보다 3% 넘게 올라 있으면 추격 매수 금지
};
const STABLE = new Set(['USDT','USDC','USD1','USDE','DAI','TUSD','FDUSD','PYUSD','USDS','USDP']);

/* ---------- 지표 ---------- */
function roll(a,n){const o=new Array(a.length).fill(null);let s=0;for(let i=0;i<a.length;i++){s+=a[i];if(i>=n)s-=a[i-n];if(i>=n-1)o[i]=s/n}return o}
function rsiS(c,n=14){const o=new Array(c.length).fill(null);if(c.length<=n)return o;let g=0,l=0;
  for(let i=1;i<=n;i++){const d=c[i]-c[i-1];if(d>0)g+=d;else l-=d}g/=n;l/=n;o[n]=l===0?100:100-100/(1+g/l);
  for(let i=n+1;i<c.length;i++){const d=c[i]-c[i-1];g=(g*(n-1)+Math.max(d,0))/n;l=(l*(n-1)+Math.max(-d,0))/n;o[i]=l===0?100:100-100/(1+g/l)}return o}
function atrS(h,l,c,n=14){const o=new Array(c.length).fill(null);let a=0;
  for(let i=0;i<c.length;i++){const tr=i?Math.max(h[i]-l[i],Math.abs(h[i]-c[i-1]),Math.abs(l[i]-c[i-1])):h[i]-l[i];
    if(i<n){a+=tr;if(i===n-1)o[i]=a/n}else o[i]=(o[i-1]*(n-1)+tr)/n}return o}

/* 업비트 일봉(오래된→최신)을 계산용 시계열로 변환 */
function prep(code, cs){
  const s={code, date:cs.map(x=>x.candle_date_time_kst.slice(0,10)),
    o:cs.map(x=>x.opening_price), h:cs.map(x=>x.high_price), l:cs.map(x=>x.low_price),
    c:cs.map(x=>x.trade_price), v:cs.map(x=>x.candle_acc_trade_price)};
  s.ma20=roll(s.c,20); s.ma50=roll(s.c,50); s.v20=roll(s.v,20);
  s.rsi=rsiS(s.c); s.atr=atrS(s.h,s.l,s.c);
  s.idx=new Map(s.date.map((d,i)=>[d,i]));
  return s;
}

/* ---------- 매수 신호: i번째 일봉이 마감된 뒤 판단 → 다음 날 매수 ---------- */
function setupAt(s,i,cfg=DEFAULTS){
  if(i<60 || s.v20[i]==null || s.v20[i]<cfg.minValue) return null;
  const c=s.c[i], ma20=s.ma20[i], ma50=s.ma50[i], r=s.rsi[i];
  const upTrend = c>ma50 && ma20>ma50 && ma50>s.ma50[i-10];
  let type=null, why=[];
  // A. 눌림목: 상승추세 중 최근 강했다가(RSI 60↑) 20일선 근처로 쉬어 가는 자리에서 양봉
  if(upTrend){
    let hot=false; for(let k=i-10;k<i;k++) if(s.rsi[k]>=60) hot=true;
    if(hot && r>=40 && r<=55 && c>s.o[i] && c>=ma20*0.97 && c<=ma20*1.04){
      type='눌림목'; why=['상승추세(정배열·50일선 상승)','20일선 근처 조정','조정 후 양봉'];
    }
  }
  // B. 돌파: 최근 20일 최고 종가를 거래대금 증가와 함께 돌파 (과열 제외)
  if(!type){
    let hh=-Infinity; for(let k=i-20;k<i;k++) hh=Math.max(hh,s.c[k]);
    if(c>hh && c>ma50 && s.v[i]>=1.5*s.v20[i-1] && c/ma20<1.15 && r<75){
      type='돌파'; why=['20일 신고가 종가 돌파',`거래대금 평소의 ${(s.v[i]/s.v20[i-1]).toFixed(1)}배`,'50일선 위'];
    }
  }
  if(!type) return null;
  const stopPct=Math.max(cfg.minStopPct, cfg.atrMult*s.atr[i]/c);
  if(stopPct>cfg.maxStopPct) return null;          // 변동성이 너무 큰 종목은 제외
  return {code:s.code, date:s.date[i], type, why, close:c, stopPct, rs:c/s.c[i-20]-1, rsi:r};
}

/* 비트코인 국면: 그날 종가가 50일선 위인가 */
function btcRegime(btc,cfg=DEFAULTS){
  const ma=roll(btc.c,cfg.btcMa), m=new Map();
  btc.date.forEach((d,i)=>{ if(ma[i]!=null) m.set(d,{ok:btc.c[i]>ma[i], close:btc.c[i], ma:ma[i]}); });
  return m;
}

/* 매수 계획: 진입가·손절가·목표가·수량 */
function plan(entry, stopPct, equity, cfg=DEFAULTS){
  const stop=entry*(1-stopPct), target=entry*(1+stopPct*cfg.targetR);
  let qty=(equity*cfg.riskPct)/(entry-stop);
  const cap=equity*cfg.maxPosPct/entry; const capped=qty>cap; qty=Math.min(qty,cap);
  return {entry, stop, target, qty, amount:qty*entry, risk:qty*(entry-stop), capped};
}

/* ---------- 보유 종목 점검 (앱·저녁 알림 공용) ---------- */
function checkHolding(h, price, today, cfg=DEFAULTS){
  const R=h.entry-h.stop0, pnl=(price/h.entry-1), r=R>0?(price-h.entry)/R:0;
  const days=Math.round((Date.parse(today)-Date.parse(h.date))/864e5)+1;
  const acts=[];
  if(price<=h.stop) acts.push({lv:'danger', msg:`손절가 ${fmtP(h.stop)} 이탈 → 바로 매도`});
  else if(h.target && price>=h.target) acts.push({lv:'good', msg:`목표가 ${fmtP(h.target)} 도달 → 매도(익절)`});
  else {
    if(r>=1 && h.stop<h.entry) acts.push({lv:'info', msg:`+1R 도달 → 손절가를 매수가(${fmtP(h.entry)})로 올리기`});
    if(days>=cfg.maxHold) acts.push({lv:'warn', msg:`보유 ${days}일째(최대 ${cfg.maxHold}일) → 오늘 매도`});
    else if((price-h.stop)/price<0.02) acts.push({lv:'warn', msg:`손절가까지 ${(((price-h.stop)/price)*100).toFixed(1)}% 남음`});
  }
  if(!acts.length) acts.push({lv:'ok', msg:'규칙대로 보유'});
  return {pnl, r, days, acts};
}

/* ---------- 포트폴리오 백테스트 ---------- */
function weekKey(d){const t=new Date(d+'T00:00:00Z');const day=(t.getUTCDay()+6)%7;t.setUTCDate(t.getUTCDate()-day);return t.toISOString().slice(0,10)}
function backtest(seriesList, btc, opt={}){
  const cfg={...DEFAULTS,...opt}, useFilter=opt.useFilter!==false;
  const regime=btcRegime(btc,cfg);
  const dates=btc.date.filter(d=>regime.has(d));
  const start=dates.findIndex(d=>seriesList.some(s=>{const i=s.idx.get(d);return i!=null&&i>=60}));
  let cash=cfg.capital, positions=[], pending=[], trades=[], curve=[];
  const wk={}; let equityPrev=cfg.capital;
  for(let di=Math.max(start,0); di<dates.length; di++){
    const d=dates[di], w=weekKey(d);
    if(!wk[w]) wk[w]={start:equityPrev, pnl:0};
    const blocked = wk[w].pnl <= -cfg.weeklyLossPct*wk[w].start;
    // 1) 전날 신호 → 오늘 시가 매수
    for(const sig of pending){
      if(positions.length>=cfg.maxPos || blocked) break;
      if(positions.some(p=>p.code===sig.code)) continue;
      const s=sig.s, i=s.idx.get(d); if(i==null) continue;
      if(s.o[i] > sig.close*(1+cfg.chaseLimit)) continue;            // 갭 상승 → 추격 금지
      const entry=s.o[i]*(1+cfg.slip), p=plan(entry, sig.stopPct, equityPrev, cfg);
      const cost=p.amount*(1+cfg.fee); if(p.amount<5000 || cost>cash) continue;
      cash-=cost; positions.push({code:s.code, s, type:sig.type, entry, stop:p.stop, stop0:p.stop, target:p.target, qty:p.qty, i0:i, d0:d, R:entry-p.stop});
    }
    pending=[];
    // 2) 장중 손절·목표·본전 이동, 종가 기준 기간 만료
    positions=positions.filter(p=>{
      const s=p.s, i=s.idx.get(d); if(i==null) return true;
      let exit=null, why='';
      if(s.l[i]<=p.stop){ exit=Math.min(s.o[i],p.stop)*(1-cfg.slip); why=p.stop>=p.entry?'본전':'손절'; }
      else if(s.h[i]>=p.target){ exit=Math.max(s.o[i],p.target); why='목표'; }
      else { if(s.h[i]>=p.entry+p.R && p.stop<p.entry) p.stop=p.entry;
             if(i-p.i0+1>=cfg.maxHold){ exit=s.c[i]*(1-cfg.slip); why='기간'; } }
      if(exit==null) return true;
      const pnl=p.qty*exit*(1-cfg.fee) - p.qty*p.entry*(1+cfg.fee);
      cash+=p.qty*exit*(1-cfg.fee); wk[w].pnl+=pnl;
      trades.push({code:p.code, type:p.type, d0:p.d0, d1:d, entry:p.entry, exit, pnl, r:pnl/(p.qty*p.R), why, days:i-p.i0+1});
      return false;
    });
    // 3) 종가 평가
    let eq=cash; positions.forEach(p=>{const i=p.s.idx.get(d); eq+=p.qty*(i!=null?p.s.c[i]:p.entry);});
    curve.push({d, eq}); equityPrev=eq;
    // 4) 오늘 종가로 내일 신호
    if(!useFilter || regime.get(d).ok){
      const sigs=[]; for(const s of seriesList){ const i=s.idx.get(d); if(i==null) continue; const g=setupAt(s,i,cfg); if(g) sigs.push({...g,s}); }
      pending=sigs.sort((a,b)=>b.rs-a.rs);
    }
  }
  // 성과 요약
  const n=trades.length, wins=trades.filter(t=>t.pnl>0);
  const gross=trades.reduce((a,t)=>a+Math.max(t.pnl,0),0), loss=-trades.reduce((a,t)=>a+Math.min(t.pnl,0),0);
  let peak=-Infinity, mdd=0; curve.forEach(c=>{peak=Math.max(peak,c.eq); mdd=Math.min(mdd,c.eq/peak-1);});
  const first=curve[0], last=curve[curve.length-1];
  const bi0=btc.idx.get(first?.d), bi1=btc.idx.get(last?.d);
  const byType={}, byWhy={};
  trades.forEach(t=>{(byType[t.type] ||= []).push(t); (byWhy[t.why] ||= []).push(t);});
  const grp=a=>({n:a.length, win:a.filter(t=>t.pnl>0).length/a.length, avgR:a.reduce((x,t)=>x+t.r,0)/a.length});
  return { cfg, trades, curve,
    totalRet: last? last.eq/cfg.capital-1 : 0, mdd, n,
    win: n? wins.length/n : 0, avgR: n? trades.reduce((a,t)=>a+t.r,0)/n : 0,
    pf: loss? gross/loss : (gross? Infinity : 0),
    avgDays: n? trades.reduce((a,t)=>a+t.days,0)/n : 0,
    btcRet: (bi0!=null&&bi1!=null)? btc.c[bi1]/btc.c[bi0]-1 : 0,
    btcCurve: curve.map(c=>({d:c.d, eq:cfg.capital*btc.c[btc.idx.get(c.d)]/btc.c[bi0]})),
    from:first?.d, to:last?.d,
    byType:Object.fromEntries(Object.entries(byType).map(([k,a])=>[k,grp(a)])),
    byWhy:Object.fromEntries(Object.entries(byWhy).map(([k,a])=>[k,a.length])) };
}

/* ---------- 오늘 신호 ---------- */
function kstToday(){ return new Date(Date.now()+9*3600e3).toISOString().slice(0,10); }
// 업비트 일봉은 오전 9시(KST)에 바뀝니다 → 일봉 날짜 = UTC 날짜. 진행 중인 오늘 봉은 제외
function candleDay(){ return new Date().toISOString().slice(0,10); }
function lastClosedIndex(s){ const L=s.c.length; return s.date[L-1]>=candleDay()? L-2 : L-1; }
function todaySignals(seriesList, btc, cfg=DEFAULTS){
  const bi=lastClosedIndex(btc), regime=btcRegime(btc,cfg).get(btc.date[bi]);
  const sigs=[];
  for(const s of seriesList){ const i=lastClosedIndex(s); const g=setupAt(s,i,cfg); if(g) sigs.push(g); }
  sigs.sort((a,b)=>b.rs-a.rs);
  return { date:btc.date[bi], regime, sigs };
}

/* 분석 대상: 스테이블·신규상장·투자유의 제외, 최근 20일 평균 거래대금 상위 N */
function pickUniverse(seriesList, warned=new Set(), n=50, cfg=DEFAULTS){
  return seriesList.filter(s=>{ const sym=s.code.replace('KRW-',''); const i=lastClosedIndex(s);
      return !STABLE.has(sym) && !warned.has(s.code) && s.c.length>=cfg.minListedDays && s.v20[i]>=cfg.minValue; })
    .sort((a,b)=>b.v20[lastClosedIndex(b)]-a.v20[lastClosedIndex(a)]).slice(0,n);
}

/* ---------- 업비트 API (요청 속도 제한 포함) ---------- */
function makeApi(base='https://api.upbit.com/v1', fetchFn=(typeof fetch!=='undefined'?fetch.bind(root):null), gap=220){
  // 업비트 시세 API는 초당 요청 수 제한이 있습니다. 천천히(초당 약 4~5회) 보내고,
  // 429(한도 초과)가 오면 1→2→4→8→15초씩 늘려 기다렸다가 다시 시도합니다.
  let next=0; const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  async function get(path){
    let lastErr='';
    for(let k=0;k<7;k++){
      const now=Date.now(), wait=Math.max(0,next-now); next=Math.max(now,next)+gap; if(wait) await sleep(wait);
      let r;
      try{ r=await fetchFn(base+path); }
      catch(e){ lastErr='네트워크 오류'; await sleep(1000*(k+1)); continue; }
      if(r.status===429||r.status===418){
        lastErr='요청 한도 초과'; const back=Math.min(15000,1000*2**k)+Math.random()*500;
        next=Date.now()+back; await sleep(back); continue;
      }
      if(!r.ok) throw new Error('Upbit API '+r.status);
      const rem=r.headers&&r.headers.get?r.headers.get('Remaining-Req'):null, m=rem&&/sec=(\d+)/.exec(rem);
      if(m&&+m[1]<=1) next=Math.max(next,Date.now()+1000);   // 이번 초 남은 요청이 거의 없으면 1초 쉬기
      return r.json();
    }
    throw new Error(lastErr||'요청 실패');
  }
  async function days(code, count=400){
    let all=[], to='';
    while(all.length<count){
      const r=await get(`/candles/days?market=${code}&count=200${to?'&to='+encodeURIComponent(to):''}`);
      all=all.concat(r); if(r.length<200) break; to=r[r.length-1].candle_date_time_utc+'Z';
    }
    const seen=new Set(); return all.filter(x=>!seen.has(x.candle_date_time_kst)&&seen.add(x.candle_date_time_kst)).slice(0,count).reverse();
  }
  async function hours(code, count=200){ return (await get(`/candles/minutes/60?market=${code}&count=${count}`)).reverse(); }
  async function markets(){ return (await get('/market/all?isDetails=true')).filter(m=>m.market.startsWith('KRW-')); }
  async function tickers(codes){ const out=[]; for(let i=0;i<codes.length;i+=100) out.push(...await get('/ticker?markets='+codes.slice(i,i+100).join(','))); return out; }
  return {get, days, hours, markets, tickers};
}
const isWarned = m => m.market_warning==='CAUTION' || !!(m.market_event && m.market_event.warning);

/* 데이터 일괄 로드: 거래대금 상위 후보 → 일봉 → 유니버스 */
async function loadAll(api, {days=400, pre=65, n=50, onProgress=()=>{}}={}){
  const mk=await api.markets(), names=new Map(mk.map(m=>[m.market,m.korean_name]));
  const warned=new Set(mk.filter(isWarned).map(m=>m.market));
  const tk=await api.tickers(mk.map(m=>m.market));
  const cand=tk.filter(t=>!STABLE.has(t.market.replace('KRW-',''))&&t.market!=='KRW-BTC').sort((a,b)=>b.acc_trade_price_24h-a.acc_trade_price_24h).slice(0,pre).map(t=>t.market);
  const btc=prep('KRW-BTC', await api.days('KRW-BTC', days)); onProgress(1, cand.length+1);
  const list=[];
  for(const [k,code] of cand.entries()){
    try{ const cs=await api.days(code, days); if(cs.length>=60) list.push(prep(code,cs)); }catch(e){}
    onProgress(k+2, cand.length+1);
  }
  const uni=pickUniverse(list.concat([btc]), warned, n);
  return {btc, universe:uni, names, warned, tickers:new Map(tk.map(t=>[t.market,t])), markets:mk};
}

/* ---------- 1시간봉 스캔: 5·20 골든크로스 / 정배열 / 일목 구름 ---------- */
// cs: 업비트 60분봉(오래된→최신). 진행 중인 마지막 봉은 제외하고 '완성된 봉' 기준으로 판단
function hourlyScan(code, cs){
  const c=cs.map(x=>x.trade_price), h=cs.map(x=>x.high_price), l=cs.map(x=>x.low_price);
  const i=c.length-2; if(i<130) return null;
  const ma5=roll(c,5), ma20=roll(c,20), ma60=roll(c,60), ma120=roll(c,120);
  const mid=(n,j)=>{let hi=-Infinity,lo=Infinity;for(let k=j-n+1;k<=j;k++){hi=Math.max(hi,h[k]);lo=Math.min(lo,l[k])}return (hi+lo)/2};
  const tenkan=j=>mid(9,j), kijun=j=>mid(26,j);
  const spanA=j=>(tenkan(j)+kijun(j))/2, spanB=j=>mid(52,j);
  const p=c[i];
  // 1) 5·20 골든크로스: 최근 6시간 안에 MA5가 MA20을 위로 뚫고, 지금도 위에 있음
  let gc=null;
  if(ma5[i]>ma20[i]) for(let k=i;k>=i-5;k--){ if(ma5[k]>ma20[k]&&ma5[k-1]<=ma20[k-1]){ gc={hoursAgo:i-k}; break; } }
  // 2) 정배열: 가격 > MA5 > MA20 > MA60 > MA120, 몇 시간째인지
  const aligned=j=>c[j]>ma5[j]&&ma5[j]>ma20[j]&&ma20[j]>ma60[j]&&ma60[j]>ma120[j];
  let align=null; if(aligned(i)){ let n=0; for(let k=i;k>=125&&aligned(k);k--) n++; align={hours:n}; }
  // 3) 일목 구름(매물대): 현재 구름 = 26봉 전에 계산된 선행스팬
  const A=spanA(i-26), B=spanB(i-26), top=Math.max(A,B), bot=Math.min(A,B);
  const pos = p<bot?'below' : p<=top?'inside' : 'above';
  const cloud={pos, top, bot, toBot:bot/p-1, toTop:top/p-1, thick:(top-bot)/p,
    futureBull: spanA(i)>spanB(i),          // 26시간 뒤 구름이 양운인가
    tkBull: tenkan(i)>kijun(i),             // 전환선 > 기준선
    chikouBull: p>c[i-26]};                 // 후행스팬이 26봉 전 가격 위
  // 통과 전 = 구름 안에 있거나, 구름 아래이면서 하단까지 5% 이내
  cloud.before = pos==='inside' || (pos==='below' && cloud.toBot<=0.05);
  return {code, close:p, time:cs[i].candle_date_time_kst, gc, align, cloud, ma5:ma5[i], ma20:ma20[i]};
}

function fmtP(p){ if(p==null||!isFinite(p)) return '-'; const a=Math.abs(p);
  const d=a>=1000?0:a>=100?1:a>=10?2:a>=1?3:a>=0.1?4:6;
  return Number(p).toLocaleString('ko-KR',{minimumFractionDigits:d,maximumFractionDigits:d}); }

root.SwingEngine={DEFAULTS, STABLE, prep, setupAt, btcRegime, plan, checkHolding, backtest, todaySignals,
  pickUniverse, makeApi, loadAll, lastClosedIndex, kstToday, candleDay, hourlyScan, fmtP, isWarned, weekKey};
})(typeof globalThis!=='undefined'?globalThis:this);
