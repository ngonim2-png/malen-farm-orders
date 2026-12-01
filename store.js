// Data storage: PostgreSQL when DATABASE_URL is set (use this on Render),
// otherwise a local JSON file (handy for testing on your own computer).
const fs = require('fs');
const path = require('path');

const DEFAULT_PRODUCTS = [
  { name: 'Kale (Covo)', unit: 'bundle', price: 50, image: '/img/kale.webp' },
  { name: 'Chinese Mustard', unit: 'bundle', price: 50, image: '/img/mustard.webp' },
  { name: 'Cabbage', unit: 'head', price: 40, image: '/img/cabbage.webp' },
  { name: 'Pepper', unit: 'kg', price: 120, image: '/img/pepper.webp' },
  { name: 'Carrot', unit: 'kg', price: 120, image: '/img/carrot.webp' },
  { name: 'Cucumber', unit: 'kg', price: 40, image: '/img/cucumber.webp' },
  { name: 'Tomato', unit: 'kg', price: 120, image: '/img/tomato.webp' },
].map((p, i) => ({ ...p, id: i + 1, in_stock: true, stock_qty: null, description: '', sort: i + 1 }));

// Give existing products the bundled photo if they don't have one yet.
const defaultImageFor = name => (DEFAULT_PRODUCTS.find(d => d.name.toLowerCase() === String(name).toLowerCase()) || {}).image || '';

const DEFAULT_SETTINGS = {
  business_name: 'Malen Group',
  whatsapp_number: process.env.ADMIN_WHATSAPP || '',
  delivery_slots: 'Morning (8am - 11am)\nMidday (11am - 2pm)\nAfternoon (2pm - 5pm)',
  pickup_slots: 'Morning (8am - 12pm)\nAfternoon (12pm - 5pm)',
  farm_location: '',
  delivery_note: 'Deliveries run on Fridays, Saturdays and Sundays. The farm is open daily for pick-up.',
  delivery_fee: '0',
  min_order: '0',
};

// ---------------------------------------------------------------- JSON file
class FileStore {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) {
      this.data = { products: DEFAULT_PRODUCTS, orders: [], settings: DEFAULT_SETTINGS, seq: { product: DEFAULT_PRODUCTS.length, order: 0 } };
      this.save();
    } else {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data.settings = { ...DEFAULT_SETTINGS, ...this.data.settings };
      let changed = false;
      for (const p of this.data.products) if (p.image === undefined) { p.image = defaultImageFor(p.name); changed = true; }
      if (changed) this.save();
    }
  }
  save() { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); }
  async init() {}
  async listProducts() { return [...this.data.products].sort((a, b) => a.sort - b.sort || a.id - b.id); }
  async getProduct(id) { return this.data.products.find(p => p.id === Number(id)) || null; }
  async createProduct(p) {
    const prod = { id: ++this.data.seq.product, sort: this.data.seq.product, image: '', ...p };
    this.data.products.push(prod); this.save(); return prod;
  }
  async updateProduct(id, patch) {
    const p = await this.getProduct(id); if (!p) return null;
    Object.assign(p, patch); this.save(); return p;
  }
  async deleteProduct(id) { this.data.products = this.data.products.filter(p => p.id !== Number(id)); this.save(); }
  async createOrder(o) {
    const id = ++this.data.seq.order;
    const order = { id, ...o, created_at: new Date().toISOString() };
    this.data.orders.push(order); this.save(); return order;
  }
  async listOrders() { return [...this.data.orders].sort((a, b) => b.id - a.id); }
  async getOrder(id) { return this.data.orders.find(o => o.id === Number(id)) || null; }
  async getOrderByRef(ref) { return this.data.orders.find(o => o.ref === ref) || null; }
  async updateOrder(id, patch) {
    const o = await this.getOrder(id); if (!o) return null;
    Object.assign(o, patch); this.save(); return o;
  }
  async getSettings() { return { ...this.data.settings }; }
  async saveSettings(patch) { this.data.settings = { ...this.data.settings, ...patch }; this.save(); return this.data.settings; }
}

// ---------------------------------------------------------------- Postgres
class PgStore {
  constructor(url) {
    const { Pool } = require('pg');
    const local = /localhost|127\.0\.0\.1/.test(url);
    this.pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false } });
  }
  q(sql, args) { return this.pool.query(sql, args); }
  async init() {
    await this.q(`CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL, price NUMERIC NOT NULL,
      in_stock BOOLEAN NOT NULL DEFAULT TRUE, stock_qty NUMERIC, description TEXT DEFAULT '', sort INT DEFAULT 0)`);
    await this.q(`ALTER TABLE products ADD COLUMN IF NOT EXISTS image TEXT`);
    for (const d of DEFAULT_PRODUCTS) if (d.image)
      await this.q(`UPDATE products SET image=$2 WHERE image IS NULL AND lower(name)=lower($1)`, [d.name, d.image]);
    await this.q(`CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY, ref TEXT UNIQUE NOT NULL, data JSONB NOT NULL, status TEXT NOT NULL DEFAULT 'new',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await this.q(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`);
    const { rows } = await this.q('SELECT count(*)::int AS n FROM products');
    if (rows[0].n === 0) for (const p of DEFAULT_PRODUCTS) await this.createProduct(p);
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS))
      await this.q('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO NOTHING', [k, v]);
  }
  prod(r) { return r && { ...r, price: Number(r.price), stock_qty: r.stock_qty === null ? null : Number(r.stock_qty) }; }
  ord(r) { return r && { ...r.data, id: r.id, ref: r.ref, status: r.status, created_at: r.created_at }; }
  async listProducts() { return (await this.q('SELECT * FROM products ORDER BY sort, id')).rows.map(r => this.prod(r)); }
  async getProduct(id) { return this.prod((await this.q('SELECT * FROM products WHERE id=$1', [id])).rows[0]); }
  async createProduct(p) {
    const r = await this.q(`INSERT INTO products(name,unit,price,in_stock,stock_qty,description,sort,image)
      VALUES($1,$2,$3,$4,$5,$6,COALESCE($7,(SELECT COALESCE(MAX(sort),0)+1 FROM products)),$8) RETURNING *`,
      [p.name, p.unit, p.price, p.in_stock ?? true, p.stock_qty ?? null, p.description || '', p.sort ?? null, p.image || '']);
    return this.prod(r.rows[0]);
  }
  async updateProduct(id, patch) {
    const cur = await this.getProduct(id); if (!cur) return null;
    const p = { ...cur, ...patch };
    const r = await this.q(`UPDATE products SET name=$2,unit=$3,price=$4,in_stock=$5,stock_qty=$6,description=$7,sort=$8,image=$9 WHERE id=$1 RETURNING *`,
      [id, p.name, p.unit, p.price, p.in_stock, p.stock_qty, p.description || '', p.sort, p.image || '']);
    return this.prod(r.rows[0]);
  }
  async deleteProduct(id) { await this.q('DELETE FROM products WHERE id=$1', [id]); }
  async createOrder(o) {
    const { ref, status, ...data } = o;
    const r = await this.q('INSERT INTO orders(ref,data,status) VALUES($1,$2,$3) RETURNING *', [ref, data, status || 'new']);
    return this.ord(r.rows[0]);
  }
  async listOrders() { return (await this.q('SELECT * FROM orders ORDER BY id DESC LIMIT 1000')).rows.map(r => this.ord(r)); }
  async getOrder(id) { return this.ord((await this.q('SELECT * FROM orders WHERE id=$1', [id])).rows[0]); }
  async getOrderByRef(ref) { return this.ord((await this.q('SELECT * FROM orders WHERE ref=$1', [ref])).rows[0]); }
  async updateOrder(id, patch) {
    const cur = await this.getOrder(id); if (!cur) return null;
    const { id: _i, ref, status, created_at, ...data } = { ...cur, ...patch };
    const r = await this.q('UPDATE orders SET data=$2, status=$3 WHERE id=$1 RETURNING *', [id, data, status]);
    return this.ord(r.rows[0]);
  }
  async getSettings() {
    const s = { ...DEFAULT_SETTINGS };
    for (const r of (await this.q('SELECT key,value FROM settings')).rows) s[r.key] = r.value;
    return s;
  }
  async saveSettings(patch) {
    for (const [k, v] of Object.entries(patch))
      await this.q('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [k, String(v)]);
    return this.getSettings();
  }
}

module.exports = process.env.DATABASE_URL
  ? new PgStore(process.env.DATABASE_URL)
  : new FileStore(process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json'));
module.exports.kind = process.env.DATABASE_URL ? 'postgres' : 'file';
