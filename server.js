const express = require('express');
const crypto = require('crypto');
const path = require('path');
const QRCode = require('qrcode');
const store = require('./store');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

const PORT = process.env.PORT || 3000;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'changeme';
const SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update('malen:' + ADMIN_PASSWORD).digest('hex');
const DELIVERY_DAYS = [5, 6, 0]; // Friday, Saturday, Sunday
const STATUSES = ['new', 'confirmed', 'out_for_delivery', 'ready_for_pickup', 'completed', 'cancelled'];

if (ADMIN_PASSWORD === 'changeme') console.warn('WARNING: set the ADMIN_PASSWORD environment variable.');

// ------------------------------------------------------------------ helpers
const money = n => 'Le ' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const unitLabel = u => ({ kg: 'kilo', head: 'head', bundle: 'bundle' }[u] || u);

function baseUrl(req) {
  return (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

// Sierra Leone numbers: "076 123 456" -> "23276123456"
function intlPhone(num) {
  let d = String(num || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '232' + d.slice(1);
  else if (d.length === 8) d = '232' + d;
  return d;
}
const waLink = (num, text) => `https://wa.me/${intlPhone(num)}?text=${encodeURIComponent(text)}`;

function isoDay(d) { return d.toISOString().slice(0, 10); }
function upcomingDates(kind) {
  const out = []; const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const span = kind === 'delivery' ? 28 : 14;
  for (let i = 0; i < span; i++) {
    const d = new Date(start); d.setUTCDate(start.getUTCDate() + i);
    if (kind === 'pickup' || DELIVERY_DAYS.includes(d.getUTCDay())) out.push(isoDay(d));
  }
  return out;
}
const lines = s => String(s || '').split('\n').map(x => x.trim()).filter(Boolean);
const prettyDate = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

function orderText(o, heading) {
  const items = o.items.map(i => `• ${i.name}: ${i.qty} ${unitLabel(i.unit)}${i.qty == 1 ? '' : 's'} × ${money(i.price)} = ${money(i.subtotal)}`).join('\n');
  return [
    heading,
    `Order: ${o.ref}`,
    `Name: ${o.customer_name}`,
    `Phone: ${o.phone}`,
    o.fulfilment === 'delivery' ? `Delivery: ${prettyDate(o.date)}, ${o.time_slot}` : `Farm pick-up: ${prettyDate(o.date)}, ${o.time_slot}`,
    o.fulfilment === 'delivery' ? `Address: ${o.address}` : null,
    '', items, '',
    o.delivery_fee ? `Delivery fee: ${money(o.delivery_fee)}` : null,
    `TOTAL: ${money(o.total)}`,
    o.notes ? `Notes: ${o.notes}` : null,
  ].filter(x => x !== null).join('\n');
}

// Optional automatic WhatsApp alert to the admin via CallMeBot (free).
async function notifyAdmin(order, settings) {
  const key = process.env.CALLMEBOT_APIKEY;
  const phone = settings.whatsapp_number;
  if (!key || !phone) return;
  try {
    const url = `https://api.callmebot.com/whatsapp.php?phone=${intlPhone(phone)}&text=${encodeURIComponent(orderText(order, 'NEW ORDER - Malen Group'))}&apikey=${encodeURIComponent(key)}`;
    await fetch(url);
  } catch (e) { console.error('CallMeBot notify failed:', e.message); }
}

// ------------------------------------------------------------------ auth
function sign(v) { return crypto.createHmac('sha256', SECRET).update(v).digest('hex'); }
function makeToken() { const exp = Date.now() + 1000 * 60 * 60 * 24 * 14; return `${exp}.${sign(String(exp))}`; }
function validToken(t) {
  if (!t) return false;
  const [exp, sig] = t.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const good = sign(exp);
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
}
function getCookie(req, name) {
  const m = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
}
function requireAdmin(req, res, next) {
  if (validToken(getCookie(req, 'mg_admin'))) return next();
  res.status(401).json({ error: 'Please log in' });
}
const loginAttempts = new Map();

// Product photos: either a bundled file (/img/...) or an uploaded photo stored in the database.
const imageUrl = p => p.image ? `/api/products/${p.id}/image?v=${crypto.createHash('md5').update(p.image).digest('hex').slice(0, 8)}` : null;
const withImageUrl = ({ image, ...p }) => ({ ...p, image_url: imageUrl({ ...p, image }) });

// ------------------------------------------------------------------ public API
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

app.get('/api/shop', wrap(async (req, res) => {
  const [products, s] = await Promise.all([store.listProducts(), store.getSettings()]);
  res.json({
    products: products.map(p => ({ id: p.id, name: p.name, unit: p.unit, price: p.price, description: p.description, stock_qty: p.stock_qty,
      image_url: imageUrl(p), available: p.in_stock && (p.stock_qty === null || p.stock_qty > 0) })),
    settings: {
      business_name: s.business_name, delivery_note: s.delivery_note, farm_location: s.farm_location,
      delivery_fee: Number(s.delivery_fee) || 0, min_order: Number(s.min_order) || 0,
      delivery_slots: lines(s.delivery_slots), pickup_slots: lines(s.pickup_slots),
    },
    dates: { delivery: upcomingDates('delivery'), pickup: upcomingDates('pickup') },
  });
}));

app.post('/api/orders', wrap(async (req, res) => {
  const b = req.body || {};
  const s = await store.getSettings();
  const str = (v, max = 300) => String(v || '').trim().slice(0, max);
  const name = str(b.customer_name, 100), phone = str(b.phone, 30), address = str(b.address, 400), notes = str(b.notes, 500);
  const fulfilment = b.fulfilment === 'pickup' ? 'pickup' : 'delivery';
  const date = str(b.date, 10), slot = str(b.time_slot, 100);

  if (!name) return res.status(400).json({ error: 'Please enter your name.' });
  if (intlPhone(phone).length < 10) return res.status(400).json({ error: 'Please enter a valid phone / WhatsApp number.' });
  if (fulfilment === 'delivery' && !address) return res.status(400).json({ error: 'Please enter your delivery address.' });
  if (!upcomingDates(fulfilment).includes(date))
    return res.status(400).json({ error: fulfilment === 'delivery' ? 'Please choose a Friday, Saturday or Sunday for delivery.' : 'Please choose a pick-up date.' });
  if (!lines(fulfilment === 'delivery' ? s.delivery_slots : s.pickup_slots).includes(slot))
    return res.status(400).json({ error: 'Please choose your preferred time.' });

  const products = await store.listProducts();
  const items = [];
  for (const it of Array.isArray(b.items) ? b.items : []) {
    const p = products.find(x => x.id === Number(it.id));
    const qty = Math.round(Number(it.qty) * 2) / 2; // half-kilo steps
    if (!p || !(qty > 0)) continue;
    if (!p.in_stock || (p.stock_qty !== null && p.stock_qty <= 0)) return res.status(400).json({ error: `${p.name} is out of stock.` });
    if (p.unit !== 'kg' && !Number.isInteger(qty)) return res.status(400).json({ error: `${p.name} must be ordered in whole ${unitLabel(p.unit)}s.` });
    if (p.stock_qty !== null && qty > p.stock_qty) return res.status(400).json({ error: `Only ${p.stock_qty} ${unitLabel(p.unit)}s of ${p.name} left.` });
    items.push({ id: p.id, name: p.name, unit: p.unit, price: p.price, qty, subtotal: Math.round(p.price * qty * 100) / 100 });
  }
  if (!items.length) return res.status(400).json({ error: 'Your basket is empty.' });

  const subtotal = items.reduce((a, i) => a + i.subtotal, 0);
  if (subtotal < (Number(s.min_order) || 0)) return res.status(400).json({ error: `Minimum order is ${money(s.min_order)}.` });
  const delivery_fee = fulfilment === 'delivery' ? Number(s.delivery_fee) || 0 : 0;

  const ref = 'MG' + Date.now().toString(36).toUpperCase().slice(-5) + crypto.randomBytes(1).toString('hex').toUpperCase();
  const order = await store.createOrder({
    ref, status: 'new', customer_name: name, phone, address: fulfilment === 'delivery' ? address : '',
    fulfilment, date, time_slot: slot, notes, items, subtotal, delivery_fee, total: subtotal + delivery_fee,
  });

  for (const i of items) {           // reduce tracked stock
    const p = products.find(x => x.id === i.id);
    if (p.stock_qty !== null) await store.updateProduct(p.id, { stock_qty: Math.max(0, p.stock_qty - i.qty) });
  }
  notifyAdmin(order, s);

  res.json({
    ref: order.ref,
    whatsapp: s.whatsapp_number ? waLink(s.whatsapp_number, orderText(order, 'Hello Malen Group, I have placed an order:')) : null,
  });
}));

app.get('/api/orders/:ref', wrap(async (req, res) => {
  const o = await store.getOrderByRef(String(req.params.ref).toUpperCase());
  if (!o) return res.status(404).json({ error: 'Order not found' });
  const s = await store.getSettings();
  const { ref, status, customer_name, fulfilment, date, time_slot, items, subtotal, delivery_fee, total, created_at } = o;
  res.json({
    ref, status, customer_name, fulfilment, date, time_slot, items, subtotal, delivery_fee, total, created_at,
    whatsapp: s.whatsapp_number ? waLink(s.whatsapp_number, orderText(o, 'Hello Malen Group, I have placed an order:')) : null,
  });
}));

app.get('/api/products/:id/image', wrap(async (req, res) => {
  const p = await store.getProduct(Number(req.params.id) || 0);
  if (!p || !p.image) return res.status(404).end();
  if (p.image.startsWith('/img/')) return res.redirect(p.image);
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(p.image);
  if (!m) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=31536000, immutable').type(m[1]).send(Buffer.from(m[2], 'base64'));
}));

// ------------------------------------------------------------------ QR codes
app.get('/qr.png', wrap(async (req, res) => {
  const target = req.query.target === 'admin' ? baseUrl(req) + '/admin' : baseUrl(req) + '/';
  const size = Math.min(2000, Math.max(150, Number(req.query.size) || 600));
  const buf = await QRCode.toBuffer(target, { width: size, margin: 2, color: { dark: '#000000', light: '#ffffff' }, errorCorrectionLevel: 'H' });
  res.type('png');
  if (req.query.download) res.attachment(req.query.target === 'admin' ? 'malen-admin-qr.png' : 'malen-shop-qr.png');
  res.send(buf);
}));
app.get('/api/links', (req, res) => res.json({ shop: baseUrl(req) + '/', admin: baseUrl(req) + '/admin', qr: baseUrl(req) + '/qr' }));

// ------------------------------------------------------------------ admin API
app.post('/api/admin/login', (req, res) => {
  const ip = req.ip; const a = loginAttempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60 * 1000) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const { username, password } = req.body || {};
  const ok = String(username || '').trim().toLowerCase() === ADMIN_USERNAME.toLowerCase() &&
    crypto.timingSafeEqual(crypto.createHash('sha256').update(String(password || '')).digest(), crypto.createHash('sha256').update(ADMIN_PASSWORD).digest());
  if (!ok) { a.n++; loginAttempts.set(ip, a); return res.status(401).json({ error: 'Wrong username or password.' }); }
  loginAttempts.delete(ip);
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `mg_admin=${makeToken()}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 14}${secure}`);
  res.json({ ok: true });
});
app.post('/api/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'mg_admin=; HttpOnly; Path=/; Max-Age=0'); res.json({ ok: true });
});
app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true, storage: store.kind }));

app.get('/api/admin/orders', requireAdmin, wrap(async (req, res) => {
  const orders = await store.listOrders();
  res.json(orders.map(o => ({
    ...o,
    wa_confirm: waLink(o.phone, `Hello ${o.customer_name}, Malen Group confirms we have received your order ${o.ref} (total ${money(o.total)}). ` +
      (o.fulfilment === 'delivery' ? `We will deliver on ${prettyDate(o.date)}, ${o.time_slot}.` : `It will be ready for pick-up at the farm on ${prettyDate(o.date)}, ${o.time_slot}.`) + ' Thank you!'),
    wa_chat: waLink(o.phone, `Hello ${o.customer_name}, this is Malen Group about your order ${o.ref}.`),
  })));
}));

app.patch('/api/admin/orders/:id', requireAdmin, wrap(async (req, res) => {
  const o = await store.getOrder(req.params.id);
  if (!o) return res.status(404).json({ error: 'Not found' });
  const patch = {};
  if (req.body.status !== undefined) {
    if (!STATUSES.includes(req.body.status)) return res.status(400).json({ error: 'Bad status' });
    patch.status = req.body.status;
    if (patch.status === 'confirmed' && !o.confirmed_at) patch.confirmed_at = new Date().toISOString();
    // return stock when an order is cancelled (and take it again if un-cancelled)
    if ((patch.status === 'cancelled') !== (o.status === 'cancelled')) {
      const sign = patch.status === 'cancelled' ? 1 : -1;
      for (const i of o.items) {
        const p = await store.getProduct(i.id);
        if (p && p.stock_qty !== null) await store.updateProduct(p.id, { stock_qty: Math.max(0, p.stock_qty + sign * i.qty) });
      }
    }
  }
  if (req.body.admin_note !== undefined) patch.admin_note = String(req.body.admin_note).slice(0, 500);
  res.json(await store.updateOrder(o.id, patch));
}));

function cleanProduct(b, partial) {
  const p = {};
  if (!partial || b.name !== undefined) { p.name = String(b.name || '').trim().slice(0, 80); if (!p.name) throw new Error('Name is required'); }
  if (!partial || b.unit !== undefined) { p.unit = String(b.unit || '').trim().slice(0, 20) || 'kg'; }
  if (!partial || b.price !== undefined) { p.price = Number(b.price); if (!(p.price >= 0)) throw new Error('Price must be a number'); }
  if (!partial || b.in_stock !== undefined) p.in_stock = b.in_stock === undefined ? true : !!b.in_stock;
  if (!partial || b.stock_qty !== undefined) p.stock_qty = b.stock_qty === '' || b.stock_qty === null || b.stock_qty === undefined ? null : Math.max(0, Number(b.stock_qty));
  if (b.description !== undefined) p.description = String(b.description).slice(0, 200);
  if (b.sort !== undefined) p.sort = Number(b.sort) || 0;
  if (b.image !== undefined) {
    const img = String(b.image || '');
    if (img && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img) && !/^\/img\/[\w.-]+$/.test(img)) throw new Error('Photo must be a JPG, PNG or WebP image');
    if (img.length > 3_000_000) throw new Error('Photo is too large');
    p.image = img;
  }
  return p;
}
const bad = (res, e) => res.status(400).json({ error: e.message });

app.get('/api/admin/products', requireAdmin, wrap(async (req, res) => res.json((await store.listProducts()).map(withImageUrl))));
app.post('/api/admin/products', requireAdmin, wrap(async (req, res) => {
  try { res.json(withImageUrl(await store.createProduct(cleanProduct(req.body, false)))); } catch (e) { bad(res, e); }
}));
app.patch('/api/admin/products/:id', requireAdmin, wrap(async (req, res) => {
  try {
    const p = await store.updateProduct(req.params.id, cleanProduct(req.body, true));
    p ? res.json(withImageUrl(p)) : res.status(404).json({ error: 'Not found' });
  } catch (e) { bad(res, e); }
}));
app.delete('/api/admin/products/:id', requireAdmin, wrap(async (req, res) => { await store.deleteProduct(req.params.id); res.json({ ok: true }); }));

const SETTING_KEYS = ['business_name', 'whatsapp_number', 'delivery_slots', 'pickup_slots', 'farm_location', 'delivery_note', 'delivery_fee', 'min_order'];
app.get('/api/admin/settings', requireAdmin, wrap(async (req, res) => res.json({ ...(await store.getSettings()), auto_whatsapp: !!process.env.CALLMEBOT_APIKEY })));
app.put('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
  const patch = {};
  for (const k of SETTING_KEYS) if (req.body[k] !== undefined) patch[k] = String(req.body[k]).slice(0, 2000);
  res.json(await store.saveSettings(patch));
}));

// ------------------------------------------------------------------ pages
const pub = path.join(__dirname, 'public');
app.use(express.static(pub, { extensions: ['html'], maxAge: '1h' }));
app.get('/admin', (req, res) => res.sendFile(path.join(pub, 'admin.html')));
app.get('/order/:ref', (req, res) => res.sendFile(path.join(pub, 'order.html')));
app.get('/health', (req, res) => res.send('ok'));

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Something went wrong. Please try again.' }); });

store.init().then(() => app.listen(PORT, () => console.log(`Malen Group orders running on port ${PORT} (storage: ${store.kind})`)))
  .catch(e => { console.error('Startup failed:', e); process.exit(1); });
