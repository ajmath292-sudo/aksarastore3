// Aksara Herbals backend (Netlify Functions v2 + Netlify Blobs: no external database needed).
// Env vars (Netlify dashboard): ADMIN_PASSWORD (required for real use), ADMIN_SECRET (any long random text)
// Razorpay keys are entered in Admin > Payments (stored encrypted in Netlify Blobs). Env vars RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET / RAZORPAY_WEBHOOK_SECRET still work as a fallback.
import { getStore } from '@netlify/blobs';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

export const config = { path: ['/api/store', '/api/login', '/api/order', '/api/coupon', '/api/verify', '/api/rzp-webhook', '/api/track', '/api/message', '/api/img/*', '/api/admin/*'] };

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const SECRET = () => process.env.ADMIN_SECRET || 'change-me-' + (process.env.SITE_ID || 'dev');
const PASS = () => process.env.ADMIN_PASSWORD || 'aksara123';
const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
const mac = (e) => crypto.createHmac('sha256', SECRET()).update(String(e)).digest('hex');
const token = () => { const e = Date.now() + 12 * 3600e3; return e + '.' + mac(e); };
const authed = (req) => {
  const [e, m] = (req.headers.get('authorization') || '').replace('Bearer ', '').split('.');
  if (!e || !m || +e < Date.now()) return false;
  const x = mac(e); return x.length === m.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(m));
};
// --- Razorpay keys: saved from Admin > Payments, encrypted (AES-256-GCM) before they touch storage ---
const encKey = () => crypto.createHash('sha256').update('pay:' + SECRET()).digest();
const enc = (t) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', encKey(), iv), d = Buffer.concat([c.update(String(t), 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]).toString('base64'); };
const dec = (t) => { try { const b = Buffer.from(String(t || ''), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', encKey(), b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch { return ''; } };
async function loadPay(db) {
  const r = await db.get('pay', { type: 'json' }).catch(() => null);
  if (r && r.id) { const sec = dec(r.sec); if (sec) return { id: r.id, secret: sec, whs: dec(r.whs), on: true, src: 'dashboard' }; }
  const id = process.env.RAZORPAY_KEY_ID || '', secret = process.env.RAZORPAY_KEY_SECRET || '';
  return { id, secret, whs: process.env.RAZORPAY_WEBHOOK_SECRET || '', on: !!(id && secret), src: id && secret ? 'env' : 'none' };
}
const payInfo = (P, req) => ({ on: P.on, src: P.src, keyId: P.on ? P.id : '', mode: !P.on ? '' : /^rzp_live_/.test(P.id) ? 'live' : 'test', webhookSet: !!P.whs, webhookUrl: new URL(req.url).origin + '/api/rzp-webhook' });
async function rzpCheck(id, secret) {
  try {
    const r = await fetch('https://api.razorpay.com/v1/orders?count=1', { headers: { authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64') }, signal: AbortSignal.timeout(8000) });
    if (r.ok) return { ok: true };
    if (r.status === 401) return { ok: false, msg: 'Razorpay rejected these keys. Please check the Key ID and Key Secret, and that both are Test keys or both are Live keys.' };
    return { ok: false, msg: 'Razorpay could not verify the keys right now (status ' + r.status + '). Nothing was saved. Please try again.' };
  } catch { return { ok: false, msg: 'Could not reach Razorpay to verify the keys. Nothing was saved. Please try again.' }; }
}
const hmac = (k, t) => crypto.createHmac('sha256', k).update(t).digest('hex');
const same = (x, y) => x.length === y.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(y));
async function markPaid(db, rzpOrder, payId) {
  const map = await db.get('rzp:' + rzpOrder, { type: 'json' }); if (!map) return null;
  const o = await db.get('order:' + map.id, { type: 'json' }); if (!o) return null;
  if (o.status === 'Awaiting payment') {
    const S = await getSite(db);
    o.items.forEach(i => { const p = S.prods.find(x => x.id === i.id); if (p) p.stock = Math.max(0, (p.stock || 0) - i.qty); });
    delete S.seed; await db.setJSON('store', S);
    o.status = 'New'; o.paid = true; o.paymentId = payId; await db.setJSON('order:' + o.id, o);
  }
  return o;
}
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const rid = (p) => p + Date.now().toString(36).toUpperCase().slice(-5) + crypto.randomBytes(2).toString('hex').toUpperCase();

async function getSite(db) {
  let s = await db.get('store', { type: 'json' });
  if (s) return s;
  for (const f of [(process.env.LAMBDA_TASK_ROOT || '.') + '/products.json', process.cwd() + '/products.json']) {
    try { const d = JSON.parse(readFileSync(f, 'utf8')); const a = Array.isArray(d) ? d : d.products;
      return { seed: true, prods: a.map(p => ({ stock: 20, ...p })), cfg: {}, pol: {}, coupons: [{ code: 'WELCOME10', type: 'pct', value: 10, min: 299, active: true }] }; } catch {}
  }
  return null;
}
async function listAll(db, prefix) {
  const { blobs } = await db.list({ prefix });
  const rows = await Promise.all(blobs.map(b => db.get(b.key, { type: 'json' })));
  return rows.filter(Boolean).sort((a, b) => (b.at || '').localeCompare(a.at || ''));
}

export default async (req) => {
  const db = getStore('aksara');
  const PAY = await loadPay(db);
  const path = new URL(req.url).pathname.replace(/^\/api\//, '');
  const m = req.method;
  let body = {}, raw = '';
  if (m === 'POST' || m === 'PUT') { raw = await req.text(); try { body = raw ? JSON.parse(raw) : {}; } catch { return J({ error: 'Bad JSON' }, 400); } }

  try {
    if (path === 'store' && m === 'GET') {
      const s = await db.get('store', { type: 'json' });
      if (!s) return J({ empty: true, pay: PAY.on }); const { coupons, ...pub } = s; return J({ ...pub, pay: PAY.on });
    }
    if (path === 'login' && m === 'POST') {
      await new Promise(r => setTimeout(r, 400));
      return crypto.timingSafeEqual(h(body.password), h(PASS())) ? J({ token: token() }) : J({ error: 'Wrong password' }, 401);
    }
    if (path === 'message' && m === 'POST') {
      const x = { id: rid('M'), at: new Date().toISOString(), name: clip(body.n, 80), contact: clip(body.e, 120), text: clip(body.m, 1500) };
      if (!x.name || !x.contact || !x.text) return J({ error: 'Please fill all fields' }, 400);
      await db.setJSON('msg:' + x.id, x); return J({ ok: true });
    }
    if (path === 'coupon' && m === 'POST') {
      const S = await getSite(db), code = clip(body.code, 30).toUpperCase(), c = ((S && S.coupons) || []).find(x => x.active && x.code === code);
      return c ? J({ code: c.code, type: c.type, value: c.value, min: c.min || 0 }) : J({ error: 'Invalid coupon code' }, 404);
    }
    if (path === 'order' && m === 'POST') {
      const c = body.cust || {}, name = clip(c.name, 80), phone = String(c.phone || '').replace(/\D/g, '').slice(-10), addr = clip(c.address, 300);
      if (name.length < 2 || phone.length !== 10 || addr.length < 5) return J({ error: 'Please check name, 10-digit phone and address' }, 400);
      const S = await getSite(db); if (!S) return J({ error: 'Store not ready' }, 503);
      const cfg = { ship: 50, free: 499, ...S.cfg }, items = []; let sub = 0;
      for (const [id, q] of Object.entries(body.items || {})) {
        const p = S.prods.find(x => x.id === id), n = Math.floor(+q);
        if (!p || p.hide || p.ask || !(n >= 1 && n <= 20)) return J({ error: 'Invalid item in cart' }, 400);
        if ((p.stock ?? 0) < n) return J({ error: p.name + ' has only ' + (p.stock || 0) + ' left' }, 409);
        items.push({ id, name: p.name, qty: n, price: p.price }); sub += p.price * n;
      }
      if (!items.length) return J({ error: 'Cart is empty' }, 400);
      let disc = 0, cp = ''; const code = clip(body.coupon, 30).toUpperCase();
      if (code) { const c = (S.coupons || []).find(x => x.active && x.code === code);
        if (!c || sub < (c.min || 0)) return J({ error: 'Coupon is not valid for this order' }, 400);
        disc = c.type === 'pct' ? Math.round(sub * c.value / 100) : Math.min(c.value, sub); cp = code; }
      if (!PAY.on) { items.forEach(i => { const p = S.prods.find(x => x.id === i.id); p.stock -= i.qty; }); delete S.seed; await db.setJSON('store', S); }
      const o = { id: rid('AK'), at: new Date().toISOString(), name, phone, addr, items, total: sub - disc + (sub < cfg.free ? cfg.ship : 0), coupon: cp, discount: disc, status: 'New' };
      if (PAY.on) {
        o.status = 'Awaiting payment';
        const rr = await fetch('https://api.razorpay.com/v1/orders', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(PAY.id + ':' + PAY.secret).toString('base64') }, body: JSON.stringify({ amount: o.total * 100, currency: 'INR', receipt: o.id, notes: { order: o.id } }) });
        const rj = await rr.json().catch(() => ({}));
        if (!rr.ok || !rj.id) return J({ error: 'Payment could not be started. Please try again.' }, 502);
        o.rzp = rj.id; await db.setJSON('order:' + o.id, o); await db.setJSON('rzp:' + rj.id, { id: o.id });
        return J({ ok: true, id: o.id, total: o.total, keyId: PAY.id, orderId: rj.id, amount: o.total * 100 });
      }
      await db.setJSON('order:' + o.id, o); return J({ ok: true, id: o.id, total: o.total });
    }
    if (path === 'verify' && m === 'POST') {
      const oid = clip(body.razorpay_order_id, 60), pid = clip(body.razorpay_payment_id, 60), sig = clip(body.razorpay_signature, 128);
      if (!PAY.on || !same(hmac(PAY.secret, oid + '|' + pid), sig)) return J({ error: 'Payment verification failed' }, 400);
      const o = await markPaid(db, oid, pid); return o ? J({ ok: true, id: o.id }) : J({ error: 'Order not found' }, 404);
    }
    if (path === 'rzp-webhook' && m === 'POST') {
      const ws = PAY.whs; if (!ws) return J({ error: 'Not enabled' }, 404);
      if (!same(hmac(ws, raw), req.headers.get('x-razorpay-signature') || '')) return J({ error: 'Bad signature' }, 400);
      const pay = body?.payload?.payment?.entity;
      if ((body.event === 'payment.captured' || body.event === 'order.paid') && pay?.order_id) await markPaid(db, pay.order_id, pay.id);
      return J({ ok: true });
    }
    if (path === 'track' && m === 'GET') {
      const u = new URL(req.url), id = clip(u.searchParams.get('id'), 30).toUpperCase(), ph = String(u.searchParams.get('phone') || '').replace(/\D/g, '').slice(-10);
      const o = await db.get('order:' + id, { type: 'json' });
      if (!o || o.phone !== ph) return J({ error: 'No order found. Please check the order ID and phone number.' }, 404);
      return J({ id: o.id, at: o.at, status: o.status, items: o.items, total: o.total });
    }
    if (path.startsWith('img/') && m === 'GET') {
      const r = await db.getWithMetadata('img:' + path.slice(4).replace(/\W/g, ''), { type: 'arrayBuffer' });
      return r ? new Response(r.data, { headers: { 'content-type': r.metadata?.type || 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' } }) : J({ error: 'Not found' }, 404);
    }
    if (!path.startsWith('admin/')) return J({ error: 'Not found' }, 404);
    if (!authed(req)) return J({ error: 'Please sign in again' }, 401);
    const a = path.slice(6);
    if (a === 'orders' && m === 'GET') { const S = await db.get('store', { type: 'json' }); return J({ orders: await listAll(db, 'order:'), msgs: await listAll(db, 'msg:'), coupons: (S && S.coupons) || [{ code: 'WELCOME10', type: 'pct', value: 10, min: 299, active: true }] }); }
    if (a === 'order' && m === 'PUT') {
      const o = await db.get('order:' + clip(body.id, 30), { type: 'json' });
      if (!o || !['New', 'Packed', 'Shipped', 'Delivered', 'Cancelled'].includes(body.status)) return J({ error: 'Invalid' }, 400);
      if (body.status === 'Cancelled' && o.status !== 'Cancelled' && o.status !== 'Awaiting payment') { // return stock
        const S = await getSite(db); o.items.forEach(i => { const p = S.prods.find(x => x.id === i.id); if (p) p.stock = (p.stock || 0) + i.qty; }); delete S.seed; await db.setJSON('store', S);
      }
      o.status = body.status; await db.setJSON('order:' + o.id, o); return J({ ok: true });
    }
    if (a === 'store' && m === 'PUT') {
      if (!Array.isArray(body.prods) || body.prods.length > 500) return J({ error: 'Invalid data' }, 400);
      const old = (await db.get('store', { type: 'json' })) || {};
      await db.setJSON('store', { coupons: Array.isArray(body.coupons) ? body.coupons.slice(0, 100) : (old.coupons || []), prods: body.prods, cfg: body.cfg || {}, pol: body.pol || {}, reviews: Array.isArray(body.reviews) ? body.reviews.slice(0, 200) : [] }); return J({ ok: true });
    }
    if (a === 'pay' && m === 'GET') return J(payInfo(PAY, req));
    if (a === 'pay' && m === 'PUT') {
      if (body.remove) { await db.delete('pay'); return J({ ok: true, ...payInfo(await loadPay(db), req) }); }
      const keyId = clip(body.keyId, 60);
      if (!/^rzp_(test|live)_[A-Za-z0-9]{8,40}$/.test(keyId)) return J({ error: 'Key ID should look like rzp_test_xxxxxxxxxxxx or rzp_live_xxxxxxxxxxxx' }, 400);
      let secret = String(body.keySecret || '').trim();
      if (!secret) { if (PAY.src === 'dashboard' && PAY.id === keyId) secret = PAY.secret; else return J({ error: 'Please enter the Key Secret' }, 400); }
      if (!/^\S{10,80}$/.test(secret)) return J({ error: 'The Key Secret looks wrong. Please copy it again without spaces.' }, 400);
      let whs = String(body.webhookSecret || '').trim();
      if (!whs && PAY.src === 'dashboard') whs = PAY.whs;
      if (whs && !/^\S{6,100}$/.test(whs)) return J({ error: 'The webhook secret looks wrong. Please copy it again without spaces.' }, 400);
      const chk = await rzpCheck(keyId, secret); if (!chk.ok) return J({ error: chk.msg }, 400);
      await db.setJSON('pay', { id: keyId, sec: enc(secret), whs: whs ? enc(whs) : '', at: new Date().toISOString() });
      return J({ ok: true, ...payInfo(await loadPay(db), req) });
    }
    if (a === 'ip' && m === 'GET') {
      try { const r = await fetch('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(6000) }); const j = await r.json(); return J({ ip: String(j.ip || '') }); }
      catch { return J({ error: 'Could not detect the server IP right now. Please try again.' }, 502); }
    }
    if (a === 'pay-test' && m === 'POST') {
      if (!PAY.on) return J({ error: 'Razorpay is not connected yet' }, 400);
      const chk = await rzpCheck(PAY.id, PAY.secret); return chk.ok ? J({ ok: true, ...payInfo(PAY, req) }) : J({ error: chk.msg }, 400);
    }
    if (a === 'image' && m === 'POST') {
      const mt = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(body.data || '');
      if (!mt || mt[2].length > 2.2e6) return J({ error: 'Image must be JPG/PNG/WebP under 1.5 MB' }, 400);
      const id = rid('I').toLowerCase(); await db.set('img:' + id, Buffer.from(mt[2], 'base64'), { metadata: { type: mt[1] } });
      return J({ url: '/api/img/' + id });
    }
    return J({ error: 'Not found' }, 404);
  } catch (e) { return J({ error: 'Server error' }, 500); }
};
