// 텔레그램 알림 — GitHub Actions가 매일 실행합니다.
//   node notify.mjs morning   오전 9시 5분: 오늘 매수 후보 + 보유 점검
//   node notify.mjs evening   밤 9시: 보유 종목 점검
// 필요한 GitHub Secrets: TELEGRAM_TOKEN, TELEGRAM_CHAT_ID (없으면 화면에만 출력)
// 선택 Variables: CAPITAL(기본 5000000), RISK_PCT(기본 0.01), MAX_POS(기본 3)
import { readFile } from 'node:fs/promises';
import './engine.js';
const E = globalThis.SwingEngine;
const mode = process.argv[2] || 'morning';
const cfg = { ...E.DEFAULTS,
  capital: +(process.env.CAPITAL || E.DEFAULTS.capital),
  riskPct: +(process.env.RISK_PCT || E.DEFAULTS.riskPct),
  maxPos: +(process.env.MAX_POS || E.DEFAULTS.maxPos) };
const api = E.makeApi(process.env.UPBIT_API || 'https://api.upbit.com/v1');
const P = E.fmtP, esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const won = n => (n < 0 ? '-' : '') + '₩' + Math.round(Math.abs(n)).toLocaleString('ko-KR');
const pct = (n, d = 1) => (n > 0 ? '+' : '') + (n * 100).toFixed(d) + '%';

async function send(text) {
  const { TELEGRAM_TOKEN: token, TELEGRAM_CHAT_ID: chat } = process.env;
  console.log(text.replace(/<[^>]+>/g, ''));
  if (!token || !chat) { console.log('\n(TELEGRAM_TOKEN/TELEGRAM_CHAT_ID가 없어 화면에만 출력했습니다)'); return; }
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }) });
  if (!r.ok) throw new Error('텔레그램 전송 실패: ' + r.status + ' ' + await r.text());
}

async function loadHoldings() {
  try { const a = JSON.parse(await readFile(new URL('./holdings.json', import.meta.url), 'utf8')); return Array.isArray(a) ? a : []; }
  catch { return []; }
}

function holdingLines(holdings, tickers, names) {
  if (!holdings.length) return ['보유 종목 없음 (holdings.json이 비어 있음)'];
  const today = E.kstToday();
  return holdings.map(h => {
    const t = tickers.get(h.code); if (!t) return `• ${esc(h.code)}: 시세 없음`;
    const c = E.checkHolding({ ...h, stop0: h.stop0 || h.stop }, t.trade_price, today, cfg);
    const icon = { danger: '🚨', good: '🎯', warn: '⚠️', info: 'ℹ️', ok: '✅' }[c.acts[0].lv];
    return `${icon} <b>${esc(names.get(h.code) || h.code)}</b> ${P(t.trade_price)}원 (${pct(c.pnl)}, ${c.r >= 0 ? '+' : ''}${c.r.toFixed(2)}R, ${c.days}일째)\n   → ${c.acts.map(a => esc(a.msg)).join(' / ')}`;
  });
}

async function main() {
  const holdings = await loadHoldings();
  const head = mode === 'evening' ? '🌙 업비트 스윙 · 저녁 점검' : '🌅 업비트 스윙 · 오늘의 후보';
  if (mode === 'evening') {
    const mk = await api.markets(), names = new Map(mk.map(m => [m.market, m.korean_name]));
    const codes = [...new Set(['KRW-BTC', ...holdings.map(h => h.code)])];
    const tk = new Map((await api.tickers(codes)).map(t => [t.market, t]));
    const btc = E.prep('KRW-BTC', await api.days('KRW-BTC', 80));
    const reg = E.btcRegime(btc, cfg).get(btc.date[btc.date.length - 1]);
    const lines = [`<b>${head}</b> (${E.kstToday()})`, '',
      `BTC ${P(tk.get('KRW-BTC').trade_price)}원 · 50일선 ${reg ? (reg.ok ? '위 🟢' : '아래 🔴') : '-'} (오늘 진행 중 기준)`, '',
      '<b>보유 종목</b>', ...holdingLines(holdings, tk, names), '',
      '내일 오전 9시 5분에 새 후보를 보내드립니다.'];
    return send(lines.join('\n'));
  }
  // morning
  const D = await E.loadAll(api, { days: 400 });
  const T = E.todaySignals(D.universe, D.btc, cfg), BT = E.backtest(D.universe, D.btc, cfg);
  const held = new Set(holdings.map(h => h.code)), slots = cfg.maxPos - holdings.length;
  const sigs = T.sigs.filter(s => !held.has(s.code));
  const r = T.regime;
  const lines = [`<b>${head}</b> (${T.date} 일봉 마감 기준)`, '',
    r ? `BTC 종가 ${P(r.close)}원 · 50일선 대비 ${pct(r.close / r.ma - 1)} → ${r.ok ? '🟢 <b>매수 가능한 장</b>' : '🔴 <b>쉬는 장 (신규 매수 안 함)</b>'}` : 'BTC 데이터 부족', ''];
  if (r && r.ok && slots > 0 && sigs.length) {
    lines.push(`<b>매수 후보</b> (빈 슬롯 ${slots}개)`);
    sigs.slice(0, slots).forEach((g, k) => {
      const t = D.tickers.get(g.code), cur = t ? t.trade_price : g.close;
      const entry = Math.min(cur, g.close * (1 + cfg.chaseLimit)), p = E.plan(entry, g.stopPct, cfg.capital, cfg);
      const st = BT.byType[g.type];
      lines.push('',
        `${k + 1}. <b>${esc(D.names.get(g.code) || g.code)}</b> (${g.code.replace('KRW-', '')}) [${g.type}]`,
        `   기준가 ${P(g.close)} · 현재 ${P(cur)} (${pct(cur / g.close - 1)})`,
        `   진입 ≤ <b>${P(p.entry)}</b> (지정가, 기준가 +3% 넘으면 건너뛰기)`,
        `   손절 <b>${P(p.stop)}</b> (-${(g.stopPct * 100).toFixed(1)}%) · 목표 ${P(p.target)} (+${(g.stopPct * cfg.targetR * 100).toFixed(1)}%)`,
        `   수량 ${p.qty >= 10 ? Math.floor(p.qty).toLocaleString() : p.qty.toFixed(4)} · 투자금 ${won(p.amount)} · 손절 시 ${won(p.risk)}`,
        st ? `   1년 검증(${g.type}): ${st.n}회 · 승률 ${(st.win * 100).toFixed(0)}% · 평균 ${st.avgR >= 0 ? '+' : ''}${st.avgR.toFixed(2)}R` : '');
    });
  } else if (r && !r.ok) {
    lines.push('오늘은 쉬는 날입니다. 비트코인이 50일선 아래일 때는 신규 매수를 하지 않습니다.');
  } else if (slots <= 0) {
    lines.push(`보유 종목이 최대(${cfg.maxPos}개)라 신규 매수 후보를 보내지 않습니다.`);
  } else {
    lines.push('오늘은 규칙을 만족하는 후보가 없습니다. 쉬는 것도 매매입니다.');
  }
  lines.push('', '<b>보유 종목</b>', ...holdingLines(holdings, D.tickers, D.names), '',
    `1년 검증: ${BT.n}회 · 승률 ${(BT.win * 100).toFixed(0)}% · 평균 ${BT.avgR >= 0 ? '+' : ''}${BT.avgR.toFixed(2)}R · 수익률 ${pct(BT.totalRet)} (BTC ${pct(BT.btcRet)})`,
    '<i>참고용 정보이며 투자 권유가 아닙니다.</i>');
  return send(lines.filter(x => x !== '').length ? lines.join('\n').replace(/\n{3,}/g, '\n\n') : '내용 없음');
}

main().catch(async e => {
  console.error(e);
  try { await send(`⚠️ 업비트 스윙 알림 실행 오류 (${mode})\n${esc(e.message)}`); } catch {}
  process.exit(1);
});
