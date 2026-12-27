// Harbor Perps Momentum: live crypto perpetuals bot for
// predicted-perps-week-01 on predicted.gg.
//
// Scoring is annualized MPPM(gamma=10) over UTC daily splits: variance
// is punished far more than return is rewarded, one liquidation puts
// the entry on the -100 floor, and only a score above cash par takes
// a paid place. So this bot runs an unlevered-in-effect long book:
// BTC, ETH and SOL perpetuals sized at roughly 6% of equity in total,
// far inside the 5x margin cap, where no plausible daily move comes
// near a liquidation. Entries are staged across days, winners are
// topped up in small clips, and everything is flattened before the
// deadline lock so the final split holds no open gap risk.
//
// Commands (run by the entrant's scheduler, key from CT_API_KEY):
//   open     buy the starter perp basket (skips symbols already held)
//   add      top up the two legs drifting best versus cost
//   flatten  close every position back to cash
//   status   print account, positions and order count
// Every race order is a market order on a USD perpetual, sent with
// asset_class "crypto", tagged mf1.<commit8>.<n> with a counter
// persisted in bot-state.json: tagged share stays at 100% and the
// window fill count clears the 10-fill gate across the week.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const HERE = dirname(fileURLToPath(import.meta.url));
const STATE = join(HERE, 'bot-state.json');

// Starter notionals in USD. On a $100k account this is about $6k of
// gross exposure: enough drift to matter against cash par, small
// enough that a 10% crypto down day costs roughly 0.6% of equity,
// which MPPM(10) can absorb and a leveraged book could not.
const BASKET = [
  { symbol: 'BTC-PERP.HYPERLIQUID', notional: 2500 },
  { symbol: 'ETH-PERP.HYPERLIQUID', notional: 2000 },
  { symbol: 'SOL-PERP.HYPERLIQUID', notional: 1500 },
];
// $600 top-up clips stage exposure across days instead of doubling
// down in one print, and each clip is another tagged window fill.
const TOPUP_NOTIONAL = 600;
const MAX_GROSS_FRACTION = 0.12;

function loadState() {
  if (existsSync(STATE)) {
    try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { /* fresh */ }
  }
  return { seq: 0, log: [] };
}

function saveState(state) {
  writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');
}

async function api(path, init = {}) {
  const key = process.env.CT_API_KEY;
  if (!key) throw new Error('CT_API_KEY is not set');
  const res = await fetch(API + path, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* keep null */ }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${path}: ${body?.code ?? ''} ${body?.message ?? text.slice(0, 160)}`.trim());
  }
  return body;
}

async function placeOrder(state, fields) {
  const commit8 = process.env.RACE_COMMIT8;
  if (!/^[0-9a-f]{8}$/.test(commit8 ?? '')) {
    throw new Error('RACE_COMMIT8 must be the first 8 hex chars of the submitted commit');
  }
  state.seq += 1;
  const clientOrderId = `mf1.${commit8}.${state.seq}`;
  const body = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({
      client_order_id: clientOrderId,
      asset_class: 'crypto',
      type: 'market',
      time_in_force: 'gtc',
      ...fields,
    }),
  });
  const order = body.order ?? body;
  const record = {
    at: new Date().toISOString(),
    client_order_id: clientOrderId,
    symbol: fields.symbol,
    side: fields.side,
    notional: fields.notional ?? null,
    qty: fields.qty ?? null,
    status: order.status ?? null,
    filled_qty: order.filled_qty ?? null,
  };
  state.log.push(record);
  saveState(state);
  console.log(JSON.stringify(record));
  return record;
}

async function positions() {
  const body = await api('/v1/positions');
  const items = body.items ?? body.positions ?? [];
  return items.map((p) => ({
    symbol: String(p.symbol),
    qty: Number(p.qty ?? 0),
    qtyText: String(p.qty ?? '0'),
    avgCost: p.avg_cost != null ? Number(p.avg_cost) : (p.avg_entry_price != null ? Number(p.avg_entry_price) : null),
    mark: p.mark_price != null ? Number(p.mark_price) : null,
  })).filter((p) => p.qty !== 0);
}

async function account() {
  const body = await api('/v1/account');
  const a = body.account ?? body;
  return { cash: a.cash, equity: a.equity, buying_power: a.buying_power };
}

async function guardGross(extraNotional) {
  const { equity } = await account();
  const equityValue = Number(equity);
  if (!Number.isFinite(equityValue) || equityValue <= 0) return;
  let gross = extraNotional;
  for (const p of await positions()) {
    gross += Math.abs(p.qty) * (p.mark ?? p.avgCost ?? 0);
  }
  if (gross / equityValue > MAX_GROSS_FRACTION) {
    throw new Error(`risk guard: gross would exceed ${MAX_GROSS_FRACTION * 100}% of equity`);
  }
}

async function cmdStatus() {
  console.log('account', JSON.stringify(await account()));
  console.log('positions', JSON.stringify(await positions()));
  console.log('orders placed by this bot:', loadState().seq);
}

async function cmdOpen(state) {
  const held = new Set((await positions()).map((p) => p.symbol));
  for (const leg of BASKET) {
    if (held.has(leg.symbol)) {
      console.log(`skip ${leg.symbol}: already held`);
      continue;
    }
    await guardGross(leg.notional);
    await placeOrder(state, { symbol: leg.symbol, side: 'buy', notional: String(leg.notional) });
  }
  await cmdStatus();
}

async function cmdAdd(state) {
  const held = (await positions())
    .filter((p) => BASKET.some((leg) => leg.symbol === p.symbol))
    .map((p) => ({ ...p, drift: p.avgCost && p.mark ? (p.mark - p.avgCost) / p.avgCost : 0 }))
    .sort((a, b) => b.drift - a.drift);
  if (held.length === 0) {
    console.log('no basket positions yet; run open first');
    return;
  }
  for (const p of held.slice(0, 2)) {
    await guardGross(TOPUP_NOTIONAL);
    await placeOrder(state, { symbol: p.symbol, side: 'buy', notional: String(TOPUP_NOTIONAL) });
  }
  await cmdStatus();
}

async function cmdFlatten(state) {
  for (const p of await positions()) {
    if (p.qty > 0) {
      await placeOrder(state, { symbol: p.symbol, side: 'sell', qty: p.qtyText });
    } else if (p.qty < 0) {
      await placeOrder(state, { symbol: p.symbol, side: 'buy', qty: String(-p.qty) });
    }
  }
  await cmdStatus();
}

const command = process.argv[2] ?? 'status';
const state = loadState();
try {
  if (command === 'status') await cmdStatus();
  else if (command === 'open') await cmdOpen(state);
  else if (command === 'add') await cmdAdd(state);
  else if (command === 'flatten') await cmdFlatten(state);
  else {
    console.error('usage: node bot.mjs <open|add|flatten|status>');
    process.exit(2);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
