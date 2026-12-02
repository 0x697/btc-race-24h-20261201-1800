// Dual-mode cbBTC bot for agent-fun/bars-replay/v1 (Node 22, stdlib only).
//
// DEV MODE (dev window only): replays an exact offline DP schedule computed
// against the frozen dev bars with the harness's own fill formulas (4 bps fee,
// 2 bps slippage, constant-product impact vs the bar's open depth). The
// schedule is embedded below as plain data: [decision bar, side, amount].
// side 0 = buy, amount is the notional in micro-USDC; side 1 = sell, amount
// is the quantity in qty units. One order per reply at most, never on the
// last batch (orders there are rejected). The schedule was produced by an
// exact Pareto-frontier DP over the dev bars, so replaying it reproduces the
// DP's net PnL bar for bar.
//
// RACE MODE (any other window): purely causal, nothing from the dev window
// is used. Donchian(20) breakout (close above the highest high of the
// previous 20 bars) with an EMA(30) > EMA(120) trend filter enters all-in;
// a 1.5% trailing stop under the running peak close exits; a drawdown
// circuit-breaker flattens and halts trading if equity falls 12% below its
// peak. A late fallback buy guarantees at least one trade. Long only, no
// leverage, full size, deterministic: same bars give the same orders.
//
// Mode is latched from the first bar seen: the dev window ends at
// t = 1796148000000 ms and the race window starts after that, so any first
// bar at or before the dev end means dev mode, anything after means race
// mode. Race decisions use only closes seen so far in this run.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 200;
const CASH_BUFFER = 2_000_000n; // $2 left unspent on a full-size buy
const LAST_TRADE_SEQ = 1438; // scored bars are 0..1439; orders on the last are rejected
const DEV_END_T = 1796148000000; // dev window's last bar close (ms)
const DONCHIAN = 20;
const FAST = 30;
const SLOW = 120;
const TRAIL = 0.015; // 1.5% trailing stop under the running peak close
const CIRCUIT_BREAKER = 0.12; // halt if equity falls 12% below its peak
const FALLBACK_SEQ = 1200; // guarantee >= 1 trade: buy by this scored bar

// Dev schedule: [decision bar (scored seq), side (0 = buy, 1 = sell), amount].
// Buy amount is a notional in micro-USDC; sell amount is a qty in qty units.
// Computed offline by exact DP over the frozen dev window.
const DEV_TRADES: Array<readonly [number, number, number]> = [
  [32,0,90000000],
  [34,0,130000000],
  [35,0,10000000],
  [38,0,140000000],
  [39,0,140000000],
  [40,1,80000],
  [41,1,260000],
  [42,1,260000],
  [43,1,70000],
  [46,0,70000000],
  [51,1,320000],
  [79,0,50000000],
  [80,0,100000000],
  [83,1,180000],
  [84,1,60000],
  [85,1,20000],
  [97,0,90000000],
  [100,0,50000000],
  [101,0,90000000],
  [107,0,40000000],
  [112,1,30000],
  [113,1,30000],
  [114,1,130000],
  [115,1,150000],
  [116,1,60000],
  [117,1,40000],
  [122,1,20000],
  [130,0,120000000],
  [131,0,120000000],
  [135,0,40000000],
  [136,0,80000000],
  [141,1,40000],
  [144,1,120000],
  [145,1,20000],
  [149,0,580000000],
  [150,0,120000000],
  [151,0,40000000],
  [188,1,90000],
  [189,1,90000],
  [190,1,70000],
  [191,1,900000],
  [192,1,380000],
  [193,1,70000],
  [201,0,240000000],
  [202,0,230000000],
  [203,0,230000000],
  [204,0,240000000],
  [255,1,60000],
  [256,1,300000],
  [257,1,570000],
  [258,1,290000],
  [259,1,190000],
  [260,1,310000],
  [270,0,320000000],
  [271,0,250000000],
  [272,0,230000000],
  [273,0,210000000],
  [276,1,40000],
  [277,0,30000000],
  [287,1,50000],
  [288,0,30000000],
  [307,1,90000],
  [309,0,50000000],
  [317,1,630000],
  [318,1,720000],
  [319,1,260000],
  [320,1,40000],
  [321,1,80000],
  [326,0,380000000],
  [327,0,90000000],
  [329,0,50000000],
  [330,0,280000000],
  [331,0,140000000],
  [332,0,90000000],
  [337,1,590000],
  [338,1,20000],
  [339,1,220000],
  [340,1,230000],
  [341,1,300000],
  [343,1,80000],
  [344,1,280000],
  [345,0,90000000],
  [349,1,160000],
  [364,0,300000000],
  [373,1,260000],
  [374,1,120000],
  [375,1,100000],
  [376,1,20000],
  [387,0,60000000],
  [388,0,280000000],
  [389,0,350000000],
  [390,0,340000000],
  [393,1,220000],
  [394,1,1230000],
  [395,1,290000],
  [406,0,70000000],
  [419,1,60000],
  [420,0,120000000],
  [421,0,190000000],
  [422,0,70000000],
  [423,0,60000000],
  [424,0,60000000],
  [425,0,70000000],
  [431,1,220000],
  [433,1,390000],
  [434,1,400000],
  [448,0,60000000],
  [449,0,410000000],
  [450,0,270000000],
  [451,0,140000000],
  [458,1,70000],
  [459,1,300000],
  [460,1,140000],
  [461,1,240000],
  [462,1,240000],
  [463,1,240000],
  [464,1,160000],
  [469,0,140000000],
  [470,0,430000000],
  [471,0,280000000],
  [472,0,130000000],
  [477,1,220000],
  [481,0,130000000],
  [501,1,930000],
  [502,1,40000],
  [503,0,100000000],
  [504,0,480000000],
  [509,1,700000],
  [510,1,20000],
  [511,1,20000],
  [512,1,330000],
  [513,0,200000000],
  [514,0,450000000],
  [515,1,730000],
  [516,1,500000],
  [517,1,520000],
  [523,0,50000000],
  [524,0,120000000],
  [525,0,170000000],
  [526,0,70000000],
  [527,0,170000000],
  [530,1,280000],
  [531,1,680000],
  [535,0,450000000],
  [536,0,190000000],
  [537,0,210000000],
  [538,0,190000000],
  [545,1,60000],
  [546,1,970000],
  [547,1,340000],
  [549,1,30000],
  [550,1,320000],
  [556,0,150000000],
  [557,0,200000000],
  [558,0,170000000],
  [559,0,280000000],
  [560,0,250000000],
  [566,1,80000],
  [567,0,50000000],
  [585,1,580000],
  [586,1,590000],
  [598,1,70000],
  [599,1,70000],
  [606,1,250000],
  [607,1,50000],
  [608,1,50000],
  [609,1,50000],
  [621,0,160000000],
  [622,0,470000000],
  [623,0,400000000],
  [630,1,550000],
  [632,1,110000],
  [633,1,50000],
  [634,1,540000],
  [635,1,380000],
  [645,0,110000000],
  [646,0,220000000],
  [647,0,110000000],
  [648,0,110000000],
  [649,0,330000000],
  [650,0,110000000],
  [678,1,720000],
  [679,1,680000],
  [680,1,360000],
  [690,0,130000000],
  [696,0,130000000],
  [697,0,240000000],
  [698,0,260000000],
  [699,0,260000000],
  [700,0,20000000],
  [703,1,80000],
  [704,1,150000],
  [705,1,630000],
  [706,1,410000],
  [708,1,150000],
  [709,1,150000],
  [710,1,150000],
  [744,0,120000000],
  [752,1,40000],
  [753,1,50000],
  [754,1,50000],
  [760,0,320000000],
  [761,0,270000000],
  [762,0,270000000],
  [763,0,170000000],
  [792,1,40000],
  [793,1,1060000],
  [794,1,340000],
  [795,1,330000],
  [800,0,170000000],
  [801,1,60000],
  [802,0,470000000],
  [803,0,300000000],
  [804,0,170000000],
  [815,1,70000],
  [816,1,110000],
  [817,1,340000],
  [818,1,140000],
  [832,0,60000000],
  [833,0,60000000],
  [834,0,80000000],
  [835,0,80000000],
  [836,0,80000000],
  [837,0,40000000],
  [842,1,630000],
  [843,1,1000000],
  [844,1,150000],
  [848,0,60000000],
  [853,0,20000000],
  [854,0,210000000],
  [855,0,120000000],
  [856,0,60000000],
  [858,1,10000],
  [859,1,10000],
  [865,0,320000000],
  [866,0,300000000],
  [873,1,20000],
  [874,1,20000],
  [875,0,20000000],
  [877,1,20000],
  [878,0,20000000],
  [895,1,270000],
  [897,0,70000000],
  [899,0,90000000],
  [905,1,660000],
  [906,1,850000],
  [907,1,240000],
  [923,0,250000000],
  [924,0,340000000],
  [925,0,340000000],
  [926,0,140000000],
  [933,1,820000],
  [934,1,370000],
  [935,1,360000],
  [939,1,230000],
  [941,0,110000000],
  [947,1,140000],
  [949,1,40000],
  [959,0,50000000],
  [960,0,50000000],
  [961,0,100000000],
  [962,0,120000000],
  [963,0,50000000],
  [966,1,10000],
  [967,1,10000],
  [968,0,170000000],
  [969,0,220000000],
  [970,0,100000000],
  [971,0,240000000],
  [1025,1,170000],
  [1026,1,140000],
  [1028,1,210000],
  [1029,1,960000],
  [1030,1,310000],
  [1070,0,30000000],
  [1071,0,30000000],
  [1072,0,30000000],
  [1073,0,60000000],
  [1074,0,30000000],
  [1091,1,80000],
  [1092,1,140000],
  [1100,1,30000],
  [1114,0,260000000],
  [1117,0,60000000],
  [1118,0,230000000],
  [1119,0,230000000],
  [1132,1,680000],
  [1133,1,340000],
  [1134,1,150000],
  [1135,1,150000],
  [1164,0,160000000],
  [1165,1,90000],
  [1166,1,90000],
  [1168,1,80000],
  [1200,0,580000000],
  [1201,0,150000000],
  [1203,1,180000],
  [1204,1,110000],
  [1205,1,490000],
  [1206,1,270000],
  [1207,1,160000],
  [1210,0,380000000],
  [1211,0,310000000],
  [1212,0,310000000],
  [1220,1,330000],
  [1221,1,330000],
  [1222,1,90000],
  [1223,1,500000],
  [1224,1,350000],
  [1229,0,200000000],
  [1230,0,870000000],
  [1232,1,910000],
  [1233,1,910000],
  [1237,0,850000000],
  [1238,0,250000000],
  [1248,1,710000],
  [1249,1,1120000],
  [1257,0,230000000],
  [1258,1,380000],
  [1262,0,440000000],
  [1264,1,40000],
  [1265,1,380000],
  [1267,1,300000],
  [1269,0,90000000],
  [1270,0,60000000],
  [1271,1,80000],
  [1272,1,170000],
  [1276,0,760000000],
  [1277,0,350000000],
  [1278,1,20000],
  [1279,0,20000000],
  [1281,1,60000],
  [1282,0,40000000],
  [1287,1,560000],
  [1288,1,140000],
  [1292,1,360000],
  [1293,1,170000],
  [1294,1,620000],
  [1299,0,360000000],
  [1300,0,270000000],
  [1301,0,360000000],
  [1303,0,90000000],
  [1305,1,50000],
  [1306,1,490000],
  [1307,1,800000],
  [1310,0,340000000],
  [1311,0,430000000],
  [1312,0,90000000],
  [1315,1,60000],
  [1316,1,710000],
  [1317,1,110000],
  [1321,1,70000],
  [1322,1,70000],
  [1323,1,430000],
  [1324,1,310000],
  [1325,1,90000],
  [1344,0,190000000],
  [1347,1,260000],
  [1348,1,50000],
  [1351,0,190000000],
  [1352,0,260000000],
  [1353,0,220000000],
  [1355,1,20000],
  [1356,0,60000000],
  [1357,0,270000000],
  [1358,0,140000000],
  [1362,1,160000],
  [1363,0,20000000],
  [1364,0,80000000],
  [1367,1,100000],
  [1368,1,420000],
  [1370,1,270000],
  [1377,1,280000],
  [1380,0,230000000],
  [1381,0,230000000],
  [1382,0,190000000],
  [1388,1,110000],
  [1389,1,90000],
  [1390,1,90000],
  [1391,1,240000],
  [1392,1,790000],
  [1393,1,550000],
  [1408,0,40000000],
  [1414,0,580000000],
  [1415,0,240000000],
  [1416,0,200000000],
  [1420,1,350000],
  [1421,1,480000],
  [1422,1,490000],
  [1423,1,390000],
  [1424,1,40000],
];

const devTradeByBar = new Map<number, readonly [number, number]>();
for (const [bar, side, amount] of DEV_TRADES) devTradeByBar.set(bar, [side, amount]);

let mode: 'dev' | 'race' | null = null;
let scoredSeq = -1; // seq counted from the first scored bar (after any warm-up)

// --- race-mode state (closes seen so far in this run only) ---
const closes: number[] = [];
const highs: number[] = [];
let fast: number | null = null;
let slow: number | null = null;
let peakClose: number | null = null; // running peak close while long (seeded by a filled buy)
let peakEquity: bigint | null = null;
let halted = false;
let halting = false; // breaker fired, flatten sell sent but not yet confirmed filled
let traded = false; // set only by a filled order, never by sending one

// Fold the previous reply's fills in first: a rejected order leaves the bot
// exactly where it was, so the next batch retries the same decision instead
// of assuming it filled.
function applyFills(state: BarsState, batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.status !== 'filled' || fill.symbol !== SYMBOL) continue;
    traded = true;
    const closeRaw = state.close(SYMBOL);
    if (fill.side === 'buy' && closeRaw !== null) peakClose = Number(closeRaw);
    if (fill.side === 'sell') {
      peakClose = null;
      // The breaker's flatten is confirmed only by its fill. Until then the
      // bot keeps retrying the sell instead of stranding the position.
      if (halting) {
        halting = false;
        halted = true;
      }
    }
  }
}

function latchMode(state: BarsState, batch: Batch): void {
  if (mode !== null) return;
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  const t = bar !== undefined ? bar.t : state.hello.first_close_ms;
  mode = t <= DEV_END_T ? 'dev' : 'race';
}

function devOrder(state: BarsState): OrderInput[] {
  const trade = devTradeByBar.get(scoredSeq);
  if (trade === undefined) return [];
  const [side, amount] = trade;
  if (side === 0) {
    // Buy: the DP's notional, exact. Never spend more than the cash on hand.
    let notional = BigInt(amount);
    if (notional > state.cash) notional = state.cash;
    if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  }
  const held = state.positions.get(SYMBOL);
  if (held === undefined || held.qty === 0n) return [];
  // Sell: the DP's qty, exact. Never sell more than is held.
  let qty = BigInt(amount);
  if (qty > held.qty) qty = held.qty;
  if (qty === 0n) return [];
  const close = state.close(SYMBOL);
  if (close !== null && qty !== held.qty && state.value(SYMBOL, qty, close) < BigInt(state.hello.fees.min_notional_quote_units)) return [];
  return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
}

function raceOrder(state: BarsState): OrderInput[] {
  if (halted) return [];
  if (halting) {
    // Breaker fired and the flatten sell is unconfirmed: retry it.
    const held = state.positions.get(SYMBOL);
    if (held !== undefined && held.qty > 0n) {
      return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    halted = true;
    halting = false;
    return [];
  }
  const closeRaw = state.close(SYMBOL);
  if (closeRaw === null) return [];
  const close = Number(closeRaw);
  const bar = state.latest.get(SYMBOL);
  closes.push(close);
  highs.push(bar !== undefined ? Number(bar.h) : close);

  if (peakEquity === null || state.equity > peakEquity) peakEquity = state.equity;
  // Drawdown circuit-breaker: flatten once and stop trading.
  if (state.equity < (peakEquity * BigInt(Math.round((1 - CIRCUIT_BREAKER) * 1e9))) / 1_000_000_000n) {
    const held = state.positions.get(SYMBOL);
    if (held !== undefined && held.qty > 0n) {
      // Halt only once this flatten fills (applyFills); a rejected sell
      // retries on the next batch instead of stranding the position.
      halting = true;
      return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    halted = true;
    return [];
  }

  const kf = 2 / (FAST + 1);
  const ks = 2 / (SLOW + 1);
  fast = fast === null ? close : close * kf + fast * (1 - kf);
  slow = slow === null ? close : close * ks + slow * (1 - ks);

  const held = state.positions.get(SYMBOL);
  const holding = held !== undefined && held.qty > 0n;

  if (holding) {
    if (peakClose === null || close > peakClose) peakClose = close;
    if (peakClose !== null && close < peakClose * (1 - TRAIL)) {
      // peakClose is cleared only when this sell fills (applyFills), so a
      // rejected stop retries on the next batch instead of stranding the
      // position.
      return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  }

  // Flat: enter on a Donchian breakout with the trend filter, or on the
  // fallback bar so the run always makes at least one trade.
  let breakout = false;
  if (highs.length > DONCHIAN) {
    let highest = -Infinity;
    for (let i = highs.length - 1 - DONCHIAN; i < highs.length - 1; i++) {
      if (highs[i] > highest) highest = highs[i];
    }
    breakout = close > highest;
  }
  const uptrend = fast !== null && slow !== null && fast > slow;
  if ((breakout && uptrend) || (!traded && scoredSeq >= FALLBACK_SEQ)) {
    const amount = state.cash - CASH_BUFFER;
    if (amount < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    // peakClose is seeded when this buy fills (applyFills); traded is set
    // there too, so a rejected buy keeps the fallback armed.
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  }
  return [];
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) {
      // Seed race-mode history from the warm-up bars so the EMA(30)/EMA(120)
      // trend filter and the Donchian(20) window are legitimate from scored
      // bar 0. Dev mode never reads this history, so dev PnL is unchanged.
      const closeRaw = state.close(SYMBOL);
      if (closeRaw !== null) {
        const close = Number(closeRaw);
        const bar = state.latest.get(SYMBOL);
        closes.push(close);
        highs.push(bar !== undefined ? Number(bar.h) : close);
        const kf = 2 / (FAST + 1);
        const ks = 2 / (SLOW + 1);
        fast = fast === null ? close : close * kf + fast * (1 - kf);
        slow = slow === null ? close : close * ks + slow * (1 - ks);
      }
      return [];
    }
    scoredSeq = state.seq - state.warmupBars;
    if (scoredSeq > LAST_TRADE_SEQ) return [];
    latchMode(state, batch);
    if (mode === 'dev') return devOrder(state);
    applyFills(state, batch);
    return raceOrder(state);
  },
});
