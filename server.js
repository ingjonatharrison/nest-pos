const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { shopConfig, getPublicConfig } = require('./config');

const app = express();
const PORT = process.env.PORT || 3848;
const LOW_STOCK_DEFAULT = shopConfig.defaultLowStockThreshold;
const DEFAULT_PAYMENT_METHOD = shopConfig.defaultPaymentMethod;

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

try {
  fs.accessSync(DATA_DIR, fs.constants.R_OK | fs.constants.W_OK);
} catch {
  console.error(`Data directory is not readable/writable: ${DATA_DIR}`);
  process.exit(1);
}
const HTTP_AUTH_USER = process.env.HTTP_AUTH_USER || '';
const HTTP_AUTH_PASSWORD = process.env.HTTP_AUTH_PASSWORD || '';
const HTTP_AUTH_ENABLED = Boolean(HTTP_AUTH_USER && HTTP_AUTH_PASSWORD);

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function httpAuth(req, res, next) {
  if (!HTTP_AUTH_ENABLED) return next();

  const header = req.headers.authorization;
  if (!header || !header.startsWith('Basic ')) {
    res.set('WWW-Authenticate', `Basic realm="${shopConfig.shopName}"`);
    return res.status(401).send('Authentication required');
  }

  let decoded;
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    res.set('WWW-Authenticate', `Basic realm="${shopConfig.shopName}"`);
    return res.status(401).send('Invalid credentials');
  }

  const sep = decoded.indexOf(':');
  const user = sep >= 0 ? decoded.slice(0, sep) : decoded;
  const pass = sep >= 0 ? decoded.slice(sep + 1) : '';

  if (safeEqual(user, HTTP_AUTH_USER) && safeEqual(pass, HTTP_AUTH_PASSWORD)) {
    return next();
  }

  res.set('WWW-Authenticate', `Basic realm="${shopConfig.shopName}"`);
  return res.status(401).send('Invalid credentials');
}

app.use(httpAuth);
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function readJson(filename) {
  const filePath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];
  return JSON.parse(raw);
}

function writeJson(filename, data) {
  const filePath = path.join(DATA_DIR, filename);
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function readJsonObject(filename, defaultValue) {
  const filePath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filePath)) return defaultValue;
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return defaultValue;
  return JSON.parse(raw);
}

const UNIT_ALIASES = {
  pza: 'pza', pieza: 'pza', piezas: 'pza', pz: 'pza',
  kg: 'kg', kilo: 'kg', kilos: 'kg', kgs: 'kg',
  l: 'l', lt: 'l', lts: 'l', litro: 'l', litros: 'l',
};

function normalizeUnit(u) {
  return UNIT_ALIASES[String(u || '').trim().toLowerCase()] || 'pza';
}

// Cantidades a granel: 3 decimales (1 g = 0.001 kg). Dinero: 2 decimales.
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function normalizeName(name) {
  return String(name || '').trim().toLowerCase();
}

function normalizeSku(sku) {
  return String(sku || '').trim().toUpperCase();
}

function findItem(items, { name, sku }) {
  if (sku) {
    const key = normalizeSku(sku);
    const bySku = items.find((i) => i.sku && normalizeSku(i.sku) === key);
    if (bySku) return bySku;
  }
  if (name) {
    const key = normalizeName(name);
    return items.find((i) => normalizeName(i.name) === key);
  }
  return null;
}

function csvEscape(value) {
  const s = value == null ? '' : String(value);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsv(headers, rows) {
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => csvEscape(row[h])).join(','));
  }
  return lines.join('\n') + '\n';
}

function parseCsv(text) {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const headers = lines[0].split(delimiter).map((h) => h.trim().toLowerCase());

  const col = (row, ...names) => {
    for (const name of names) {
      const idx = headers.indexOf(name);
      if (idx >= 0 && row[idx] !== undefined && row[idx] !== '') return row[idx].trim();
    }
    return '';
  };

  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(delimiter).map((p) => p.trim());
    const name = col(parts, 'name', 'item', 'product');
    if (!name) continue;

    const qtyRaw = col(parts, 'quantity', 'qty', 'stock', 'count');
    const wholesaleRaw = col(parts, 'wholesale', 'wholesale_price', 'cost', 'buy_price');
    const srpRaw = col(parts, 'srp', 'sell_price', 'price', 'retail');
    const category = col(parts, 'category', 'type');
    const sku = col(parts, 'sku', 'code', 'barcode');
    const thresholdRaw = col(parts, 'low_stock', 'low_stock_threshold', 'reorder_at');
    const unitRaw = col(parts, 'unit', 'unidad');

    rows.push({
      name,
      sku: sku || null,
      quantity: qtyRaw === '' ? 0 : Number(qtyRaw),
      wholesalePrice: wholesaleRaw === '' ? null : Number(wholesaleRaw),
      srp: srpRaw === '' ? null : Number(srpRaw),
      category: category || null,
      lowStockThreshold: thresholdRaw === '' ? null : Number(thresholdRaw),
      unit: normalizeUnit(unitRaw),
    });
  }
  return rows;
}

// --- Shop config (public) ---

app.get('/api/config', (_req, res) => {
  res.json(getPublicConfig());
});

// --- Items ---

app.get('/api/items', (_req, res) => {
  res.json(readJson('items.json'));
});

app.post('/api/items', (req, res) => {
  const { name, sku, unit, quantity = 0, wholesalePrice, srp, category, lowStockThreshold = LOW_STOCK_DEFAULT } = req.body;
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'El nombre es obligatorio' });
  }

  const items = readJson('items.json');
  if (findItem(items, { name })) {
    return res.status(409).json({ error: 'Ya existe un producto con ese nombre' });
  }
  if (sku && items.some((i) => i.sku && normalizeSku(i.sku) === normalizeSku(sku))) {
    return res.status(409).json({ error: 'Ya existe un producto con ese código' });
  }

  const item = {
    id: crypto.randomUUID(),
    name: String(name).trim(),
    sku: sku ? String(sku).trim() : null,
    unit: normalizeUnit(unit),
    quantity: round3(quantity),
    wholesalePrice: wholesalePrice != null ? Number(wholesalePrice) : null,
    srp: srp != null ? Number(srp) : null,
    category: category || null,
    lowStockThreshold: Number(lowStockThreshold) || LOW_STOCK_DEFAULT,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  items.push(item);
  writeJson('items.json', items);
  res.status(201).json(item);
});

app.put('/api/items/:id', (req, res) => {
  const items = readJson('items.json');
  const idx = items.findIndex((i) => i.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Producto no encontrado' });

  const { name, sku, unit, quantity, wholesalePrice, srp, category, lowStockThreshold } = req.body;
  if (name != null) items[idx].name = String(name).trim();
  if (sku !== undefined) items[idx].sku = sku ? String(sku).trim() : null;
  if (unit != null) items[idx].unit = normalizeUnit(unit);
  if (quantity != null) items[idx].quantity = round3(quantity);
  if (wholesalePrice !== undefined) {
    items[idx].wholesalePrice = wholesalePrice == null ? null : Number(wholesalePrice);
  }
  if (srp !== undefined) items[idx].srp = srp == null ? null : Number(srp);
  if (category !== undefined) items[idx].category = category || null;
  if (lowStockThreshold != null) {
    items[idx].lowStockThreshold = Number(lowStockThreshold) || LOW_STOCK_DEFAULT;
  }
  items[idx].updatedAt = new Date().toISOString();

  writeJson('items.json', items);
  res.json(items[idx]);
});

app.delete('/api/items/:id', (req, res) => {
  const items = readJson('items.json');
  const filtered = items.filter((i) => i.id !== req.params.id);
  if (filtered.length === items.length) {
    return res.status(404).json({ error: 'Producto no encontrado' });
  }
  writeJson('items.json', filtered);
  res.json({ ok: true });
});

// --- CSV import (restock / upsert) ---

app.post('/api/import/csv', (req, res) => {
  const { csv } = req.body;
  if (!csv || !String(csv).trim()) {
    return res.status(400).json({ error: 'Se requiere el texto del CSV' });
  }

  const rows = parseCsv(String(csv));
  if (rows.length === 0) {
    return res.status(400).json({ error: 'No se encontraron filas válidas. Se necesita al menos la columna name.' });
  }

  const items = readJson('items.json');
  const results = { created: 0, updated: 0, rows: [] };

  for (const row of rows) {
    const existing = findItem(items, row);

    if (existing) {
      existing.quantity = round3(existing.quantity + (Number(row.quantity) || 0));
      if (row.wholesalePrice != null && !Number.isNaN(row.wholesalePrice)) {
        existing.wholesalePrice = row.wholesalePrice;
      }
      if (row.srp != null && !Number.isNaN(row.srp)) {
        existing.srp = row.srp;
      }
      if (row.category) existing.category = row.category;
      if (row.sku && !existing.sku) existing.sku = row.sku;
      if (row.lowStockThreshold != null && !Number.isNaN(row.lowStockThreshold)) {
        existing.lowStockThreshold = row.lowStockThreshold;
      }
      existing.updatedAt = new Date().toISOString();
      results.updated++;
      results.rows.push({ action: 'updated', name: existing.name, quantityAdded: row.quantity });
    } else {
      const item = {
        id: crypto.randomUUID(),
        name: row.name.trim(),
        sku: row.sku,
        unit: row.unit,
        quantity: round3(row.quantity),
        wholesalePrice: row.wholesalePrice,
        srp: row.srp,
        category: row.category,
        lowStockThreshold: row.lowStockThreshold ?? LOW_STOCK_DEFAULT,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      items.push(item);
      results.created++;
      results.rows.push({ action: 'created', name: item.name, quantityAdded: row.quantity });
    }
  }

  writeJson('items.json', items);

  const restocks = readJson('restocks.json');
  restocks.push({
    id: crypto.randomUUID(),
    importedAt: new Date().toISOString(),
    rowCount: rows.length,
    created: results.created,
    updated: results.updated,
  });
  writeJson('restocks.json', restocks);

  res.json(results);
});

// --- Sales ---

app.get('/api/sales', (_req, res) => {
  ensureMonthsClosed();
  const sales = readJson('sales.json');
  sales.sort((a, b) => new Date(b.soldAt) - new Date(a.soldAt));
  res.json(sales);
});

app.post('/api/sales', (req, res) => {
  const {
    buyerName,
    referenceNumber,
    paymentMethod,
    notes,
    lineItems,
  } = req.body;

  if (!Array.isArray(lineItems) || lineItems.length === 0) {
    return res.status(400).json({ error: 'Se requiere al menos un producto' });
  }

  const items = readJson('items.json');
  const itemMap = new Map(items.map((i) => [i.id, i]));

  const resolvedLines = [];
  for (const line of lineItems) {
    const item = itemMap.get(line.itemId);
    if (!item) {
      return res.status(400).json({ error: `Producto desconocido: ${line.itemId}` });
    }
    const qty = round3(line.quantity);
    if (!qty || qty <= 0) {
      return res.status(400).json({ error: `Cantidad inválida para ${item.name}` });
    }
    if (round3(item.quantity) < qty) {
      return res.status(400).json({
        error: `No hay suficiente existencia de ${item.name} (hay ${item.quantity}, se necesitan ${qty})`,
      });
    }

    const unitPrice = line.unitPrice != null ? Number(line.unitPrice) : (item.srp ?? 0);
    const unitCost = item.wholesalePrice ?? 0;

    resolvedLines.push({
      itemId: item.id,
      itemName: item.name,
      unit: normalizeUnit(item.unit),
      quantity: qty,
      unitPrice,
      unitCost,
      lineTotal: round2(unitPrice * qty),
      lineProfit: round2((unitPrice - unitCost) * qty),
    });
  }

  for (const line of resolvedLines) {
    const item = itemMap.get(line.itemId);
    item.quantity = round3(item.quantity - line.quantity);
    item.updatedAt = new Date().toISOString();
  }
  writeJson('items.json', items);

  const subtotal = round2(resolvedLines.reduce((s, l) => s + l.lineTotal, 0));
  const totalProfit = round2(resolvedLines.reduce((s, l) => s + l.lineProfit, 0));
  const totalCost = round2(resolvedLines.reduce((s, l) => s + l.unitCost * l.quantity, 0));

  const sale = {
    id: crypto.randomUUID(),
    buyerName: String(buyerName || '').trim(),
    referenceNumber: String(referenceNumber || '').trim(),
    paymentMethod: paymentMethod || DEFAULT_PAYMENT_METHOD,
    notes: notes || '',
    lineItems: resolvedLines,
    subtotal,
    totalCost,
    totalProfit,
    soldAt: new Date().toISOString(),
  };

  const sales = readJson('sales.json');
  sales.push(sale);
  writeJson('sales.json', sales);

  res.status(201).json(sale);
});

// --- Stats ---

app.get('/api/health', (_req, res) => {
  let files = [];
  try {
    files = fs.readdirSync(DATA_DIR);
  } catch {
    files = [];
  }
  res.json({
    ok: true,
    dataDir: DATA_DIR,
    dataFiles: files,
    itemCount: readJson('items.json').length,
    saleCount: readJson('sales.json').length,
  });
});

// --- Cortes mensuales ---
// Al empezar un mes nuevo, las ventas de los meses anteriores se resumen en data/cortes.json
// (ventas por día, totales y productos vendidos). El detalle de cada venta se mueve a
// data/archivo/ventas-AAAA-MM.json, que la app ya no carga: así sales.json se mantiene chico.
const pad2 = (n) => String(n).padStart(2, '0');

function dateKey(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function currentMonthKey() {
  return dateKey(new Date().toISOString()).slice(0, 7);
}

function finishCorte(month, days, products, totals) {
  return {
    month,
    totals: {
      sales: totals.sales,
      revenue: round2(totals.revenue),
      profit: round2(totals.profit),
      cost: round2(totals.cost),
    },
    days: [...days.values()]
      .map((d) => ({ date: d.date, sales: d.sales, revenue: round2(d.revenue), profit: round2(d.profit) }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    products: [...products.values()]
      .map((p) => ({ name: p.name, unit: p.unit, quantity: round3(p.quantity), revenue: round2(p.revenue), profit: round2(p.profit) }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 200),
  };
}

function buildCorte(month, sales) {
  const days = new Map();
  const products = new Map();
  const totals = { sales: 0, revenue: 0, profit: 0, cost: 0 };
  for (const sale of sales) {
    const date = dateKey(sale.soldAt);
    const d = days.get(date) || { date, sales: 0, revenue: 0, profit: 0 };
    d.sales += 1;
    d.revenue += sale.subtotal || 0;
    d.profit += sale.totalProfit || 0;
    days.set(date, d);
    totals.sales += 1;
    totals.revenue += sale.subtotal || 0;
    totals.profit += sale.totalProfit || 0;
    totals.cost += (sale.subtotal || 0) - (sale.totalProfit || 0);
    for (const l of sale.lineItems || []) {
      const unit = normalizeUnit(l.unit);
      const key = `${l.itemName}|${unit}`;
      const p = products.get(key) || { name: l.itemName, unit, quantity: 0, revenue: 0, profit: 0 };
      p.quantity += l.quantity || 0;
      p.revenue += l.lineTotal || 0;
      p.profit += l.lineProfit || 0;
      products.set(key, p);
    }
  }
  return finishCorte(month, days, products, totals);
}

// Une dos cortes del mismo mes (por si llega una venta tardía a un mes ya cerrado).
function mergeCorte(a, b) {
  const days = new Map();
  for (const d of [...a.days, ...b.days]) {
    const x = days.get(d.date) || { date: d.date, sales: 0, revenue: 0, profit: 0 };
    x.sales += d.sales; x.revenue += d.revenue; x.profit += d.profit;
    days.set(d.date, x);
  }
  const products = new Map();
  for (const p of [...a.products, ...b.products]) {
    const key = `${p.name}|${p.unit}`;
    const x = products.get(key) || { name: p.name, unit: p.unit, quantity: 0, revenue: 0, profit: 0 };
    x.quantity += p.quantity; x.revenue += p.revenue; x.profit += p.profit;
    products.set(key, x);
  }
  const totals = {
    sales: a.totals.sales + b.totals.sales,
    revenue: a.totals.revenue + b.totals.revenue,
    profit: a.totals.profit + b.totals.profit,
    cost: a.totals.cost + b.totals.cost,
  };
  return finishCorte(a.month, days, products, totals);
}

let closedCheckMonth = '';

function ensureMonthsClosed() {
  const current = currentMonthKey();
  if (closedCheckMonth === current) return;
  try {
    const sales = readJson('sales.json');
    const old = sales.filter((sale) => dateKey(sale.soldAt).slice(0, 7) < current);
    if (old.length > 0) {
      fs.mkdirSync(path.join(DATA_DIR, 'archivo'), { recursive: true });
      const byMonth = new Map();
      for (const sale of old) {
        const m = dateKey(sale.soldAt).slice(0, 7);
        if (!byMonth.has(m)) byMonth.set(m, []);
        byMonth.get(m).push(sale);
      }
      let cortes = readJson('cortes.json');
      for (const [month, moving] of byMonth) {
        const archiveFile = `archivo/ventas-${month}.json`;
        const hadArchive = fs.existsSync(path.join(DATA_DIR, archiveFile));
        const archive = hadArchive ? readJson(archiveFile) : [];
        const ids = new Set(archive.map((x) => x.id));
        for (const sale of moving) if (!ids.has(sale.id)) archive.push(sale);
        writeJson(archiveFile, archive);
        const fresh = buildCorte(month, archive);
        const existing = cortes.find((c) => c.month === month);
        const corte = !hadArchive && existing ? mergeCorte(existing, fresh) : fresh;
        cortes = cortes.filter((c) => c.month !== month);
        cortes.push(corte);
      }
      cortes.sort((a, b) => a.month.localeCompare(b.month));
      // Orden seguro: primero el archivo y el corte, al final se quitan las ventas de sales.json.
      writeJson('cortes.json', cortes);
      writeJson('sales.json', sales.filter((sale) => dateKey(sale.soldAt).slice(0, 7) >= current));
      console.log(`Corte mensual: ${old.length} venta(s) de meses anteriores archivadas.`);
    }
    closedCheckMonth = current;
  } catch (err) {
    console.error('No se pudo hacer el corte mensual:', err.message);
  }
}

function liveCorte(month) {
  const sales = readJson('sales.json').filter((sale) => dateKey(sale.soldAt).slice(0, 7) === month);
  return buildCorte(month, sales);
}

app.get('/api/reportes/meses', (_req, res) => {
  ensureMonthsClosed();
  const current = currentMonthKey();
  const list = readJson('cortes.json')
    .filter((c) => c.month !== current)
    .map((c) => ({ month: c.month, ...c.totals, closed: true }));
  list.push({ month: current, ...liveCorte(current).totals, closed: false });
  list.sort((a, b) => a.month.localeCompare(b.month));
  res.json(list);
});

app.get('/api/reportes/mes', (req, res) => {
  ensureMonthsClosed();
  const current = currentMonthKey();
  const month = String(req.query.month || current);
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ error: 'El mes debe tener el formato AAAA-MM' });
  }
  if (month === current) return res.json({ ...liveCorte(current), closed: false });
  const corte = readJson('cortes.json').find((c) => c.month === month);
  if (!corte) return res.status(404).json({ error: 'No hay datos de ese mes' });
  res.json({ ...corte, closed: true });
});

app.get('/api/stats', (_req, res) => {
  ensureMonthsClosed();
  const items = readJson('items.json');
  const sales = readJson('sales.json');

  const inventoryValue = items.reduce(
    (s, i) => s + (i.wholesalePrice ?? 0) * i.quantity,
    0
  );
  const retailValue = items.reduce((s, i) => s + (i.srp ?? 0) * i.quantity, 0);
  const totalUnits = items.reduce((s, i) => s + i.quantity, 0);
  const threshold = (i) => i.lowStockThreshold ?? LOW_STOCK_DEFAULT;
  const lowStock = items.filter((i) => i.quantity > 0 && i.quantity <= threshold(i));
  const outOfStock = items.filter((i) => i.quantity <= 0);

  const totalRevenue = sales.reduce((s, sale) => s + sale.subtotal, 0);
  const totalProfit = sales.reduce((s, sale) => s + sale.totalProfit, 0);
  const totalSales = sales.length;

  res.json({
    inventoryValue,
    retailValue,
    totalUnits,
    itemCount: items.length,
    lowStock,
    outOfStock,
    totalRevenue,
    totalProfit,
    totalSales,
  });
});

// --- Export ---

app.get('/api/export/inventory.csv', (_req, res) => {
  const items = readJson('items.json');
  const headers = ['name', 'sku', 'category', 'unit', 'quantity', 'wholesale', 'srp', 'low_stock'];
  const rows = items.map((i) => ({
    name: i.name,
    sku: i.sku || '',
    category: i.category || '',
    unit: normalizeUnit(i.unit),
    quantity: i.quantity,
    wholesale: i.wholesalePrice ?? '',
    srp: i.srp ?? '',
    low_stock: i.lowStockThreshold ?? LOW_STOCK_DEFAULT,
  }));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="inventory.csv"');
  res.send(toCsv(headers, rows));
});

app.get('/api/export/sales.csv', (_req, res) => {
  const sales = readJson('sales.json');
  sales.sort((a, b) => new Date(b.soldAt) - new Date(a.soldAt));
  const headers = [
    'sold_at', 'buyer_name', 'reference_number', 'payment_method',
    'item_name', 'quantity', 'unit', 'unit_price', 'line_total', 'line_profit',
    'sale_subtotal', 'sale_profit', 'notes',
  ];
  const rows = [];
  for (const sale of sales) {
    for (const line of sale.lineItems) {
      rows.push({
        sold_at: sale.soldAt,
        buyer_name: sale.buyerName,
        reference_number: sale.referenceNumber,
        payment_method: sale.paymentMethod,
        item_name: line.itemName,
        quantity: line.quantity,
        unit: normalizeUnit(line.unit),
        unit_price: line.unitPrice,
        line_total: line.lineTotal,
        line_profit: line.lineProfit,
        sale_subtotal: sale.subtotal,
        sale_profit: sale.totalProfit,
        notes: sale.notes || '',
      });
    }
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sales.csv"');
  res.send(toCsv(headers, rows));
});

const BACKUP_FILES = [
  'items.json',
  'sales.json',
  'cortes.json',
  'restocks.json',
];

app.get('/api/export/backup.json', (_req, res) => {
  const date = new Date().toISOString().slice(0, 10);
  const files = {
    'items.json': readJson('items.json'),
    'sales.json': readJson('sales.json'),
    'cortes.json': readJson('cortes.json'),
    'restocks.json': readJson('restocks.json'),
  };
  const backup = {
    exportedAt: new Date().toISOString(),
    version: 1,
    files,
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${shopConfig.backupFilePrefix}-${date}.json"`
  );
  res.send(JSON.stringify(backup, null, 2) + '\n');
});

app.post('/api/import/backup', (req, res) => {
  const { files } = req.body;
  if (!files || typeof files !== 'object') {
    return res.status(400).json({ error: 'El respaldo debe incluir un objeto files' });
  }

  const restored = [];
  for (const name of BACKUP_FILES) {
    if (files[name] === undefined) continue;
    if (!Array.isArray(files[name])) {
      return res.status(400).json({ error: `${name} debe ser un arreglo JSON` });
    }
    writeJson(name, files[name]);
    restored.push(name);
  }

  if (restored.length === 0) {
    return res.status(400).json({ error: 'El respaldo no contiene archivos de datos reconocidos' });
  }

  res.json({ ok: true, restored });
});

ensureMonthsClosed();

const server = app.listen(PORT, () => {
  console.log(`${shopConfig.shopName} running on port ${PORT}`);
  console.log(`Data folder: ${DATA_DIR}`);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`El puerto ${PORT} ya está en uso. Cierra la otra ventana donde corre el sistema,`);
    console.error('o usa otro puerto (en CMD: set PORT=3849 && npm.cmd start).');
    process.exit(1);
  }
  throw err;
});
