const API = '/api';

let items = [];
let sales = [];
let saleLines = [];
let shopConfig = null;

function cfg() {
  return shopConfig || {
    currency: { symbol: '$', locale: 'es-MX' },
    locale: 'es-MX',
    defaultLowStockThreshold: 5,
    labels: { defaultCategory: 'Otros' },
  };
}

function fmt(n) {
  const { symbol, locale } = cfg().currency;
  return n == null || Number.isNaN(n)
    ? '—'
    : symbol + Number(n).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Unidades: la existencia se guarda en la unidad base (pza, kg o L).
// En kg y L se puede vender en la subunidad (g, ml).
const UNITS = {
  pza: { label: 'pza', per: 'por pieza', sub: null },
  kg: { label: 'kg', per: 'por kilo', sub: { label: 'g', factor: 1000 } },
  l: { label: 'L', per: 'por litro', sub: { label: 'ml', factor: 1000 } },
};

function unitOf(item) {
  return UNITS[item?.unit] ? item.unit : 'pza';
}

function fmtNum(n) {
  return Number(n).toLocaleString(cfg().locale, { maximumFractionDigits: 3 });
}

// 0.35 kg -> "350 g"; 20 kg -> "20 kg"; 10 pza -> "10 pza"
function fmtQtyUnit(q, unitKey) {
  const U = UNITS[UNITS[unitKey] ? unitKey : 'pza'];
  if (U.sub && q > 0 && q < 1) return `${fmtNum(q * U.sub.factor)} ${U.sub.label}`;
  return `${fmtNum(q)} ${U.label}`;
}

function fmtQty(item, q = item.quantity) {
  return fmtQtyUnit(q, unitOf(item));
}

function fmtPrice(item, n) {
  const key = unitOf(item);
  return fmt(n) + (key === 'pza' ? '' : ` / ${UNITS[key].label}`);
}

function fmtDate(iso) {
  return new Date(iso).toLocaleString(cfg().locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

async function loadShopConfig() {
  shopConfig = await api('/config');
  document.title = `${shopConfig.shopName} — ${shopConfig.shopTagline}`;
  document.getElementById('shop-title').textContent = shopConfig.shopName;

  updateDialogUnitLabels();

  const categoryInput = document.getElementById('item-category-input');
  if (categoryInput) categoryInput.placeholder = shopConfig.labels.categoryPlaceholder;

  const lowStockInput = document.getElementById('item-low-stock-input');
  if (lowStockInput) lowStockInput.value = shopConfig.defaultLowStockThreshold;

  const csvSample = document.getElementById('csv-sample');
  if (csvSample) csvSample.textContent = shopConfig.sampleCsv;

  const refInput = document.getElementById('payment-ref-input');
  if (refInput) refInput.placeholder = shopConfig.paymentReferencePlaceholder;

  renderPaymentMethodSelect();
}

async function api(path, options = {}) {
  const res = await fetch(API + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  clearTimeout(el._t);
  if (!msg) {
    el.textContent = '';
    el.classList.add('hidden');
    el.classList.remove('error');
    return;
  }
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  el._t = setTimeout(() => {
    el.textContent = '';
    el.classList.add('hidden');
    el.classList.remove('error');
  }, 3500);
}

function renderPaymentMethodSelect() {
  const select = document.getElementById('payment-method-select');
  if (!select || !shopConfig) return;
  const methods = shopConfig.paymentMethods || [];
  select.innerHTML = methods
    .map(
      (m) =>
        `<option value="${escapeHtml(m.value)}"${m.value === shopConfig.defaultPaymentMethod ? ' selected' : ''}>${escapeHtml(m.label)}</option>`
    )
    .join('');
}

function showView(name) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
  document.getElementById('view-' + name).classList.add('active');
  document.querySelector(`[data-view="${name}"]`).classList.add('active');
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    showView(btn.dataset.view);
    refreshCurrentView(btn.dataset.view);
  });
});

async function refreshCurrentView(view) {
  if (view === 'dashboard') await loadDashboard();
  if (view === 'inventory') await loadInventory();
  if (view === 'sale') await loadSaleForm();
  if (view === 'sales') await loadSales();
}

async function loadItems() {
  items = await api('/items');
  return items;
}

document.getElementById('btn-restore-backup').addEventListener('click', () => {
  document.getElementById('backup-file-input').click();
});

document.getElementById('backup-file-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;

  try {
    const text = await file.text();
    const backup = JSON.parse(text);
    if (!backup.files || typeof backup.files !== 'object') {
      throw new Error('Archivo de respaldo inválido — falta el objeto files');
    }
    const names = Object.keys(backup.files).join(', ');
    if (!confirm(`¿Restaurar el respaldo del ${backup.exportedAt || 'fecha desconocida'}?\n\nArchivos: ${names}\n\nEsto reemplaza los datos actuales.`)) {
      return;
    }
    const result = await api('/import/backup', {
      method: 'POST',
      body: JSON.stringify({ files: backup.files }),
    });
    toast(`Restaurado: ${result.restored.join(', ')}`);
    await loadDashboard();
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------------------------------------------------------------
// Gráficas del Resumen (SVG dibujado aquí mismo: no necesita internet)
// ---------------------------------------------------------------
let reportMonth = '';
let monthsList = [];
let monthReport = null;

function niceMax(v) {
  if (v <= 0) return 10;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp;
}

function fmtShort(n) {
  const sym = cfg().currency.symbol;
  if (Math.abs(n) >= 1000) {
    return `${sym}${(n / 1000).toLocaleString(cfg().locale, { maximumFractionDigits: 1 })}k`;
  }
  return `${sym}${Math.round(n).toLocaleString(cfg().locale)}`;
}

function monthLabel(key, opts = { month: 'long', year: 'numeric' }) {
  const [y, m] = key.split('-').map(Number);
  const text = new Date(y, m - 1, 1).toLocaleDateString(cfg().locale, opts);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function chartScale(values) {
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const max = niceMax(hi);
  const min = lo < 0 ? -niceMax(-lo) : 0;
  return { min, max };
}

function chartGrid(W, H, L, R, T, B, scale) {
  let out = '';
  for (let k = 0; k <= 4; k++) {
    const v = scale.min + ((scale.max - scale.min) * k) / 4;
    const y = T + (H - T - B) * (1 - k / 4);
    out += `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/>`;
    out += `<text class="axis-label" x="${L - 6}" y="${y + 4}" text-anchor="end">${fmtShort(v)}</text>`;
  }
  return out;
}

function lineChartSvg(el, labels, series, tips) {
  const W = Math.max(300, el.clientWidth || 640);
  const H = 260, L = 48, R = 12, T = 12, B = 28;
  const n = labels.length;
  const scale = chartScale(series.flatMap((s) => s.values));
  const x = (i) => L + (n <= 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1));
  const y = (v) => T + (H - T - B) * (1 - (v - scale.min) / (scale.max - scale.min));
  const step = Math.ceil(n / Math.max(4, Math.floor((W - L - R) / 38)));
  let svg = chartGrid(W, H, L, R, T, B, scale);
  labels.forEach((lab, i) => {
    if (i % step === 0 || i === n - 1) {
      svg += `<text class="axis-label" x="${x(i)}" y="${H - 8}" text-anchor="middle">${lab}</text>`;
    }
  });
  const base = y(Math.max(scale.min, 0));
  series.forEach((s, si) => {
    const pts = s.values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
    if (si === 0 && n > 1) {
      svg += `<polygon class="area ${s.cls}" points="${x(0).toFixed(1)},${base} ${pts.join(' ')} ${x(n - 1).toFixed(1)},${base}"/>`;
    }
    svg += `<polyline class="line ${s.cls}" points="${pts.join(' ')}"/>`;
    s.values.forEach((v, i) => {
      if (v !== 0) svg += `<circle class="dot ${s.cls}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3.5"/>`;
    });
  });
  const colW = n <= 1 ? W - L - R : (W - L - R) / (n - 1);
  tips.forEach((tip, i) => {
    svg += `<rect class="hit" x="${(x(i) - colW / 2).toFixed(1)}" y="${T}" width="${colW.toFixed(1)}" height="${H - T - B}"><title>${escapeHtml(tip)}</title></rect>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfica de ventas y ganancia por día">${svg}</svg>`;
}

function barChartSvg(el, labels, series, tips) {
  const W = Math.max(300, el.clientWidth || 640);
  const H = 240, L = 48, R = 12, T = 12, B = 28;
  const n = labels.length;
  const scale = chartScale(series.flatMap((s) => s.values));
  const y = (v) => T + (H - T - B) * (1 - (v - scale.min) / (scale.max - scale.min));
  const slot = (W - L - R) / n;
  const barW = Math.min(34, (slot * 0.8) / series.length);
  const zero = y(0);
  let svg = chartGrid(W, H, L, R, T, B, scale);
  labels.forEach((lab, i) => {
    const cx = L + slot * i + slot / 2;
    svg += `<text class="axis-label" x="${cx}" y="${H - 8}" text-anchor="middle">${lab}</text>`;
    series.forEach((s, si) => {
      const v = s.values[i];
      const bx = cx - (barW * series.length) / 2 + si * barW;
      const by = Math.min(y(v), zero);
      const bh = Math.max(1, Math.abs(y(v) - zero));
      svg += `<rect class="bar ${s.cls}" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${(barW - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="2"/>`;
    });
    svg += `<rect class="hit" x="${(L + slot * i).toFixed(1)}" y="${T}" width="${slot.toFixed(1)}" height="${H - T - B}"><title>${escapeHtml(tips[i])}</title></rect>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfica de ventas y ganancia por mes">${svg}</svg>`;
}

function renderMonthReport() {
  const r = monthReport;
  if (!r) return;
  const [y, m] = r.month.split('-').map(Number);
  const cur = !r.closed;
  const daysInMonth = new Date(y, m, 0).getDate();
  const lastDay = cur ? Math.min(daysInMonth, new Date().getDate()) : daysInMonth;
  const byDate = new Map(r.days.map((d) => [d.date, d]));
  const labels = [], revenue = [], profit = [], tips = [];
  for (let d = 1; d <= lastDay; d++) {
    const key = `${r.month}-${String(d).padStart(2, '0')}`;
    const row = byDate.get(key);
    labels.push(String(d));
    revenue.push(row ? row.revenue : 0);
    profit.push(row ? row.profit : 0);
    const nice = new Date(y, m - 1, d).toLocaleDateString(cfg().locale, { weekday: 'short', day: 'numeric', month: 'short' });
    tips.push(row ? `${nice}: ventas ${fmt(row.revenue)} · ganancia ${fmt(row.profit)} · ${row.sales} venta(s)` : `${nice}: sin ventas`);
  }

  const best = r.days.reduce((a, d) => (!a || d.revenue > a.revenue ? d : a), null);
  document.getElementById('month-stats').innerHTML = `
    <div class="stat-card"><div class="label">Ventas</div><div class="value">${r.totals.sales}</div></div>
    <div class="stat-card"><div class="label">Ingresos</div><div class="value">${fmt(r.totals.revenue)}</div></div>
    <div class="stat-card"><div class="label">Ganancia</div><div class="value">${fmt(r.totals.profit)}</div></div>
    <div class="stat-card"><div class="label">Mejor día</div><div class="value">${best ? fmt(best.revenue) : '—'}</div>${best ? `<div class="meta">${new Date(best.date + 'T00:00:00').toLocaleDateString(cfg().locale, { day: 'numeric', month: 'long' })}</div>` : ''}</div>`;

  const chart = document.getElementById('chart-daily');
  if (r.totals.sales === 0) {
    chart.innerHTML = '<div class="chart-empty">Aún no hay ventas en este mes.</div>';
  } else {
    lineChartSvg(chart, labels, [{ values: revenue, cls: 's-revenue' }, { values: profit, cls: 's-profit' }], tips);
  }

  const top = document.getElementById('month-top');
  top.innerHTML = r.products.length === 0
    ? '<p class="hint">Sin ventas todavía.</p>'
    : r.products.slice(0, 5).map((p, i) =>
        `<div class="item-row"><span>${i + 1}. ${escapeHtml(p.name)} <span class="meta">${fmtQtyUnit(p.quantity, p.unit)}</span></span><span>${fmt(p.revenue)} <span class="meta">ganancia ${fmt(p.profit)}</span></span></div>`
      ).join('');
}

function renderMonthsChart() {
  const el = document.getElementById('chart-months');
  const list = monthsList.slice(-12);
  if (list.every((m) => m.sales === 0)) {
    el.innerHTML = '<div class="chart-empty">Aún no hay ventas registradas.</div>';
    return;
  }
  const labels = list.map((m) => monthLabel(m.month, { month: 'short', year: '2-digit' }));
  const tips = list.map((m) => `${monthLabel(m.month)}${m.closed ? '' : ' (en curso)'}: ventas ${fmt(m.revenue)} · ganancia ${fmt(m.profit)} · ${m.sales} venta(s)`);
  barChartSvg(el, labels, [{ values: list.map((m) => m.revenue), cls: 's-revenue' }, { values: list.map((m) => m.profit), cls: 's-profit' }], tips);
}

async function loadMonthReport() {
  monthReport = await api(`/reportes/mes?month=${encodeURIComponent(reportMonth)}`);
  renderMonthReport();
}

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (document.getElementById('view-dashboard').classList.contains('active')) {
      renderMonthReport();
      renderMonthsChart();
    }
  }, 150);
});

document.getElementById('report-month').addEventListener('change', async (e) => {
  reportMonth = e.target.value;
  await loadMonthReport();
});

async function loadDashboard() {
  const stats = await api('/stats');
  const grid = document.getElementById('stats-grid');
  grid.innerHTML = `
    <div class="stat-card"><div class="label">Productos</div><div class="value">${stats.itemCount}</div></div>
    <div class="stat-card"><div class="label">Valor del inventario (costo)</div><div class="value">${fmt(stats.inventoryValue)}</div></div>
    <div class="stat-card"><div class="label">Valor del inventario (venta)</div><div class="value">${fmt(stats.retailValue)}</div></div>
  `;

  monthsList = await api('/reportes/meses');
  const currentKey = monthsList.find((m) => !m.closed).month;
  if (!reportMonth || !monthsList.some((m) => m.month === reportMonth)) reportMonth = currentKey;
  document.getElementById('report-month').innerHTML = [...monthsList]
    .reverse()
    .map((m) => `<option value="${m.month}"${m.month === reportMonth ? ' selected' : ''}>${monthLabel(m.month)}${m.closed ? '' : ' (en curso)'}</option>`)
    .join('');
  await loadMonthReport();
  renderMonthsChart();

  const lowList = document.getElementById('low-stock-list');
  const low = [...stats.lowStock, ...stats.outOfStock];
  if (low.length === 0) {
    lowList.innerHTML = '<p class="hint">Todos los productos tienen existencia suficiente.</p>';
  } else {
    lowList.innerHTML = low
      .map(
        (i) =>
          `<div class="item-row"><span>${escapeHtml(i.name)}${i.sku ? ` <span class="meta">(${escapeHtml(i.sku)})</span>` : ''}</span><span class="${i.quantity <= 0 ? 'qty-zero' : 'qty-low'}">quedan ${fmtQty(i)}</span></div>`
      )
      .join('');
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isLowStock(item) {
  const threshold = item.lowStockThreshold ?? cfg().defaultLowStockThreshold;
  return item.quantity > 0 && item.quantity <= threshold;
}

function qtyClass(item) {
  if (item.quantity <= 0) return 'qty-zero';
  if (isLowStock(item)) return 'qty-low';
  return '';
}
function marginPct(wholesale, srp) {
  if (wholesale == null || srp == null || wholesale === 0) return '—';
  return (((srp - wholesale) / wholesale) * 100).toFixed(0) + '%';
}

async function loadInventory() {
  await loadItems();
  renderInventoryTable(document.getElementById('inventory-search').value);
}

function renderInventoryTable(filter = '') {
  const q = filter.toLowerCase();
  const filtered = items.filter(
    (i) =>
      i.name.toLowerCase().includes(q) ||
      (i.sku || '').toLowerCase().includes(q) ||
      (i.category || '').toLowerCase().includes(q)
  );

  const tbody = document.querySelector('#inventory-table tbody');
  tbody.innerHTML = filtered
    .map(
      (i) => `
    <tr>
      <td data-label="Código">${escapeHtml(i.sku || '—')}</td>
      <td data-label="Producto">${escapeHtml(i.name)}</td>
      <td data-label="Categoría">${escapeHtml(i.category || '—')}</td>
      <td class="${qtyClass(i)}" data-label="Cant.">${fmtQty(i)}</td>
      <td data-label="Costo">${fmtPrice(i, i.wholesalePrice)}</td>
      <td data-label="Precio">${fmtPrice(i, i.srp)}</td>
      <td data-label="Margen">${marginPct(i.wholesalePrice, i.srp)}</td>
      <td class="inventory-actions" data-label="Acciones">
        <button class="icon-btn" data-edit="${i.id}">Editar</button>
        <button class="icon-btn" data-delete="${i.id}">Eliminar</button>
      </td>
    </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', () => openItemDialog(btn.dataset.edit));
  });
  tbody.querySelectorAll('[data-delete]').forEach((btn) => {
    btn.addEventListener('click', () => deleteItem(btn.dataset.delete));
  });
}

document.getElementById('inventory-search').addEventListener('input', (e) => {
  renderInventoryTable(e.target.value);
});

// Item dialog
const itemDialog = document.getElementById('item-dialog');
const itemForm = document.getElementById('item-form');

document.getElementById('btn-add-item').addEventListener('click', () => openItemDialog(null));
document.getElementById('item-cancel').addEventListener('click', () => itemDialog.close());

function openItemDialog(id) {
  itemForm.reset();
  itemForm.id.value = id || '';
  document.getElementById('item-unit').value = id ? unitOf(items.find((i) => i.id === id)) : 'pza';
  document.getElementById('item-dialog-title').textContent = id ? 'Editar producto' : 'Agregar producto';

  if (id) {
    const item = items.find((i) => i.id === id);
    if (item) {
      itemForm.name.value = item.name;
      itemForm.sku.value = item.sku || '';
      itemForm.category.value = item.category || '';
      itemForm.quantity.value = item.quantity;
      itemForm.lowStockThreshold.value = item.lowStockThreshold ?? cfg().defaultLowStockThreshold;
      itemForm.wholesalePrice.value = item.wholesalePrice ?? '';
      itemForm.srp.value = item.srp ?? '';
    }
  }
  updateDialogUnitLabels();
  itemDialog.showModal();
}

function updateDialogUnitLabels() {
  const key = document.getElementById('item-unit')?.value || 'pza';
  const U = UNITS[key] || UNITS.pza;
  const sym = cfg().currency.symbol;
  const labels = cfg().labels;
  const set = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  set('label-wholesale', `${labels.wholesalePrice || 'Costo'} ${U.per} (${sym})`);
  set('label-retail', `${labels.retailPrice || 'Precio de venta'} ${U.per} (${sym})`);
  set('label-quantity', key === 'pza' ? 'Cantidad en existencia (piezas)' : `Existencia (en ${U.label})`);
  set('label-low-stock', key === 'pza' ? 'Avisar cuando queden' : `Avisar cuando queden (${U.label})`);
}

// Si pagaste un total por toda la compra, calcula el costo por unidad.
function recalcCostFromTotal() {
  const total = Number(document.getElementById('item-total-paid').value);
  const qty = Number(itemForm.elements.quantity.value);
  if (total > 0 && qty > 0) itemForm.elements.wholesalePrice.value = Math.round((total / qty) * 100) / 100;
}

document.getElementById('item-unit').addEventListener('change', updateDialogUnitLabels);
document.getElementById('item-total-paid').addEventListener('input', recalcCostFromTotal);
itemForm.elements.quantity.addEventListener('input', recalcCostFromTotal);

itemForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(itemForm);
  const body = {
    name: fd.get('name'),
    sku: fd.get('sku') || null,
    category: fd.get('category') || null,
    unit: fd.get('unit') || 'pza',
    quantity: Number(fd.get('quantity')) || 0,
    lowStockThreshold: Number(fd.get('lowStockThreshold')) || cfg().defaultLowStockThreshold,
    wholesalePrice: fd.get('wholesalePrice') === '' ? null : Number(fd.get('wholesalePrice')),
    srp: fd.get('srp') === '' ? null : Number(fd.get('srp')),
  };

  try {
    if (fd.get('id')) {
      await api('/items/' + fd.get('id'), { method: 'PUT', body: JSON.stringify(body) });
      toast('Producto actualizado');
    } else {
      await api('/items', { method: 'POST', body: JSON.stringify(body) });
      toast('Producto creado');
    }
    itemDialog.close();
    await loadInventory();
  } catch (err) {
    toast(err.message, true);
  }
});

async function deleteItem(id) {
  const item = items.find((i) => i.id === id);
  if (!confirm(`¿Eliminar "${item?.name}"?`)) return;
  try {
    await api('/items/' + id, { method: 'DELETE' });
    toast('Producto eliminado');
    await loadInventory();
  } catch (err) {
    toast(err.message, true);
  }
}

// CSV import
document.getElementById('btn-import').addEventListener('click', async () => {
  const csv = document.getElementById('csv-input').value;
  const resultEl = document.getElementById('import-result');
  resultEl.className = 'result';

  try {
    const result = await api('/import/csv', { method: 'POST', body: JSON.stringify({ csv }) });
    resultEl.classList.add('success');
    resultEl.innerHTML = `
      <strong>Importación completa</strong><br>
      Se crearon ${result.created} producto(s) nuevo(s) y se actualizaron ${result.updated} existente(s).<br>
      <ul>${result.rows.map((r) => `<li>${r.action === 'created' ? 'creado' : 'actualizado'}: ${escapeHtml(r.name)} (+${r.quantityAdded})</li>`).join('')}</ul>
    `;
    document.getElementById('csv-input').value = '';
    toast('CSV importado');
  } catch (err) {
    resultEl.classList.add('error');
    resultEl.textContent = err.message;
    toast(err.message, true);
  }
});

// Sale form
async function loadSaleForm() {
  await loadItems();
  saleLines = [];
  document.getElementById('sale-form').reset();
  renderSaleLines();
}

function filterPickerItems(query, { inStockOnly = false } = {}) {
  const q = query.toLowerCase().trim();
  let list = inStockOnly ? items.filter((i) => i.quantity > 0) : items;
  if (!q) return list;
  return list.filter(
    (i) =>
      i.name.toLowerCase().includes(q) ||
      (i.sku || '').toLowerCase().includes(q) ||
      (i.category || '').toLowerCase().includes(q)
  );
}

function pickerDisplayName(itemId, { inStockOnly = false } = {}) {
  const item = items.find((i) => i.id === itemId);
  if (!item) return '';
  let label = item.name;
  if (item.sku) label += ` [${item.sku}]`;
  if (inStockOnly) label += ` (${fmtQty(item)} @ ${fmtPrice(item, item.srp)})`;
  return label;
}

function renderItemPicker(selectedId, { inStockOnly = false } = {}) {
  const display = selectedId ? pickerDisplayName(selectedId, { inStockOnly }) : '';
  return `
    <div class="item-picker"
      data-selected-id="${escapeHtml(selectedId || '')}"
      data-picker-mode="${inStockOnly ? 'stock' : 'all'}">
      <input type="text" class="item-picker-input" value="${escapeHtml(display)}" placeholder="Buscar productos…" autocomplete="off" spellcheck="false">
      <div class="item-picker-menu hidden" role="listbox"></div>
    </div>`;
}

function populatePickerMenu(picker, query = '') {
  const menu = picker.querySelector('.item-picker-menu');
  const inStockOnly = picker.dataset.pickerMode === 'stock';
  const filtered = filterPickerItems(query, { inStockOnly });
  let html = filtered
    .map(
      (i) => `
      <button type="button" class="item-picker-option" data-id="${i.id}">
        <span class="item-picker-name">${escapeHtml(i.name)}</span>
        <span class="item-picker-meta">${[
          i.sku ? escapeHtml(i.sku) : '',
          i.category ? escapeHtml(i.category) : '',
          inStockOnly ? `${fmtQty(i)} @ ${fmtPrice(i, i.srp)}` : fmtPrice(i, i.srp),
        ]
          .filter(Boolean)
          .join(' · ')}</span>
      </button>`
    )
    .join('');

  if (!html) {
    html = '<div class="item-picker-empty">No se encontraron productos</div>';
  }

  menu.innerHTML = html;
  menu.classList.remove('hidden');
}

function closeAllItemPickers() {
  document.querySelectorAll('.item-picker-menu').forEach((m) => m.classList.add('hidden'));
}

function resetPickerInput(picker) {
  const input = picker.querySelector('.item-picker-input');
  const id = picker.dataset.selectedId;
  const inStockOnly = picker.dataset.pickerMode === 'stock';
  input.value = id ? pickerDisplayName(id, { inStockOnly }) : '';
}

function selectPickerItem(picker, itemId) {
  picker.dataset.selectedId = itemId;
  resetPickerInput(picker);
  closeAllItemPickers();
  picker.dispatchEvent(new CustomEvent('itempick', { bubbles: true, detail: { itemId } }));
}

function openPickerFor(input) {
  const picker = input.closest('.item-picker');
  closeAllItemPickers();
  const currentLabel = pickerDisplayName(picker.dataset.selectedId, {
    inStockOnly: picker.dataset.pickerMode === 'stock',
  });
  const query = input.value === currentLabel ? '' : input.value;
  populatePickerMenu(picker, query);
}

document.addEventListener('focusin', (e) => {
  if (!e.target.classList.contains('item-picker-input')) return;
  openPickerFor(e.target);
});

document.addEventListener('input', (e) => {
  if (!e.target.classList.contains('item-picker-input')) return;
  populatePickerMenu(e.target.closest('.item-picker'), e.target.value);
});

document.addEventListener('click', (e) => {
  const option = e.target.closest('.item-picker-option');
  if (option) {
    selectPickerItem(option.closest('.item-picker'), option.dataset.id);
    return;
  }
  const input = e.target.closest('.item-picker-input');
  if (input) {
    // Si el campo ya tenía el cursor, el menú no se reabría al hacer clic.
    if (input.closest('.item-picker').querySelector('.item-picker-menu').classList.contains('hidden')) {
      openPickerFor(input);
    }
    return;
  }
  if (!e.target.closest('.item-picker')) {
    closeAllItemPickers();
  }
});

document.addEventListener('focusout', (e) => {
  if (!e.target.classList.contains('item-picker-input')) return;
  const picker = e.target.closest('.item-picker');
  setTimeout(() => {
    if (!picker.contains(document.activeElement)) {
      resetPickerInput(picker);
      // Si el cursor pasó a otro buscador de productos, ese buscador maneja su propio menú.
      if (!document.activeElement?.classList.contains('item-picker-input')) closeAllItemPickers();
    }
  }, 150);
});

function renderLineCell(label, controlHtml, { note = '' } = {}) {
  return `
    <div class="line-cell">
      <span class="line-label">${label}</span>
      <div class="line-control">
        ${controlHtml}
        ${note}
      </div>
    </div>`;
}

function lineTotal(line) {
  return Math.round((line.unitPrice || 0) * (line.quantity || 0) * 100) / 100;
}

// Cantidad tal como se muestra en el campo (kg o g, L o ml)
function displayQty(line, unitKey) {
  const U = UNITS[unitKey];
  if (line.entryUnit === 'sub' && U.sub) return Math.round(line.quantity * U.sub.factor * 1000) / 1000;
  return line.quantity;
}

function renderSaleLines() {
  const container = document.getElementById('sale-lines');
  if (saleLines.length === 0) {
    container.innerHTML = '<p class="hint">Agrega productos a esta venta.</p>';
    updateSaleSummary();
    return;
  }

  const spacer = '<span class="line-note line-note-spacer" aria-hidden="true">&nbsp;</span>';

  container.innerHTML = saleLines
    .map((line, idx) => {
      const item = items.find((i) => i.id === line.itemId);
      const key = unitOf(item);
      const U = UNITS[key];
      const weighed = Boolean(U.sub);
      const unitSelect = weighed
        ? `<select data-field="entryUnit" class="line-input">
             <option value="base"${line.entryUnit !== 'sub' ? ' selected' : ''}>${U.label}</option>
             <option value="sub"${line.entryUnit === 'sub' ? ' selected' : ''}>${U.sub.label}</option>
           </select>`
        : '';
      const qtyControl = `<div class="qty-with-unit">
          <input type="number" min="0" step="${weighed ? 'any' : '1'}" data-field="quantity" class="line-input" value="${displayQty(line, key)}">
          ${unitSelect}
        </div>`;
      const stockNote = item ? `<span class="line-note">Hay ${escapeHtml(fmtQty(item))}</span>` : spacer;
      const priceLabel = weighed ? `Precio por ${U.label}` : 'Precio unitario';

      return `
    <div class="line-row sale-line" data-idx="${idx}">
      ${renderLineCell('Producto', renderItemPicker(line.itemId, { inStockOnly: true }), { note: spacer })}
      ${renderLineCell('Cantidad', qtyControl, { note: stockNote })}
      ${renderLineCell(priceLabel, `<input type="number" min="0" step="0.01" data-field="unitPrice" class="line-input" value="${line.unitPrice ?? ''}">`)}
      ${renderLineCell('Importe', `<input type="text" class="line-input" readonly data-total value="${fmt(lineTotal(line))}">`)}
      <div class="line-cell line-cell-action">
        <span class="line-label line-label-empty" aria-hidden="true">&nbsp;</span>
        <div class="line-control">
          <button type="button" class="icon-btn line-remove" data-remove>Quitar</button>
        </div>
      </div>
    </div>`;
    })
    .join('');

  updateSaleSummary();
}

function focusLastPicker(containerId) {
  // Se difiere para que el clic en "Agregar" no cierre el menú recién abierto.
  setTimeout(() => {
    const rows = document.querySelectorAll(`#${containerId} .line-row`);
    const input = rows[rows.length - 1]?.querySelector('.item-picker-input');
    if (input) input.focus();
  }, 0);
}

function handleSaleLineInput(e) {
  const row = e.target.closest('.sale-line');
  if (!row || !e.target.dataset.field) return;
  const line = saleLines[Number(row.dataset.idx)];
  if (!line) return;

  const item = items.find((i) => i.id === line.itemId);
  const key = unitOf(item);
  const U = UNITS[key];
  const field = e.target.dataset.field;

  if (field === 'entryUnit') {
    // Solo cambia cómo se muestra la cantidad (1 kg = 1000 g); la cantidad real no cambia.
    line.entryUnit = e.target.value;
    row.querySelector('[data-field="quantity"]').value = displayQty(line, key);
    return;
  }

  // Se actualiza sin volver a dibujar la fila, para no perder el cursor mientras se escribe.
  if (field === 'quantity') {
    const typed = Number(e.target.value) || 0;
    const factor = line.entryUnit === 'sub' && U.sub ? U.sub.factor : 1;
    line.quantity = Math.round((typed / factor) * 1000) / 1000;
  } else if (field === 'unitPrice') {
    line.unitPrice = Number(e.target.value) || 0;
  }
  row.querySelector('[data-total]').value = fmt(lineTotal(line));
  updateSaleSummary();
}

function handleSaleLineClick(e) {
  if (e.target.closest('[data-remove]')) {
    const row = e.target.closest('.sale-line');
    saleLines.splice(Number(row.dataset.idx), 1);
    renderSaleLines();
  }
}

function handleSaleLinePick(e) {
  const row = e.target.closest('.sale-line');
  if (!row) return;
  const idx = Number(row.dataset.idx);
  const line = saleLines[idx];
  if (!line) return;

  line.itemId = e.detail.itemId;
  const item = items.find((i) => i.id === e.detail.itemId);
  line.unitPrice = item?.srp ?? 0;
  line.quantity = 1;
  line.entryUnit = 'base';
  renderSaleLines();
}

document.getElementById('sale-lines').addEventListener('change', handleSaleLineInput);
document.getElementById('sale-lines').addEventListener('input', handleSaleLineInput);
document.getElementById('sale-lines').addEventListener('click', handleSaleLineClick);
document.getElementById('sale-lines').addEventListener('itempick', handleSaleLinePick);

function updateSaleSummary() {
  let subtotal = 0;
  let profit = 0;
  for (const line of saleLines) {
    if (!line.itemId) continue;
    const item = items.find((i) => i.id === line.itemId);
    const cost = item?.wholesalePrice ?? 0;
    subtotal += lineTotal(line);
    profit += ((line.unitPrice || 0) - cost) * (line.quantity || 0);
  }
  document.getElementById('sale-summary').innerHTML =
    saleLines.length === 0
      ? ''
      : `<strong>Subtotal:</strong> ${fmt(subtotal)} &nbsp;|&nbsp; <strong>Ganancia est.:</strong> ${fmt(profit)}`;
}

document.getElementById('btn-add-line').addEventListener('click', () => {
  if (items.filter((i) => i.quantity > 0).length === 0) {
    toast('No hay productos en existencia', true);
    return;
  }
  saleLines.push({
    itemId: '',
    quantity: 1,
    entryUnit: 'base',
    unitPrice: null,
  });
  renderSaleLines();
  focusLastPicker('sale-lines');
});

document.getElementById('btn-complete-sale').addEventListener('click', async () => {
  const form = document.getElementById('sale-form');
  if (!form.reportValidity()) return;
  if (saleLines.length === 0) {
    toast('Agrega al menos un producto', true);
    return;
  }
  if (saleLines.some((l) => !l.itemId)) {
    toast('Selecciona un producto en cada renglón', true);
    return;
  }
  if (saleLines.some((l) => !(l.quantity > 0))) {
    toast('La cantidad debe ser mayor a cero', true);
    return;
  }

  const fd = new FormData(form);
  const body = {
    buyerName: fd.get('buyerName'),
    referenceNumber: fd.get('referenceNumber'),
    paymentMethod: fd.get('paymentMethod'),
    notes: fd.get('notes'),
    lineItems: saleLines.map((l) => ({
      itemId: l.itemId,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
    })),
  };

  try {
    const sale = await api('/sales', { method: 'POST', body: JSON.stringify(body) });
    toast(`Venta registrada — ${fmt(sale.subtotal)}`);
    await loadSaleForm();
    showView('sales');
    document.querySelector('[data-view="sales"]').classList.add('active');
    await loadSales();
  } catch (err) {
    toast(err.message, true);
  }
});

// Sales log
function paymentLabel(value) {
  const m = (shopConfig?.paymentMethods || []).find((x) => x.value === value);
  return m ? m.label : value;
}

async function loadSales() {
  sales = await api('/sales');
  renderSales(document.getElementById('sales-search').value);
}

function saleLineText(l) {
  const unit = UNITS[l.unit] ? l.unit : 'pza';
  const price = fmt(l.unitPrice) + (unit === 'pza' ? '' : ` / ${UNITS[unit].label}`);
  const qty = unit === 'pza' ? `${fmtNum(l.quantity)}×` : `${fmtQtyUnit(l.quantity, unit)} de`;
  return `${qty} ${escapeHtml(l.itemName)} @ ${price} = ${fmt(l.lineTotal)}`;
}

function renderSales(filter = '') {
  const q = filter.toLowerCase();
  const filtered = sales.filter(
    (s) =>
      (s.buyerName || '').toLowerCase().includes(q) ||
      (s.referenceNumber || '').toLowerCase().includes(q) ||
      (s.notes || '').toLowerCase().includes(q)
  );

  const list = document.getElementById('sales-list');
  if (filtered.length === 0) {
    list.innerHTML = '<p class="hint">Aún no hay ventas.</p>';
    return;
  }

  list.innerHTML = filtered
    .map(
      (s) => `
    <article class="sale-card">
      <header>
        <div>
          <strong>${escapeHtml(s.buyerName || 'Venta de mostrador')}</strong>
          <div class="meta">${fmtDate(s.soldAt)} · ${escapeHtml(paymentLabel(s.paymentMethod))}${s.referenceNumber ? ` · Ref.: ${escapeHtml(s.referenceNumber)}` : ''}</div>
        </div>
        <div>
          <strong>${fmt(s.subtotal)}</strong>
          <div class="meta">Ganancia ${fmt(s.totalProfit)}</div>
        </div>
      </header>
      <ul>
        ${s.lineItems.map((l) => `<li>${saleLineText(l)}</li>`).join('')}
      </ul>
      ${s.notes ? `<p class="meta">${escapeHtml(s.notes)}</p>` : ''}
    </article>`
    )
    .join('');

}

document.getElementById('sales-search').addEventListener('input', (e) => {
  renderSales(e.target.value);
});

// Boot
(async () => {
  try {
    await loadShopConfig();
    await loadDashboard();
  } catch (err) {
    toast(err.message || 'No se pudo cargar la configuración de la tienda', true);
  }
})();
