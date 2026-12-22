const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
let satellite; try { satellite = require('satellite.js'); } catch {}
const zlib = require('zlib');
const crypto = require('crypto');
const sharp = require('sharp');
const PDFDocument = require('pdfkit');
const POLICY_DEFAULTS = require('./policy-defaults');
const { DATA_SOURCES, parseSource, identityKey } = require('./pc-datasources');
const icecat = require('./pc-icecat');
const vendor = require('./pc-vendor');
const partImages = require('./pc-images');

const gzipCache = new Map();

function gzipSend(req, res, statusCode, headers, body) {
  const acceptEnc = (req && req.headers && req.headers['accept-encoding']) || '';
  if (acceptEnc.includes('gzip')) {
    zlib.gzip(Buffer.from(body), { level: 6 }, (err, buf) => {
      if (err) { res.writeHead(statusCode, headers); res.end(body); return; }
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
      res.writeHead(statusCode, headers);
      res.end(buf);
    });
  } else {
    res.writeHead(statusCode, headers);
    res.end(body);
  }
}

const MAIN_PORT  = process.env.MAIN_PORT  || 8080;
const DISCOURSE_REDIRECT_PORT = process.env.DISCOURSE_REDIRECT_PORT || 8081;
const ADMIN_PORT = process.env.ADMIN_PORT || 8082;
const PORTAL_PORT = process.env.PORTAL_PORT || 8083;
const GAMES_PORT  = process.env.GAMES_PORT  || 8084;
const TOOLS_PORT  = process.env.TOOLS_PORT  || 8085;
const WEATHER_PORT = process.env.WEATHER_PORT || 8089;
const AI_GATEWAY_PORT = process.env.AI_GATEWAY_PORT || 8091;
// ── Customer-facing service suite (hub + apps), see CLAUDE.md ───────────────
const HUB_PORT      = process.env.HUB_PORT      || 8101;
const DRIVE_PORT    = process.env.DRIVE_PORT    || 8102;
const PHOTOS_PORT   = process.env.PHOTOS_PORT   || 8103;
const SKY_PORT      = process.env.SKY_PORT      || 8104;
const COVERAGE_PORT = process.env.COVERAGE_PORT || 8105;
const MAPS_PORT     = process.env.MAPS_PORT     || 8106;
const SOLAR_PORT    = process.env.SOLAR_PORT    || 8107;
const BEACON_PORT   = process.env.BEACON_PORT   || 8108;
const FIRE_PORT     = process.env.FIRE_PORT     || 8109;
const RADIO_PORT    = process.env.RADIO_PORT    || 8110;
const SWAP_PORT     = process.env.SWAP_PORT     || 8111;

const FORUM_PUBLIC_URL = process.env.FORUM_PUBLIC_URL || 'https://forum.outbackelectronics.com.au';
const DISCOURSE_CONNECT_SECRET = process.env.DISCOURSE_CONNECT_SECRET || '';

const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD_RAW = process.env.ADMIN_PASSWORD || '';
const SESSION_TTL_MS = 1000 * 60 * 60 * 8;
const RATE_WINDOW_MS = 1000 * 60 * 10;
const RATE_MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 1000 * 60 * 15;
const ADMIN_IP_ALLOWLIST = (process.env.ADMIN_IP_ALLOWLIST || '').split(',').map(v => v.trim()).filter(Boolean);

const PUBLIC_CSP = "default-src 'self'; " +
  "script-src 'self' 'unsafe-inline' " +
    "https://*.tawk.to https://embed.tawk.to " +
    "https://static.cloudflareinsights.com " +
    "https://cdn.jsdelivr.net; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://*.tawk.to https://cdn.jsdelivr.net; " +
  "img-src 'self' data: https:; " +
  "font-src 'self' data: https://fonts.gstatic.com https://*.tawk.to; " +
  "connect-src 'self' " +
    "https://portal.outbackelectronics.com.au " +
    "https://nominatim.openstreetmap.org " +
    "https://overpass-api.de " +
    "wss://*.tawk.to https://*.tawk.to https://va.tawk.to " +
    "https://cloudflareinsights.com; " +
  "frame-src 'self' https://www.openstreetmap.org https://*.tawk.to " +
    "https://www.google.com https://maps.google.com; " +
  "frame-ancestors 'none';";
const HSTS_VALUE = 'max-age=31536000; includeSubDomains';
const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';
const PUBLIC_RATE_WINDOW_MS = 1000 * 60 * 10;
const PUBLIC_RATE_LIMITS = { analytics: 120, checkout: 20, 'quote/request': 5, 'contact/quick-message': 5, 'register': 5, 'shipping/quote': 30, 'warranty/register': 10, 'forgot-password': 5, 'reset-password': 10, 'gift-card/apply': 10, 'gift-card/balance': 5, 'warranty/order-lookup': 10, 'cart/get': 20, 'cart/validate': 60, 'cart/activity': 60, 'weather_register': 3, 'stock-notify': 5, 'membership': 10, 'order-token': 30, 'bookings/request': 10, 'tutorials/view': 60, 'review/submit': 8, 'review/upload-photo': 20, 'public-chat': 20, 'sponsorship/enquire': 5, 'certificate/verify': 20, 'sign/view': 60, 'sign/submit': 10 };

fs.mkdirSync(path.join(__dirname, 'assets/uploads'), { recursive: true });
fs.mkdirSync(path.join(__dirname, 'assets/uploads/software'), { recursive: true });
fs.mkdirSync(path.join(__dirname, 'assets/uploads/software/.chunks'), { recursive: true });

const STRIPE_SECRET_KEY       = process.env.STRIPE_SECRET_KEY       || '';
const STRIPE_WEBHOOK_SECRET   = process.env.STRIPE_WEBHOOK_SECRET   || '';
const STRIPE_PUBLISHABLE_KEY  = process.env.STRIPE_PUBLISHABLE_KEY  || '';
const AUSPOST_API_KEY         = process.env.AUSPOST_API_KEY         || '';
const ORS_API_KEY            = process.env.ORS_API_KEY            || '';
const SITE_URL              = process.env.SITE_URL              || 'http://localhost:8080';
const ADMIN_URL             = process.env.ADMIN_URL             || (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)(:\d+)?/.test(SITE_URL) ? SITE_URL.replace(/(:\d+)?(\/|$)/, ':8082$2') : SITE_URL.replace(/^(https?:\/\/)/, '$1admin.'));

const SMTP_HOST    = process.env.SMTP_HOST    || '';
const SMTP_PORT    = parseInt(process.env.SMTP_PORT || '587', 10);
const SMTP_USER    = process.env.SMTP_USER    || '';
const SMTP_PASS    = process.env.SMTP_PASS    || '';
const NOTIFY_EMAIL = process.env.NOTIFY_EMAIL || SMTP_USER;

const ROLE_LEVELS = { owner: 4, manager: 3, technician: 2, staff: 1, seller: 1, pending: 0 };

const PORTAL_SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;
// Rate-limit counters are persisted so a process restart can't be used to
// reset login lockouts or public endpoint limits.
const RATE_LIMITS_DB_PATH = path.join(__dirname, 'rate-limits.db');
const { loginAttempts, publicRateCounts } = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(RATE_LIMITS_DB_PATH, 'utf8'));
    return {
      loginAttempts: new Map(Object.entries(raw.loginAttempts || {})),
      publicRateCounts: new Map(Object.entries(raw.publicRateCounts || {})),
    };
  } catch { return { loginAttempts: new Map(), publicRateCounts: new Map() }; }
})();
function saveRateLimitState() {
  try {
    atomicWriteFile(RATE_LIMITS_DB_PATH, JSON.stringify({
      loginAttempts: Object.fromEntries(loginAttempts),
      publicRateCounts: Object.fromEntries(publicRateCounts),
    }));
  } catch {}
}
const PRODUCTS_DB_PATH  = path.join(__dirname, 'products.db');
const SERVICES_DB_PATH  = path.join(__dirname, 'services.db');
const ORDERS_DB_PATH    = path.join(__dirname, 'orders.db');
const CUSTOMERS_DB_PATH = path.join(__dirname, 'customers.db');
const REPAIRS_DB_PATH   = path.join(__dirname, 'repairs.db');
const QUOTES_DB_PATH    = path.join(__dirname, 'quotes.db');
const HDD_REPORTS_DB_PATH = path.join(__dirname, 'hdd-reports.db');
const SAFETY_NOTICES_DB_PATH = path.join(__dirname, 'safety-notices.db');
const CUSTOMER_SIGS_DB_PATH = path.join(__dirname, 'customer-signatures.db');
const DEVICE_LOANS_DB_PATH = path.join(__dirname, 'device-loans.db');
const DEVICE_CERTS_DB_PATH = path.join(__dirname, 'device-certificates.db');
const PURCHASE_DECLS_DB_PATH = path.join(__dirname, 'purchase-declarations.db');
// PC builder: the parts library and saved builds share one file, they are only
// ever read and written together by the admin PC Builder section.
const PC_BUILDER_DB_PATH = path.join(__dirname, 'pc-builder.db');
// Category labels for quote line items. The full category and spec schema plus
// the compatibility rules live in pc-compat.js, which is browser-side ESM, so
// only the labels the server needs for quote text are mirrored here.
const PC_PART_CATEGORY_LABELS = {
  cpu: 'CPU', cooler: 'CPU Cooler', motherboard: 'Motherboard', ram: 'Memory',
  gpu: 'Graphics Card', storage: 'Storage', psu: 'Power Supply', case: 'Case',
  fan: 'Case Fan', os: 'Operating System', monitor: 'Monitor',
  peripheral: 'Peripheral', other: 'Other',
};
// Same margin orders/repair jobs apply to linked parts expenses (PARTS_MARGIN in pages-admin.jsx).
const QUOTE_PARTS_MARGIN = 0.20;
const REVIEWS_DB_PATH   = path.join(__dirname, 'reviews.db');
const EWASTE_DB_PATH    = path.join(__dirname, 'ewaste.db');
const SELLERS_DB_PATH   = path.join(__dirname, 'sellers.db');
const CLIENTS_DB_PATH   = path.join(__dirname, 'clients.db');
const SPONSORSHIP_DB_PATH = path.join(__dirname, 'sponsorship.db');
const CONTACT_MESSAGES_DB_PATH = path.join(__dirname, 'contact-messages.db');
const GROUPS_DB_PATH    = path.join(__dirname, 'groups.db');
const USERS_DB_PATH     = path.join(__dirname, 'users.db');
const SOFTWARE_DB_PATH  = path.join(__dirname, 'software.db');
const GIFTCARDS_DB_PATH = path.join(__dirname, 'gift-cards.db');
const DENOMINATIONS_DB_PATH = path.join(__dirname, 'gift-card-denominations.db');
const REWARDS_DB_PATH = path.join(__dirname, 'rewards.db');
const ANALYTICS_DB_PATH = path.join(__dirname, 'analytics.db');
const STORE_CREDIT_DB_PATH = path.join(__dirname, 'store-credits.db');
const BOOKINGS_DB_PATH = path.join(__dirname, 'bookings.db');
const AVAILABILITY_DB_PATH = path.join(__dirname, 'availability.db');
const TUTORIALS_DB_PATH = path.join(__dirname, 'tutorials.db');
const AI_DB_PATH        = path.join(__dirname, 'ai.db');
const POLICIES_DB_PATH  = path.join(__dirname, 'policies.db');
const SETTINGS_DB_PATH  = path.join(__dirname, 'settings.db');
const MEMBERSHIPS_DB_PATH = path.join(__dirname, 'memberships.db');
const STAFF_DB_PATH       = path.join(__dirname, 'staff.db');
const SELLER_LEDGER_DB_PATH = path.join(__dirname, 'seller-ledger.db');
const EXPENSES_DB_PATH    = path.join(__dirname, 'expenses.db');
const VEHICLE_LOG_DB_PATH = path.join(__dirname, 'vehicle-log.db');
const YEAREND_CHECKLIST_DB_PATH = path.join(__dirname, 'yearend-checklist.db');
const TRADING_STOCK_DB_PATH = path.join(__dirname, 'trading-stock.db');
const ADMIN_AUDIT_LOG_PATH   = path.join(__dirname, 'admin-audit.log');
const SESSIONS_DB_PATH        = path.join(__dirname, 'sessions.db');
const PORTAL_SESSIONS_DB_PATH = path.join(__dirname, 'portal-sessions.db');
const RESET_TOKENS_DB_PATH = path.join(__dirname, 'password-reset-tokens.db');
const CARTS_DB_PATH = path.join(__dirname, 'carts.db');
const CART_ACTIVITY_DB_PATH = path.join(__dirname, 'cart-activity.db');
const RESERVATIONS_DB_PATH = path.join(__dirname, 'reservations.db');
const STOCK_NOTIFY_DB_PATH = path.join(__dirname, 'stock-notify.db');
const RAG_CACHE_DB_PATH = path.join(__dirname, 'rag-cache.db');
const RESET_TOKEN_TTL_MS = 1000 * 60 * 60; // 1 hour
function _defaultSubUrl(base, port, sub) {
  // Localhost/dev: swap the port on the same host (e.g. http://localhost:8080 → :8101).
  // Anchor on scheme+host so we replace the authority's port, not the // after the scheme.
  if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)(:\d+)?/.test(base))
    return base.replace(/^(https?:\/\/[^/:]+)(:\d+)?/, `$1:${port}`);
  // Production: prefix the subdomain (e.g. https://outbackelectronics.com.au → https://hub.…).
  return base.replace(/^(https?:\/\/)/, `$1${sub}.`);
}
const PORTAL_URL = process.env.PORTAL_URL || _defaultSubUrl(SITE_URL, 8083, 'portal');
const GAMES_URL  = process.env.GAMES_URL  || _defaultSubUrl(SITE_URL, 8084, 'games');
const TOOLS_URL  = process.env.TOOLS_URL  || _defaultSubUrl(SITE_URL, 8085, 'tools');
const WEATHER_URL = process.env.WEATHER_URL || _defaultSubUrl(SITE_URL, 8089, 'weather');
// New-suite URLs are resolved dynamically in serviceUrls() (settings-aware),
// so no per-service consts are needed here, only env overrides + ports.

function loadSessionsFromDisk(filePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const map = new Map();
    const t = now();
    for (const [k, v] of Object.entries(raw)) {
      if (v.expiresAt > t) map.set(k, v);
    }
    return map;
  } catch { return new Map(); }
}

function saveSessionsToDisk(filePath, map) {
  const obj = {};
  for (const [k, v] of map) obj[k] = v;
  fs.writeFileSync(filePath, JSON.stringify(obj));
}

const sessions = loadSessionsFromDisk(SESSIONS_DB_PATH);
const portalSessions = loadSessionsFromDisk(PORTAL_SESSIONS_DB_PATH);

const resetTokens = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(RESET_TOKENS_DB_PATH, 'utf8'));
    const map = new Map();
    const t = now();
    for (const [k, v] of Object.entries(raw)) {
      if (v.expiresAt > t) map.set(k, v);
    }
    return map;
  } catch { return new Map(); }
})();

function saveResetTokens() {
  const obj = {};
  for (const [k, v] of resetTokens) obj[k] = v;
  fs.writeFileSync(RESET_TOKENS_DB_PATH, JSON.stringify(obj));
}

// Reset tokens are stored hashed, a leaked password-reset-tokens.db cannot be
// used to take over accounts. The raw token only ever exists in the email link.
function hashResetToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// Prune expired sessions and flush to disk every 10 minutes.
setInterval(() => {
  const t = now();
  for (const [k, v] of sessions) if (v.expiresAt <= t) sessions.delete(k);
  for (const [k, v] of portalSessions) if (v.expiresAt <= t) portalSessions.delete(k);
  for (const [k, v] of resetTokens) if (v.expiresAt <= t) resetTokens.delete(k);
  for (const [k, v] of loginAttempts) {
    if (v.lockedUntil <= t && v.attempts.every(ts => ts <= t - RATE_WINDOW_MS)) loginAttempts.delete(k);
  }
  for (const [k, v] of publicRateCounts) {
    if (v.every(ts => ts <= t - PUBLIC_RATE_WINDOW_MS)) publicRateCounts.delete(k);
  }
  saveSessionsToDisk(SESSIONS_DB_PATH, sessions);
  saveSessionsToDisk(PORTAL_SESSIONS_DB_PATH, portalSessions);
  saveResetTokens();
  saveRateLimitState();
}, 10 * 60 * 1000).unref();

// Security: sanitize tutorial HTML content and validate video URLs.
const TRUSTED_VIDEO_DOMAINS = ['youtube.com', 'www.youtube.com', 'youtu.be', 'www.youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'vimeo.com', 'www.vimeo.com'];

function sanitizeTutorialHTML(html) {
  if (!html || typeof html !== 'string') return '';
  let result = html;
  // Remove script, iframe, object, embed, style tags and their content
  result = result.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
  result = result.replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '');
  result = result.replace(/<(object|embed|style|form|input|button|textarea)\b[^<]*(?:(?!<\/(object|embed|style|form|input|button|textarea)>)<[^<]*)*<\/(object|embed|style|form|input|button|textarea)>/gi, '');
  // Remove event handlers (onclick, onload, etc.)
  result = result.replace(/\s+on\w+\s*=\s*["'][^"']*["']/gi, '');
  result = result.replace(/\s+on\w+\s*=\s*[^\s>]*/gi, '');
  // Remove javascript: protocol
  result = result.replace(/href\s*=\s*["']javascript:[^"']*["']/gi, 'href="#"');
  result = result.replace(/src\s*=\s*["']javascript:[^"']*["']/gi, '');
  return result;
}

function validateVideoUrl(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    const hostname = u.hostname.toLowerCase();
    // Check if URL is from a trusted video hosting service
    if (TRUSTED_VIDEO_DOMAINS.some(domain => hostname === domain || hostname.endsWith('.' + domain))) {
      return url;
    }
  } catch {
    // Invalid URL
  }
  return '';
}

// Reading-time estimate at 200 words/minute, rounded up, minimum 1 minute.
// Mirrors estimateReadTime() in markdown.jsx, kept separate since this file
// is plain CommonJS and that one is a JSX/ESM module.
function estimateReadTime(...markdownParts) {
  const stripped = markdownParts.filter(Boolean).join(' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`>-]/g, ' ');
  const words = stripped.split(/\s+/).filter(Boolean).length;
  return `${Math.max(1, Math.round(words / 200))} min read`;
}

function slugify(s) {
  return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

// ── DB helpers ────────────────────────────────────────────────────────────────

// In-memory read cache: filePath → raw JSON string.
// Populated on first disk read; invalidated/updated by atomicWriteFile on every write.
// Eliminates repeated synchronous disk reads and JSON re-parses for hot paths like readSettings().
const _fileReadCache = new Map();

function cachedReadFile(filePath) {
  if (_fileReadCache.has(filePath)) return _fileReadCache.get(filePath);
  try {
    const data = fs.readFileSync(filePath, 'utf8');
    _fileReadCache.set(filePath, data);
    return data;
  } catch { return null; }
}

// Atomic write: write to a temp file then rename so a crash mid-write never
// leaves a partially-written (corrupt) JSON file. Also keeps the read cache in sync.
function atomicWriteFile(filePath, data) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
  _fileReadCache.set(filePath, data);
}

// Per-key async mutex, serialises concurrent read-modify-write operations on
// shared data files so a later write can never clobber an earlier one.
const _locks = new Map();
async function withFileLock(key, fn) {
  const prev = _locks.get(key) || Promise.resolve();
  let release;
  const held = new Promise(r => { release = r; });
  _locks.set(key, held);
  try { await prev; } catch {}
  try { return await fn(); } finally { release(); }
}
// Single lock key for all checkout/webhook financial writes (orders + gift cards
// + rewards). A hierarchy of per-file locks would risk deadlock; one key is safe.
const CHECKOUT_LOCK = 'checkout';

function readCarts() {
  try { const p = JSON.parse(cachedReadFile(CARTS_DB_PATH)); return Array.isArray(p.carts) ? p.carts : []; } catch { return []; }
}
function writeCarts(carts) { atomicWriteFile(CARTS_DB_PATH, JSON.stringify({ carts }, null, 2)); }

// Live shopper carts live in each browser's localStorage, so the server cannot
// see them directly. Browsers report the product ids in their cart as they
// change; this is that log, keyed by an anonymous per-browser cart id and
// pruned to CART_ACTIVITY_TTL_MS so "in N carts" means currently, not ever.
const CART_ACTIVITY_TTL_MS = 24 * 60 * 60 * 1000;
function readCartActivity() {
  try {
    const p = JSON.parse(cachedReadFile(CART_ACTIVITY_DB_PATH));
    const cutoff = Date.now() - CART_ACTIVITY_TTL_MS;
    return Array.isArray(p.carts) ? p.carts.filter(c => Number(c.ts) > cutoff) : [];
  } catch { return []; }
}
function writeCartActivity(carts) { atomicWriteFile(CART_ACTIVITY_DB_PATH, JSON.stringify({ carts }, null, 2)); }
// How many live carts hold each product id.
function cartCountsByProduct() {
  const counts = {};
  for (const c of readCartActivity()) {
    for (const pid of new Set(c.productIds || [])) counts[pid] = (counts[pid] || 0) + 1;
  }
  return counts;
}

function readStockNotify() {
  try { const p = JSON.parse(cachedReadFile(STOCK_NOTIFY_DB_PATH)); return Array.isArray(p.requests) ? p.requests : []; } catch { return []; }
}
function writeStockNotify(requests) { atomicWriteFile(STOCK_NOTIFY_DB_PATH, JSON.stringify({ requests }, null, 2)); }

// Stock levels only change through writeProducts, so comparing before and
// after there catches every restock: an admin edit, a cancelled order putting
// units back, or a correction. Requests are marked notified before the send so
// a failing mailbox cannot cause the same person to be mailed repeatedly.
function stockOnHand(prod, variantSku) {
  if (!prod) return 0;
  if (prod.infiniteStock) return Infinity;
  if (variantSku && Array.isArray(prod.variants) && prod.variants.length > 0) {
    const v = prod.variants.find(x => x.sku === variantSku);
    return v ? (Number(v.stock) || 0) : 0;
  }
  if (Array.isArray(prod.variants) && prod.variants.length > 0) {
    return prod.variants.reduce((a, v) => a + (Number(v.stock) || 0), 0);
  }
  return Number(prod.stock) || 0;
}

function notifyRestocked(before, after) {
  let pending;
  try { pending = readStockNotify().filter(r => !r.notifiedAt); } catch { return; }
  if (pending.length === 0) return;
  const beforeById = new Map(before.map(p => [p.id, p]));
  const afterById = new Map(after.map(p => [p.id, p]));
  const toSend = [];
  for (const req of pending) {
    const prevProd = beforeById.get(req.productId);
    const nextProd = afterById.get(req.productId);
    if (!nextProd || nextProd.status !== 'published') continue;
    const was = stockOnHand(prevProd, req.variantSku);
    const now = stockOnHand(nextProd, req.variantSku);
    if (was > 0 || now <= 0) continue;
    req.notifiedAt = new Date().toISOString();
    const variant = req.variantSku && Array.isArray(nextProd.variants)
      ? (nextProd.variants.find(v => v.sku === req.variantSku) || null)
      : null;
    toSend.push({
      to: req.email,
      productName: nextProd.name,
      variantName: variant ? variant.name : '',
      url: `${ogBaseUrl()}/product/${encodeURIComponent(nextProd.sku || nextProd.id)}`,
    });
  }
  if (toSend.length === 0) return;
  // Mark first, then send: a duplicate email is worse than a missed one.
  try {
    const all = readStockNotify();
    const stamped = new Map(pending.filter(r => r.notifiedAt).map(r => [r.id, r.notifiedAt]));
    writeStockNotify(all.map(r => (stamped.has(r.id) ? { ...r, notifiedAt: stamped.get(r.id) } : r)));
  } catch { return; }
  for (const msg of toSend) {
    const { subject, html } = emailBackInStock(msg);
    sendEmail({ to: msg.to, subject, html }).catch(err => console.error('[stock-notify] send failed:', msg.to, err && err.message));
  }
}

function readProducts() {
  try { const p = JSON.parse(cachedReadFile(PRODUCTS_DB_PATH)); return Array.isArray(p.products) ? p.products : []; } catch { return []; }
}
function writeProducts(products) {
  let before = [];
  try { before = readProducts(); } catch {}
  atomicWriteFile(PRODUCTS_DB_PATH, JSON.stringify({ products }, null, 2));
  try { notifyRestocked(before, products); } catch (err) { console.error('[stock-notify]', err && err.message); }
}

function readServices() {
  try {
    const p = JSON.parse(cachedReadFile(SERVICES_DB_PATH));
    if (!Array.isArray(p.services)) return [];
    let dirty = false;
    for (const s of p.services) {
      if (!s.id) { s.id = 'svc-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'); dirty = true; }
    }
    if (dirty) writeServices(p.services);
    return p.services;
  } catch { return []; }
}
function writeServices(services) { atomicWriteFile(SERVICES_DB_PATH, JSON.stringify({ services }, null, 2)); }

function readCatalog() { return { products: readProducts(), services: readServices() }; }

// ── Stock reservations ───────────────────────────────────────────────────────
// Stock used to be taken only once payment completed, so two customers could
// both pass the availability check for the last unit, both pay, and one order
// be unfillable. Units are now taken when the Stripe session is created and
// handed back if that session is abandoned, so the second customer is refused
// at checkout instead of finding out later.
const RESERVATION_TTL_MS = 35 * 60 * 1000;
function readReservations() {
  try { const p = JSON.parse(cachedReadFile(RESERVATIONS_DB_PATH)); return Array.isArray(p.reservations) ? p.reservations : []; }
  catch { return []; }
}
function writeReservations(reservations) { atomicWriteFile(RESERVATIONS_DB_PATH, JSON.stringify({ reservations }, null, 2)); }

// Apply a stock delta to a product or one of its variants. Positive returns
// units, negative takes them.
function adjustStock(prods, productId, variantSku, delta) {
  const idx = prods.findIndex(p => p.id === productId);
  if (idx < 0) return false;
  const prod = prods[idx];
  if (prod.infiniteStock) return false;
  // A backorder product is allowed below zero: the negative figure is how many
  // units are owed to customers, which staff need to see. Everything else
  // clamps, so a miscount cannot invent stock.
  const floor = prod.allowBackorder ? -1e9 : 0;
  if (variantSku && Array.isArray(prod.variants) && prod.variants.length > 0) {
    const vi = prod.variants.findIndex(v => v.sku === variantSku);
    if (vi < 0 || prod.variants[vi].stock == null) return false;
    const variants = [...prod.variants];
    variants[vi] = { ...variants[vi], stock: Math.max(floor, (Number(variants[vi].stock) || 0) + delta) };
    prods[idx] = { ...prod, variants };
    return true;
  }
  if (prod.stock == null) return false;
  prods[idx] = { ...prod, stock: Math.max(floor, (Number(prod.stock) || 0) + delta) };
  return true;
}

// Hand back anything whose checkout was abandoned. Called before every
// availability check so an abandoned cart never holds stock hostage.
function releaseExpiredReservations() {
  const all = readReservations();
  const now = Date.now();
  const expired = all.filter(r => Number(r.expiresAt) <= now);
  if (expired.length === 0) return;
  const prods = readProducts();
  let changed = false;
  for (const r of expired) {
    for (const it of (r.items || [])) {
      if (adjustStock(prods, it.productId, it.variantSku || null, Number(it.quantity) || 0)) changed = true;
    }
  }
  if (changed) writeProducts(prods);
  writeReservations(all.filter(r => Number(r.expiresAt) > now));
}

// Take the units for a checkout. Re-checks availability against current stock
// under the same read, so whoever gets here first wins and the next customer
// is told it has gone. Returns null on success or the unavailable item's name.
function reserveStock(key, items) {
  const prods = readProducts();
  for (const it of items) {
    const prod = prods.find(p => p.id === it.productId);
    if (!prod || prod.infiniteStock || prod.allowBackorder) continue;
    const have = stockOnHand(prod, it.variantSku || null);
    if (have < (Number(it.quantity) || 0)) return prod.name || it.productId;
  }
  let changed = false;
  for (const it of items) {
    if (adjustStock(prods, it.productId, it.variantSku || null, -(Number(it.quantity) || 0))) changed = true;
  }
  if (changed) writeProducts(prods);
  const all = readReservations().filter(r => r.key !== key);
  all.push({ key, items, expiresAt: Date.now() + RESERVATION_TTL_MS });
  writeReservations(all);
  return null;
}

// The sale went through: drop the record without returning the units, which
// were taken when the reservation was made. Returns true if one existed, so
// callers know not to decrement a second time.
function consumeReservation(key) {
  const all = readReservations();
  if (!all.some(r => r.key === key)) return false;
  writeReservations(all.filter(r => r.key !== key));
  return true;
}

// Checkout could not be started: give the units straight back.
function releaseReservation(key) {
  const all = readReservations();
  const mine = all.filter(r => r.key === key);
  if (mine.length === 0) return;
  const prods = readProducts();
  let changed = false;
  for (const r of mine) {
    for (const it of (r.items || [])) {
      if (adjustStock(prods, it.productId, it.variantSku || null, Number(it.quantity) || 0)) changed = true;
    }
  }
  if (changed) writeProducts(prods);
  writeReservations(all.filter(r => r.key !== key));
}

// ── SKU generation ───────────────────────────────────────────────────────────
// House format: OHE[cat][nnn] for a product, OHE[cat][nnn]-[nn] for a variant.
// Generated here rather than in the browser so the numbering is decided by
// whoever holds the catalog, not by whichever admin tab happens to be open.
const SKU_HOUSE_PREFIX = 'OHE';
function skuPrefixFor(category) {
  const words = String(category || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  // First word rather than initials: "Solar Panels" reads better as SOL than
  // SPX, and sibling categories share one number sequence.
  return SKU_HOUSE_PREFIX + words[0].slice(0, 3).padEnd(3, 'X');
}
function generateProductSku(category, products, excludeId) {
  const prefix = skuPrefixFor(category);
  if (!prefix) return '';
  const re = new RegExp(`^${prefix}(\\d+)$`, 'i');
  const used = products
    .filter(p => p.id !== excludeId)
    .flatMap(p => [p.sku, ...((p.variants || []).map(v => v.sku))])
    .map(sku => re.exec(String(sku || '')))
    .filter(Boolean)
    .map(m => parseInt(m[1], 10));
  const next = used.length > 0 ? Math.max(...used) + 1 : 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
}
function generateVariantSku(productSku, variants, takenIdx) {
  const parent = String(productSku || '').trim();
  if (!parent) return '';
  const re = new RegExp(`^${parent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`, 'i');
  const used = (variants || [])
    .filter((_, i) => i !== takenIdx)
    .map(v => re.exec(String(v.sku || '')))
    .filter(Boolean)
    .map(m => parseInt(m[1], 10));
  const next = used.length > 0 ? Math.max(...used) + 1 : 1;
  return `${parent}-${String(next).padStart(2, '0')}`;
}
// Fill in any missing SKU on a product about to be saved. Never rewrites one
// that already exists: a SKU may be printed on physical stock or sitting in a
// customer's order history.
function assignMissingSkus(body, products) {
  if (!String(body.sku || '').trim()) {
    body.sku = generateProductSku(body.category || body.cat, products, body.id);
  }
  if (Array.isArray(body.variants)) {
    // Assign in sequence against the running list: mapping over the original
    // array hands every new variant the same number, because none of them can
    // see the SKUs assigned to their siblings in the same save.
    const assigned = [...body.variants];
    for (let i = 0; i < assigned.length; i++) {
      if (String(assigned[i].sku || '').trim()) continue;
      assigned[i] = { ...assigned[i], sku: generateVariantSku(body.sku, assigned, i) };
    }
    body.variants = assigned;
  }
  return body;
}

// Bulk ("buy N or more") unit price. A product, or a variant, when the
// product has variants, may carry a `bulkQty` threshold and a `bulkPrice`
// unit rate; reaching the threshold reprices every unit on that line.
//
// The base price is passed in rather than read off the entry because products
// and variants keep it under different keys (priceAud vs price).
//
// Mirrors bulkUnitPrice() in src/lib/pricing.js, which the shop and cart use
// to preview the price. This copy is what the customer is actually charged
// keep the two in step.
function applyBulkPrice(entry, qty, basePrice) {
  const base = Number(basePrice) || 0;
  const bulkQty = Math.floor(Number(entry && entry.bulkQty) || 0);
  const bulkPrice = Number(entry && entry.bulkPrice) || 0;
  if (bulkQty >= 2 && bulkPrice > 0 && bulkPrice < base && Number(qty) >= bulkQty) return bulkPrice;
  return base;
}

function normalisePhone(p) { return (p||'').replace(/[\s\-().+]/g, '').toLowerCase(); }

// Cash-basis: an order counts as income once any payment has been received.
function isOrderPaid(o) {
  if (o.gratis || o.cancelled) return false;
  return (o.payments || []).some(p => (Number(p.amount) || 0) > 0);
}
// Returns cash actually received for an order (sum of payments, capped at order total).
function orderCashReceived(o) {
  const paid = Math.round((o.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100;
  return Math.min(paid, Number(o.total) || 0);
}
// Returns the outstanding balance, mirroring the frontend CLEAR logic (cash rounding applied).
function orderRemainingBalance(o) {
  if (o.gratis || o.cancelled) return 0;
  const pmts = o.payments || [];
  const received = Math.round(pmts.reduce((s, p) => s + (Number(p.amount) || 0), 0) * 100) / 100;
  const lastMethod = pmts.length ? (pmts[pmts.length - 1].method || '').toLowerCase() : '';
  const effectiveTotal = lastMethod === 'cash'
    ? Math.round((Number(o.total) || 0) * 20) / 20
    : Math.round((Number(o.total) || 0) * 100) / 100;
  return Math.max(0, Math.round((effectiveTotal - received) * 100) / 100);
}

// ── Payment plans ─────────────────────────────────────────────────────────────
// Days an instalment may sit unpaid before the plan defaults. On default the
// plan is cancelled, the whole remaining balance falls due immediately, and the
// account is referred for collection, per the Payment Plans policy.
const PLAN_DEFAULT_GRACE_DAYS = 7;
// Days overdue at which the customer gets a final notice, so nobody is referred
// for collection without a clear warning and a chance to talk to us first.
const PLAN_FINAL_NOTICE_DAYS = 3;

function addPlanFrequency(date, frequency) {
  const d = new Date(date);
  if (frequency === 'weekly') d.setDate(d.getDate() + 7);
  else if (frequency === 'monthly') d.setMonth(d.getMonth() + 1);
  else d.setDate(d.getDate() + 14); // fortnightly (default)
  return d;
}
function ymd(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

// Invoice payment terms: general invoices are due this many calendar days
// after the invoice date (Terms & Conditions, Payment Terms). Every order
// created from 12 December 2026 stores its own due date (invoiceDueDate,
// yyyy-mm-dd); orders created before that have none and keep their old terms.
const INVOICE_TERMS_DAYS = 7;
// Reads an order date in any stored format (19/11/2026, 19 Nov 2026, ISO).
function parseOrderDate(raw) {
  const str = String(raw || '').trim();
  if (!str) return null;
  const au = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str);
  if (au) { const d = new Date(Number(au[3]), Number(au[2]) - 1, Number(au[1])); return isNaN(d) ? null : d; }
  const d = new Date(str);
  return isNaN(d) ? null : new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
// The due date for an invoice dated `orderDate` (today if unreadable).
function invoiceDueFrom(orderDate, days = INVOICE_TERMS_DAYS) {
  const d = parseOrderDate(orderDate) || new Date();
  d.setDate(d.getDate() + days);
  return ymd(d);
}
// Whether a customer placed this order through the website (checkout, or
// accepting a quote online). Only website orders get the automatic shipped,
// delivered and refunded emails, which link to the portal and tracking pages.
// Orders staff enter themselves are only emailed when staff press Send invoice.
function isWebsiteOrder(o) { return !!(o && (o.stripeSessionId || o.source === 'website')); }
function isYmd(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v)); }

// Builds a schedule of {dueDate, amount} entries covering `total`, stepping by
// `frequency` from `startDate`. The final entry is sized to the remainder so
// the schedule always sums exactly to `total` regardless of rounding.
function buildInstallmentSchedule({ total, installmentAmount, frequency, startDate }) {
  const totalAmt = Math.round((Number(total) || 0) * 100) / 100;
  const instAmt = Math.round((Number(installmentAmount) || 0) * 100) / 100;
  const schedule = [];
  if (totalAmt <= 0 || instAmt <= 0) return schedule;
  let remaining = totalAmt;
  let due = startDate ? new Date(startDate + 'T00:00:00') : new Date();
  const MAX_INSTALLMENTS = 520; // ~10 years weekly, guards against pathological input
  while (remaining > 0.005 && schedule.length < MAX_INSTALLMENTS) {
    const amt = Math.min(instAmt, Math.round(remaining * 100) / 100);
    schedule.push({ dueDate: ymd(due), amount: amt });
    remaining = Math.round((remaining - amt) * 100) / 100;
    due = addPlanFrequency(due, frequency);
  }
  return schedule;
}

// Progress is always derived from actual payments, never stored per-installment
// this reconciles correctly whether money arrived via auto-charge, a customer's
// own portal payment, a manual counter payment, or paying off early in one go.
//
// `priorPaid` is what the order had already received when the plan was created.
// A plan set up on a part-paid order schedules only the REMAINING balance, so
// crediting every payment ever received against that schedule would count the
// earlier money twice and show the plan as paid the moment it was created.
// Everything to do with the schedule therefore runs on payments received SINCE
// the plan started, while `remaining` stays the whole order's outstanding
// balance. Plans created before this field existed have no priorPaid, which
// reads as 0, exactly the old behaviour and correct for an unpaid order.
function paymentPlanProgress(order) {
  const plan = order.paymentPlan;
  if (!plan) return null;
  const cashReceived = orderCashReceived(order);
  const priorPaid = Math.round((Number(plan.priorPaid) || 0) * 100) / 100;
  const paidSoFar = Math.round(Math.max(0, cashReceived - priorPaid) * 100) / 100;
  const total = Number(order.total) || 0;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  let cumulative = 0;
  let nextDue = null;
  const entries = (plan.schedule || []).map(entry => {
    const amt = Math.round((Number(entry.amount) || 0) * 100) / 100;
    cumulative = Math.round((cumulative + amt) * 100) / 100;
    const owed = Math.round(Math.max(0, Math.min(amt, cumulative - paidSoFar)) * 100) / 100;
    let status;
    if (owed <= 0.005) status = 'paid';
    else status = new Date(entry.dueDate + 'T00:00:00') < today ? 'overdue' : 'upcoming';
    if (status !== 'paid' && !nextDue) nextDue = { dueDate: entry.dueDate, amount: owed };
    return { dueDate: entry.dueDate, amount: amt, owed, status };
  });
  const remaining = Math.max(0, Math.round((total - cashReceived) * 100) / 100);
  const completed = remaining <= 0.005;
  return { paidSoFar: cashReceived, remaining, completed, nextDue: completed ? null : nextDue, entries };
}

function readOrders() {
  try { const p = JSON.parse(cachedReadFile(ORDERS_DB_PATH)); return Array.isArray(p.orders) ? p.orders : []; } catch { return []; }
}
function writeOrders(orders) { atomicWriteFile(ORDERS_DB_PATH, JSON.stringify({ orders }, null, 2)); }
// Fills the lowest deleted/unused number first, matching the admin order
// creator, rather than always incrementing past every gap.
function nextOrderId(orders) {
  const used = new Set(orders.map(o => { const m = String(o.id || '').match(/^OE-(\d+)$/); return m ? parseInt(m[1]) : null; }).filter(n => n != null));
  let n = 1;
  while (used.has(n)) n++;
  return `OE-${String(n).padStart(4, '0')}`;
}
// Same scheme for quote references (OEQ-0001).
function nextQuoteRef(quotes) {
  const used = new Set(quotes.map(q => { const m = String(q.quoteRef || '').match(/^OEQ-(\d+)$/); return m ? parseInt(m[1]) : null; }).filter(n => n != null));
  let n = 1;
  while (used.has(n)) n++;
  return `OEQ-${String(n).padStart(4, '0')}`;
}
// Same scheme for expense ids (EXP-0001), replaces the old exp-<Date.now()>
// ids, which were never sequential or human-referenceable.
function nextExpenseId(expenses) {
  const used = new Set(expenses.map(e => { const m = String(e.id || '').match(/^EXP-(\d+)$/); return m ? parseInt(m[1]) : null; }).filter(n => n != null));
  let n = 1;
  while (used.has(n)) n++;
  return `EXP-${String(n).padStart(4, '0')}`;
}
function nextRepairId(board) {
  const allCards = (board.columns || []).flatMap(c => c.cards || []);
  const maxN = allCards.reduce((max, c) => { const m = String(c.id || '').match(/^REP-(\d+)$/); return m ? Math.max(max, parseInt(m[1])) : max; }, 0);
  return `REP-${String(maxN + 1).padStart(4, '0')}`;
}

function readCustomers() {
  try {
    const p = JSON.parse(cachedReadFile(CUSTOMERS_DB_PATH));
    const customers = Array.isArray(p.customers) ? p.customers : [];
    let dirty = false;
    for (const c of customers) { if (!c.id) { c.id = 'cust-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'); dirty = true; } }
    if (dirty) writeCustomers(customers);
    return customers;
  } catch { return []; }
}
function writeCustomers(customers) { atomicWriteFile(CUSTOMERS_DB_PATH, JSON.stringify({ customers }, null, 2)); }

const DEFAULT_REPAIR_COLUMNS = [
  { id: 'intake',    label: 'Intake',        cards: [] },
  { id: 'diagnosis', label: 'Diagnosis',     cards: [] },
  { id: 'repair',    label: 'Build / Repair',cards: [] },
  { id: 'qa',        label: 'Quality Check', cards: [] },
  { id: 'done',      label: 'Done',          cards: [] },
];
function readRepairs() {
  try {
    const p = JSON.parse(cachedReadFile(REPAIRS_DB_PATH));
    if (p && Array.isArray(p.columns) && p.columns.length) return p;
  } catch { /* fall through */ }
  return { columns: DEFAULT_REPAIR_COLUMNS.map(c => ({ ...c, cards: [] })) };
}
function writeRepairs(repairs) { atomicWriteFile(REPAIRS_DB_PATH, JSON.stringify(repairs, null, 2)); }
function flatRepairs() {
  const board = readRepairs();
  return (board.columns || []).flatMap(col => (col.cards || []).map(c => ({ ...c, _colId: col.id, _colLabel: col.label || col.id })));
}

function readQuotes() {
  try { const p = JSON.parse(cachedReadFile(QUOTES_DB_PATH)); return Array.isArray(p.quotes) ? p.quotes : []; } catch { return []; }
}
function writeQuotes(quotes) { atomicWriteFile(QUOTES_DB_PATH, JSON.stringify({ quotes }, null, 2)); }

// ── PC builder ───────────────────────────────────────────────────────────────
function readPcBuilder() {
  try {
    const p = JSON.parse(cachedReadFile(PC_BUILDER_DB_PATH));
    return {
      parts: Array.isArray(p.parts) ? p.parts : [],
      builds: Array.isArray(p.builds) ? p.builds : [],
      suppliers: Array.isArray(p.suppliers) ? p.suppliers : [],
      sourceState: p.sourceState && typeof p.sourceState === 'object' ? p.sourceState : {},
    };
  } catch { return { parts: [], builds: [], suppliers: [], sourceState: {} }; }
}
function writePcBuilder(data) {
  atomicWriteFile(PC_BUILDER_DB_PATH, JSON.stringify({
    parts: data.parts || [], builds: data.builds || [], suppliers: data.suppliers || [],
    sourceState: data.sourceState || {},
  }, null, 2));
}
// Mirrors partDisplayName() in pc-compat.js: distributor descriptions nearly
// always lead with the manufacturer, so joining brand and name blindly gives
// quote lines reading "AMD AMD Ryzen 5 7600".
// Mirrors partMatchesFilter() in pc-compat.js. Only the operator evaluation is
// duplicated, never the compatibility rules themselves: the browser derives the
// constraint list from the build (compatibilityFilter) and sends it here, so
// there is still exactly one place that knows what fits what.
//
// A spec that is not recorded always passes. An unknown value cannot be proven
// incompatible, and hiding those would bury every part with a blank spec.
function pcPartMatchesFilter(part, constraints) {
  const specs = (part && part.specs) || {};
  for (const c of constraints) {
    if (!c || !c.field) continue;
    const v = specs[c.field];
    if (v === undefined || v === null || v === '') continue;
    switch (c.op) {
      case 'eq':       if (String(v) !== String(c.value)) return false; break;
      case 'in':       if (!Array.isArray(c.value) || !c.value.map(String).includes(String(v))) return false; break;
      case 'contains': if (!Array.isArray(v) || !v.map(String).includes(String(c.value))) return false; break;
      case 'lte':      if (Number(v) > Number(c.value)) return false; break;
      case 'gte':      if (Number(v) < Number(c.value)) return false; break;
      default: break;
    }
  }
  return true;
}

function pcPartDisplayName(part) {
  const name = String((part && part.name) || '').trim();
  const brand = String((part && part.brand) || '').trim();
  if (!brand) return name || 'Part';
  if (!name) return brand;
  return name.toLowerCase().startsWith(brand.toLowerCase()) ? name : `${brand} ${name}`;
}

// Distributor price files run to tens of thousands of rows, well past the 1MB
// default body cap, so feed endpoints get their own limit.
const FEED_MAX_BYTES = 25e6;

// ── Supplier price feeds ─────────────────────────────────────────────────────
// Distributor price files (Leader, Synnex and the like) arrive as CSV or TSV
// with no agreed column names, so nothing here is supplier-specific: staff map
// the file's columns onto part fields once and the mapping is saved against the
// supplier. Adding a second distributor is configuration, not code.

// RFC 4180-ish parser. Handles quoted fields, embedded delimiters and newlines,
// doubled quotes, CRLF and a UTF-8 BOM. Distributor files break every one of
// those at some point, usually in the product description.
function parseDelimited(text, delimiter) {
  const src = String(text || '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { inQuotes = true; i++; continue; }
    if (ch === delimiter) { row.push(field); field = ''; i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += ch; i++;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  // Trailing blank lines are normal at the end of an exported file.
  return rows.filter(r => r.length > 1 || (r[0] || '').trim() !== '');
}

// Pick the delimiter that yields the most consistent column count across the
// first few lines, so tab-separated exports work without staff telling us.
function detectDelimiter(text) {
  const sample = String(text || '').split(/\r?\n/).slice(0, 20).join('\n');
  let best = ',';
  let bestScore = -1;
  for (const d of [',', '\t', ';', '|']) {
    const rows = parseDelimited(sample, d).slice(0, 10);
    if (rows.length < 2) continue;
    const counts = rows.map(r => r.length);
    const max = Math.max(...counts);
    if (max < 2) continue;
    const consistent = counts.filter(c => c === max).length;
    const score = max * consistent;
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

// Header name guesses, first match wins. Deliberately generous: a wrong guess
// costs one dropdown change in the mapping screen, a missing guess costs more.
const FEED_COLUMN_HINTS = [
  ['supplierSku', ['sku', 'part number', 'partnumber', 'part no', 'partno', 'item code', 'itemcode', 'product code', 'productcode', 'stock code', 'stockcode', 'mpn', 'model', 'code']],
  ['name',        ['description', 'product name', 'productname', 'item name', 'title', 'name', 'product']],
  ['brand',       ['brand', 'manufacturer', 'vendor', 'make']],
  ['price',       ['dealer price', 'dealerprice', 'reseller price', 'nett', 'net price', 'buy price', 'cost', 'ex gst', 'exgst', 'price']],
  ['rrp',         ['rrp', 'retail', 'srp', 'list price']],
  ['stock',       ['stock', 'qty', 'quantity', 'available', 'soh', 'on hand', 'onhand', 'inventory']],
  ['category',    ['category', 'group', 'product group', 'type', 'class', 'department', 'sub category', 'subcategory']],
];

function suggestFeedMapping(headers) {
  const norm = headers.map(h => String(h || '').trim().toLowerCase());
  const used = new Set();
  const map = {};
  for (const [field, hints] of FEED_COLUMN_HINTS) {
    let found = -1;
    // Exact header match beats a substring match, so a "Price" column is not
    // stolen by "Price Group" appearing earlier in the file.
    for (const hint of hints) {
      found = norm.findIndex((h, idx) => !used.has(idx) && h === hint);
      if (found >= 0) break;
      found = norm.findIndex((h, idx) => !used.has(idx) && h.includes(hint));
      if (found >= 0) break;
    }
    if (found >= 0) { map[field] = headers[found]; used.add(found); }
  }
  return map;
}

// Distributor files quote prices as "1,234.56", "$1234.56", "1234.56 ex" and
// occasionally with a trailing minus. Anything unparseable becomes null so the
// row is reported rather than silently priced at zero.
function parseFeedNumber(raw) {
  if (raw == null) return null;
  const s = String(raw).replace(/[$\s,]/g, '').replace(/(ex|inc)gst$/i, '');
  if (!s || !/[0-9]/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const DEFAULT_FEED_CATEGORY_RULES = [
  { match: 'motherboard', category: 'motherboard' },
  { match: 'cpu, processor', category: 'cpu' },
  { match: 'graphics, video card, vga, gpu', category: 'gpu' },
  { match: 'memory, ram, dimm', category: 'ram' },
  { match: 'ssd, hard drive, hdd, nvme, storage', category: 'storage' },
  { match: 'power supply, psu', category: 'psu' },
  { match: 'case, chassis', category: 'case' },
  { match: 'cooler, cooling, heatsink', category: 'cooler' },
  { match: 'fan', category: 'fan' },
  { match: 'monitor', category: 'monitor' },
];

// A feed row only enters the library if a rule claims it. A distributor sells
// printers, cables and toner as well as PC parts, so the rules are the filter,
// not just a classifier, and an unmatched row is skipped rather than dumped in.
function categoriseFeedRow(text, rules) {
  const hay = String(text || '').toLowerCase();
  for (const rule of rules || []) {
    const terms = String(rule.match || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
    if (terms.some(t => hay.includes(t))) return rule.category;
  }
  return null;
}

// Sell price from the distributor's cost. Feeds are normally ex-GST while shop
// prices are displayed inc-GST, so GST is added unless the feed already has it.
function feedSellPrice(cost, supplier, category) {
  const markup = Number(
    (supplier.markupByCategory || {})[category] != null
      ? supplier.markupByCategory[category]
      : supplier.markupPercent
  ) || 0;
  let price = cost * (1 + markup / 100);
  if (!supplier.priceIncludesGst) price *= 1 + (Number(supplier.gstPercent) || 10) / 100;
  return Math.round(price * 100) / 100;
}

// Upsert catalog parts, keyed by seedId. Shared by the built-in catalog loader
// and the external dataset sync, so both get the same guarantees: re-running is
// idempotent, and specs a staff member has edited are never overwritten. Their
// figure was checked against the manufacturer, the imported one was not.
//
// Specs are merged rather than replaced, because different sources fill in
// different fields: one dataset knows a card's length, another knows its power
// draw, and a sync of either must not wipe what the other contributed.
// The curated built-in catalog outranks the scraped listings when they disagree
// about the same spec. An unknown or absent owner ranks lowest, so a value
// nobody claims can always be filled in.
function sourceRank(sourceId) {
  if (!sourceId) return 0;
  if (sourceId === 'vendor') return 4;          // the manufacturer's own product page
  if (sourceId === 'icecat') return 3;          // the manufacturer's own datasheet
  return String(sourceId).startsWith('builtin') ? 2 : 1;
}

// The product code to look a part up by. Prefers a real part number, then the
// undecorated source name, and falls back to reconstructing one from the
// display name.
//
// That fallback matters: sourceName was added later, so any category synced
// before it has none, and the display name carries appended detail. A power
// supply reads "MAG A750GL PCIE5 750W Black", and asking Icecat for that finds
// nothing, which is why power supplies scored zero out of 3,273 while
// motherboards, which had been re-synced, scored 28%.
const DECORATION_RE = new RegExp(
  '\\s+(?:' +
  '\\d+(?:\\.\\d+)?(?:W|mm|GB|TB|Hz|rpm)' +      // 750W, 360mm, 2TB, 165Hz, 7200rpm
  '|CL\\d+' +                                        // CL36
  '|DDR\\d-\\d+' +                                 // DDR5-6000
  '|\\d+MB cache' +
  '|\\d+(?:\\.\\d+)?"' +                         // 3.5"
  '|M\\.2(?: NVMe| SATA)?|SATA|SSD|HDD' +
  '|Black|White|Silver|Grey|Gray|Pink|Blue|Red|Green' +
  ')$', 'i');

function pcProductCode(part) {
  if (part.mpn && String(part.mpn).trim()) return String(part.mpn).trim();
  let code = String(part.sourceName || part.name || '').trim();
  if (!part.sourceName) {
    // Peel the appended detail back off, one trailing token at a time.
    let prev = null;
    while (prev !== code) { prev = code; code = code.replace(DECORATION_RE, '').trim(); }
  }
  const brand = String(part.brand || '').trim();
  if (brand && code.toLowerCase().startsWith(brand.toLowerCase() + ' ')) code = code.slice(brand.length + 1).trim();
  return code;
}

// The specs each category needs before the fit checks can run, and therefore
// what enrichment is trying to obtain. A part already holding all of these is
// left alone.
const ICECAT_FIT_SPECS = {
  case: ['maxGpuLengthMm', 'maxCoolerHeightMm'],
  motherboard: ['m2Slots', 'sataPorts'],
  cooler: ['heightMm', 'sockets'],
  psu: ['lengthMm', 'pcie8pin'],
  gpu: ['tdp'],
};

// Memory used to sit here as a part-number-only category. It was removed: no
// public dataset carries a part number, so the library had none, and a category
// that can only act on parts holding one could never do anything at all.
//
// Memory cannot be looked up by name at all, and that is a different problem
// from the categories that merely do it badly.
//
// A board name identifies one product. MSI and Gigabyte publish the model name
// as their part code outright ("Z790 AORUS ELITE X WIFI7" is both), and where a
// brand does not, as with Asus and 90MB1F90-M0EAY0, Icecat still resolves the
// model name to the product. A memory name identifies a family: "Vengeance RGB
// 32 GB" covers dozens of kits differing by speed, latency and colour, so there
// is no single product to resolve to. One to one against one to many.
//
// Part numbers now arrive from successful lookups, so once enough are recorded
// a memory pass becomes worth adding back.
const ICECAT_MPN_ONLY = new Set();
const hasAllSpecs = (p, needed) => needed.every(k => {
  const v = (p.specs || {})[k];
  return v !== undefined && v !== null && v !== '';
});
const icecatHasMpn = (p) => !!(p.mpn && String(p.mpn).trim());

function upsertSeedParts(data, items, { sourceId = null, mergeByName = false } = {}) {
  const bySeed = new Map();
  for (const p of data.parts) if (p.seedId) bySeed.set(p.seedId, p);
  // Only built-in catalogs merge by product identity, and only into parts a
  // remote source already created. It is how case clearances and cooler heights
  // reach the listing for the same product instead of forming a second entry
  // that has the fit data while the one staff pick does not.
  const byIdentity = new Map();
  if (mergeByName) {
    for (const p of data.parts) {
      const k = identityKey(p);
      if (k && !byIdentity.has(k)) byIdentity.set(k, p);
    }
  }
  const now = new Date().toISOString();
  const summary = { created: 0, updated: 0, merged: 0, unchanged: 0, keptStaffEdits: 0 };

  for (const it of items) {
    if (!it || !it.seedId || !it.category || !it.name) continue;
    const specs = it.specs && typeof it.specs === 'object' ? it.specs : {};
    let existing = bySeed.get(it.seedId);
    let mergedIntoExisting = false;
    if (!existing && mergeByName) {
      const k = identityKey(it);
      const hit = k ? byIdentity.get(k) : null;
      if (hit) { existing = hit; mergedIntoExisting = true; }
    }
    if (existing) {
      if (existing.specsEditedByStaff) { summary.keptStaffEdits++; continue; }
      // Sources disagree sometimes, and blind last-write-wins made them fight:
      // a listing calls the Corsair 5000D an ATX case while the built-in
      // catalog records that it takes E-ATX, so each sync undid the other for
      // ever. Every spec therefore remembers which source set it, and a source
      // may only overwrite a value from an equal or lower ranked source. The
      // curated built-in catalog outranks the scraped listings, and a source
      // always gets to correct its own earlier figure.
      const owner = { ...(existing.specOwner || {}) };
      const merged = { ...(existing.specs || {}) };
      for (const [field, value] of Object.entries(specs)) {
        const current = merged[field];
        const isEmpty = current === undefined || current === null || current === '';
        if (isEmpty || sourceRank(sourceId) >= sourceRank(owner[field])) {
          merged[field] = value;
          if (sourceId) owner[field] = sourceId;
        }
      }
      // A part matched by identity deliberately keeps the name it already had,
      // so comparing names there would report a change on every single run.
      const identityOnly = mergedIntoExisting;
      const changed = JSON.stringify(merged) !== JSON.stringify(existing.specs || {})
        || (!identityOnly && (existing.name !== it.name || (existing.brand || '') !== (it.brand || '')));
      // The undecorated source name is metadata rather than a spec, so it is
      // recorded even when nothing else moved. Gating it behind the change
      // check meant an already-current library never gained the one field an
      // Icecat lookup needs to identify the product.
      if (it.sourceName && existing.sourceName !== it.sourceName) existing.sourceName = it.sourceName;
      if (!changed) { summary.unchanged++; continue; }
      existing.category = it.category;
      // A part matched by identity keeps the name it already had, which came
      // from the listing and carries the retail detail staff search on.
      if (!mergedIntoExisting) {
        existing.name = it.name;
        existing.brand = it.brand || '';
        if (it.sourceName) existing.sourceName = it.sourceName;
      }
      existing.specs = merged;
      existing.specOwner = owner;
      existing.specsNeedCheck = !!it.verify;
      if (sourceId) existing.sourceId = sourceId;
      existing.updatedAt = now;
      if (mergedIntoExisting) summary.merged++; else summary.updated++;
      continue;
    }
    data.parts.push({
      id: 'pcp-seed-' + it.seedId,
      seedId: it.seedId,
      sourceId: sourceId || undefined,
      category: it.category,
      name: it.name,
      // The undecorated name from the source. Icecat matches on a product code
      // and many brands use the model name as exactly that, so this is what an
      // Icecat lookup can try when no part number has been entered.
      sourceName: it.sourceName || undefined,
      brand: it.brand || '',
      sku: '',
      // Deliberately unpriced. These datasets carry US retail figures that have
      // nothing to do with what this shop pays or charges.
      priceAud: 0,
      cost: 0,
      stock: null,
      specs,
      specOwner: sourceId ? Object.fromEntries(Object.keys(specs).map(f => [f, sourceId])) : undefined,
      specsNeedCheck: !!it.verify,
      notes: '',
      createdAt: now,
      updatedAt: now,
    });
    const added = data.parts[data.parts.length - 1];
    bySeed.set(it.seedId, added);
    if (mergeByName) {
      const k = identityKey(added);
      if (k && !byIdentity.has(k)) byIdentity.set(k, added);
    }
    summary.created++;
  }
  return summary;
}

// Fetch one dataset. Capped and timed out: these are multi-megabyte files from
// a third party, and a hung or oversized response must not take the shop's
// admin down with it.
const DATASET_MAX_BYTES = 60e6;
const DATASET_TIMEOUT_MS = 90e3;

async function fetchDataset(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DATASET_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': 'outback-electronics-pc-builder' } });
    if (!res.ok) throw new Error(`source returned ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > DATASET_MAX_BYTES) throw new Error('source file is too large');
    const text = await res.text();
    if (text.length > DATASET_MAX_BYTES) throw new Error('source file is too large');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

// Builds get their own human-readable reference (PCB-0001) so staff can talk
// about a build without quoting a timestamp id.
function nextPcBuildRef(builds) {
  const used = new Set(builds.map(b => { const m = String(b.ref || '').match(/^PCB-(\d+)$/); return m ? parseInt(m[1]) : null; }).filter(n => n != null));
  let n = 1;
  while (used.has(n)) n++;
  return `PCB-${String(n).padStart(4, '0')}`;
}

function readHddReports() {
  try { const p = JSON.parse(cachedReadFile(HDD_REPORTS_DB_PATH)); return Array.isArray(p.reports) ? p.reports : []; } catch { return []; }
}
function writeHddReports(reports) { atomicWriteFile(HDD_REPORTS_DB_PATH, JSON.stringify({ reports }, null, 2)); }
function nextHddReportId(reports) {
  const maxN = reports.reduce((max, r) => { const m = String(r.id || '').match(/^HDD-(\d+)$/); return m ? Math.max(max, parseInt(m[1])) : max; }, 0);
  return `HDD-${String(maxN + 1).padStart(4, '0')}`;
}
function readSafetyNotices() {
  try { const p = JSON.parse(cachedReadFile(SAFETY_NOTICES_DB_PATH)); return Array.isArray(p.notices) ? p.notices : []; } catch { return []; }
}
function writeSafetyNotices(notices) { atomicWriteFile(SAFETY_NOTICES_DB_PATH, JSON.stringify({ notices }, null, 2)); }
function nextSafetyNoticeId(notices) {
  const maxN = notices.reduce((max, r) => { const m = String(r.id || '').match(/^DDN-(\d+)$/); return m ? Math.max(max, parseInt(m[1])) : max; }, 0);
  return `DDN-${String(maxN + 1).padStart(4, '0')}`;
}

// Courtesy loan devices lent while a customer's own device is in for repair.
// `loans` are the signed agreements (LN-0001...), `devices` the shop's loaner
// phones, so a loan can be filled in from a device and show which one is out.
const DEVICE_LOANS_LOCK = 'device-loans';
// The loan terms new agreements are created with. Loans saved before a bump
// keep their own version (see TERMS_BY_VERSION in buildDeviceLoanPdf).
const LOAN_TERMS_VERSION = 2;
function readDeviceLoans() {
  try {
    const p = JSON.parse(cachedReadFile(DEVICE_LOANS_DB_PATH));
    return { loans: Array.isArray(p.loans) ? p.loans : [], devices: Array.isArray(p.devices) ? p.devices : [] };
  } catch { return { loans: [], devices: [] }; }
}
function writeDeviceLoans(data) { atomicWriteFile(DEVICE_LOANS_DB_PATH, JSON.stringify(data, null, 2)); }
function nextDeviceLoanId(loans) {
  const maxN = loans.reduce((max, r) => { const m = String(r.id || '').match(/^LN-(\d+)$/); return m ? Math.max(max, parseInt(m[1])) : max; }, 0);
  return `LN-${String(maxN + 1).padStart(4, '0')}`;
}
function staffSignaturePath(staffId) {
  if (!staffId || !/^[A-Za-z0-9_-]+$/.test(String(staffId))) return null;
  const p = path.join(__dirname, 'assets/signatures', `${staffId}.png`);
  return fs.existsSync(p) ? p : null;
}

// Device security certificates: a record that a device was inspected for
// compromise (typically after a bank suspends a customer's banking app) and
// either cleared or not. A certificate is a draft until issued; issuing signs
// it with the technician's saved signature, gives it a verification code the
// bank can check on the website, and locks it. An issued certificate is never
// edited, only voided with a reason.
const DEVICE_CERTS_LOCK = 'device-certificates';
const DEVICE_CERT_CHECKS = [
  ['osUpdated', 'Operating system and security updates', 'Updated to the latest version and security patch available for the device.'],
  ['malwareScan', 'Malware scan', 'Device scanned for malware and potentially harmful apps.'],
  ['remoteAccess', 'Remote-access apps', 'Checked for remote-control apps (e.g. AnyDesk, TeamViewer, QuickSupport) and screen-sharing tools.'],
  ['accessibility', 'Accessibility services', 'Apps granted accessibility or screen-reading access reviewed (a common banking-malware technique).'],
  ['deviceAdmin', 'Device admin apps and profiles', 'Device administrator apps, MDM and configuration profiles reviewed.'],
  ['unknownApps', 'Apps from outside the official store', 'Sideloaded apps and permission to install unknown apps reviewed.'],
  ['rootJailbreak', 'Root / jailbreak', 'Checked that the device is not rooted or jailbroken.'],
  ['forwarding', 'Call and SMS forwarding', 'Checked that calls and text messages (including one-time codes) are not being diverted.'],
  ['accounts', 'Account security', 'Linked Google / Apple account reviewed for unknown devices and sessions; password change and two-step verification advised or completed.'],
  ['screenLock', 'Screen lock', 'Secure screen lock (PIN, password or biometric) enabled.'],
];
const DEVICE_CERT_RESULTS = { pass: 'Pass', fixed: 'Fixed', fail: 'Fail', na: 'N/A' };
const DEVICE_CERT_OUTCOMES = { cleared: 'Cleared', remediated: 'Cleared after remediation', notCleared: 'Not cleared' };
function readDeviceCerts() {
  try { const p = JSON.parse(cachedReadFile(DEVICE_CERTS_DB_PATH)); return Array.isArray(p.certificates) ? p.certificates : []; } catch { return []; }
}
function writeDeviceCerts(certificates) { atomicWriteFile(DEVICE_CERTS_DB_PATH, JSON.stringify({ certificates }, null, 2)); }
function nextDeviceCertId(certs) {
  const maxN = certs.reduce((max, r) => { const m = String(r.id || '').match(/^DSC-(\d+)$/); return m ? Math.max(max, parseInt(m[1])) : max; }, 0);
  return `DSC-${String(maxN + 1).padStart(4, '0')}`;
}
// Unambiguous characters only (no 0/O, 1/I/L), shown as XXXX-XXXX.
function newVerifyCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  const chars = [...bytes].map(b => alphabet[b % alphabet.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}
// Why a certificate can't be issued as it stands, or '' when it can.
function deviceCertIssueProblem(cert) {
  const unanswered = DEVICE_CERT_CHECKS.filter(([k]) => !DEVICE_CERT_RESULTS[(cert.checks || {})[k]?.result]).map(([, label]) => label);
  if (unanswered.length) return `Record a result for every check (${unanswered.join(', ')}).`;
  if (!DEVICE_CERT_OUTCOMES[cert.outcome]) return 'Choose the outcome.';
  const failed = DEVICE_CERT_CHECKS.filter(([k]) => cert.checks[k].result === 'fail').map(([, label]) => label);
  if (cert.outcome !== 'notCleared' && failed.length) return `A certificate can't clear a device with a failed check (${failed.join(', ')}). Fix it, or set the outcome to Not cleared.`;
  if (cert.outcome === 'remediated' && !DEVICE_CERT_CHECKS.some(([k]) => cert.checks[k].result === 'fixed') && !String(cert.actionsTaken || '').trim()) return 'Say what was fixed: mark the checks that were fixed, or fill in the actions taken.';
  return '';
}

// Customer e-signatures: a customer signs a certificate, loan agreement or
// dangerous device notice on their own phone from a private link. The link
// opens any number of times until the customer signs, then closes. Requests
// live in their own store (not on the document) so an admin save of the
// document can never wipe a signature the customer added meanwhile. Each
// signed request keeps a snapshot of the document as it stood when signed.
const CUSTOMER_SIGS_LOCK = 'customer-signatures';
const SIGN_KINDS = {
  cert: { label: 'Device security certificate', agree: 'I acknowledge that I have received this certificate and the advice in it.' },
  loan: { label: 'Loan agreement', agree: 'I have read this loan agreement, including the condition recorded in it, and agree to its terms.' },
  ddn:  { label: 'Dangerous device notice', agree: 'I have read this notice and understand the risks described in it.' },
  purchase: { label: 'Second-hand purchase declaration', agree: 'I have read this declaration and confirm that everything in it is true and correct.' },
};
function readCustomerSigs() {
  try { const p = JSON.parse(cachedReadFile(CUSTOMER_SIGS_DB_PATH)); return Array.isArray(p.requests) ? p.requests : []; } catch { return []; }
}
function writeCustomerSigs(requests) { atomicWriteFile(CUSTOMER_SIGS_DB_PATH, JSON.stringify({ requests }, null, 2)); }
function signDocFor(kind, id) {
  if (!id) return null;
  if (kind === 'cert') return readDeviceCerts().find(c => c.id === id) || null;
  if (kind === 'loan') return readDeviceLoans().loans.find(l => l.id === id) || null;
  if (kind === 'ddn') return readSafetyNotices().find(n => n.id === id) || null;
  if (kind === 'purchase') return readPurchaseDecls().find(d => d.id === id) || null;
  return null;
}
// Why a document cannot be sent for signing yet, or '' when it can.
function signDocProblem(kind, doc) {
  if (!doc) return 'Save the document first.';
  if (kind === 'cert' && doc.status !== 'issued') return doc.status === 'void' ? 'This certificate is void.' : 'Issue the certificate first.';
  if (kind === 'purchase' && !(doc.items || []).length) return 'Add at least one item first.';
  if (kind === 'purchase' && !doc.sellerName) return "Add the seller's name first.";
  return '';
}
// The current request for a document: the newest one not cancelled.
function currentSignRequest(kind, id, requests = readCustomerSigs()) {
  const mine = requests.filter(r => r.kind === kind && r.docId === id && !r.revokedAt);
  return mine.length ? mine[mine.length - 1] : null;
}
function signRequestStatus(r) {
  if (!r) return 'none';
  return r.signedAt ? 'signed' : 'pending';
}
function signLinkFor(r) { return `${String(getSiteUrl() || '').replace(/\/+$/, '')}/sign?t=${r.token}`; }
// What the admin sees about a request: never the image or the token's history.
function signRequestSummary(r) {
  if (!r) return { status: 'none' };
  const status = signRequestStatus(r);
  return { status, url: status === 'pending' ? signLinkFor(r) : '', createdAt: r.createdAt, createdBy: r.createdBy, signedAt: r.signedAt || null, signedName: r.signedName || '' };
}
// The customer's signature for a printed document, or null if not signed.
function customerSigForPdf(kind, id) {
  const r = id ? currentSignRequest(kind, id) : null;
  if (!r || !r.signedAt || !r.image) return null;
  try { return { image: Buffer.from(r.image, 'base64'), name: r.signedName || '', signedAt: r.signedAt }; } catch { return null; }
}
// Draws the customer's e-signature on their line, noting it was signed electronically.
function drawCustomerSig(doc, cs, x, lineY, width) {
  if (!cs) return;
  try { drawSignatureOnLine(doc, cs.image, x, lineY); } catch {}
  const when = new Date(cs.signedAt);
  const stamp = `Signed electronically ${when.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Australia/Brisbane' })} ${when.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', timeZone: 'Australia/Brisbane' })}`;
  doc.font('Helvetica-Oblique').fontSize(6.5).fillColor('#888').text(stamp, x, lineY - 9, { width, align: 'right', lineBreak: false });
}
// A saved document's PDF exactly as the admin would print it, including the
// customer's signature when they have signed.
async function savedDocPdf(kind, id) {
  const { shop } = readSettings();
  const cs = customerSigForPdf(kind, id);
  if (kind === 'cert') {
    const cert = readDeviceCerts().find(c => c.id === id);
    if (!cert) return null;
    const sig = cert.status !== 'draft' ? await signatureForPdf(staffSignaturePath(cert.signedByStaffId)) : null;
    return { buffer: await buildDeviceCertPdf(cert, shop, sig, cs), filename: `device-security-certificate-${cert.id}.pdf` };
  }
  if (kind === 'loan') {
    const data = readDeviceLoans();
    const saved = data.loans.find(l => l.id === id);
    if (!saved) return null;
    const device = data.devices.find(d => d.id === saved.deviceId);
    const loan = device ? { ...saved, loanDevice: device.name, loanDeviceSerial: device.serial || '' } : saved;
    const sigPath = staffSignaturePath(loan.signedByStaffId);
    return { buffer: await buildDeviceLoanPdf(loan, shop, sigPath ? await signatureForPdf(sigPath) : null, cs), filename: `loan-agreement-${loan.id}.pdf` };
  }
  if (kind === 'ddn') {
    const notice = readSafetyNotices().find(n => n.id === id);
    if (!notice) return null;
    return { buffer: await buildSafetyNoticePdf(notice, shop, await signatureForPdf(staffSignaturePath(notice.signedByStaffId)), cs), filename: `dangerous-device-notice-${notice.id}.pdf` };
  }
  if (kind === 'purchase') {
    const decl = readPurchaseDecls().find(d => d.id === id);
    if (!decl) return null;
    const sigPath = staffSignaturePath(decl.staffId);
    const signedReq = currentSignRequest('purchase', id);
    const signedItems = signedReq && signedReq.signedAt && signedReq.docSnapshot ? (signedReq.docSnapshot.items || []) : null;
    return { buffer: await buildPurchaseDeclPdf(decl, shop, sigPath ? await signatureForPdf(sigPath) : null, cs, signedItems), filename: `purchase-declaration-${decl.id}.pdf` };
  }
  return null;
}
// Finds a live request by its link token, or null.
function signRequestByToken(token) {
  const t = String(token || '');
  if (!/^[A-Za-z0-9_-]{32}$/.test(t)) return null;
  return readCustomerSigs().find(r => r.token === t && !r.revokedAt) || null;
}

// Second-hand purchase declarations: the seller of a batch of used electronics
// (often bought for refurbishment or parts, with serials/IMEIs unknown at the
// time) declares they own the goods and have the right to sell them, and signs
// from a private link like the other documents. Identifiers found while
// working through the batch are recorded against the declaration afterwards,
// dated, without changing what the seller signed.
const PURCHASE_DECLS_LOCK = 'purchase-declarations';
const PURCHASE_ID_TYPES = ['Driver licence', 'Passport', 'Proof of age card', 'Other photo ID', 'Not sighted'];
function readPurchaseDecls() {
  try { const p = JSON.parse(cachedReadFile(PURCHASE_DECLS_DB_PATH)); return Array.isArray(p.declarations) ? p.declarations : []; } catch { return []; }
}
function writePurchaseDecls(declarations) { atomicWriteFile(PURCHASE_DECLS_DB_PATH, JSON.stringify({ declarations }, null, 2)); }
function nextPurchaseDeclId(list) {
  const maxN = list.reduce((max, r) => { const m = String(r.id || '').match(/^PD-(\d+)$/); return m ? Math.max(max, parseInt(m[1])) : max; }, 0);
  return `PD-${String(maxN + 1).padStart(4, '0')}`;
}
// Cleans a declaration from the admin form into the stored shape.
function cleanPurchaseDecl(body) {
  const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
  const items = (Array.isArray(body.items) ? body.items : []).map((it, i) => ({
    id: str(it.id, 40) || `it-${Date.now().toString(36)}-${i}`,
    description: str(it.description, 300),
    qty: Math.max(1, Math.min(9999, parseInt(it.qty) || 1)),
    serial: str(it.serial, 500),
    condition: str(it.condition, 200),
  })).filter(it => it.description);
  return {
    sellerName: str(body.sellerName, 120), sellerBusiness: str(body.sellerBusiness, 160), sellerAbn: str(body.sellerAbn, 20),
    sellerAddress: str(body.sellerAddress, 300), sellerPhone: str(body.sellerPhone, 40), sellerEmail: str(body.sellerEmail, 200),
    idType: PURCHASE_ID_TYPES.includes(body.idType) ? body.idType : '', idNumber: str(body.idNumber, 60),
    purchaseDate: /^\d{4}-\d{2}-\d{2}$/.test(String(body.purchaseDate || '')) ? body.purchaseDate : ymd(new Date()),
    totalPaid: body.totalPaid === '' || body.totalPaid == null ? '' : Math.max(0, Math.round((Number(body.totalPaid) || 0) * 100) / 100),
    paymentMethod: str(body.paymentMethod, 60), source: str(body.source, 600),
    items, internalNotes: str(body.internalNotes, 2000),
  };
}

function readReviews() {
  try { const p = JSON.parse(cachedReadFile(REVIEWS_DB_PATH)); return Array.isArray(p.reviews) ? p.reviews : []; } catch { return []; }
}
function writeReviews(reviews) { atomicWriteFile(REVIEWS_DB_PATH, JSON.stringify({ reviews }, null, 2)); }

// Build the list of reviewable catalog products for an order from the product
// IDs actually purchased. Only published catalog products can be reviewed (the
// review-submit endpoint validates productId against readProducts), so gift
// cards, memberships, services and fees are naturally excluded. Deduped and
// order-preserving.
function buildReviewItems(productIds) {
  const ids = [...new Set((productIds || []).map(id => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return [];
  const products = readProducts();
  const out = [];
  for (const id of ids) {
    const p = products.find(pr => pr.id === id && pr.status === 'published');
    if (p) out.push({ productId: p.id, name: p.name });
  }
  return out;
}

// Read-time resolution of an order's items for the review picker. Prefers the
// list captured at checkout; for older orders it reconstructs from the order's
// stored fields, resolving each token (a product id or a name) to a published
// catalog product where it can, and otherwise keeping the item's own name so
// the picker still reflects the order. Generic placeholders are dropped.
function deriveOrderReviewItems(order) {
  if (Array.isArray(order.reviewItems) && order.reviewItems.length) return order.reviewItems;
  const tokens = [];
  if (Array.isArray(order.lineItems) && order.lineItems.length) {
    for (const li of order.lineItems) tokens.push(li.name || li.description || '');
  } else if (Array.isArray(order.parts) && order.parts.length) {
    // Custom builds (quotes → orders) itemise their components here rather than
    // as catalog products, so these become the reviewable items by name.
    for (const pt of order.parts) tokens.push(pt.name || '');
  } else {
    for (const t of String(order.items || '').split(',')) tokens.push(t);
  }
  const products = readProducts().filter(p => p.status === 'published');
  const out = [];
  const seen = new Set();
  for (const raw of tokens) {
    const t = String(raw || '').trim();
    if (!t || /^(online order|order|custom build|goods\s*\/\s*services)$/i.test(t)) continue;
    const p = products.find(pr => pr.id === t) || products.find(pr => (pr.name || '').toLowerCase() === t.toLowerCase());
    const key = p ? `id:${p.id}` : `name:${t.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p ? { productId: p.id, name: p.name } : { productId: null, name: t });
  }
  return out;
}

function readEwaste() {
  try { const p = JSON.parse(cachedReadFile(EWASTE_DB_PATH)); return Array.isArray(p.intakes) ? p.intakes : []; } catch { return []; }
}
function writeEwaste(intakes) { atomicWriteFile(EWASTE_DB_PATH, JSON.stringify({ intakes }, null, 2)); }

function readSellers() {
  try { const p = JSON.parse(cachedReadFile(SELLERS_DB_PATH)); return Array.isArray(p.consignments) ? p.consignments : []; } catch { return []; }
}
function writeSellers(consignments) { atomicWriteFile(SELLERS_DB_PATH, JSON.stringify({ consignments }, null, 2)); }

function readClients() {
  try {
    const p = JSON.parse(cachedReadFile(CLIENTS_DB_PATH));
    if (!Array.isArray(p.clients)) return [];
    let dirty = false;
    for (const c of p.clients) {
      if (!c.id) { c.id = 'client-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'); dirty = true; }
    }
    if (dirty) writeClients(p.clients);
    return p.clients;
  } catch { return []; }
}
function writeClients(clients) { atomicWriteFile(CLIENTS_DB_PATH, JSON.stringify({ clients }, null, 2)); }

// Equipment sponsorship. Businesses and individuals sponsor a specific piece
// of equipment (tools, networking, server upgrades, repair stock) for an exact
// amount, and get that item's own rewards in return (labour-only service
// credit, a place on the Sponsorship Wall, and so on). Enquiries from the
// public /sponsorship page are expressions of interest only: there is no
// payment or automatic approval, everything is arranged personally.
const SPONSORSHIP_KINDS = ['items', 'sponsors', 'enquiries'];
const SPONSORSHIP_LOCK = 'sponsorship';
const SPONSORSHIP_STATUSES = { available: 'Available', discussion: 'Under Discussion', sponsored: 'Sponsored' };
function readSponsorship() {
  try {
    const p = JSON.parse(cachedReadFile(SPONSORSHIP_DB_PATH));
    const out = {};
    for (const k of SPONSORSHIP_KINDS) out[k] = Array.isArray(p[k]) ? p[k] : [];
    return out;
  } catch { return { items: [], sponsors: [], enquiries: [] }; }
}
function writeSponsorship(data) { atomicWriteFile(SPONSORSHIP_DB_PATH, JSON.stringify(data, null, 2)); }
// Public view: hidden wall entries, staff notes and enquiries never leave the server.
function publicSponsorship() {
  const data = readSponsorship();
  const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0);
  const items = data.items.filter(it => it.name).sort(byOrder).map(it => ({
    id: it.id, name: it.name, description: it.description || '', imageUrl: it.imageUrl || '', imageAlt: it.imageAlt || '',
    amountAud: Number(it.amountAud) || 0, labourCreditAud: Number(it.labourCreditAud) || 0,
    rewards: (Array.isArray(it.rewards) ? it.rewards : []).map(r => String(r).trim()).filter(Boolean),
    status: SPONSORSHIP_STATUSES[it.status] ? it.status : 'available',
  }));
  const itemName = id => (data.items.find(i => i.id === id) || {}).name || '';
  const sponsors = data.sponsors.filter(sp => sp.businessName && sp.active !== false).sort(byOrder).map(sp => ({
    id: sp.id, businessName: sp.businessName, url: sp.url || '', logoUrl: sp.logoUrl || '', logoAlt: sp.logoAlt || '',
    photoUrl: sp.photoUrl || '', photoAlt: sp.photoAlt || '', acknowledgement: sp.acknowledgement || '',
    sponsored: String(sp.sponsoredLabel || '').trim() || itemName(sp.itemId),
  }));
  return { items, sponsors };
}

// Messages from the contact page and the chat widget's "send to a human".
// Saved before the staff email goes out, so a failed or lost email never loses
// the message: it is always in the admin Messages section.
const CONTACT_MESSAGES_LOCK = 'contact-messages';
function readContactMessages() {
  try { const p = JSON.parse(cachedReadFile(CONTACT_MESSAGES_DB_PATH)); return Array.isArray(p.messages) ? p.messages : []; } catch { return []; }
}
function writeContactMessages(messages) { atomicWriteFile(CONTACT_MESSAGES_DB_PATH, JSON.stringify({ messages }, null, 2)); }

// Records whether the staff notification for a saved enquiry actually went out,
// so the dashboard can flag the ones whose email failed.
function recordEmailOutcome(lockKey, read, write, id, ok) {
  return withFileLock(lockKey, async () => {
    const data = read();
    const list = Array.isArray(data) ? data : data.enquiries;
    const rec = list.find(x => x.id === id);
    if (!rec) return;
    rec.emailStatus = ok ? 'sent' : 'failed';
    rec.emailAttemptedAt = new Date().toISOString();
    write(data);
  }).catch(err => console.error('[email] could not record outcome →', id, err && err.message));
}

function readSellerLedger() {
  try { const d = JSON.parse(cachedReadFile(SELLER_LEDGER_DB_PATH)); return d.transactions || []; } catch { return []; }
}
function writeSellerLedger(txns) { atomicWriteFile(SELLER_LEDGER_DB_PATH, JSON.stringify({ transactions: txns }, null, 2)); }

function calculateListingFee(count) {
  if (count <= 0) return 0;
  if (count <= 10) return Math.round(count * 0.75 * 100) / 100;
  if (count <= 50) return Math.round(count * 0.50 * 100) / 100;
  if (count <= 100) return Math.round(count * 0.30 * 100) / 100;
  return null; // custom, skip automatic charge
}

function getSellerBalance(sellerId) {
  const txns = readSellerLedger().filter(t => t.sellerId === sellerId && t.status === 'ok');
  const credits = txns.filter(t => t.type === 'sale_credit').reduce((s, t) => s + t.amount, 0);
  const debits = txns.filter(t => t.type === 'listing_fee' || t.type === 'payout').reduce((s, t) => s + t.amount, 0);
  return Math.round((credits - debits) * 100) / 100;
}

function readGroups() {
  try { const p = JSON.parse(cachedReadFile(GROUPS_DB_PATH)); return Array.isArray(p.groups) ? p.groups : []; } catch { return []; }
}
function writeGroups(groups) { atomicWriteFile(GROUPS_DB_PATH, JSON.stringify({ groups }, null, 2)); }

function readUsers() {
  try { const d = JSON.parse(cachedReadFile(USERS_DB_PATH)); return Array.isArray(d.users) ? d.users : []; }
  catch { return []; }
}
function writeUsers(users) { atomicWriteFile(USERS_DB_PATH, JSON.stringify({ users }, null, 2)); }


function readSoftware() { try { return JSON.parse(cachedReadFile(SOFTWARE_DB_PATH)).items || []; } catch { return []; } }
function writeSoftware(items) { atomicWriteFile(SOFTWARE_DB_PATH, JSON.stringify({ items }, null, 2)); }
function readTutorials() { try { return JSON.parse(cachedReadFile(TUTORIALS_DB_PATH)).items || []; } catch { return []; } }
function writeTutorials(items) { atomicWriteFile(TUTORIALS_DB_PATH, JSON.stringify({ items }, null, 2)); }
function readAI() { try { const d = JSON.parse(cachedReadFile(AI_DB_PATH)); return { models: d.models || [], boxes: d.boxes || [] }; } catch { return { models: [], boxes: [] }; } }
function writeAI(data) { atomicWriteFile(AI_DB_PATH, JSON.stringify(data, null, 2)); }
function readPolicies() { try { return JSON.parse(cachedReadFile(POLICIES_DB_PATH)).items || []; } catch { return []; } }
function writePolicies(items) { atomicWriteFile(POLICIES_DB_PATH, JSON.stringify({ items }, null, 2)); }

function readMemberships() {
  try { const d = JSON.parse(cachedReadFile(MEMBERSHIPS_DB_PATH)); return { tiers: d.tiers || [], subscriptions: d.subscriptions || [] }; }
  catch { return { tiers: [], subscriptions: [] }; }
}
function writeMemberships(data) { atomicWriteFile(MEMBERSHIPS_DB_PATH, JSON.stringify(data, null, 2)); }

// Integration secrets (Stripe keys, SMTP password, AusPost API key) are
// encrypted at rest in settings.db when SETTINGS_ENCRYPTION_KEY is set in the
// environment. Without the key they are stored as-is (legacy behaviour).
const SENSITIVE_INTEGRATION_KEYS = new Set(['secretKey', 'webhookSecret', 'apiKey', 'pass']);
const _settingsEncKey = process.env.SETTINGS_ENCRYPTION_KEY
  ? crypto.createHash('sha256').update(process.env.SETTINGS_ENCRYPTION_KEY).digest()
  : null;
function encryptSecret(v) {
  if (!_settingsEncKey || typeof v !== 'string' || !v || v.startsWith('enc:v1:')) return v;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', _settingsEncKey, iv);
  const ct = Buffer.concat([cipher.update(v, 'utf8'), cipher.final()]);
  return 'enc:v1:' + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}
function decryptSecret(v) {
  if (typeof v !== 'string' || !v.startsWith('enc:v1:')) return v;
  if (!_settingsEncKey) return '';
  try {
    const buf = Buffer.from(v.slice(7), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', _settingsEncKey, buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
  } catch { return ''; }
}
function mapIntegrationSecrets(integrations, fn) {
  return (Array.isArray(integrations) ? integrations : []).map(r => {
    const cfg = r[3] || {};
    const out = {};
    for (const [k, v] of Object.entries(cfg)) out[k] = SENSITIVE_INTEGRATION_KEYS.has(k) ? fn(v) : v;
    return [r[0], r[1], r[2], out];
  });
}
function readSettings() {
  try {
    const d = JSON.parse(cachedReadFile(SETTINGS_DB_PATH));
    return {
      shop: d.shop || {},
      announcement: d.announcement || {},
      maintenance: d.maintenance || {},
      staff: Array.isArray(d.staff) ? d.staff : [],
      integrations: mapIntegrationSecrets(d.integrations, decryptSecret),
      siteContent: d.siteContent || {},
      security: d.security || {},
    };
  } catch { return { shop: {}, announcement: {}, maintenance: {}, staff: [], integrations: [], siteContent: {}, security: {} }; }
}
function writeSettings(data) {
  const toStore = { ...data, integrations: mapIntegrationSecrets(data.integrations, encryptSecret) };
  atomicWriteFile(SETTINGS_DB_PATH, JSON.stringify(toStore, null, 2));
}

// SSE clients listening for maintenance state changes
const maintenanceSseClients = new Set();
function pushMaintenanceEvent(enabled) {
  const msg = `data: ${JSON.stringify({ enabled })}\n\n`;
  for (const res of maintenanceSseClients) {
    try { res.write(msg); } catch { maintenanceSseClients.delete(res); }
  }
}

function maskIntegrationConfig(name, config) {
  if (!config) return {};
  // Secrets never leave the server in full, the admin dashboard sees a masked
  // value (last 4 chars) and settings/save ignores masked values on round-trip.
  const result = {};
  for (const [k, v] of Object.entries(config)) {
    if (k === 'adminPasswordHash') continue; // never send password hash
    if (SENSITIVE_INTEGRATION_KEYS.has(k)) {
      const s = String(v || '');
      result[k] = s ? '••••' + s.slice(-4) : '';
    } else {
      result[k] = v;
    }
  }
  return result;
}

function readExpenses() { try { return JSON.parse(cachedReadFile(EXPENSES_DB_PATH)).expenses || []; } catch { return []; } }
function writeExpenses(e) { atomicWriteFile(EXPENSES_DB_PATH, JSON.stringify({ expenses: e }, null, 2)); }
function readVehicleLog() {
  try { const p = JSON.parse(cachedReadFile(VEHICLE_LOG_DB_PATH)); return Array.isArray(p.entries) ? p.entries : []; } catch { return []; }
}
function writeVehicleLog(entries) { atomicWriteFile(VEHICLE_LOG_DB_PATH, JSON.stringify({ entries }, null, 2)); }
function readYearEndChecklist() {
  try { const p = JSON.parse(cachedReadFile(YEAREND_CHECKLIST_DB_PATH)); return (p && typeof p.years === 'object') ? p.years : {}; } catch { return {}; }
}
function writeYearEndChecklist(years) { atomicWriteFile(YEAREND_CHECKLIST_DB_PATH, JSON.stringify({ years }, null, 2)); }
function readTradingStock() {
  try { const p = JSON.parse(cachedReadFile(TRADING_STOCK_DB_PATH)); return (p && typeof p.years === 'object') ? p.years : {}; } catch { return {}; }
}
function writeTradingStock(years) { atomicWriteFile(TRADING_STOCK_DB_PATH, JSON.stringify({ years }, null, 2)); }

// Analytics, append-only event log. Kept in memory for fast aggregation;
// flushed to disk on a 30-second timer and on each new event batch.
let _analyticsEvents = [];
let _analyticsDirty = false;
try {
  const raw = JSON.parse(fs.readFileSync(ANALYTICS_DB_PATH, 'utf8'));
  _analyticsEvents = Array.isArray(raw.events) ? raw.events : [];
} catch { _analyticsEvents = []; }

function flushAnalytics() {
  if (!_analyticsDirty) return;
  atomicWriteFile(ANALYTICS_DB_PATH, JSON.stringify({ events: _analyticsEvents }));
  _analyticsDirty = false;
}
setInterval(flushAnalytics, 30_000).unref();

function appendAnalyticsEvent(ev) {
  _analyticsEvents.push(ev);
  // Keep at most 200 000 events to bound memory / disk usage (~60 MB).
  if (_analyticsEvents.length > 200_000) _analyticsEvents = _analyticsEvents.slice(-200_000);
  _analyticsDirty = true;
}

function readGiftCards() {
  try { const d = JSON.parse(cachedReadFile(GIFTCARDS_DB_PATH)); return Array.isArray(d.giftCards) ? d.giftCards : []; }
  catch { return []; }
}
function writeGiftCards(giftCards) { atomicWriteFile(GIFTCARDS_DB_PATH, JSON.stringify({ giftCards }, null, 2)); }

function readDenominations() {
  try { const d = JSON.parse(cachedReadFile(DENOMINATIONS_DB_PATH)); return Array.isArray(d) ? d : []; } catch { return []; }
}
function writeDenominations(denominations) { atomicWriteFile(DENOMINATIONS_DB_PATH, JSON.stringify(denominations, null, 2)); }

function readRewards() {
  try { const d = JSON.parse(cachedReadFile(REWARDS_DB_PATH)); return { entries: Array.isArray(d.entries) ? d.entries : [] }; } catch { return { entries: [] }; }
}
function writeRewards(data) { atomicWriteFile(REWARDS_DB_PATH, JSON.stringify(data, null, 2)); }

// In-memory map of short-lived redemption tokens issued at cart time (30-min TTL)
const rewardsTokens = new Map(); // token -> { email, userId, points, storeCredit, expiresAt }

function grantRewardPoints(email, points, type, description, refId) {
  if (!email || !Number.isFinite(points) || points <= 0) return;
  const users = readUsers();
  const user = users.find(u => String(u.email || '').toLowerCase() === String(email).toLowerCase());
  if (!user) return;
  const db = readRewards();
  let entry = db.entries.find(e => e.userId === user.id);
  if (!entry) { entry = { userId: user.id, email: String(user.email || '').toLowerCase(), points: 0, history: [] }; db.entries.push(entry); }
  if (refId && entry.history.some(h => h.refId === refId)) return; // deduplicate
  entry.points += points;
  entry.history.push({ id: 'rh-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'), type, points, description: description || '', refId: refId || null, date: new Date().toISOString() });
  writeRewards(db);
}

function deductRewardPoints(userId, points, description, refId) {
  if (!userId || !Number.isFinite(points) || points <= 0) return false;
  const db = readRewards();
  const entry = db.entries.find(e => e.userId === userId);
  if (!entry || entry.points < points) return false;
  if (refId && entry.history.some(h => h.refId === refId)) return false; // deduplicate
  entry.points = Math.max(0, entry.points - points);
  entry.history.push({ id: 'rh-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'), type: 'redeem', points: -points, description: description || '', refId: refId || null, date: new Date().toISOString() });
  writeRewards(db);
  return true;
}

// ── Store credit (dollar balances), mirrors the rewards system but in AUD ──
function readStoreCredits() {
  try { const d = JSON.parse(cachedReadFile(STORE_CREDIT_DB_PATH)); return { entries: Array.isArray(d.entries) ? d.entries : [] }; } catch { return { entries: [] }; }
}
function writeStoreCredits(data) { atomicWriteFile(STORE_CREDIT_DB_PATH, JSON.stringify(data, null, 2)); }

// Round to whole cents to avoid floating-point drift on balances.
function roundCents(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function grantStoreCredit(email, amount, type, description, refId) {
  const amt = roundCents(amount);
  if (!email || !Number.isFinite(amt) || amt <= 0) return false;
  const user = readUsers().find(u => String(u.email || '').toLowerCase() === String(email).toLowerCase());
  if (!user) return false;
  const db = readStoreCredits();
  let entry = db.entries.find(e => e.userId === user.id);
  if (!entry) { entry = { userId: user.id, email: String(user.email || '').toLowerCase(), balance: 0, history: [] }; db.entries.push(entry); }
  if (refId && entry.history.some(h => h.refId === refId)) return false; // deduplicate
  entry.balance = roundCents(entry.balance + amt);
  entry.history.push({ id: 'sc-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'), type: type || 'grant', amount: amt, description: description || '', refId: refId || null, date: new Date().toISOString() });
  writeStoreCredits(db);
  return true;
}

function deductStoreCredit(userId, amount, description, refId) {
  const amt = roundCents(amount);
  if (!userId || !Number.isFinite(amt) || amt <= 0) return false;
  const db = readStoreCredits();
  const entry = db.entries.find(e => e.userId === userId);
  if (!entry || entry.balance < amt) return false;
  if (refId && entry.history.some(h => h.refId === refId)) return false; // deduplicate
  entry.balance = roundCents(Math.max(0, entry.balance - amt));
  entry.history.push({ id: 'sc-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'), type: 'redeem', amount: -amt, description: description || '', refId: refId || null, date: new Date().toISOString() });
  writeStoreCredits(db);
  return true;
}

function readBookings() {
  try { const d = JSON.parse(cachedReadFile(BOOKINGS_DB_PATH)); return { bookings: Array.isArray(d.bookings) ? d.bookings : [] }; } catch { return { bookings: [] }; }
}
function writeBookings(data) { atomicWriteFile(BOOKINGS_DB_PATH, JSON.stringify(data, null, 2)); }

function unblockBookingSlots(booking) {
  if (!booking || !Array.isArray(booking.blockedSlots) || booking.blockedSlots.length === 0) return;
  const avail = readAvailability();
  const remaining = (avail.blockedSlots[booking.preferredDate] || []).filter(s => !booking.blockedSlots.includes(s));
  if (remaining.length) avail.blockedSlots[booking.preferredDate] = remaining;
  else delete avail.blockedSlots[booking.preferredDate];
  writeAvailability(avail);
}

const DEFAULT_OPERATING_HOURS = {
  mon: { closed: false, open: '09:00', close: '17:00' },
  tue: { closed: false, open: '09:00', close: '17:00' },
  wed: { closed: false, open: '09:00', close: '17:00' },
  thu: { closed: false, open: '09:00', close: '17:00' },
  fri: { closed: false, open: '09:00', close: '17:00' },
  sat: { closed: true,  open: '09:00', close: '17:00' },
  sun: { closed: true,  open: '09:00', close: '17:00' },
};
const SLOT_MINUTES = 30;
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function readAvailability() {
  try {
    const d = JSON.parse(cachedReadFile(AVAILABILITY_DB_PATH));
    return {
      operatingHours: { ...DEFAULT_OPERATING_HOURS, ...(d.operatingHours || {}) },
      blockedDates: Array.isArray(d.blockedDates) ? d.blockedDates : [],
      blockedSlots: (d.blockedSlots && typeof d.blockedSlots === 'object') ? d.blockedSlots : {},
    };
  } catch {
    return { operatingHours: { ...DEFAULT_OPERATING_HOURS }, blockedDates: [], blockedSlots: {} };
  }
}
function writeAvailability(data) { atomicWriteFile(AVAILABILITY_DB_PATH, JSON.stringify(data, null, 2)); }

function minutesToHHMM(m) {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
function hhmmToMinutes(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function getDayHours(avail, dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d.getTime())) return null;
  if (avail.blockedDates.includes(dateStr)) return null;
  const dayKey = WEEKDAY_KEYS[d.getDay()];
  const hours = avail.operatingHours[dayKey];
  if (!hours || hours.closed) return null;
  return { openMin: hhmmToMinutes(hours.open), closeMin: hhmmToMinutes(hours.close) };
}

// The grid-aligned slots (clipped to operating hours) occupied by a booking that starts
// at `startTime`, runs `durationMinutes`, and needs `travelMinutesEach` of driving on
// each side. Travel time outside operating hours isn't represented in the grid and
// doesn't need blocking, only the portion that overlaps the open/close window does.
function getBlockSlots(avail, dateStr, startTime, durationMinutes, travelMinutesEach) {
  const dayHours = getDayHours(avail, dateStr);
  if (!dayHours) return null;
  const { openMin, closeMin } = dayHours;
  const startMin = hhmmToMinutes(startTime);
  const blockStart = startMin - travelMinutesEach;
  const blockEnd = startMin + durationMinutes + travelMinutesEach;
  const clippedStart = Math.max(openMin, Math.floor((Math.max(blockStart, openMin) - openMin) / SLOT_MINUTES) * SLOT_MINUTES + openMin);
  const clippedEnd = Math.min(closeMin, Math.ceil((Math.min(blockEnd, closeMin) - openMin) / SLOT_MINUTES) * SLOT_MINUTES + openMin);
  const slots = [];
  for (let m = clippedStart; m < clippedEnd; m += SLOT_MINUTES) slots.push(minutesToHHMM(m));
  return slots;
}

// Returns { closed, reason, slots: ['09:00', ...] } - valid booking *start* times for a
// given YYYY-MM-DD date, given how long the job itself takes and how much driving time
// (each way) needs to be blocked around it.
function computeSlotsForDate(dateStr, { durationMinutes = SLOT_MINUTES, travelMinutesEach = 0 } = {}) {
  const avail = readAvailability();
  const dayHours = getDayHours(avail, dateStr);
  if (!dayHours) {
    const d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d.getTime())) return { closed: true, reason: 'invalid_date', slots: [] };
    return { closed: true, reason: avail.blockedDates.includes(dateStr) ? 'blocked' : 'outside_hours', slots: [] };
  }
  const { openMin, closeMin } = dayHours;
  const blocked = new Set(avail.blockedSlots[dateStr] || []);
  const slots = [];
  for (let m = openMin; m + durationMinutes <= closeMin; m += SLOT_MINUTES) {
    const t = minutesToHHMM(m);
    const need = getBlockSlots(avail, dateStr, t, durationMinutes, travelMinutesEach) || [];
    if (need.every(s => !blocked.has(s))) slots.push(t);
  }
  return { closed: slots.length === 0, reason: slots.length === 0 ? 'fully_blocked' : null, slots };
}

function generateGiftCardCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const seg = () => Array.from({ length: 4 }, () => chars[crypto.randomInt(chars.length)]).join('');
  return `OBE-${seg()}-${seg()}-${seg()}`;
}

function issueGiftCards(lineItems, orderId, customerEmail, customerName) {
  const gcItems = lineItems.filter(li => String(li.productId || '').startsWith('gc-'));
  if (gcItems.length === 0) return [];
  const giftCards = readGiftCards();
  const issued = [];
  for (const li of gcItems) {
    const qty = li.quantity || 1;
    const amount = Number(li.priceAud);
    for (let i = 0; i < qty; i++) {
      const card = {
        code: generateGiftCardCode(),
        balance: amount,
        originalBalance: amount,
        orderId,
        recipientEmail: customerEmail || '',
        issuedAt: new Date().toISOString(),
        redemptions: [],
        isVoid: false,
      };
      giftCards.push(card);
      issued.push(card);
    }
  }
  writeGiftCards(giftCards);
  if (customerEmail && issued.length > 0) {
    for (const card of issued) {
      const tmpl = emailGiftCard({ code: card.code, balance: card.originalBalance, customerName });
      sendEmail({ to: customerEmail, ...tmpl });
    }
  }
  return issued;
}

function readStaff() {
  try {
    const d = JSON.parse(cachedReadFile(STAFF_DB_PATH));
    return { members: d.members || [], activeJobs: d.activeJobs || [], completedJobs: d.completedJobs || [] };
  } catch { return { members: [], activeJobs: [], completedJobs: [] }; }
}
function writeStaff(data) { atomicWriteFile(STAFF_DB_PATH, JSON.stringify(data, null, 2)); }

function buildStaffStats(staffId, data) {
  const { activeJobs, completedJobs } = data;
  const active = activeJobs.filter(j => j.staffId === staffId);
  const completed = completedJobs.filter(j => j.staffId === staffId);
  const totalValue = completed.reduce((sum, j) => sum + (Number(j.value) || 0), 0);
  const ratings = completed.map(j => Number(j.rating)).filter(r => r > 0);
  const avgRating = ratings.length ? Math.round((ratings.reduce((s, r) => s + r, 0) / ratings.length) * 10) / 10 : null;
  return { staffId, activeJobs: active.length, completedJobs: completed.length, totalValue, avgRating };
}

// ── Misc helpers ──────────────────────────────────────────────────────────────

function countBy(items, predicate) {
  return items.reduce((sum, item) => sum + (predicate(item) ? 1 : 0), 0);
}
function formatCompactCurrency(value) {
  return new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD', notation: 'compact', maximumFractionDigits: 1 }).format(value || 0);
}

function buildAdminMetrics() {
  const orders = readOrders();
  const repairs = readRepairs();
  const quotes = readQuotes();
  const ewaste = readEwaste();
  const products = readProducts();
  const services = readServices();
  const software = readSoftware();
  const tutorials = readTutorials();
  const ai = readAI();
  const groups = readGroups();
  const customers = readCustomers();
  const sellers = readSellers();
  const repairColumns = Array.isArray(repairs.columns) ? repairs.columns : [];
  const openRepairs = repairColumns.reduce((sum, col) => sum + ((col.cards || []).length), 0);
  const awaitingQuotes = countBy(quotes, q => String(q.status || '').toLowerCase() === 'new');
  const ewasteTonnes = ewaste.reduce((sum, item) => sum + (Number(item.weightKg) || 0), 0) / 1000;
  const liveProducts = countBy(products, p => p.status === 'published');
  const draftTutorials = countBy(tutorials, t => t.status !== 'Published');
  const repeatCustomers = countBy(customers, c => {
    const ce = (c.email||'').toLowerCase().trim();
    const cn = (c.name||'').toLowerCase().trim();
    const cp = normalisePhone(c.phone||'');
    let count = 0;
    for (const o of orders) {
      const oe = (o.email||'').toLowerCase().trim();
      const on = (o.cust||'').toLowerCase().trim();
      const op = normalisePhone(o.phone||'');
      if ((ce && ce === oe) || (cn && cn === on) || (cp && cp === op)) count++;
    }
    return count > 1;
  });
  const repeatRate = customers.length ? Math.round((repeatCustomers / customers.length) * 100) : 0;
  const outstandingSellerValue = sellers.reduce((sum, s) => sum + (Number(s.payoutDue) || 0), 0);

  // 7-day overview stats, measured by WHEN THE MONEY ARRIVED, not when the order
  // was raised and not whether it is fully settled. Work is invoiced on terms and
  // paid off by instalments, so an order's creation date says nothing about when
  // it earned: a month-old invoice settled today is income today, and one
  // instalment of a plan is income on the day it lands. Every payment dated
  // inside the window counts, refunds included, which are stored as negative
  // amounts and so net off on their own.
  //
  // Payment dates are day-granular, so the window is the last 7 calendar days
  // including today, not a rolling 168 hours.
  const sevenDayCutoff = new Date(); sevenDayCutoff.setHours(0, 0, 0, 0);
  sevenDayCutoff.setDate(sevenDayCutoff.getDate() - 6);
  let revenue7dRaw = 0;
  const orderIdsPaid7d = new Set();
  for (const o of orders) {
    for (const p of (o.payments || [])) {
      const amt = Number(p.amount) || 0;
      if (!amt) continue;
      const d = parseAuDateStr(p.date || '');
      if (!d || d < sevenDayCutoff) continue;
      revenue7dRaw += amt;
      if (amt > 0) orderIdsPaid7d.add(o.id);
    }
  }
  const revenue7d  = Math.round(revenue7dRaw * 100) / 100;
  const orders7d   = orderIdsPaid7d.size;

  return {
    overview: { revenue7d, orders7d, openRepairs, quotesAwaiting: awaitingQuotes },
    subtitles: {
      orders: `${orders.length} total orders`,
      repairs: `kanban · ${openRepairs} open jobs`,
      quotes: `${awaitingQuotes} awaiting reply · SLA 24h`,
      ewaste: `${ewasteTonnes.toFixed(1)}t diverted YTD`,
      products: `${liveProducts} SKUs live`,
      services: `${services.length} active services`,
      software: `${software.length} products listed`,
      tutorials: `${tutorials.length} tutorials · ${draftTutorials} in draft`,
      ai: `${ai.models.length} models · ${ai.boxes.length} inference boxes`,
      groups: `${groups.length} member groups`,
      customers: `${customers.length} active · ${repeatRate}% repeat`,
      sellers: `${sellers.length} consignments · ${formatCompactCurrency(outstandingSellerValue)} outstanding`,
    },
  };
}

function normalizePolicySlug(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
// Must match the audience keys the public site's "viewing as" selector offers
// (POLICY_AUDIENCE_LABELS/POLICY_AUDIENCE_ORDER in pages-info.jsx and pages-admin.jsx)
//, these are the only groups a policy can belong to.
const POLICY_AUDIENCES = ['all', 'private', 'commercial', 'seller'];
function validatePolicyPayload(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Policy payload must be a JSON object.';
  if (typeof value.title !== 'string' || !value.title.trim()) return 'Field "title" is required.';
  if (!POLICY_AUDIENCES.includes(value.audience)) return 'Field "audience" must be one of: ' + POLICY_AUDIENCES.join(', ') + '.';
  if (typeof value.slug !== 'string' || !value.slug.trim()) return 'Field "slug" is required.';
  if (!normalizePolicySlug(value.slug)) return 'Field "slug" must include letters or numbers.';
  if (typeof value.body !== 'string' || !value.body.trim()) return 'Field "body" is required.';
  if (value.publishedAt != null && Number.isNaN(Date.parse(String(value.publishedAt)))) return 'Field "publishedAt" must be a valid date string.';
  if (value.publishedBy != null && (typeof value.publishedBy !== 'string' || !value.publishedBy.trim())) return 'Field "publishedBy" must be a non-empty string when provided.';
  return null;
}
function policyKey(audience, slug) { return `${audience}::${normalizePolicySlug(slug)}`; }
// The default-only half of the merge never changes at runtime, so build it once
// at module load instead of re-allocating every default object on every request.
const POLICY_DEFAULTS_MAP = new Map(POLICY_DEFAULTS.map(d => [policyKey(d.audience, d.slug), {
  id: `default:${d.audience}:${d.slug}`,
  audience: d.audience, slug: d.slug, title: d.title, body: d.body,
  status: 'published', isDefault: true,
  updatedAt: d.updatedAt, publishedAt: d.updatedAt,
}]));
// Merges the built-in defaults (shipped in code, since policies.db is gitignored
// and starts empty on every fresh deploy) with any staff overrides saved to
// policies.db, keyed by audience+slug - an override replaces its matching default.
function getEffectivePolicies() {
  const byKey = new Map(POLICY_DEFAULTS_MAP);
  for (const item of readPolicies()) {
    byKey.set(policyKey(item.audience, item.slug), { ...item, isDefault: false });
  }
  return Array.from(byKey.values());
}

// ── Auth / session helpers ────────────────────────────────────────────────────

function now() { return Date.now(); }
function randomId() { return crypto.randomBytes(32).toString('hex'); }

function maskEmail(email) {
  const [local = '', domain = ''] = String(email || '').split('@');
  if (!domain) return '';
  return `${local.slice(0, 2)}***@${domain}`;
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  return Object.fromEntries(raw.split(';').map(v => v.trim()).filter(Boolean).map(kv => {
    const i = kv.indexOf('=');
    return [decodeURIComponent(kv.slice(0, i)), decodeURIComponent(kv.slice(i + 1))];
  }));
}

function json(res, code, body) {
  const payload = JSON.stringify(body);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Strict-Transport-Security': HSTS_VALUE,
  };
  const acceptEnc = (res.req && res.req.headers && res.req.headers['accept-encoding']) || '';
  if (acceptEnc.includes('gzip') && payload.length > 1024) {
    zlib.gzip(Buffer.from(payload), { level: 6 }, (err, buf) => {
      if (err) { res.writeHead(code, headers); res.end(payload); return; }
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
      res.writeHead(code, headers);
      res.end(buf);
    });
  } else {
    res.writeHead(code, headers);
    res.end(payload);
  }
}

function isoNow() { return new Date().toISOString(); }

function operationMeta({ session, action, changed = {}, status = 'ok', reason = null, details = null }) {
  return { action, status, timestamp: isoNow(), actor: session?.username || 'unknown', changed, reason, details };
}

function auditAdminAction({ req, session, action, result }) {
  const record = {
    timestamp: isoNow(),
    actor: session?.username || 'unknown',
    ip: getIp(req),
    action,
    status: result?.status || 'unknown',
    changed: result?.changed || {},
    reason: result?.reason || null,
  };
  try { fs.appendFileSync(ADMIN_AUDIT_LOG_PATH, JSON.stringify(record) + '\n'); } catch {}
}

function readJson(req, maxBytes = 1e6) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > maxBytes) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('invalid_json')); } });
    req.on('error', reject);
  });
}

async function parseJsonBody(res, req) {
  try { return { ok: true, body: await readJson(req) }; }
  catch { json(res, 400, { error: 'invalid_json', message: 'Request body must be valid JSON.' }); return { ok: false }; }
}

function failValidation(res, message) {
  json(res, 422, { error: 'invalid_payload', message });
  return null;
}

async function parseForumPayload(res, req, validate) {
  const parsed = await parseJsonBody(res, req);
  if (!parsed.ok) return null;
  const validationError = validate(parsed.body);
  if (validationError) return failValidation(res, validationError);
  return parsed.body;
}

function isPrivateIp(ip) {
  if (!ip) return false;
  return ip === '127.0.0.1' || ip === '::1' ||
    /^10\./.test(ip) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    /^192\.168\./.test(ip) ||
    /^::ffff:(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
}

function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function getIp(req) {
  const remoteIp = req.socket.remoteAddress || 'unknown';
  // Only trust CF-Connecting-IP / X-Forwarded-For from loopback. Cloudflare Tunnel
  // (cloudflared) always connects from loopback, so this is sufficient. Trusting
  // all private IPs would allow anyone on the LAN to spoof an allowlisted IP.
  if (isLoopback(remoteIp)) {
    const cf = (req.headers['cf-connecting-ip'] || '').trim();
    if (cf) return cf;
    const forwarded = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return remoteIp;
}

function isSecureRequest(req) {
  const xfProto = (req.headers['x-forwarded-proto'] || '').toString().split(',')[0].trim().toLowerCase();
  return req.socket.encrypted || xfProto === 'https';
}

// Set / clear both customer session cookies in one call (forum + portal share the same accounts)
function setCustomerSessionCookies(res, user, req) {
  const sid = randomId();
  const sessionData = { id: user.id, username: user.username, displayName: user.displayName, createdAt: user.createdAt, expiresAt: now() + PORTAL_SESSION_TTL_MS };
  portalSessions.set(sid, sessionData);
  saveSessionsToDisk(PORTAL_SESSIONS_DB_PATH, portalSessions);
  res.setHeader('Set-Cookie', [
    customerSessionCookie('oe_portal_session', sid, Math.floor(PORTAL_SESSION_TTL_MS / 1000), req),
  ]);
  return sid;
}
function clearCustomerSessionCookies(res, req, portalSid) {
  if (portalSid) { portalSessions.delete(portalSid); saveSessionsToDisk(PORTAL_SESSIONS_DB_PATH, portalSessions); }
  res.setHeader('Set-Cookie', [
    customerSessionCookie('oe_portal_session', '', 0, req),
  ]);
}

function sessionCookie(name, value, maxAgeSec, req) {
  const parts = [`${name}=${value}`, 'HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${maxAgeSec}`];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

// Customer session cookies need Domain set to the parent domain so they're shared
// across all subdomains (forum., portal., games., etc.). Localhost is exempt
// browsers already share cookies across ports on the same hostname.
function sharedDomain() {
  try {
    const hostname = new URL(getSiteUrl()).hostname;
    if (hostname === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return null;
    const parts = hostname.split('.');
    // For country-code second-levels like .com.au keep last 3 parts, else last 2
    const root = (parts.length >= 3 && parts[parts.length - 2].length <= 4)
      ? parts.slice(-3).join('.')
      : parts.slice(-2).join('.');
    return '.' + root; // e.g. .outbackelectronics.com.au
  } catch { return null; }
}
function customerSessionCookie(name, value, maxAgeSec, req) {
  const parts = [`${name}=${value}`, 'HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${maxAgeSec}`];
  const domain = sharedDomain();
  if (domain) parts.push(`Domain=${domain}`);
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

// ── CSRF helpers (double-submit cookie) ──────────────────────────────────────
function csrfCookie(value, req) {
  const parts = [`_csrf=${value}`, 'SameSite=Strict', 'Path=/', 'Max-Age=86400'];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}
function ensureCsrfCookie(req, res) {
  const existing = parseCookies(req)._csrf || '';
  const token = existing.length === 64 ? existing : crypto.randomBytes(32).toString('hex');
  if (!existing || existing.length !== 64) res.setHeader('Set-Cookie', csrfCookie(token, req));
  return token;
}
function verifyCsrf(req, res) {
  const header = (req.headers['x-csrf-token'] || '').trim();
  const cookie = (parseCookies(req)._csrf || '').trim();
  if (!header || !cookie || header.length !== 64 || cookie.length !== 64) {
    json(res, 403, { error: 'csrf_required' }); return false;
  }
  try {
    if (!crypto.timingSafeEqual(Buffer.from(header, 'hex'), Buffer.from(cookie, 'hex'))) {
      json(res, 403, { error: 'csrf_invalid' }); return false;
    }
  } catch { json(res, 403, { error: 'csrf_invalid' }); return false; }
  return true;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  try {
    if (!stored || typeof stored !== 'string') return false;
    const [salt, hash] = stored.split(':');
    if (!salt || !hash) return false;
    const attemptBuf = crypto.scryptSync(password, salt, 64);
    const hashBuf = Buffer.from(hash, 'hex');
    if (attemptBuf.length !== hashBuf.length) return false;
    return crypto.timingSafeEqual(attemptBuf, hashBuf);
  } catch {
    return false;
  }
}

// Hash the admin password once at startup so it is never compared plaintext at runtime.
// If the env var is not set, ADMIN_PASSWORD_HASH stays null and the env-var login path is disabled.
const ADMIN_PASSWORD_HASH = ADMIN_PASSWORD_RAW.length > 0 ? hashPassword(ADMIN_PASSWORD_RAW) : null;

function getSession(req) {
  const sid = parseCookies(req).oe_admin_session;
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session || session.expiresAt < now()) { if (sid) { sessions.delete(sid); saveSessionsToDisk(SESSIONS_DB_PATH, sessions); } return null; }
  return { sid, ...session };
}
function requireRole(req, res, minRole = 'owner') {
  const session = getSession(req);
  if (!session) { json(res, 401, { error: 'unauthorized' }); return null; }
  const level = ROLE_LEVELS[session.role] ?? -1;
  const required = ROLE_LEVELS[minRole] ?? 99;
  if (level < required) { json(res, 403, { error: 'forbidden' }); return null; }
  return session;
}
function requireAdmin(req, res) { return requireRole(req, res, 'owner'); }

function isIpAllowed(ip) { return ADMIN_IP_ALLOWLIST.length === 0 || ADMIN_IP_ALLOWLIST.includes(ip); }
function isLocked(ip) { const e = loginAttempts.get(ip); return !!e && e.lockedUntil && e.lockedUntil > now(); }
function trackFailure(ip) {
  const t = now();
  const entry = loginAttempts.get(ip) || { attempts: [], lockedUntil: 0 };
  entry.attempts = entry.attempts.filter(ts => ts > t - RATE_WINDOW_MS);
  entry.attempts.push(t);
  if (entry.attempts.length >= RATE_MAX_ATTEMPTS) { entry.lockedUntil = t + LOCKOUT_MS; entry.attempts = []; }
  loginAttempts.set(ip, entry);
  // Persist lockouts immediately so a restart can't clear them
  if (entry.lockedUntil > t) saveRateLimitState();
}
function clearFailures(ip) { loginAttempts.delete(ip); }
function publicRateLimited(ip, bucket) {
  const key = `${bucket}:${ip}`;
  const t = now();
  const timestamps = (publicRateCounts.get(key) || []).filter(ts => ts > t - PUBLIC_RATE_WINDOW_MS);
  if (timestamps.length >= (PUBLIC_RATE_LIMITS[bucket] || 10)) return true;
  timestamps.push(t);
  publicRateCounts.set(key, timestamps);
  return false;
}


function getPortalSession(req) {
  const sid = parseCookies(req).oe_portal_session;
  if (!sid) return null;
  const session = portalSessions.get(sid);
  if (!session || session.expiresAt < now()) { if (sid) { portalSessions.delete(sid); saveSessionsToDisk(PORTAL_SESSIONS_DB_PATH, portalSessions); } return null; }
  return { sid, ...session };
}

// ── Membership tier access helpers ───────────────────────────────────────────
function getMemberActiveTier(username) {
  if (!username) return null;
  const { tiers, subscriptions } = readMemberships();
  const sub = (subscriptions || []).find(s => s.username === username && s.status === 'active');
  if (!sub) return null;
  return (tiers || []).find(t => t.id === sub.tierId) || null;
}

function memberCanAccess(username, requiredTierId) {
  if (!requiredTierId) return true; // public
  const { tiers } = readMemberships();
  const requiredTier = tiers.find(t => t.id === requiredTierId);
  if (!requiredTier) return true; // required tier doesn't exist, allow access
  const userTier = getMemberActiveTier(username);
  if (!userTier) return false; // no membership
  const userPrice = Number(userTier.price || userTier.priceAud) || 0;
  const requiredPrice = Number(requiredTier.price || requiredTier.priceAud) || 0;
  return userPrice >= requiredPrice;
}

// ── Static file serving ───────────────────────────────────────────────────────

// Only files under these directories may be served. Data files (.db), .env,
// server.js, logs, etc. live in __dirname but must never be web-accessible.
const ALLOWED_SERVE_ROOTS = [
  path.join(__dirname, 'dist') + '/',
  path.join(__dirname, 'public') + '/',
  path.join(__dirname, 'assets') + '/',
];

// spaRoutes: Set of route names to serve rootFile for (main SPA).
// Strict CSP for ad-free services (admin, portal): no 'unsafe-inline' for
// scripts, inline <script> blocks in the built HTML are allowed via SHA-256
// hashes computed lazily from dist/ (which only exists after a build).
const _inlineScriptHashCache = new Map();
function inlineScriptHashes(rootFile) {
  if (_inlineScriptHashCache.has(rootFile)) return _inlineScriptHashCache.get(rootFile);
  let hashes = [];
  try {
    const html = fs.readFileSync(path.join(__dirname, rootFile.replace(/^\//, '')), 'utf8');
    const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
      if (m[1].trim()) hashes.push(`'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`);
    }
  } catch { return []; } // dist not built yet, don't cache, retry next request
  _inlineScriptHashCache.set(rootFile, hashes);
  return hashes;
}
function strictCsp(rootFile) {
  const hashes = inlineScriptHashes(rootFile).join(' ');
  return "default-src 'self'; " +
    `script-src 'self'${hashes ? ' ' + hashes : ''}; ` +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "img-src 'self' data: https:; " +
    "font-src 'self' data: https://fonts.gstatic.com; " +
    "connect-src 'self' https://nominatim.openstreetmap.org; " +
    "frame-src 'self' https://www.openstreetmap.org; " +
    "frame-ancestors 'none';";
}

// Pass null to serve rootFile for all non-asset paths (forum/admin/portal).
function serveStatic(req, res, urlPath, rootFile, spaRoutes = null, cspOverride = null) {
  const cleanPath = String(urlPath || '/').split('?')[0];
  const isAsset = cleanPath.startsWith('/assets/') || /\.(jsx|js|css|png|ico|jpg|svg|woff2?|txt)$/.test(cleanPath);
  let safePath;
  if (cleanPath === '/') {
    safePath = rootFile;
  } else if (isAsset) {
    safePath = cleanPath;
  } else if (spaRoutes !== null) {
    const stripped = cleanPath.replace(/^\/+/, '');
    const isSpaRoute = spaRoutes.has(stripped) || [...spaRoutes].some(r => stripped.startsWith(r + '/'));
    safePath = isSpaRoute ? rootFile : cleanPath;
  } else {
    safePath = rootFile;
  }

  // For dist-rooted servers, check dist/ first for any path, then fall back to the root
  const distRoot = rootFile.startsWith('/dist/');
  const candidates = [];
  if (distRoot) {
    candidates.push(path.join(__dirname, 'dist', safePath));
  }
  candidates.push(path.join(__dirname, safePath));
  // Also check public/ for static-only files (sw.js, offline.html, etc.)
  candidates.push(path.join(__dirname, 'public', safePath));

  const tryRead = (paths, idx) => {
    if (idx >= paths.length) { return sendErrorPage(req, res, 404, 'Not found', ERROR_404_HTML); }
    const filePath = paths[idx];
    if (!ALLOWED_SERVE_ROOTS.some(root => filePath.startsWith(root))) { return tryRead(paths, idx + 1); }

    const ext = path.extname(filePath).toLowerCase();
    const types = { '.html': 'text/html', '.jsx': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2' };
    const isSoftwareDownload = filePath.includes('/assets/uploads/software/') && !filePath.includes('/.chunks/');
    const isImmutable = /\.(js|css|png|jpg|jpeg|webp|gif|svg|ico|woff2?)$/.test(ext) && !isSoftwareDownload;
    const cacheHeader = isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache, must-revalidate';
    const isHtml = ext === '.html';
    const isEmbeddable = isHtml && cleanPath.startsWith('/assets/') && !cleanPath.startsWith('/assets/uploads/');
    const securityHeaders = isHtml ? {
      'X-Frame-Options': isEmbeddable ? 'SAMEORIGIN' : 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Strict-Transport-Security': HSTS_VALUE,
      'Permissions-Policy': PERMISSIONS_POLICY,
      'Content-Security-Policy': isEmbeddable
        ? "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://nominatim.openstreetmap.org; frame-src https://www.openstreetmap.org; frame-ancestors 'self';"
        : (cspOverride || PUBLIC_CSP),
    } : { 'X-Content-Type-Options': 'nosniff', 'Strict-Transport-Security': HSTS_VALUE };
    const isPdf = ext === '.pdf';
    const expiresDate = isImmutable
      ? new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString()
      : new Date(0).toUTCString();

    // Stream large binary downloads directly, no buffering in memory.
    if (isSoftwareDownload || isPdf) {
      fs.stat(filePath, (statErr, stat) => {
        if (statErr) return tryRead(paths, idx + 1);
        const totalSize = stat.size;
        const rangeHeader = req.headers['range'];
        const filename = path.basename(filePath).replace(/^\d+-/, '');
        const baseHeaders = {
          'Content-Type': types[ext] || 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
          'Strict-Transport-Security': HSTS_VALUE,
        };
        if (rangeHeader) {
          const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
          const start = match && match[1] !== '' ? parseInt(match[1], 10) : 0;
          const end = match && match[2] !== '' ? parseInt(match[2], 10) : totalSize - 1;
          if (!match || start > end || end >= totalSize) {
            res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
            return res.end();
          }
          res.writeHead(206, { ...baseHeaders, 'Content-Range': `bytes ${start}-${end}/${totalSize}`, 'Content-Length': end - start + 1 });
          fs.createReadStream(filePath, { start, end }).pipe(res);
        } else {
          res.writeHead(200, { ...baseHeaders, 'Content-Length': totalSize });
          const stream = fs.createReadStream(filePath);
          stream.on('error', () => { if (!res.headersSent) res.end(); else res.destroy(); });
          stream.pipe(res);
        }
      });
      return;
    }

    fs.readFile(filePath, (err, data) => {
      if (err) return tryRead(paths, idx + 1);
      if (ext === '.html' && (data.includes('<!--SHOP_COPYRIGHT-->') || data.includes('{{tradingName}}'))) {
        data = Buffer.from(applyShopTemplate(data.toString('utf8')), 'utf8');
      }
      // SPA routes that have no per-route OG entry are served straight from
      // dist/index.html here rather than through serveIndexWithOg. They still
      // need the server-rendered content and business meta, so inject both.
      if (ext === '.html' && data.includes('<!--SSR_CONTENT-->')) {
        const ssrOg = resolveOgTags(cleanPath);
        const text = injectBusinessMeta(injectSsrShell(data.toString('utf8'), cleanPath, ssrOg));
        data = Buffer.from(text, 'utf8');
      }
      const extraHeaders = {};
      const baseHeaders = {
        'Content-Type': (types[ext] || 'application/octet-stream'),
        'Cache-Control': cacheHeader,
        'Expires': expiresDate,
        ...securityHeaders,
        ...extraHeaders,
      };
      const compressible = new Set(['.js', '.jsx', '.css', '.html', '.svg', '.json', '.txt', '.xml']);
      const acceptEnc = req.headers['accept-encoding'] || '';
      if (compressible.has(ext) && acceptEnc.includes('gzip')) {
        const cached = gzipCache.get(filePath);
        if (cached) {
          res.writeHead(200, { ...baseHeaders, 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' });
          res.end(cached);
        } else {
          zlib.gzip(data, { level: 6 }, (gzErr, buf) => {
            if (gzErr) { res.writeHead(200, baseHeaders); res.end(data); return; }
            if (isImmutable) gzipCache.set(filePath, buf);
            res.writeHead(200, { ...baseHeaders, 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' });
            res.end(buf);
          });
        }
      } else {
        res.writeHead(200, baseHeaders);
        res.end(data);
      }
    });
  };
  tryRead(candidates, 0);
}

// ── OG tag injection for social crawlers ─────────────────────────────────────

// Page titles and descriptions below use {{tradingName}}, {{tagline}} and
// {{location}} placeholders, filled from Settings, Shop when the page is served
// (see resolveOgTags), so the business name is never written into the code.
function ogBaseUrl() { return String(getSiteUrl() || '').replace(/\/+$/, ''); }

const STATIC_OG = {
  '/':          { title: '{{tradingName}} - {{tagline}}', description: 'Arduino & microcontroller builds, PC & phone repairs, software and AI solutions, and off-grid electronics - serving remote Australia by appointment.', image: '/assets/og-image.webp' },
  '/home':      { title: '{{tradingName}} - {{tagline}}', description: 'Arduino & microcontroller builds, PC & phone repairs, software and AI solutions, and off-grid electronics - serving remote Australia by appointment.', image: '/assets/og-image.webp' },
  '/shop':        { title: 'Shop - {{tradingName}}',           description: 'Browse rugged laptops, solar gear, satellite comms, UHF radios and off-grid tools built for remote Australia.',           image: '/assets/og-image.webp' },
  '/services':    { title: 'Services - {{tradingName}}',       description: 'Expert repairs, field service and bench diagnostics for rugged devices. Book a repair or drop in.',                       image: '/assets/og-image.webp' },
  '/groups':      { title: 'Community Groups - {{tradingName}}', description: 'Connect with community chapters across remote Australia. Find your local {{tradingName}} group.',                  image: '/assets/og-image.webp' },
  '/memberships': { title: 'Memberships - {{tradingName}}',    description: 'Join the {{tradingName}} community. Member discounts, priority repairs and exclusive access.',                       image: '/assets/og-image.webp' },
  '/tutorials':   { title: 'Tutorials - {{tradingName}}',      description: 'Field guides, how-to videos and repair tutorials for off-grid gear and rugged electronics.',                            image: '/assets/og-image.webp' },
  '/software':    { title: 'Software Library - {{tradingName}}', description: 'Download firmware, drivers and utilities for rugged devices and off-grid hardware.',                                  image: '/assets/og-image.webp' },
  '/ai':          { title: 'Edge AI - {{tradingName}}',        description: 'Offline-capable AI models and inference hardware for remote deployments. No cloud required.',                           image: '/assets/og-image.webp' },
  '/ewaste':      { title: 'eWaste Take-Back - {{tradingName}}', description: 'Responsible eWaste recycling and take-back for old electronics. Drop in or arrange a pickup.',                        image: '/assets/og-image.webp' },
  '/contact':     { title: 'Contact - {{tradingName}}',        description: null, image: '/assets/og-image.webp' },
  '/quote':       { title: 'Request a Quote - {{tradingName}}', description: 'Need a custom kit or bulk order? Request a quote from {{tradingName}}.',                                          image: '/assets/og-image.webp' },
  '/about':       { title: 'About - {{tradingName}}',           description: 'Learn about {{tradingName}}, our mission, team, and commitment to remote Australia.',                           image: '/assets/og-image.webp' },
  '/repairs':     { title: 'Repairs - {{tradingName}}',         description: 'Expert device repairs for rugged electronics, laptops, phones and off-grid gear. Drop in or book online.',          image: '/assets/og-image.webp' },
  '/policies':    { title: 'Policies - {{tradingName}}',        description: 'Shipping, returns, warranty and privacy policies for {{tradingName}}.',                                          image: '/assets/og-image.webp' },
  '/sellers':     { title: 'Info for Sellers - {{tradingName}}', description: 'Sell your surplus electronics through {{tradingName}}. Consignment and trade-in options available.',           image: '/assets/og-image.webp' },
  '/gift-cards':  { title: 'Gift Cards - {{tradingName}}',      description: 'Give the gift of rugged gear. {{tradingName}} gift cards, perfect for the remote tech enthusiast.',            image: '/assets/og-image.webp' },
  '/capability-statement': { title: 'Capability Statement - {{tradingName}}', description: 'Full-service electronics and technology provider in {{location}}. Repair, custom hardware, PCB design, SCADA, software, hosting and cybersecurity.', image: '/assets/og-image.webp' },
  '/sponsorship': { title: 'Sponsorship - {{tradingName}}', description: 'Sponsor specific {{tradingName}} equipment and receive labour-only service credits, a place on our Sponsorship Wall and more.', image: '/assets/og-image.webp' },
  '/reviews':     { title: 'Customer Reviews - {{tradingName}}', description: 'What customers across remote Australia say about {{tradingName}} repairs, builds and service.',                  image: '/assets/og-image.webp' },
};

function stripHtml(s) { return String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(); }

function resolveOgTagsRaw(pathname) {
  // Static routes
  if (STATIC_OG[pathname]) {
    const s = STATIC_OG[pathname];
    let description = s.description;
    if (description === null) {
      // Build from live settings
      try {
        const { shop } = readSettings();
        const loc = [shop.suburb, shop.state].filter(Boolean).join(' ');
        description = `Get in touch with the {{tradingName}} team.${loc ? ` Based in ${loc},` : ''} Serving remote Australia by appointment.`;
      } catch { description = 'Get in touch with the {{tradingName}} team. Serving remote Australia by appointment.'; }
    }
    return { title: s.title, description, image: s.image, url: ogBaseUrl() + pathname };
  }
  // Product deep link: /product/<sku-or-id>
  if (pathname.startsWith('/product/')) {
    const id = decodeURIComponent(pathname.slice('/product/'.length));
    if (id) {
      const products = readProducts().filter(p => p.status === 'published');
      const p = products.find(x => x.sku === id || String(x.id) === id || (x.slug && x.slug === id));
      if (p) {
        const price = p.price != null ? ` - $${Number(p.price).toLocaleString('en-AU', { minimumFractionDigits: 2 })}` : '';
        const body = p.description || p.desc;
        const desc = body ? stripHtml(body).slice(0, 160) : `${p.name}. Available at {{tradingName}}, rugged gear for remote Australia.`;
        return {
          title: `${p.name}${price} - {{tradingName}}`,
          description: desc,
          image: (p.images && p.images[0]) || '/assets/og-image.webp',
          url: `${ogBaseUrl()}/product/${encodeURIComponent(id)}`,
          type: 'product',
        };
      }
    }
    // Unknown product SKU, still serve index.html so React can handle it
    return { title: '{{tradingName}}', description: 'Rugged gear, solar kits, comms and tools built for remote Australia.', image: '/assets/og-image.webp', url: ogBaseUrl() + pathname };
  }
  // Service deep link: /service/<id>
  if (pathname.startsWith('/service/')) {
    const id = decodeURIComponent(pathname.slice('/service/'.length));
    if (id) {
      const services = readServices();
      const s = services.find(x => String(x.id) === id || (x.slug && x.slug === id));
      if (s) {
        const desc = s.description ? stripHtml(s.description).slice(0, 160) : `${s.name}. Expert service from {{tradingName}}.`;
        return {
          title: `${s.name} - {{tradingName}} Services`,
          description: desc,
          image: (s.images && s.images[0]) || '/assets/og-image.webp',
          url: `${ogBaseUrl()}/service/${encodeURIComponent(id)}`,
        };
      }
    }
    return { title: 'Services - {{tradingName}}', description: 'Expert repairs and field service for rugged electronics.', image: '/assets/og-image.webp', url: ogBaseUrl() + pathname };
  }
  // Tutorial series landing page: /tutorials/series/<slug>
  if (pathname.startsWith('/tutorials/series/')) {
    const slug = decodeURIComponent(pathname.slice('/tutorials/series/'.length));
    if (slug) {
      const parts = readTutorials().filter(t => t.status === 'Published' && t.series && slugify(t.series) === slug);
      if (parts.length) {
        const first = parts.slice().sort((a,b) => (Number(a.seriesOrder)||0) - (Number(b.seriesOrder)||0))[0];
        return {
          title: `${first.series} - {{tradingName}}`,
          description: `A ${parts.length}-part tutorial series from {{tradingName}}.`,
          image: first.coverImage || '/assets/og-image.webp',
          url: `${ogBaseUrl()}${pathname}`,
        };
      }
    }
    return { title: 'Tutorials - {{tradingName}}', description: 'Field guides, how-to videos and repair tutorials for off-grid gear and rugged electronics.', image: '/assets/og-image.webp', url: ogBaseUrl() + pathname };
  }
  // Tutorial deep link: /tutorial/<slug-or-id>
  if (pathname.startsWith('/tutorial/')) {
    const id = decodeURIComponent(pathname.slice('/tutorial/'.length));
    if (id) {
      const t = readTutorials().find(x => x.status === 'Published' && (x.slug === id || String(x.id) === id));
      if (t) {
        const desc = t.description ? stripHtml(t.description).slice(0, 160) : `${t.title} - a tutorial from {{tradingName}}.`;
        return {
          title: `${t.title} - {{tradingName}}`,
          description: desc,
          image: t.coverImage || '/assets/og-image.webp',
          url: `${ogBaseUrl()}/tutorial/${encodeURIComponent(id)}`,
          type: 'article',
        };
      }
    }
    return { title: 'Tutorials - {{tradingName}}', description: 'Field guides, how-to videos and repair tutorials for off-grid gear and rugged electronics.', image: '/assets/og-image.webp', url: ogBaseUrl() + pathname };
  }
  return null;
}

// Removes a separator left dangling when a placeholder resolved to nothing,
// e.g. "Shop - " when the trading name has not been set yet.
function fillOgText(text, b) {
  if (typeof text !== 'string') return text;
  return fillSiteContentPlaceholders(text, b).replace(/^\s*-(\s+|$)|(^|\s+)-\s*$/g, '').trim();
}
function resolveOgTags(pathname) {
  const og = resolveOgTagsRaw(pathname);
  if (!og) return og;
  const b = getBusinessIdentity();
  return { ...og, title: fillOgText(og.title, b), description: fillOgText(og.description, b) };
}

const ESC_HTML_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function escOg(s) { return String(s || '').replace(/[&<>"]/g, c => ESC_HTML_MAP[c]); }

let _heroPreloadCache = { html: '', expires: 0 };
function getHeroImagePreload() {
  // Recomputing this reads + parses products.db on every home-page request.
  // Cache for a short window so the document TTFB stays low under load.
  const now = Date.now();
  if (now < _heroPreloadCache.expires) return _heroPreloadCache.html;
  const html = _computeHeroImagePreload();
  _heroPreloadCache = { html, expires: now + 30000 };
  return html;
}
function _computeHeroImagePreload() {
  try {
    const products = readProducts().filter(p => p.status === 'published');
    const hero = products.find(p => p.infiniteStock || p.stock > 0) || products[0];
    if (hero && hero.images && hero.images.length > 0) {
      const src = hero.images[0];
      if (src.startsWith('/assets/uploads/')) {
        const u = w => `/api/thumb?src=${encodeURIComponent(src)}&w=${w}&q=82`;
        const srcset = [600, 800, 1000, 1200].map(w => `${u(w)} ${w}w`).join(', ');
        // Mirror the hero <img> srcset/sizes so the preload matches the variant
        // the browser actually picks, no wasted second download.
        return `<link rel="preload" as="image" href="${u(1000)}" imagesrcset="${srcset}" imagesizes="(max-width: 900px) 100vw, 560px" fetchpriority="high">`;
      }
    }
  } catch {}
  return '';
}

let _indexTemplateCache = { template: null, mtimeMs: 0 };
function readIndexTemplate(distPath, cb) {
  // The base index.html never changes between deploys; avoid re-reading it from
  // disk on every document request. Invalidate via mtime so a deploy is picked up.
  fs.stat(distPath, (statErr, stat) => {
    if (!statErr && _indexTemplateCache.template != null && stat.mtimeMs === _indexTemplateCache.mtimeMs) {
      return cb(null, _indexTemplateCache.template);
    }
    fs.readFile(distPath, 'utf8', (err, template) => {
      if (err) return cb(err);
      if (!statErr) _indexTemplateCache = { template, mtimeMs: stat.mtimeMs };
      cb(null, template);
    });
  });
}

function buildJsonLd(og, pathname) {
  // Product pages describe the product itself, including its specifications as
  // additionalProperty, so search engines can read the spec table rather than
  // guessing at prose.
  if (pathname.startsWith('/product/')) {
    const id = decodeURIComponent(pathname.slice('/product/'.length));
    if (!id) return '';
    const p = readProducts().filter(x => x.status === 'published')
      .find(x => x.sku === id || String(x.id) === id || (x.slug && x.slug === id));
    if (!p) return '';
    const hasVariants = Array.isArray(p.variants) && p.variants.length > 0;
    const price = hasVariants
      ? Math.min(...p.variants.map(v => Number(v.price) || 0).filter(n => n > 0))
      : Number(p.priceAud ?? p.price) || 0;
    const inStock = p.infiniteStock
      ? true
      : hasVariants
        ? p.variants.some(v => (Number(v.stock) || 0) > 0)
        : (Number(p.stock) || 0) > 0;
    const specs = (Array.isArray(p.specs) ? p.specs : [])
      .filter(sp => sp && sp.name && sp.value)
      .map(sp => ({ '@type': 'PropertyValue', name: String(sp.name), value: String(sp.value) }));
    const ldProduct = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: p.name,
      ...((p.description || p.desc) ? { description: stripHtml(p.description || p.desc).slice(0, 500) } : {}),
      ...(p.sku ? { sku: p.sku } : {}),
      ...(p.brand ? { brand: { '@type': 'Brand', name: p.brand } } : {}),
      ...(p.images && p.images.length > 0 ? { image: p.images.map(u => (u.startsWith('http') ? u : ogBaseUrl() + u)) } : {}),
      ...(specs.length > 0 ? { additionalProperty: specs } : {}),
      ...(price > 0 ? { offers: {
        '@type': 'Offer',
        price: price.toFixed(2),
        priceCurrency: 'AUD',
        availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        url: `${ogBaseUrl()}/product/${encodeURIComponent(id)}`,
      } } : {}),
    };
    return `<script type="application/ld+json">${JSON.stringify(ldProduct)}</script>`;
  }
  const isHome = pathname === '/' || pathname === '/home';
  if (!isHome) return '';
  const b = getBusinessIdentity();
  const address = {
    '@type': 'PostalAddress',
    addressCountry: 'AU',
    ...(b.streetAddress ? { streetAddress:   b.streetAddress } : {}),
    ...(b.suburb        ? { addressLocality: b.suburb }        : {}),
    ...(b.state         ? { addressRegion:   b.state   }       : {}),
    ...(b.postcode      ? { postalCode:      b.postcode }      : {}),
  };
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: b.tradingName,
    legalName: b.tradingName,
    url: ogBaseUrl(),
    logo: `${ogBaseUrl()}/assets/logo.webp`,
    image: `${ogBaseUrl()}/assets/og-image.webp`,
    description: og.description,
    address,
    // ABN, published so business-verification and scam-checker crawlers can
    // match the site against the ABR record without executing any JavaScript.
    ...(b.abn ? { identifier: [{ '@type': 'PropertyValue', name: 'ABN', value: b.abn }], taxID: b.abn, vatID: b.abn } : {}),
    ...(b.phone ? { telephone: b.phone } : {}),
    ...(b.email ? { email: b.email }     : {}),
    areaServed: 'AU',
  };
  return `<script type="application/ld+json">${JSON.stringify(ld)}</script>`;
}

// ── Server-side rendered content shell ───────────────────────────────────────
//
// The public site is a client-rendered React SPA, so anything that does not run
// JavaScript used to receive an empty <div id="root"> and a "this site requires
// JavaScript" notice. That is everything that matters for trust and discovery:
// search crawlers, link-preview bots, ABN lookup and scam-checker crawlers,
// accessibility tooling, and anyone reading view-source.
//
// Every main-site document response now carries a real rendering of the page,
// built on the server from live settings.db plus the published catalogue. The
// business identity block (registered name, ABN, address, phone, email) is
// present as plain text on every page, not injected client-side. React clears
// the container when it mounts, so browsers with JS see the SPA as before.
//
// The marker replaced here is <!--SSR_CONTENT--> inside #root in index.html.

// The business's own details (name, ABN, address, phone, email, tagline,
// description) come only from settings.db, edited in admin under Settings,
// Shop. There are deliberately no defaults in code: a field left blank stays
// blank and is left off the page, and the admin Overview lists what's missing.
function getBusinessIdentity() {
  let shop = {};
  try { shop = readSettings().shop || {}; } catch {}
  const pick = (key) => (typeof shop[key] === 'string' ? shop[key].trim() : '');
  const b = {
    tradingName: pick('tradingName'),
    abn: pick('abn'),
    streetAddress: pick('streetAddress'),
    suburb: pick('suburb'),
    state: pick('state'),
    postcode: pick('postcode'),
    phone: pick('phone'),
    email: pick('email'),
    tagline: pick('tagline'),
    description: pick('description'),
    siteUrl: pick('siteUrl'),
  };
  b.locality = [b.suburb, b.state, b.postcode].filter(Boolean).join(' ');
  b.address = [b.streetAddress, b.locality].filter(Boolean).join(', ');
  b.phoneHref = b.phone.replace(/[^\d+]/g, '');
  b.website = b.siteUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return b;
}
function shopName() { return getBusinessIdentity().tradingName; }

// Shop details the site shows publicly, for the admin Overview's "incomplete"
// warning. Nothing fills these in automatically, so a gap must be visible.
const REQUIRED_SHOP_FIELDS = [
  ['tradingName', 'Trading name'], ['abn', 'ABN'], ['streetAddress', 'Street address'], ['suburb', 'Suburb / town'],
  ['state', 'State'], ['postcode', 'Postcode'], ['phone', 'Phone'], ['email', 'Email'], ['siteUrl', 'Site URL'],
  ['tagline', 'Tagline'], ['description', 'Description'], ['acknowledgmentPeople', 'Acknowledgment, People'],
  ['acknowledgmentCountry', 'Acknowledgment, Country'],
];
function missingShopFields() {
  let shop = {};
  try { shop = readSettings().shop || {}; } catch {}
  return REQUIRED_SHOP_FIELDS.filter(([k]) => !String(shop[k] || '').trim()).map(([key, label]) => ({ key, label }));
}

// Site content may reference live business details with the same {{...}}
// placeholder convention the policy documents use, so copy never hardcodes an
// address or phone number that later changes in settings.
function fillSiteContentPlaceholders(text, b) {
  if (typeof text !== 'string' || !text.includes('{{')) return text;
  const values = {
    location: [b.suburb, b.state].filter(Boolean).join(', '),
    tradingName: b.tradingName,
    tagline: b.tagline,
    abn: b.abn,
    phone: b.phone,
    email: b.email,
    address: b.address,
  };
  return text
    .replace(/\{\{(\w+)\}\}/g, (match, key) => (key in values ? values[key] : match))
    .replace(/ {2,}/g, ' ')
    .trim();
}

// Stored site content merged over the defaults, with placeholders resolved.
// This is what both the SSR shell and the SPA render.
function getSiteContent() {
  let stored = {};
  try { stored = readSettings().siteContent || {}; } catch {}
  const b = getBusinessIdentity();
  const out = {};
  for (const [key, v] of Object.entries(stored)) out[key] = fillSiteContentPlaceholders(typeof v === 'string' ? v.trim() : v, b);
  return out;
}

// Nav links mirror the SPA's main navigation so a crawler can walk the site
// from the raw HTML without running the router.
const SSR_NAV = [
  ['/shop', 'Shop'],
  ['/services', 'Services'],
  ['/repairs', 'Repairs'],
  ['/software', 'Software'],
  ['/tutorials', 'Tutorials'],
  ['/ai', 'AI'],
  ['/about', 'About'],
  ['/capability-statement', 'Capability Statement'],
  ['/contact', 'Contact'],
];

function ssrPrice(p) {
  const variants = Array.isArray(p.variants) ? p.variants : [];
  const prices = variants.map(v => Number(v.price) || 0).filter(n => n > 0);
  const price = prices.length ? Math.min(...prices) : Number(p.priceAud ?? p.price) || 0;
  return price > 0 ? `$${price.toLocaleString('en-AU', { minimumFractionDigits: 2 })} AUD` : '';
}

// The identity block. Repeated on every page because a crawler may land on any
// URL, and a scam checker looking for an ABN should find it wherever it looks.
function ssrIdentityBlock(b) {
  const rows = [
    ['Registered business name', b.tradingName && escHtml(b.tradingName)],
    ['ABN', b.abn && escHtml(b.abn)],
    ['Address', b.address && `${escHtml(b.address)}, Australia`],
    ['Phone', b.phone && `<a href="tel:${escHtml(b.phoneHref)}">${escHtml(b.phone)}</a>`],
    ['Email', b.email && `<a href="mailto:${escHtml(b.email)}">${escHtml(b.email)}</a>`],
    ['Website', b.website && escHtml(b.website)],
  ].filter(([, v]) => v);
  return `<section aria-labelledby="ssr-business-details" style="border:1px solid var(--line);background:var(--paper);padding:20px;margin:32px 0;">
<h2 id="ssr-business-details" style="font-size:18px;margin-bottom:12px;">Business details</h2>
<dl style="margin:0;font-size:14px;line-height:1.9;">
${rows.map(([k, v]) => `<dt style="font-weight:600;">${k}</dt><dd style="margin:0 0 8px;">${v}</dd>`).join('\n')}
<dt style="font-weight:600;">Access</dt><dd style="margin:0;">By appointment only. There is no public shopfront. Mail-in repairs and returns accepted at the address above.</dd>
</dl>
</section>`;
}

function ssrHeader(b) {
  const nav = SSR_NAV.map(([href, label]) => `<a href="${href}" style="padding:8px 12px;font-size:13px;">${escHtml(label)}</a>`).join('');
  const contact = [
    b.abn && `<span>ABN ${escHtml(b.abn)}</span>`,
    b.phone && `<span><a href="tel:${escHtml(b.phoneHref)}">${escHtml(b.phone)}</a></span>`,
    b.email && `<span><a href="mailto:${escHtml(b.email)}">${escHtml(b.email)}</a></span>`,
  ].filter(Boolean).join('');
  return `<div class="utility-bar"><div class="container">
<div class="links">${contact}</div>
<div class="links">${b.address ? `<span>${escHtml(b.address)}</span>` : ''}<span>By appointment only</span></div>
</div></div>
<header class="topnav"><div class="container"><div class="row">
<a class="logo" href="/"><span class="logo-text"><strong style="font-size:18px;">${escHtml(b.tradingName)}</strong>${b.tagline ? `<span class="sub">${escHtml(b.tagline)}</span>` : ''}</span></a>
<nav class="mainlinks" aria-label="Main">${nav}</nav>
</div></div></header>`;
}

function ssrFooter(b) {
  const links = SSR_NAV.concat([['/policies', 'Policies'], ['/quote', 'Request a quote'], ['/gift-cards', 'Gift cards'], ['/memberships', 'Memberships']])
    .map(([href, label]) => `<li><a href="${href}">${escHtml(label)}</a></li>`).join('');
  const contact = [
    b.address && `${escHtml(b.address)}, Australia`,
    b.phone && `Phone <a href="tel:${escHtml(b.phoneHref)}">${escHtml(b.phone)}</a>`,
    b.email && `Email <a href="mailto:${escHtml(b.email)}">${escHtml(b.email)}</a>`,
    b.abn && `ABN ${escHtml(b.abn)}`,
  ].filter(Boolean).join('<br />\n');
  return `<footer><div class="container">
<div style="display:grid;grid-template-columns:2fr 1fr;gap:32px;">
<div>
<div style="font-size:16px;font-weight:700;">${escHtml(b.tradingName)}</div>
${b.description ? `<p style="margin-top:12px;font-size:13px;max-width:420px;line-height:1.6;">${escHtml(b.description)}</p>` : ''}
${contact ? `<p style="margin-top:12px;font-size:13px;line-height:1.9;">\n${contact}\n</p>` : ''}
</div>
<div><h3>Site</h3><ul>${links}</ul></div>
</div>
<div class="baseline"><span>&copy; 2023-${new Date().getFullYear()} ${escHtml(b.tradingName)}${b.abn ? ` &middot; ABN ${escHtml(b.abn)}` : ''}</span></div>
</div></footer>`;
}

// Home page body: the headline and intro the SPA renders, plus the live
// service and product catalogue so crawlers see the actual offering.
function ssrHomeBody(b) {
  let services = [];
  try { services = readServices().filter(s => s.status === 'published').slice(0, 12); } catch {}
  let products = [];
  try { products = readProducts().filter(p => p.status === 'published').slice(0, 12); } catch {}

  const serviceHtml = services.length
    ? `<ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.8;">${services.map(s => {
        const href = `/service/${encodeURIComponent(s.slug || s.id)}`;
        const desc = s.description ? ` - ${escHtml(stripHtml(s.description).slice(0, 140))}` : '';
        return `<li><a href="${href}">${escHtml(s.name || 'Service')}</a>${desc}</li>`;
      }).join('')}</ul>`
    : '';

  const productHtml = products.length
    ? `<ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.8;">${products.map(p => {
        const href = `/product/${encodeURIComponent(p.sku || p.slug || p.id)}`;
        const price = ssrPrice(p);
        return `<li><a href="${href}">${escHtml(p.name || 'Product')}</a>${price ? ` - ${escHtml(price)}` : ''}</li>`;
      }).join('')}</ul>`
    : '';

  const sc = getSiteContent();
  // Matches the SPA: every line but the last is a plain line, the last renders
  // italic in the accent colour.
  const headline = String(sc.heroHeadline || b.tagline || '').split('\n').map((line, i, arr) =>
    i < arr.length - 1
      ? `${escHtml(line)}<br />`
      : `<span class="italic" style="color:var(--rust);">${escHtml(line)}</span>`
  ).join('');

  return `<section class="hero-section"><div class="container" style="padding:48px 0;">
${sc.heroEyebrow ? `<p class="eyebrow">${escHtml(sc.heroEyebrow)}</p>` : ''}
<h1 class="serif" style="font-size:56px;margin-top:12px;line-height:1.05;">${headline || escHtml(b.tradingName)}</h1>
${sc.heroSub ? `<p style="margin-top:18px;font-size:17px;max-width:640px;line-height:1.6;">${escHtml(sc.heroSub)}</p>` : ''}
${ssrContactLine(b, false)}
</div></section>
<div class="container">
${ssrIdentityBlock(b)}
${serviceHtml ? `<section style="margin:32px 0;"><h2 style="font-size:22px;margin-bottom:12px;">What we do</h2>${serviceHtml}</section>` : ''}
${productHtml ? `<section style="margin:32px 0;"><h2 style="font-size:22px;margin-bottom:12px;">From the shop</h2>${productHtml}<p style="margin-top:10px;font-size:14px;"><a href="/shop">Browse the full shop</a></p></section>` : ''}
</div>`;
}

// Every other main-site route: real heading and description from the same
// metadata the OG tags use, plus the identity block.
function ssrContactLine(b, withName) {
  const parts = [
    withName && b.tradingName && escHtml(b.tradingName),
    b.abn && `ABN ${escHtml(b.abn)}`,
    withName && b.address && escHtml(b.address),
    b.phone && `<a href="tel:${escHtml(b.phoneHref)}">${escHtml(b.phone)}</a>`,
    b.email && `<a href="mailto:${escHtml(b.email)}">${escHtml(b.email)}</a>`,
  ].filter(Boolean);
  return parts.length ? `<p style="margin-top:14px;font-size:15px;">\n${parts.join(' &middot;\n')}\n</p>` : '';
}

function ssrPageBody(b, og, pathname) {
  // og.title is "<page> - <trading name>", the heading is just the page part.
  const title = String(og && og.title || '');
  const heading = (b.tradingName && title.endsWith(` - ${b.tradingName}`) ? title.slice(0, -(` - ${b.tradingName}`).length) : title).trim() || b.tradingName;
  const lead = String(og && og.description || b.description || '');
  return `<div class="container" style="padding-top:40px;">
<h1 class="serif" style="font-size:44px;line-height:1.1;">${escHtml(heading)}</h1>
<p style="margin-top:16px;font-size:16px;max-width:680px;line-height:1.6;">${escHtml(lead)}</p>
${ssrContactLine(b, true)}
${ssrIdentityBlock(b)}
</div>`;
}

function renderSsrShell(pathname, og) {
  const b = getBusinessIdentity();
  const isHome = pathname === '/' || pathname === '/home';
  const body = isHome ? ssrHomeBody(b) : ssrPageBody(b, og, pathname);
  return `${ssrHeader(b)}
<main id="ssr-main">${body}</main>
<p class="container" style="font-size:13px;color:var(--ink-2);padding-bottom:24px;">Browsing the shop, placing orders and booking repairs need JavaScript. The business and contact details above are complete without it.</p>
${ssrFooter(b)}`;
}

// Replaces the <!--SSR_CONTENT--> marker inside #root. Safe to call on any HTML,
// it is a no-op when the marker is absent (other services' entry pages).
function injectSsrShell(html, pathname, og) {
  if (!html.includes('<!--SSR_CONTENT-->')) return html;
  try {
    return html.replace('<!--SSR_CONTENT-->', renderSsrShell(pathname, og));
  } catch (err) {
    console.error('[ssr] shell render failed:', err && err.message);
    return html;
  }
}

// Machine-readable business identity in <head>, so a crawler that only reads
// meta tags still gets the ABN and contact details.
//
// index.html ships a static copy of these tags between <!--BUSINESS_META--> and
// <!--/BUSINESS_META--> so they are correct under `vite dev` and in any raw copy
// of the built file. When the server is in front, it swaps that block for the
// live values from settings.db, so editing the ABN or phone in admin updates
// the served HTML without a rebuild.
// Resolved site content handed to the SPA synchronously, so the hero renders
// from the same strings the server-rendered shell used without waiting on
// /api/settings and without the SPA carrying its own copy of the defaults.
function siteContentScript() {
  const payload = JSON.stringify(getSiteContent()).replace(/</g, '\\u003c');
  return `<script>window.__SITE_CONTENT__=${payload};</script>`;
}

// index.html ships with an empty <title> and empty site-level meta; these are
// the site-wide values from Settings, Shop. Page-specific tags are applied on
// top by serveIndexWithOg.
function applySiteHead(html, b) {
  const title = [b.tradingName, b.tagline].filter(Boolean).join(' - ');
  const url = ogBaseUrl();
  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${escOg(title)}</title>`)
    .replace(/<meta name="description" content=""\s*\/?>/, `<meta name="description" content="${escOg(b.description)}" />`)
    .replace(/<meta property="og:title" content=""\s*\/?>/, `<meta property="og:title" content="${escOg(title)}" />`)
    .replace(/<meta property="og:description" content=""\s*\/?>/, `<meta property="og:description" content="${escOg(b.description)}" />`)
    .replace(/<meta property="og:site_name"[^>]*\/?>/, `<meta property="og:site_name" content="${escOg(b.tradingName)}" />`)
    .replace(/<meta property="og:url" content=""\s*\/?>/, `<meta property="og:url" content="${escOg(url)}" />`)
    .replace(/<meta name="twitter:title" content=""\s*\/?>/, `<meta name="twitter:title" content="${escOg(title)}" />`)
    .replace(/<meta name="twitter:description" content=""\s*\/?>/, `<meta name="twitter:description" content="${escOg(b.description)}" />`);
}

function injectBusinessMeta(html) {
  try {
    html = applySiteHead(html, getBusinessIdentity());
    const meta = ssrBusinessMeta(getBusinessIdentity()) + '\n' + siteContentScript();
    if (html.includes('<!--BUSINESS_META-->')) {
      return html.replace(/<!--BUSINESS_META-->[\s\S]*?<!--\/BUSINESS_META-->/, `<!--BUSINESS_META-->\n${meta}\n<!--/BUSINESS_META-->`);
    }
    return html.replace(/<\/head>/, `${meta}\n</head>`);
  } catch (err) {
    console.error('[ssr] business meta inject failed:', err && err.message);
    return html;
  }
}

function ssrBusinessMeta(b) {
  return [
    ['abn', b.abn], ['business:abn', b.abn], ['business:legal_name', b.tradingName],
    ['business:contact_data:street_address', b.streetAddress], ['business:contact_data:locality', b.suburb],
    ['business:contact_data:region', b.state], ['business:contact_data:postal_code', b.postcode],
    ['business:contact_data:country_name', (b.suburb || b.state) ? 'Australia' : ''],
    ['business:contact_data:phone_number', b.phone], ['business:contact_data:email', b.email],
    ['geo.region', b.state && `AU-${b.state}`], ['geo.placename', b.suburb],
  ].filter(([, v]) => v).map(([name, v]) => `<meta name="${name}" content="${escOg(v)}" />`).join('\n');
}

function serveIndexWithOg(req, res, og, pathname) {
  const distPath = path.join(__dirname, 'dist', 'index.html');
  readIndexTemplate(distPath, (err, template) => {
    if (err) return sendErrorPage(req, res, 404, 'Not found', ERROR_404_HTML);
    const ogType = og.type === 'product' ? 'product' : (og.type === 'article' ? 'article' : 'website');
    const isHome = pathname === '/' || pathname === '/home';
    const heroPreload = isHome ? getHeroImagePreload() : '';
    const absoluteImage = og.image && og.image.startsWith('/') ? ogBaseUrl() + og.image : og.image;
    const jsonLd = buildJsonLd(og, pathname);
    const extraHead = [heroPreload, jsonLd].filter(Boolean).join('\n');
    const html = injectBusinessMeta(injectSsrShell(template, pathname, og))
      .replace(/<\/head>/, `${extraHead}\n</head>`)
      .replace(/<title>[^<]*<\/title>/, `<title>${escOg(og.title)}</title>`)
      .replace(/<meta name="description"[^>]*\/?>/, `<meta name="description" content="${escOg(og.description)}" />`)
      .replace(/<meta property="og:title"[^>]*\/?>/, `<meta property="og:title" content="${escOg(og.title)}" />`)
      .replace(/<meta property="og:description"[^>]*\/?>/, `<meta property="og:description" content="${escOg(og.description)}" />`)
      .replace(/<meta property="og:image"[^>]*\/?>/, `<meta property="og:image" content="${escOg(absoluteImage)}" />`)
      .replace(/<meta property="og:url"[^>]*\/?>/, `<meta property="og:url" content="${escOg(og.url)}" />`)
      .replace(/<meta property="og:type"[^>]*\/?>/, `<meta property="og:type" content="${ogType}" />`)
      .replace(/<meta name="twitter:title"[^>]*\/?>/, `<meta name="twitter:title" content="${escOg(og.title)}" />`)
      .replace(/<meta name="twitter:description"[^>]*\/?>/, `<meta name="twitter:description" content="${escOg(og.description)}" />`)
      .replace(/<meta name="twitter:image"[^>]*\/?>/, `<meta name="twitter:image" content="${escOg(absoluteImage)}" />`)
      .replace(/<link rel="canonical"[^>]*\/?>/, `<link rel="canonical" href="${escOg(og.url)}" />`);
    gzipSend(req, res, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache, must-revalidate',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Strict-Transport-Security': HSTS_VALUE,
      'Permissions-Policy': PERMISSIONS_POLICY,
      'Content-Security-Policy': PUBLIC_CSP,
    }, html);
  });
}

// Read once at startup so per-request file I/O can't fail
const MAINTENANCE_HTML = (() => {
  try { return fs.readFileSync(path.join(__dirname, 'dist', 'maintenance.html'), 'utf8'); }
  catch (e) { console.error('[maintenance] could not read dist/maintenance.html:', e.message); return null; }
})();

function loadErrorPage(name) {
  for (const p of [path.join(__dirname, 'dist', name), path.join(__dirname, name)]) {
    try { return fs.readFileSync(p, 'utf8'); } catch {}
  }
  return null;
}
const ERROR_404_HTML = loadErrorPage('404.html');
const ERROR_500_HTML = loadErrorPage('500.html');
const ERROR_403_HTML = loadErrorPage('403.html');
const ERROR_401_HTML = loadErrorPage('401.html');
const OFFLINE_HTML   = loadErrorPage('offline.html');

// Substitutes the shop location/copyright placeholders left as HTML comment
// markers (<!--SHOP_LOCATION-->, <!--SHOP_COPYRIGHT-->) in static template
// pages. Used both for pages sent through sendErrorPage() and for the same
// templates when they're served directly as static files (e.g. /offline.html
// via the service worker, or a direct request for /401.html).
// Same wording as acknowledgementOfCountry() in site-chrome.jsx, for the static
// error/offline pages, which don't run React. Business name, People and Country
// all come from Settings, Shop.
function acknowledgementOfCountry(shop) {
  const people = String(shop?.acknowledgmentPeople || '').trim().replace(/\s+peoples?$/i, '');
  const country = String(shop?.acknowledgmentCountry || '').trim().replace(/\s+country$/i, '') || people;
  if (!people && !country) return null;
  const business = String(shop?.tradingName || '').trim();
  const place = [shop?.suburb, shop?.state].map(v => String(v || '').trim()).filter(Boolean).join(', ');
  return {
    respect: `${business ? `${business} acknowledges` : 'We acknowledge'} the ${people || country} people as the Traditional Custodians of the Country on which we operate. We pay our respects to Elders past and present, and extend that respect to all Aboriginal and Torres Strait Islander peoples.`,
    based: `Proudly based on ${country} Country${place ? `, ${place}` : ''}.`,
  };
}

// Fills the static template pages (error pages, offline page) from Settings,
// Shop: {{tradingName}} anywhere in the page, and the <!--SHOP_...--> markers,
// which hold no text of their own. Used both for pages sent through
// sendErrorPage() and when the same files are served directly (e.g.
// /offline.html via the service worker).
function applyShopTemplate(html) {
  let body = html;
  let shop = {};
  try { shop = readSettings().shop || {}; } catch {}
  const name = String(shop.tradingName || '').trim();
  if (!name) {
    // Drop the separator a title like "Drive - {{tradingName}}" would leave behind.
    body = body.replace(/ - \{\{tradingName\}\}/g, '').replace(/\{\{tradingName\}\} - /g, '');
  }
  body = body.replace(/\{\{tradingName\}\}/g, escHtml(name)).replace(/(content="[^"]*?) {2,}/g, '$1 ');
  const loc = [shop.suburb, shop.state, shop.postcode].map(v => String(v || '').trim()).filter(Boolean).join(' ');
  body = body.replace(/<!--SHOP_LOCATION-->[^<]*/g, `<!--SHOP_LOCATION-->${escHtml(loc)}`);
  const abn = String(shop.abn || '').trim();
  const copyright = `© 2023–${new Date().getFullYear()}${name ? ` ${name}` : ''}${abn ? ` · ABN ${abn}` : ''}`;
  body = body.replace(/<!--SHOP_COPYRIGHT-->[^<]*/g, `<!--SHOP_COPYRIGHT-->${escHtml(copyright)}`);
  const ack = acknowledgementOfCountry(shop);
  if (ack) {
    body = body.replace(/<!--SHOP_ACK_RESPECT-->[^<]*/g, `<!--SHOP_ACK_RESPECT-->${escHtml(ack.respect)}`);
    body = body.replace(/<!--SHOP_ACK_BASED-->[^<]*/g, `<!--SHOP_ACK_BASED-->${escHtml(ack.based)}`);
  } else {
    body = body.replace(/<div class="ack">[\s\S]*?<\/div>/g, '');
  }
  return body;
}

function sendErrorPage(req, res, status, fallback, html) {
  if (!html) { res.writeHead(status); return res.end(fallback); }
  const body = applyShopTemplate(html);
  gzipSend(req, res, status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache, must-revalidate',
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    'Strict-Transport-Security': HSTS_VALUE,
  }, body);
}

function sendMaintenance(req, res) {
  if (!MAINTENANCE_HTML) { res.writeHead(503); return res.end('Service temporarily unavailable.'); }
  const { shop } = readSettings();
  const email = (shop && shop.email) ? shop.email.trim() : '';
  const emailHtml = email
    ? `<p class="note">Need help? Shoot us an email at <a href="mailto:${email}">${email}</a>!</p>`
    : '';
  const html = applyShopTemplate(MAINTENANCE_HTML.replace(/\{\{CONTACT_EMAIL\}\}/g, emailHtml));
  gzipSend(req, res, 503, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache, must-revalidate',
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    'Strict-Transport-Security': HSTS_VALUE,
  }, html);
}

function checkMaintenance(req, res, url) {
  // SSE stream, client connects once and gets pushed updates instantly
  if (req.method === 'GET' && url.pathname === '/api/maintenance-events') {
    const { maintenance } = readSettings();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`data: ${JSON.stringify({ enabled: !!(maintenance && maintenance.enabled) })}\n\n`);
    maintenanceSseClients.add(res);
    req.on('close', () => maintenanceSseClients.delete(res));
    return true;
  }

  // Legacy poll endpoint kept for backwards compatibility
  if (req.method === 'GET' && url.pathname === '/api/maintenance-status') {
    const { maintenance } = readSettings();
    json(res, 200, { enabled: !!(maintenance && maintenance.enabled) });
    return true;
  }

  const { maintenance } = readSettings();
  const enabled = !!(maintenance && maintenance.enabled);

  // If maintenance just turned off, redirect anyone still on /maintenance back to their original page
  if (url.pathname === '/maintenance' && !enabled) {
    const from = url.searchParams.get('from') || '/';
    const safe = from.startsWith('/') && !from.startsWith('//') ? from : '/';
    res.writeHead(302, { 'Location': safe });
    res.end();
    return true;
  }

  if (!enabled) return false;

  // Let static root assets through so the maintenance page can render them
  if (['/favicon.png', '/favicon.ico', '/logo.webp'].includes(url.pathname)) return false;

  if (url.pathname === '/maintenance') { sendMaintenance(req, res); return true; }

  if (req.method === 'GET') {
    const from = encodeURIComponent(url.pathname + url.search);
    res.writeHead(302, { 'Location': `/maintenance?from=${from}` });
    res.end();
    return true;
  }

  json(res, 503, { error: 'maintenance', message: 'Site is temporarily under maintenance.' });
  return true;
}

const MAIN_SPA_ROUTES = new Set([
  'home', 'shop', 'services', 'software', 'ewaste', 'ai', 'tutorials', 'tutorial', 'groups',
  'quote', 'book', 'sellers', 'sell-gear', 'contact', 'policies', 'admin',
  'account', 'profile', 'subscriptions', 'rewards', 'wallet', 'my-groups',
  'orders', 'addresses', 'bookings', 'logout',
  'product', 'service', 'memberships', 'gift-cards',
  'order-success', 'order-cancelled',
  'cart',
  'register',
  'about', 'repairs', 'humanly-ai', 'capability-statement',
  'review', 'reviews', 'sponsorship', 'verify', 'sign',
]);

// ── Email ─────────────────────────────────────────────────────────────────────

const nodemailer = require('nodemailer');

function getMailer() {
  const smtp = getSmtpConfig();
  if (!smtp.host || !smtp.user || !smtp.pass) return null;
  return nodemailer.createTransport({
    host: smtp.host, port: smtp.port, secure: smtp.port === 465,
    auth: { user: smtp.user, pass: smtp.pass },
  });
}

// Resolves true once the SMTP server accepts the message, false when it could
// not be sent (no recipient, SMTP not configured, or a send error). Never throws.
async function sendEmail({ to, subject, html, replyTo, attachments }) {
  if (!to) return false;
  const transport = getMailer();
  if (!transport) { console.error('[email] not sent, SMTP is not configured →', to, '|', subject); return false; }
  const smtp = getSmtpConfig();
  const name = shopName().replace(/["<>\r\n]/g, '');
  const fromAddress = name ? `"${name}" <${smtp.user}>` : smtp.user;
  // Plain-text copy: drop the stylesheet, keep labels and values readable.
  const text = html.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<\/dt>/gi, ': ').replace(/<\/(p|dd|div|tr|h\d)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .split('\n').map(l => l.trim()).filter((l, i, arr) => l || (arr[i - 1] || '').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const msg = { from: fromAddress, to, subject, html, text };
  if (replyTo) msg.replyTo = replyTo;
  if (attachments && attachments.length) msg.attachments = attachments;
  try {
    await transport.sendMail(msg);
    return true;
  } catch (err) {
    console.error('[email] failed →', to, '|', err.message);
    return false;
  }
}


function escHtml(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Shared HTML wrapper
function emailHtml(title, bodyHtml) {
  const { shop } = readSettings();
  const b = getBusinessIdentity();
  const footer = [b.address, 'Appointment only', b.website].filter(Boolean).map(escHtml).join(' · ');
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>
  body{margin:0;padding:0;background:#f4ede1;font-family:Arial,sans-serif;color:#1f1a14}
  .wrap{max-width:560px;margin:32px auto;background:#fbf7ed;border:1px solid #d8cdb6}
  .hdr{background:#1f1a14;padding:20px 28px;display:flex;align-items:center;gap:12px}
  .hdr-title{color:#d39a37;font-family:monospace;font-size:11px;letter-spacing:.15em}
  .body{padding:28px 32px}
  h1{font-size:26px;font-weight:400;margin:0 0 16px;font-family:Georgia,serif}
  p{margin:0 0 14px;line-height:1.65;font-size:14px;color:#3a3028}
  .detail{background:#f4ede1;border:1px solid #d8cdb6;padding:14px 18px;margin:16px 0;font-size:13px}
  .detail dt{font-family:monospace;font-size:10px;letter-spacing:.1em;color:#5a4f40;margin-top:10px}
  .detail dt:first-child{margin-top:0}
  .detail dd{margin:2px 0 0;font-weight:600;color:#1f1a14}
  .btn{display:inline-block;background:#1f88f5;color:#fff;padding:11px 22px;text-decoration:none;font-size:13px;font-weight:600;margin:8px 0}
  .ftr{padding:16px 32px;border-top:1px solid #d8cdb6;font-size:11px;color:#8b7e69;font-family:monospace}
</style></head><body>
<div class="wrap">
  <div class="hdr"><div class="hdr-title">${escHtml(b.tradingName.toUpperCase())}</div></div>
  <div class="body">
    <h1>${title}</h1>
    ${bodyHtml}
  </div>
  <div class="ftr">${footer}</div>
</div></body></html>`;
}

// ── Email templates ───────────────────────────────────────────────────────────

function emailOrderConfirmation({ orderId, customerName, amountAud, items }) {
  const name = customerName ? `, ${escHtml(customerName.split(' ')[0])}` : '';
  return {
    subject: `Order confirmed - ${orderId}`,
    html: emailHtml('Order confirmed', `
      <p>Thanks${name}! Your payment was received and your order has been logged.</p>
      <div class="detail">
        <dt>ORDER</dt><dd>${escHtml(orderId)}</dd>
        ${items ? `<dt>ITEMS</dt><dd>${escHtml(items)}</dd>` : ''}
        <dt>AMOUNT PAID</dt><dd>$${Number(amountAud).toLocaleString('en-AU', {minimumFractionDigits:2})} AUD</dd>
      </div>
      <p>Our team will be in touch shortly. For pickups or repairs, please bring this confirmation.</p>
      <a class="btn" href="${getSiteUrl()}/orders">View your orders →</a>
    `),
  };
}

function emailHddCertificate({ orderId, customerName, driveModel }) {
  const name = customerName ? `, ${escHtml(customerName.split(' ')[0])}` : '';
  return {
    subject: `Your hard drive condition certificate - ${orderId}`,
    html: emailHtml('Condition certificate', `
      <p>Thanks${name}! Attached is the S.M.A.R.T. condition certificate for the drive in your order.</p>
      <div class="detail">
        <dt>ORDER</dt><dd>${escHtml(orderId)}</dd>
        ${driveModel ? `<dt>DRIVE</dt><dd>${escHtml(driveModel)}</dd>` : ''}
      </div>
      <p>Keep this for your records, it covers the drive's condition and S.M.A.R.T. health at the time of sale.</p>
    `),
  };
}

function emailQuoteReceived({ quoteId, customerName, description }) {
  return {
    subject: `Quote request received - ${quoteId}`,
    html: emailHtml('We\'ve got your quote request', `
      <p>Hi${customerName ? ` ${escHtml(customerName.split(' ')[0])}` : ''},</p>
      <p>Thanks for reaching out. We've received your quote request and will get back to you as soon as possible.</p>
      <div class="detail">
        <dt>REFERENCE</dt><dd>${escHtml(quoteId)}</dd>
        <dt>YOUR REQUEST</dt><dd>${escHtml(description)}</dd>
      </div>
      <p>We'll reply to this email when your quote is ready. Typical turnaround is 1–2 business days.</p>
    `),
  };
}

function emailQuoteReply({ quoteId, customerName, reply, status }) {
  const statusLabel = { approved:'Approved', declined:'Declined', pending:'Pending review' }[status] || status;
  return {
    subject: `Your quote is ready - ${quoteId}`,
    html: emailHtml('Your quote is ready', `
      <p>Hi${customerName ? ` ${escHtml(customerName.split(' ')[0])}` : ''},</p>
      <p>We've reviewed your request and have an update for you.</p>
      <div class="detail">
        <dt>REFERENCE</dt><dd>${escHtml(quoteId)}</dd>
        <dt>STATUS</dt><dd>${escHtml(statusLabel)}</dd>
        <dt>MESSAGE FROM US</dt><dd>${escHtml(reply)}</dd>
      </div>
      <p>If you have questions or want to go ahead, reply to this email or get in touch via the portal.</p>
      <a class="btn" href="${getSiteUrl()}/portal">View in portal →</a>
    `),
  };
}

function emailQuoteFormal({ quoteRef, quoteId, quoteToken, customerName, validDays, lineItems, discountAmount, discountLabel, discountType, discountValue, total, notes }) {
  const validUntil = new Date(Date.now() + (validDays || 30) * 24 * 60 * 60 * 1000)
    .toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });

  const rowItems = (lineItems || []).filter(i => i.description).map(i => {
    const qty = Number(i.qty) || 1;
    const unit = Number(i.amount) || 0;
    return { label: i.description, qty, unit, amount: Math.round(unit * qty * 100) / 100 };
  });
  if (Number(discountAmount) > 0) {
    const base = discountLabel || 'Discount';
    rowItems.push({ label: discountType === 'fixed' ? base : `${base} (${Number(discountValue) || 0}%)`, qty: null, unit: null, amount: -Number(discountAmount) });
  }

  const money = n => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
  const td = 'padding:8px 12px;border-bottom:1px solid #d8cdb6;font-size:13px;';
  const tdNum = td + 'text-align:right;font-family:monospace;';
  const rows = rowItems.map(item =>
    `<tr><td style="${td}">${escHtml(item.label)}</td>` +
    `<td style="${tdNum}">${item.qty != null ? item.qty : ''}</td>` +
    `<td style="${tdNum}">${item.unit != null ? money(item.unit) : ''}</td>` +
    `<td style="${tdNum}font-weight:600;">${money(item.amount)}</td></tr>`
  ).join('');

  return {
    subject: `Your quote - ${quoteRef}`,
    html: emailHtml(`Quote - ${quoteRef}`, `
      <p>Hi${customerName ? ` ${escHtml(customerName.split(' ')[0])}` : ''},</p>
      <p>Thank you for your enquiry. Please find your quote from ${escHtml(shopName())} below.</p>
      <div class="detail">
        <dt>REFERENCE</dt><dd>${escHtml(quoteRef)}</dd>
        <dt>VALID UNTIL</dt><dd>${validUntil}</dd>
      </div>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;border:1px solid #d8cdb6;">
        <thead><tr style="background:#1f1a14;">
          <th style="padding:10px 12px;text-align:left;font-family:monospace;font-size:10px;letter-spacing:.1em;color:#d39a37;font-weight:400;">ITEM</th>
          <th style="padding:10px 12px;text-align:right;font-family:monospace;font-size:10px;letter-spacing:.1em;color:#d39a37;font-weight:400;">QTY</th>
          <th style="padding:10px 12px;text-align:right;font-family:monospace;font-size:10px;letter-spacing:.1em;color:#d39a37;font-weight:400;">UNIT</th>
          <th style="padding:10px 12px;text-align:right;font-family:monospace;font-size:10px;letter-spacing:.1em;color:#d39a37;font-weight:400;">AMOUNT (AUD)</th>
        </tr></thead>
        <tbody>
          ${rows}
          <tr style="background:#1f1a14;">
            <td colspan="3" style="padding:12px;font-weight:700;color:#fbf7ed;font-size:14px;">Total (AUD)</td>
            <td style="padding:12px;text-align:right;font-weight:700;color:#d39a37;font-family:monospace;font-size:16px;">$${(total||0).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2})}</td>
          </tr>
        </tbody>
      </table>
      ${notes ? `<div class="detail"><dt>NOTES</dt><dd>${escHtml(notes).replace(/\n/g,'<br>')}</dd></div>` : ''}
      <p>To accept this quote or ask any questions, simply reply to this email or visit your portal.</p>
      <a class="btn" href="${getPortalUrl()}/quotes?token=${encodeURIComponent(quoteToken)}${quoteRef ? `&ref=${encodeURIComponent(quoteRef)}` : ''}">View Quote →</a>
    `),
  };
}

function emailQuoteAccepted({ orderId, quoteRef, customerName, grandTotal }) {
  const name = customerName ? customerName.split(' ')[0] : '';
  return {
    subject: `Order confirmed - ${orderId}`,
    html: emailHtml('Your order is confirmed.', `
      <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
      <p>Thanks for accepting your quote, your order is now confirmed and we're getting started.</p>
      <div class="detail">
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        <dt>QUOTE REFERENCE</dt><dd>${escHtml(quoteRef)}</dd>
        <dt>TOTAL</dt><dd>$${Number(grandTotal||0).toLocaleString('en-AU',{minimumFractionDigits:2})} AUD</dd>
      </div>
      <p>We'll keep you updated as your build progresses. You can track your order in the customer portal at any time.</p>
      <a class="btn" href="${getSiteUrl()}/portal">View in portal →</a>
    `),
  };
}

function emailStaffQuoteAccepted({ orderId, quoteRef, name, email, grandTotal }) {
  return {
    subject: `[ORDER] Quote accepted - ${quoteRef} → ${orderId}`,
    html: emailHtml('Quote accepted, new order created', `
      <div class="detail">
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        <dt>QUOTE REFERENCE</dt><dd>${escHtml(quoteRef)}</dd>
        <dt>CUSTOMER</dt><dd>${escHtml(name)} &lt;${escHtml(email)}&gt;</dd>
        <dt>TOTAL</dt><dd>$${Number(grandTotal||0).toLocaleString('en-AU',{minimumFractionDigits:2})} AUD</dd>
      </div>
    `),
  };
}

function emailOrderDelivered({ orderId, customerName, trackingNumber }) {
  const name = customerName ? customerName.split(' ')[0] : '';
  return {
    subject: `Your order has been delivered - ${orderId}`,
    html: emailHtml("Your order has arrived!", `
      <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
      <p>Australia Post has confirmed your order has been delivered. We hope everything looks great!</p>
      <div class="detail">
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        ${trackingNumber ? `<dt>TRACKING</dt><dd>${escHtml(trackingNumber)}</dd>` : ''}
      </div>
      <p>If you have any questions about your order or anything isn't right, please don't hesitate to get in touch.</p>
      <a class="btn" href="${getPortalUrl()}/orders">View your order →</a>
    `),
  };
}

function emailOrderRefunded({ orderId, customerName, amount, method }) {
  const name = customerName ? customerName.split(' ')[0] : '';
  const amtStr = '$' + (Number(amount) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2 });
  return {
    subject: `Your refund has been processed - ${orderId}`,
    html: emailHtml("Your refund has been processed", `
      <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
      <p>We've processed a refund of <strong>${escHtml(amtStr)}</strong> for your order to ${escHtml(method)}.</p>
      <div class="detail">
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        <dt>REFUND AMOUNT</dt><dd>${escHtml(amtStr)}</dd>
      </div>
      <p>If this was a refund to your original payment method, please allow a few business days for it to appear. If you have any questions, just reply to this email.</p>
      <a class="btn" href="${getPortalUrl()}/orders">View your order →</a>
    `),
  };
}

function emailInstallmentReminder({ orderId, customerName, amount, dueDate, overdue }) {
  const name = customerName ? customerName.split(' ')[0] : '';
  const amtStr = '$' + (Number(amount) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2 });
  const dueStr = new Date(dueDate + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
  return {
    subject: overdue ? `Payment overdue, order ${orderId}` : `Upcoming instalment due, order ${orderId}`,
    html: emailHtml(overdue ? 'Your instalment is overdue' : 'An instalment is coming up', `
      <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
      <p>${overdue
        ? `Your instalment of <strong>${escHtml(amtStr)}</strong> for order ${escHtml(orderId)} was due on ${escHtml(dueStr)} and hasn't been received yet.`
        : `A reminder that your next instalment of <strong>${escHtml(amtStr)}</strong> for order ${escHtml(orderId)} is due on ${escHtml(dueStr)}.`}</p>
      <div class="detail">
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        <dt>AMOUNT DUE</dt><dd>${escHtml(amtStr)}</dd>
        <dt>DUE DATE</dt><dd>${escHtml(dueStr)}</dd>
      </div>
      <p>You can pay this instalment yourself in the customer portal, or get in touch if you'd like to arrange payment another way.</p>
      <a class="btn" href="${getPortalUrl()}/orders">View your order →</a>
    `),
  };
}

function emailInstallmentReceived({ orderId, customerName, amount, remaining, nextDueDate }) {
  const name = customerName ? customerName.split(' ')[0] : '';
  const amtStr = '$' + (Number(amount) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2 });
  const remainingStr = '$' + (Number(remaining) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2 });
  return {
    subject: `Instalment received, order ${orderId}`,
    html: emailHtml('Thanks, instalment received', `
      <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
      <p>We've received your instalment of <strong>${escHtml(amtStr)}</strong> for order ${escHtml(orderId)}.</p>
      <div class="detail">
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        <dt>AMOUNT RECEIVED</dt><dd>${escHtml(amtStr)}</dd>
        <dt>REMAINING BALANCE</dt><dd>${escHtml(remainingStr)}</dd>
        ${nextDueDate ? `<dt>NEXT INSTALMENT DUE</dt><dd>${escHtml(new Date(nextDueDate + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' }))}</dd>` : ''}
      </div>
      <a class="btn" href="${getPortalUrl()}/orders">View your order →</a>
    `),
  };
}

function emailInstallmentFailed({ orderId, customerName, amount, dueDate }) {
  const name = customerName ? customerName.split(' ')[0] : '';
  const amtStr = '$' + (Number(amount) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2 });
  return {
    subject: `Payment failed, order ${orderId}`,
    html: emailHtml('We couldn’t process your instalment', `
      <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
      <p>We tried to charge your saved card <strong>${escHtml(amtStr)}</strong> for order ${escHtml(orderId)} but the payment didn't go through.</p>
      <p>Please update your card details in the customer portal, or get in touch so we can arrange another way to pay. We'll try again automatically, but it's best to sort this out as soon as you can.</p>
      <a class="btn" href="${getPortalUrl()}/orders">Update payment details →</a>
    `),
  };
}

function emailPlanFinalNotice({ orderId, customerName, amount, balance, dueDate, referOn }) {
  const amtStr = `$${Number(amount).toLocaleString('en-AU', { minimumFractionDigits: 2 })}`;
  const balStr = `$${Number(balance).toLocaleString('en-AU', { minimumFractionDigits: 2 })}`;
  const fmt = d => new Date(d + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
  return {
    subject: `Final notice, order ${orderId}`,
    html: emailHtml('Final notice before referral', `
      <p>Hi ${escHtml(customerName || 'there')},</p>
      <p>Your instalment of <strong>${escHtml(amtStr)}</strong> for order ${escHtml(orderId)} was due on ${escHtml(fmt(dueDate))} and is still outstanding.</p>
      <p>If it is not paid, or you have not contacted us, by <strong>${escHtml(fmt(referOn))}</strong> the payment plan will be cancelled, the remaining balance of ${escHtml(balStr)} will become payable in full, and the account will be referred for collection. Collection costs would be added to what you owe.</p>
      <p><strong>Please get in touch before then.</strong> If money is tight right now, tell us. We can look at rescheduling the remaining instalments, lowering them, or pausing the plan for a while. None of that costs you anything, and we would far rather sort something out with you than send this anywhere.</p>
    `),
  };
}

function emailPlanDefaulted({ orderId, customerName, balance, dueDate }) {
  const balStr = `$${Number(balance).toLocaleString('en-AU', { minimumFractionDigits: 2 })}`;
  const dueStr = new Date(dueDate + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
  return {
    subject: `Payment plan cancelled, order ${orderId}`,
    html: emailHtml('Your payment plan has been cancelled', `
      <p>Hi ${escHtml(customerName || 'there')},</p>
      <p>An instalment on order ${escHtml(orderId)} was due on ${escHtml(dueStr)} and is now more than ${PLAN_DEFAULT_GRACE_DAYS} days overdue, so the payment plan has been cancelled.</p>
      <p>The remaining balance of <strong>${escHtml(balStr)}</strong> is now due immediately, and the account is being referred for collection. You remain liable for the costs of recovery.</p>
      <p>If this is a mistake, or you are having difficulty, please contact us today and we will do what we can to sort it out.</p>
    `),
  };
}

function emailStaffPlanDefaulted({ orderId, name, email, balance, dueDate }) {
  const balStr = `$${Number(balance).toLocaleString('en-AU', { minimumFractionDigits: 2 })}`;
  return {
    subject: `[PAYMENT PLAN] Defaulted, refer for collection - ${orderId}`,
    html: emailHtml('Payment plan defaulted', `
      <p><strong>${escHtml(name || 'Customer')}</strong> (${escHtml(email || 'no email')}) has defaulted on the plan for order ${escHtml(orderId)}.</p>
      <p>Instalment due ${escHtml(dueDate)} is more than ${PLAN_DEFAULT_GRACE_DAYS} days overdue. The plan is cancelled and the balance of <strong>${escHtml(balStr)}</strong> is immediately payable.</p>
      <p>Refer this account for collection.</p>
    `),
  };
}

function emailStaffInstallmentFailed({ orderId, name, email, amount }) {
  const amtStr = '$' + (Number(amount) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2 });
  return {
    subject: `[PAYMENT PLAN] Auto-charge failed - ${orderId}`,
    html: emailHtml('Auto-charge failed', `
      <div class="detail">
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        <dt>CUSTOMER</dt><dd>${escHtml(name || '')} &lt;${escHtml(email || '')}&gt;</dd>
        <dt>AMOUNT</dt><dd>${escHtml(amtStr)}</dd>
      </div>
      <p>The customer has been notified. This will retry automatically on the next scheduled run.</p>
    `),
  };
}

function emailOrderShipped({ orderId, warrantyToken, customerName, trackingNumber }) {
  const name = customerName ? customerName.split(' ')[0] : '';
  const trackingUrl = `https://auspost.com.au/mypost/track/#/details/${encodeURIComponent(trackingNumber)}`;
  const registerUrl = `${getPortalUrl()}/?warranty=${encodeURIComponent(warrantyToken || orderId)}`;
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(registerUrl)}`;
  return {
    subject: `Your order has shipped - ${orderId}`,
    html: emailHtml("Your order is on its way!", `
      <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
      <p>Great news, your order has been shipped via Australia Post.</p>
      <div class="detail">
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        <dt>TRACKING NUMBER</dt><dd>${escHtml(trackingNumber)}</dd>
      </div>
      <a class="btn" href="${escHtml(trackingUrl)}">Track your parcel →</a>
      <p style="margin-top:24px;font-size:13px;font-weight:600;">Register your build for warranty</p>
      <p style="font-size:13px;color:#5a4f40;margin-bottom:12px;">Once your order arrives, scan the QR code below or click the link to register your custom PC for warranty.</p>
      <div style="text-align:center;margin:16px 0;">
        <img src="${qrUrl}" alt="Warranty registration QR code" width="160" height="160" style="display:block;margin:0 auto 12px;" />
        <a href="${escHtml(registerUrl)}" style="font-family:monospace;font-size:12px;color:#1f88f5;word-break:break-all;">${escHtml(registerUrl)}</a>
      </div>
      <p style="margin-top:16px;font-size:12px;color:#8b7e69">For delivery issues contact Australia Post with your tracking number. For any issues with the build itself, reply to this email.</p>
    `),
  };
}

function emailRepairUpdate({ repairId, customerName, status, notes }) {
  const messages = {
    'In Progress': 'Your repair is now being worked on by our technicians.',
    'Waiting Parts': 'We\'re waiting on parts for your repair. We\'ll update you when they arrive.',
    'Ready': 'Great news, your repair is complete and ready for collection!',
    'Done': 'Your repair has been completed and marked as done.',
  };
  const msg = messages[status] || `Your repair status has been updated to: ${escHtml(status)}.`;
  return {
    subject: `Repair update - ${repairId}`,
    html: emailHtml('Repair status update', `
      <p>Hi${customerName ? ` ${escHtml(customerName.split(' ')[0])}` : ''},</p>
      <p>${msg}</p>
      <div class="detail">
        <dt>JOB REFERENCE</dt><dd>${escHtml(repairId)}</dd>
        <dt>STATUS</dt><dd>${escHtml(status)}</dd>
        ${notes ? `<dt>NOTES</dt><dd>${escHtml(notes)}</dd>` : ''}
      </div>
      <p>Our workshop is appointment-only, please call ahead before collecting.</p>
    `),
  };
}

function emailEwasteConfirmation({ intakeId, customerName, description }) {
  return {
    subject: `eWaste intake confirmed - ${intakeId}`,
    html: emailHtml('eWaste intake confirmed', `
      <p>Hi${customerName ? ` ${escHtml(customerName.split(' ')[0])}` : ''},</p>
      <p>Your eWaste intake request has been received. We'll arrange collection or drop-off and handle everything responsibly.</p>
      <div class="detail">
        <dt>REFERENCE</dt><dd>${escHtml(intakeId)}</dd>
        ${description ? `<dt>ITEMS</dt><dd>${escHtml(description)}</dd>` : ''}
      </div>
      <p>We'll be in touch to confirm next steps.</p>
    `),
  };
}

function emailBackInStock({ productName, variantName, url }) {
  const label = variantName ? `${productName} (${variantName})` : productName;
  return {
    subject: `Back in stock: ${label}`,
    html: emailHtml('Back in stock', `
      <p>Good news, <strong>${escHtml(label)}</strong> is back in stock at ${escHtml(shopName())}.</p>
      <p>Stock on these is limited and we can't hold it, so it is first in, first served.</p>
      <a class="btn" href="${escHtml(url)}">View the product &rarr;</a>
      <p style="margin-top:24px;font-size:12px;color:#8b7e69">You asked to be told when this came back in. This is a one-off message, you are not subscribed to anything.</p>
    `),
  };
}

function emailMembershipWelcome({ customerName, tierName }) {
  return {
    subject: `Welcome to ${tierName} membership`,
    html: emailHtml(`Welcome to ${escHtml(tierName)}!`, `
      <p>Hi${customerName ? ` ${escHtml(customerName.split(' ')[0])}` : ''},</p>
      <p>You're now a <strong>${escHtml(tierName)}</strong> member of ${escHtml(shopName())}. Thanks for your support!</p>
      <p>Your membership benefits are active immediately. Log in to the portal to see what's available to you.</p>
      <a class="btn" href="${getSiteUrl()}/portal">Go to portal →</a>
    `),
  };
}

function emailMembershipCancelled({ customerName, tierName }) {
  return {
    subject: 'Membership cancelled',
    html: emailHtml('Membership cancelled', `
      <p>Hi${customerName ? ` ${escHtml(customerName.split(' ')[0])}` : ''},</p>
      <p>Your <strong>${escHtml(tierName)}</strong> membership has been cancelled. You'll retain access until the end of your current period.</p>
      <p>If this was a mistake or you'd like to resubscribe, just log back into the portal.</p>
      <a class="btn" href="${getSiteUrl()}/portal">Return to portal →</a>
    `),
  };
}

function emailPortalWelcome({ username, displayName }) {
  return {
    subject: `Welcome to ${shopName()}`.trim(),
    html: emailHtml('Welcome!', `
      <p>Hi ${escHtml(displayName || username)},</p>
      <p>Your ${escHtml(shopName())} account is ready. You can now track repairs, request quotes, and manage your membership from the portal.</p>
      <a class="btn" href="${getSiteUrl()}/portal">Go to your portal →</a>
    `),
  };
}

// The invoice email, sent only when staff press Send invoice on an order. The
// invoice PDF is attached; the only link is to the Terms & Conditions.
function emailInvoice(order, shop) {
  const name = order.cust ? String(order.cust).split(' ')[0] : '';
  const money = n => `$${(Number(n) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const paid = (order.payments || []).reduce((t, p) => t + (Number(p.amount) || 0), 0);
  const balance = Math.round(((Number(order.total) || 0) - paid) * 100) / 100;
  const due = isYmd(order.invoiceDueDate) ? new Date(order.invoiceDueDate + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const site = String(shop.siteUrl || '').trim().replace(/\/+$/, '');
  const bank = [shop.bankAccountName && `<dt>ACCOUNT NAME</dt><dd>${escHtml(shop.bankAccountName)}</dd>`, shop.bankBsb && `<dt>BSB</dt><dd>${escHtml(shop.bankBsb)}</dd>`, shop.bankAccountNumber && `<dt>ACCOUNT NUMBER</dt><dd>${escHtml(shop.bankAccountNumber)}</dd>`].filter(Boolean).join('');
  return {
    subject: `Invoice ${order.id}${shopName() ? ` from ${shopName()}` : ''}`,
    html: emailHtml(`Invoice ${escHtml(order.id)}`, `
      <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
      <p>Please find your invoice attached.</p>
      <div class="detail">
        <dt>INVOICE</dt><dd>${escHtml(order.id)}</dd>
        ${order.date ? `<dt>DATE</dt><dd>${escHtml(order.date)}</dd>` : ''}
        <dt>TOTAL</dt><dd>${money(order.total)}</dd>
        ${paid > 0 ? `<dt>PAID</dt><dd>${money(paid)}</dd>` : ''}
        <dt>BALANCE DUE</dt><dd><strong>${balance > 0 ? money(balance) : 'Nil, paid in full'}</strong></dd>
        ${balance > 0 && due ? `<dt>DUE BY</dt><dd><strong>${escHtml(due)}</strong></dd>` : ''}
      </div>
      ${balance > 0 && bank ? `<p><strong>Payment by bank transfer</strong></p><div class="detail">${bank}<dt>REFERENCE</dt><dd>${escHtml(order.id)}</dd></div>` : ''}
      <p>If you have any questions about this invoice, simply reply to this email.</p>
      ${site ? `<p style="font-size:12px;color:#8b7e69">Payment terms and conditions: <a href="${escHtml(site)}/policies/terms-and-conditions">Terms &amp; Conditions</a></p>` : ''}
    `),
  };
}

function emailOrderTracking({ customerName, orderId, trackingToken }) {
  const name = customerName ? customerName.split(' ')[0] : '';
  const link = `${getPortalUrl()}/?order_token=${encodeURIComponent(trackingToken)}`;
  return {
    subject: `Track your order - ${orderId}`,
    html: emailHtml('Your order is underway.', `
      <p>Hi${name ? ` ${escHtml(name)}` : ''},</p>
      <p>We've got your order and we're working on it. Click below to set up your account and track progress at any time.</p>
      <a class="btn" href="${link}">View your order →</a>
    `),
  };
}

function emailPasswordReset({ displayName, resetUrl }) {
  return {
    subject: `Reset your password${shopName() ? ` - ${shopName()}` : ''}`,
    html: emailHtml('Reset your password', `
      <p>Hi ${escHtml(displayName)},</p>
      <p>We received a request to reset your ${escHtml(shopName())} password. Click the button below to choose a new one. This link expires in 1 hour.</p>
      <a class="btn" href="${resetUrl}">Reset password →</a>
      <p style="margin-top:20px;font-size:12px;color:#8b7e69;">If you didn't request a password reset, you can safely ignore this email.</p>
    `),
  };
}

// Staff notification templates
function emailStaffNewOrder({ orderId, customerName, amountAud, items }) {
  return {
    subject: `[ORDER] New Stripe order - ${orderId}`,
    html: emailHtml('New online order received', `
      <div class="detail">
        <dt>ORDER</dt><dd>${escHtml(orderId)}</dd>
        <dt>CUSTOMER</dt><dd>${escHtml(customerName || '-')}</dd>
        ${items ? `<dt>ITEMS</dt><dd>${escHtml(items)}</dd>` : ''}
        <dt>AMOUNT</dt><dd>$${Number(amountAud).toLocaleString('en-AU', {minimumFractionDigits:2})} AUD</dd>
      </div>
      <a class="btn" href="${getAdminUrl()}/admin#orders">View in admin →</a>
    `),
  };
}

function emailStaffNewQuote({ quoteId, name, email, description }) {
  return {
    subject: `[QUOTE] New request - ${quoteId}`,
    html: emailHtml('New quote request', `
      <div class="detail">
        <dt>REFERENCE</dt><dd>${escHtml(quoteId)}</dd>
        <dt>FROM</dt><dd>${escHtml(name)} &lt;${escHtml(email)}&gt;</dd>
        <dt>REQUEST</dt><dd>${escHtml(description)}</dd>
      </div>
      <a class="btn" href="${getAdminUrl()}/admin#quotes">View in admin →</a>
    `),
  };
}

function emailStaffNewReview({ reviewerName, productName, rating }) {
  return {
    subject: `[REVIEW] New ${rating}★ review${productName ? ` - ${productName}` : ''}`,
    html: emailHtml('New review awaiting approval', `
      <div class="detail">
        <dt>FROM</dt><dd>${escHtml(reviewerName || 'Anonymous')}</dd>
        <dt>RATING</dt><dd>${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}</dd>
        <dt>ABOUT</dt><dd>${escHtml(productName || 'General feedback')}</dd>
      </div>
      <a class="btn" href="${getAdminUrl()}/admin#reviews">Review in admin →</a>
    `),
  };
}

function emailStaffNewEwaste({ intakeId, name, email, description }) {
  return {
    subject: `[EWASTE] New intake - ${intakeId}`,
    html: emailHtml('New eWaste intake', `
      <div class="detail">
        <dt>REFERENCE</dt><dd>${escHtml(intakeId)}</dd>
        <dt>FROM</dt><dd>${escHtml(name || '-')}${email ? ` &lt;${escHtml(email)}&gt;` : ''}</dd>
        ${description ? `<dt>ITEMS</dt><dd>${escHtml(description)}</dd>` : ''}
      </div>
      <a class="btn" href="${getAdminUrl()}/admin#ewaste">View in admin →</a>
    `),
  };
}

function emailStaffSponsorshipEnquiry(enq) {
  const oneLine = v => String(v || '').replace(/[\r\n]+/g, ' ');
  const money = n => `$${(Number(n) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return {
    subject: `[SPONSORSHIP] ${oneLine(enq.fullName)}${enq.businessName ? ` (${oneLine(enq.businessName)})` : ''} - ${oneLine(enq.itemName || 'General enquiry')}`,
    html: emailHtml('New sponsorship enquiry', `
      <p>This is an expression of interest only. Nothing has been paid or approved.</p>
      <div class="detail">
        <dt>EQUIPMENT</dt><dd>${escHtml(enq.itemName || 'General enquiry, no specific item')}</dd>
        ${enq.itemName ? `<dt>SPONSORSHIP AMOUNT</dt><dd>${money(enq.itemAmountAud)}</dd><dt>STATUS WHEN ENQUIRED</dt><dd>${escHtml(SPONSORSHIP_STATUSES[enq.itemStatus] || 'Available')}</dd>` : ''}
        <dt>NAME</dt><dd>${escHtml(enq.fullName)}</dd>
        ${enq.businessName ? `<dt>BUSINESS / ORGANISATION</dt><dd>${escHtml(enq.businessName)}</dd>` : ''}
        <dt>EMAIL</dt><dd>${escHtml(enq.email)}</dd>
        <dt>PHONE</dt><dd>${escHtml(enq.phone)}</dd>
        <dt>MESSAGE</dt><dd>${enq.message ? escHtml(enq.message).replace(/\n/g, '<br>') : '-'}</dd>
        <dt>RECEIVED</dt><dd>${escHtml(new Date(enq.createdAt).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane' }))}</dd>
      </div>
      <p>Reply directly to this email to contact them.</p>
      <a class="btn" href="${getAdminUrl()}/sponsorship">View in admin →</a>
    `),
  };
}

function emailStaffContactMessage({ name, email, msg }) {
  const safeName = String(name ?? '').replace(/[\r\n]+/g, ' ');
  return {
    subject: `[CONTACT] Message from ${safeName}`,
    html: emailHtml('New contact message', `
      <div class="detail">
        <dt>FROM</dt><dd>${escHtml(name)} &lt;${escHtml(email)}&gt;</dd>
        <dt>MESSAGE</dt><dd>${escHtml(msg)}</dd>
      </div>
      <p>Reply directly to this email to respond to the customer.</p>
    `),
  };
}

function emailWarrantyConfirmation({ regId, customerName, orderId, receivedDate, submittedAt, expenses }) {
  const firstName = customerName ? customerName.split(' ')[0] : 'there';
  const newParts = expenses.filter(e => !e.isSecondHand);
  const usedParts = expenses.filter(e => e.isSecondHand);
  const partsHtml = expenses.length === 0 ? '' : `
    <dt>PARTS</dt>
    ${newParts.map(e => `<dd>✓ ${escHtml(e.description)} <span style="font-size:10px;color:#4f6b3e">(NEW · MFR WARRANTY)</span></dd>`).join('')}
    ${usedParts.map(e => `<dd>✓ ${escHtml(e.description)} <span style="font-size:10px;color:#7a5d10">(2ND HAND · TESTED)</span></dd>`).join('')}
  `;
  const warrantyNote = usedParts.length > 0 && newParts.length === 0
    ? 'All parts in your build are second-hand. These have no manufacturer warranty, however every part was tested by us before leaving the shop.'
    : usedParts.length > 0
    ? 'Your build contains a mix of new and second-hand parts. New parts carry manufacturer warranty; second-hand parts were tested by us before leaving the shop and carry no manufacturer warranty.'
    : 'Your build uses all new parts, manufacturer warranty applies to each component. Contact the relevant manufacturer directly for warranty claims.';
  return {
    subject: `[WARRANTY] Custom PC registration confirmed - ${regId}`,
    html: emailHtml('Your build is registered.', `
      <p>Hi ${escHtml(firstName)}, thanks for registering your custom PC build with ${escHtml(shopName())}.</p>
      <div class="detail">
        <dt>REGISTRATION ID</dt><dd>${escHtml(regId)}</dd>
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        <dt>DATE RECEIVED</dt><dd>${escHtml(receivedDate)}</dd>
        <dt>REGISTERED ON</dt><dd>${new Date(submittedAt).toLocaleDateString('en-AU', { day:'numeric', month:'long', year:'numeric' })}</dd>
        ${partsHtml}
      </div>
      <p>${escHtml(warrantyNote)}</p>
      <p>We guarantee your build was working when it left our shop. If any issues arose during shipping, please raise a claim directly with <strong>Australia Post</strong>.</p>
      <p>Keep this email as your warranty record. If you have any questions, reply here or visit our contact page.</p>
    `),
  };
}

function emailStaffWarrantyRegistration({ regId, name, email, orderId, receivedDate, submittedAt, expenses, notes }) {
  const newParts = expenses.filter(e => !e.isSecondHand);
  const usedParts = expenses.filter(e => e.isSecondHand);
  const partsHtml = expenses.length === 0 ? '<dt>PARTS</dt><dd>None logged</dd>' : `
    <dt>PARTS</dt>
    ${newParts.map(e => `<dd>NEW: ${escHtml(e.description)}</dd>`).join('')}
    ${usedParts.map(e => `<dd>2ND HAND: ${escHtml(e.description)}</dd>`).join('')}
  `;
  return {
    subject: `[WARRANTY] New registration - ${name} (${regId})`,
    html: emailHtml('New warranty registration', `
      <div class="detail">
        <dt>REGISTRATION ID</dt><dd>${escHtml(regId)}</dd>
        <dt>CUSTOMER</dt><dd>${escHtml(name)} &lt;${escHtml(email)}&gt;</dd>
        <dt>ORDER ID</dt><dd>${escHtml(orderId)}</dd>
        <dt>DATE RECEIVED</dt><dd>${escHtml(receivedDate)}</dd>
        <dt>SUBMITTED</dt><dd>${new Date(submittedAt).toLocaleDateString('en-AU', { day:'numeric', month:'long', year:'numeric' })}</dd>
        ${partsHtml}
        ${notes ? `<dt>NOTES</dt><dd>${escHtml(notes)}</dd>` : ''}
      </div>
    `),
  };
}

function emailGiftCard({ code, balance, customerName }) {
  const name = customerName ? `, ${customerName.split(' ')[0]}` : '';
  return {
    subject: `Your $${balance} ${shopName()} Gift Card`.replace(/ {2,}/g, ' '),
    html: emailHtml('Your Gift Card is here!', `
      <p>Thanks${name}! Your ${escHtml(shopName())} gift card is ready to use.</p>
      <div class="detail" style="text-align:center">
        <dt>YOUR GIFT CARD CODE</dt>
        <dd style="font-family:monospace;font-size:22px;letter-spacing:.15em;color:#1f1a14;margin-top:6px">${code}</dd>
        <dt style="margin-top:14px">VALUE</dt>
        <dd>$${Number(balance).toLocaleString('en-AU', { minimumFractionDigits: 2 })} AUD</dd>
      </div>
      <p>Enter this code at checkout to redeem your balance. It never expires and can be used on anything we sell, products, services, repairs, and more.</p>
      <a class="btn" href="${getSiteUrl()}/shop">Shop now →</a>
      <p style="margin-top:16px;font-size:12px;color:#8b7e69">To check your balance at any time, visit <a href="${getSiteUrl()}/gift-cards" style="color:#1f88f5">${getSiteUrl()}/gift-cards</a> and enter your code.</p>
    `),
  };
}

// ── Stripe helpers ────────────────────────────────────────────────────────────

function getStripeKey() {
  try {
    const s = readSettings();
    const entry = s.integrations.find(r => r[0] === 'Stripe');
    return entry?.[3]?.secretKey || STRIPE_SECRET_KEY;
  } catch { return STRIPE_SECRET_KEY; }
}

function getStripeWebhookSecret() {
  try {
    const s = readSettings();
    const entry = s.integrations.find(r => r[0] === 'Stripe');
    return entry?.[3]?.webhookSecret || STRIPE_WEBHOOK_SECRET;
  } catch { return STRIPE_WEBHOOK_SECRET; }
}

// Credentials come from Settings, Integrations in the admin, exactly as the
// other integrations do. The environment is only a fallback so an existing
// deployment keeps working; nothing has to be set by editing a file.
function getIcecatCredentials() {
  try {
    const s = readSettings();
    const entry = s.integrations.find(r => r[0] === 'Icecat' && r[2] !== false);
    return {
      username: entry?.[3]?.username || process.env.ICECAT_USERNAME || '',
      appKey: entry?.[3]?.apiKey || process.env.ICECAT_APP_KEY || '',
    };
  } catch {
    return { username: process.env.ICECAT_USERNAME || '', appKey: process.env.ICECAT_APP_KEY || '' };
  }
}

function getAuspostKey() {
  try {
    const s = readSettings();
    const entry = s.integrations.find(r => r[0] === 'AusPost');
    return entry?.[3]?.apiKey || AUSPOST_API_KEY;
  } catch { return AUSPOST_API_KEY; }
}

// Geocodes a free-text address via Nominatim. Used server-side for the shop's own
// address (stored as a string in settings.db, not lat/lng) so distance/travel-time
// calculations have coordinates to work with.
function geocodeAddress(address) {
  return new Promise((resolve) => {
    const path = `/search?format=json&limit=1&q=${encodeURIComponent(address)}`;
    const req = https.request({ hostname: 'nominatim.openstreetmap.org', path, method: 'GET', headers: { 'User-Agent': 'OutbackElectronics/1.0' } }, (res) => {
      let data = '';
      res.on('data', d => { data += d; });
      res.on('end', () => {
        try {
          const arr = JSON.parse(data);
          const lat = parseFloat(arr?.[0]?.lat);
          const lng = parseFloat(arr?.[0]?.lon);
          resolve(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null);
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(8000, () => { req.destroy(); resolve(null); });
    req.end();
  });
}

let _shopCoordsCache = { address: '', coords: null };
// The shop's lat/lng, from Settings, Shop only: the Map latitude/longitude
// fields when set, otherwise the saved street address geocoded (and cached
// until it changes). Returns null when neither is set or the address can't be
// found; there is no built-in location to fall back to.
async function getShopCoords() {
  const shop = readSettings()?.shop || {};
  const lat = parseFloat(shop.mapLat), lng = parseFloat(shop.mapLng);
  if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  const b = getBusinessIdentity();
  const address = (b.address ? `${b.address}, Australia` : String(shop.address || '').trim());
  if (!address) return null;
  if (_shopCoordsCache.address === address && _shopCoordsCache.coords) return _shopCoordsCache.coords;
  const coords = await geocodeAddress(address);
  if (!coords) return null;
  _shopCoordsCache = { address, coords };
  return coords;
}
const SHOP_LOCATION_UNSET = { error: 'shop_location_unset', message: "Travel distance can't be worked out right now. Please call or email us to arrange this." };

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180) * Math.cos(lat2*Math.PI/180) * Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

// Driving minutes (one-way) between two points. Uses OpenRouteService when configured,
// otherwise falls back to a straight-line-distance / 70km/h estimate.
function getDrivingMinutes(lat1, lng1, lat2, lng2) {
  const fallback = () => Math.round((haversineKm(lat1, lng1, lat2, lng2) / 70) * 60);
  if (!ORS_API_KEY) return Promise.resolve(fallback());
  return new Promise((resolve) => {
    const path = `/v2/directions/driving-car?api_key=${encodeURIComponent(ORS_API_KEY)}&start=${lng1},${lat1}&end=${lng2},${lat2}`;
    const req = https.request({ hostname: 'api.openrouteservice.org', path, method: 'GET' }, (res) => {
      let data = '';
      res.on('data', d => { data += d; });
      res.on('end', () => {
        try {
          const body = JSON.parse(data);
          const seconds = body?.features?.[0]?.properties?.segments?.[0]?.duration;
          resolve(Number.isFinite(seconds) ? Math.round(seconds / 60) : fallback());
        } catch { resolve(fallback()); }
      });
    });
    req.on('error', () => resolve(fallback()));
    req.setTimeout(8000, () => { req.destroy(); resolve(fallback()); });
    req.end();
  });
}

function auspostTrackingRequest(trackingNumber) {
  const apiKey = getAuspostKey();
  if (!apiKey) return Promise.resolve(null);
  return new Promise((resolve) => {
    const options = {
      hostname: 'digitalapi.auspost.com.au',
      path: `/shipmentsv2/shipments?q=${encodeURIComponent(trackingNumber)}`,
      method: 'GET',
      headers: { 'AUTH-KEY': apiKey },
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', d => { data += d; });
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, body });
      });
    });
    req.on('error', () => resolve({ status: 0, body: null }));
    req.setTimeout(8000, () => { req.destroy(); resolve({ status: 0, body: null }); });
    req.end();
  });
}

// Parcel tracking through TrackingMore (trackingmore.com), a tracking service
// that covers Australia Post without an eParcel contract. Its free plan counts
// each new tracking number once a month; looking a number up again is free.
// The key lives in Settings, Integrations (the "TrackingMore" row).
const TRACKINGMORE_COURIER = 'australia-post';
const TRACKINGMORE_STATUS_LABELS = {
  pending: 'Waiting for the first scan', notfound: 'Not found yet', inforeceived: 'Label created, awaiting pickup',
  transit: 'In transit', pickup: 'Out for delivery or ready to collect', delivered: 'Delivered',
  undelivered: 'Delivery attempted', exception: 'Delivery problem', expired: 'Tracking expired',
};
function getTrackingMoreKey() {
  try {
    const entry = readSettings().integrations.find(r => r[0] === 'TrackingMore' && r[2] !== false);
    return entry?.[3]?.apiKey || process.env.TRACKINGMORE_API_KEY || '';
  } catch { return process.env.TRACKINGMORE_API_KEY || ''; }
}
function trackingMoreRequest(apiKey, method, path, body) {
  return new Promise((resolve) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: 'api.trackingmore.com', path: `/v4/${path}`, method,
      headers: { 'Tracking-Api-Key': apiKey, 'Content-Type': 'application/json', 'Accept': 'application/json', ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}) },
    }, (res) => {
      let data = '';
      res.on('data', d => { data += d; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch {} resolve({ status: res.statusCode, body: json }); });
    });
    req.on('error', () => resolve({ status: 0, body: null }));
    req.setTimeout(10000, () => { req.destroy(); resolve({ status: 0, body: null }); });
    if (payload) req.write(payload);
    req.end();
  });
}
function trackingMoreError(resp) {
  const code = Number(resp.body?.meta?.code) || resp.status;
  if (!resp.status) return 'Could not reach TrackingMore. Try again shortly.';
  if (code === 401 || resp.status === 401) return 'TrackingMore refused the API key. Check it in Settings, Integrations.';
  if (code === 4190) return 'The TrackingMore plan has used its tracking allowance for this month.';
  if (code === 429) return 'TrackingMore is busy. Try again in a minute.';
  if (code === 4120 || code === 4121 || code === 4122) return 'TrackingMore does not recognise this as an Australia Post tracking number. Check the number.';
  return `TrackingMore returned an error${resp.body?.meta?.message ? `: ${resp.body.meta.message}` : ` (status ${resp.status})`}.`;
}
// Turns a TrackingMore tracking record into { status, raw, events }, newest event first.
function parseTrackingMore(t) {
  const status = String(t.delivery_status || '').toLowerCase();
  const seen = new Set();
  const events = [...(t.origin_info?.trackinfo || []), ...(t.destination_info?.trackinfo || [])]
    .map(e => ({ description: String(e.tracking_detail || e.checkpoint_delivery_status || '').trim(), date: String(e.checkpoint_date || ''), location: String(e.location || '').trim() }))
    .filter(e => e.description && !seen.has(e.date + e.description) && seen.add(e.date + e.description))
    .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
  return { status, raw: TRACKINGMORE_STATUS_LABELS[status] || (status ? status.charAt(0).toUpperCase() + status.slice(1) : 'No updates yet'), events, source: 'trackingmore' };
}
async function trackingMoreLookup(apiKey, order, trackingNumber) {
  const q = `trackings/get?${new URLSearchParams({ tracking_numbers: trackingNumber, courier_code: TRACKINGMORE_COURIER })}`;
  let resp = await trackingMoreRequest(apiKey, 'GET', q);
  const found = resp.status === 200 && Array.isArray(resp.body?.data) ? resp.body.data.find(t => String(t.tracking_number || '').toUpperCase() === trackingNumber.toUpperCase()) : null;
  if (found) return parseTrackingMore(found);
  if (resp.status !== 200 && Number(resp.body?.meta?.code) !== 4102) return { error: trackingMoreError(resp) };
  // Not registered yet: add it (this is what counts against the monthly allowance).
  resp = await trackingMoreRequest(apiKey, 'POST', 'trackings/create', { tracking_number: trackingNumber, courier_code: TRACKINGMORE_COURIER, order_number: order.id || undefined, customer_name: order.cust || undefined });
  const code = Number(resp.body?.meta?.code);
  if ((resp.status === 200 || resp.status === 201) && resp.body?.data) return parseTrackingMore(resp.body.data);
  if (code === 4101) return { status: 'pending', raw: TRACKINGMORE_STATUS_LABELS.pending, events: [], source: 'trackingmore' };
  return { error: trackingMoreError(resp) };
}
// Whether a tracking status means the parcel has arrived ("undelivered" does not).
function isDeliveredStatus(status) {
  const s = String(status || '').toLowerCase();
  return /\bdelivered\b|\bcomplete/.test(s) && !/undelivered|not delivered/.test(s);
}

// Returns the tracking result, or { error } saying why it could not be fetched.
// TrackingMore is used when its key is set; otherwise Australia Post directly,
// which only works for eParcel or StarTrack contract accounts.
async function checkOrderTracking(order, trackingNumber = order.trackingNumber) {
  if (!trackingNumber) return { error: 'Add the tracking number first.' };
  const tmKey = getTrackingMoreKey();
  if (tmKey) return trackingMoreLookup(tmKey, order, String(trackingNumber).trim());
  const resp = await auspostTrackingRequest(trackingNumber);
  if (!resp) return { error: 'Parcel tracking is not set up. Add a TrackingMore API key in Settings, Integrations.' };
  if (!resp.status) return { error: 'Could not reach Australia Post. Try again shortly.' };
  if (resp.status === 401 || resp.status === 403) return { error: 'Australia Post refused the API key for tracking (it needs an eParcel or StarTrack contract). Add a free TrackingMore API key in Settings, Integrations instead.' };
  if (resp.status === 404) return { error: 'Australia Post has no record of this tracking number yet.' };
  if (resp.status !== 200 || !resp.body) return { error: `Australia Post returned an error (status ${resp.status}).` };
  const shipments = resp.body.shipments || [];
  const shipment = shipments[0];
  if (!shipment) return { error: 'Australia Post has no record of this tracking number yet.' };
  const status = (shipment.status || '').toLowerCase();
  const events = (shipment.events || []).map(e => ({ description: e.description, date: e.date, location: e.location }));
  return { status, events, raw: shipment.status };
}

async function pollShippedOrders() {
  const orders = readOrders();
  const shipped = orders.filter(o => o.fulfilment === 'shipped' && o.trackingNumber);
  if (!shipped.length) return;
  let changed = false;
  const nowStr = new Date().toLocaleDateString('en-AU', { day:'2-digit', month:'short', year:'numeric' });
  for (const order of shipped) {
    const tracking = await checkOrderTracking(order);
    if (tracking.error) continue;
    const idx = orders.findIndex(o => o.id === order.id);
    if (idx < 0) continue;
    orders[idx] = { ...orders[idx], lastTrackingStatus: tracking.raw, lastTrackingCheck: new Date().toISOString(), trackingEvents: tracking.events };
    if (isDeliveredStatus(tracking.status)) {
      orders[idx].fulfilment = 'fulfilled';
      changed = true;
      if (order.email && isWebsiteOrder(order)) {
        const tmpl = emailOrderDelivered({ orderId: order.id, customerName: order.cust, trackingNumber: order.trackingNumber });
        sendEmail({ to: order.email, ...tmpl }).catch(() => {});
      }
    }
    changed = true;
  }
  if (changed) writeOrders(orders);
}

setInterval(() => { pollShippedOrders().catch(() => {}); }, 2 * 60 * 60 * 1000);

// The shop's postcode from Settings, Shop, or '' when it is not set.
function getShopPostcode() {
  try {
    const pc = String(getBusinessIdentity().postcode || '').trim();
    return /^\d{4}$/.test(pc) ? pc : '';
  } catch { return ''; }
}

// Computes a live AusPost parcel quote for a set of cart line items. Shared by
// the public /api/shipping/quote endpoint and server-side checkout verification
// checkout must never trust a client-supplied shipping price.
async function fetchAuspostServices(toPostcode, items, catalogProducts) {
  let totalWeightKg = 0;
  let maxLengthCm = 0;
  let maxWidthCm = 0;
  let totalHeightCm = 0;
  let hasPhysical = false;

  for (const li of (items || [])) {
    const pid = String(li.productId || '');
    const qty = Math.min(999, Math.max(1, Math.floor(Number(li.quantity) || 1)));
    const prod = catalogProducts.find(p => p.id === pid);
    if (!prod || prod.digital) continue;
    hasPhysical = true;
    const w = Number(prod.weightKg) || 0.5;
    const l = Number(prod.lengthCm) || 20;
    const ww = Number(prod.widthCm) || 15;
    const h = Number(prod.heightCm) || 10;
    totalWeightKg += w * qty;
    maxLengthCm = Math.max(maxLengthCm, l);
    maxWidthCm = Math.max(maxWidthCm, ww);
    totalHeightCm += h * qty;
  }

  if (!hasPhysical) return { hasPhysical: false, services: [] };

  totalWeightKg = Math.max(0.1, totalWeightKg);
  maxLengthCm = Math.max(5, maxLengthCm);
  maxWidthCm = Math.max(5, maxWidthCm);
  totalHeightCm = Math.max(1, totalHeightCm);

  const auspostKey = getAuspostKey();
  if (!auspostKey) return { hasPhysical: true, error: 'auspost_not_configured' };

  const fromPostcode = getShopPostcode();
  if (!fromPostcode) { console.error('[shipping] no shop postcode in Settings, Shop'); return { hasPhysical: true, error: 'auspost_not_configured' }; }
  const params = new URLSearchParams({
    from_postcode: fromPostcode,
    to_postcode: String(toPostcode).trim(),
    length: String(Math.ceil(maxLengthCm)),
    width: String(Math.ceil(maxWidthCm)),
    height: String(Math.ceil(totalHeightCm)),
    weight: String(Math.min(22, totalWeightKg).toFixed(3)),
  });

  const auspostResp = await new Promise((resolve) => {
    const options = {
      hostname: 'digitalapi.auspost.com.au',
      path: `/postage/parcel/domestic/service.json?${params}`,
      method: 'GET',
      headers: { 'AUTH-KEY': auspostKey },
    };
    const req2 = https.request(options, (res2) => {
      let data = '';
      res2.on('data', d => { data += d; });
      res2.on('end', () => {
        try { resolve({ status: res2.statusCode, body: JSON.parse(data) }); }
        catch { resolve({ status: res2.statusCode, body: null }); }
      });
    });
    req2.on('error', () => resolve(null));
    req2.setTimeout(8000, () => { req2.destroy(); resolve(null); });
    req2.end();
  });

  if (!auspostResp || auspostResp.status !== 200 || !auspostResp.body) {
    return { hasPhysical: true, error: 'auspost_error' };
  }

  const rawServices = auspostResp.body?.services?.service || [];
  const services = (Array.isArray(rawServices) ? rawServices : [rawServices])
    .filter(s => s && s.code && s.price)
    .map(s => ({ code: s.code, name: s.name, price: parseFloat(s.price) }))
    .sort((a, b) => a.price - b.price);

  return {
    hasPhysical: true,
    services,
    fromPostcode,
    totalWeightKg: parseFloat(totalWeightKg.toFixed(3)),
  };
}

function getSmtpConfig() {
  try {
    const s = readSettings();
    const entry = s.integrations.find(r => r[0] === 'Email');
    const cfg = entry?.[3] || {};
    return {
      host: cfg.host || SMTP_HOST,
      port: Number(cfg.port || SMTP_PORT),
      user: cfg.user || SMTP_USER,
      pass: cfg.pass || SMTP_PASS,
      notifyEmail: cfg.notifyEmail || NOTIFY_EMAIL,
    };
  } catch { return { host: SMTP_HOST, port: SMTP_PORT, user: SMTP_USER, pass: SMTP_PASS, notifyEmail: NOTIFY_EMAIL }; }
}
function getNotifyEmail() { return getSmtpConfig().notifyEmail; }
function getSiteUrl() {
  try { return readSettings().shop?.siteUrl || SITE_URL; } catch { return SITE_URL; }
}
function getAdminUrl() {
  if (ADMIN_URL) return ADMIN_URL;
  const base = getSiteUrl();
  if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)(:\d+)?/.test(base))
    return base.replace(/(:\d+)?(\/|$)/, ':8082$2');
  return base.replace(/^(https?:\/\/)/, '$1admin.');
}
// Legacy-only: pre-rebuild quotes stored their hardware/build/other items under
// draftQuote instead of lineItems. Orders sourced from one of those old quotes
// never got a real `parts` array of their own, this derives one on read so
// they still display correctly. New quotes/orders never hit this path.
function buildPartsFromDraftQuote(dq) {
  if (!dq) return [];
  const parts = [];
  for (const item of (dq.hardwareItems || [])) {
    if (!item.name) continue;
    parts.push({ id: item.id || ('p-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex')), name: item.name, qty: parseInt(item.qty) || 1, status: 'pending', orderedAt: null, deliveredAt: null, installedAt: null });
  }
  if (dq.pcBuild && dq.pcBuildFee > 0) {
    parts.push({ id: 'p-build', name: 'Custom PC Build (labour)', qty: 1, status: 'pending', orderedAt: null, deliveredAt: null, installedAt: null });
  }
  for (const item of (dq.otherItems || [])) {
    if (!item.description) continue;
    parts.push({ id: item.id || ('p-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex')), name: item.description, qty: parseInt(item.qty) || 1, status: 'pending', orderedAt: null, deliveredAt: null, installedAt: null });
  }
  return parts;
}
function hydrateOrder(o, quotes) {
  const srcQuote = o.sourceQuoteId ? quotes.find(q => q.id === o.sourceQuoteId) : null;
  const dq = srcQuote?.draftQuote || null;
  const parts = (o.parts && o.parts.length > 0) ? o.parts : (dq ? buildPartsFromDraftQuote(dq) : []);
  return { ...o, draftQuote: dq, parts };
}

// Builds an order from an accepted quote, same lineItems/discount/total shape
// a staff-created order uses, so an accepted quote is indistinguishable from
// one entered by hand.
function orderFromQuote(quote, { paymentPlan } = {}) {
  const nowStr = new Date().toLocaleDateString('en-AU', { day:'2-digit', month:'short', year:'numeric' });
  const total = Math.round((Number(quote.total) || 0) * 100) / 100;
  const paymentPlanMinTotal = Number((readSettings().shop || {}).paymentPlanMinTotal) || 300;
  return {
    id: nextOrderId(readOrders()),
    warrantyToken: crypto.randomBytes(16).toString('hex'),
    cust: quote.cust || quote.name || '',
    email: quote.email || '',
    phone: quote.phone || '',
    loc: quote.loc || '',
    shippingAddress: quote.shippingAddress || '',
    items: (quote.lineItems || []).map(li => li.description).filter(Boolean).join(', ') || quote.summary || quote.quoteRef || 'Order',
    lineItems: quote.lineItems || [],
    discountType: quote.discountType,
    discountValue: quote.discountValue,
    discountAmount: quote.discountAmount,
    notes: quote.notes || '',
    date: nowStr,
    total,
    fulfilment: 'pending',
    payments: [],
    sourceQuoteId: quote.id,
    quoteRef: quote.quoteRef || '',
    source: 'website', // accepted online by the customer
    // A payment plan has its own instalment dates instead of one due date.
    ...(paymentPlan && total >= paymentPlanMinTotal ? {} : { invoiceDueDate: invoiceDueFrom(new Date()) }),
    ...(paymentPlan && total >= paymentPlanMinTotal ? { paymentPlan: {
      status: 'active',
      frequency: paymentPlan.frequency,
      collectionMethod: paymentPlan.collectionMethod,
      startDate: ymd(new Date()),
      schedule: buildInstallmentSchedule({ total, installmentAmount: Number(paymentPlan.installmentAmount), frequency: paymentPlan.frequency, startDate: ymd(new Date()) }),
      reminderDaysBefore: 3,
      lastReminderSentFor: null,
      lastAutoAttempt: null,
      createdAt: new Date().toISOString(),
      createdBy: 'customer',
    } } : {}),
  };
}

// Itemised line-item rows shared by the invoice and quote PDFs: every line shows
// its quantity and per-unit price as well as the line total, so a parts-heavy
// job reads as a list of parts rather than one lump sum.
function pdfLineItemRows(lineItems, fallback) {
  const rows = (lineItems && lineItems.length)
    ? lineItems.map(li => {
        const qty = Number(li.qty) || 1;
        const unit = Number(li.amount) || 0;
        return { description: li.description || '', qty, unit, amount: Math.round(unit * qty * 100) / 100 };
      })
    : [{ description: fallback.description, qty: null, unit: null, amount: fallback.amount }];
  return rows;
}

function drawPdfLineItemTable(doc, rows, { fmtMoney, headerFill }) {
  const qtyX = 330, unitX = 380, amountX = 460;
  const descWidth = qtyX - 56 - 8;
  const drawHeader = (top) => {
    doc.rect(50, top, 495, 22).fill(headerFill);
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fff');
    doc.text('Description', 56, top + 6, { width: descWidth });
    doc.text('Qty', qtyX, top + 6, { width: 40, align: 'right' });
    doc.text('Unit price', unitX, top + 6, { width: 75, align: 'right' });
    doc.text('Amount', amountX, top + 6, { width: 79, align: 'right' });
    return top + 22 + 8;
  };
  let y = drawHeader(doc.y);
  doc.font('Helvetica').fontSize(10);
  rows.forEach((row, i) => {
    const h = Math.max(20, doc.heightOfString(row.description || ' ', { width: descWidth }) + 6);
    if (y + h > doc.page.height - 60) {
      doc.addPage();
      y = drawHeader(50);
      doc.font('Helvetica').fontSize(10);
    }
    if (i % 2 === 1) doc.rect(50, y - 5, 495, h).fill('#f7f1e8');
    doc.fillColor('#222').text(row.description, 56, y, { width: descWidth });
    if (row.qty != null) {
      doc.text(String(row.qty), qtyX, y, { width: 40, align: 'right' });
      doc.text(fmtMoney(row.unit), unitX, y, { width: 75, align: 'right' });
    }
    doc.text(fmtMoney(row.amount), amountX, y, { width: 79, align: 'right' });
    y += h;
  });
  doc.moveTo(50, y + 4).lineTo(545, y + 4).strokeColor('#ccc').stroke();
  return y + 14;
}

function buildInvoicePdf(order, shop) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST = '#b5451b';
    const OCHRE = '#d39a37';
    const fmtMoney = n => { const v = Number(n) || 0; return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
    const shopName = String(shop.tradingName || '').trim();
    const shopAddress = shop.address || [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo = fs.existsSync(logoPath);

    // Header band
    doc.rect(0, 0, doc.page.width, 100).fill(RUST);
    if (hasLogo) {
      try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {}
    }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(20).text(shopName, hasLogo ? 130 : 50, 30, { width: 280 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress || '', hasLogo ? 130 : 50, 56, { width: 280 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 70, { width: 280 });

    // Orders from before the 7-day terms have no due date and print as before.
    const dueDate = isYmd(order.invoiceDueDate) ? new Date(order.invoiceDueDate + 'T00:00:00').toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
    doc.font('Helvetica-Bold').fontSize(26).fillColor('#fff').text('INVOICE', 0, dueDate ? 24 : 30, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(10).fillColor('#fde6d6')
      .text(`Invoice #: ${order.id}`, 0, dueDate ? 56 : 64, { width: 545, align: 'right' })
      .text(`Date: ${order.date || ''}`, 0, dueDate ? 70 : 78, { width: 545, align: 'right' });
    if (dueDate) doc.font('Helvetica-Bold').fontSize(10).fillColor('#fff').text(`Due: ${dueDate}`, 0, 84, { width: 545, align: 'right' });

    doc.fillColor('#000');
    doc.y = 140;

    if (shop.abn) {
      doc.font('Helvetica').fontSize(9).fillColor('#888').text(`ABN: ${shop.abn}`, 50, 140, { width: 495, align: 'right' });
    }

    doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST).text('Bill To', 50, 150);
    doc.font('Helvetica').fontSize(10).fillColor('#222')
      .text(order.cust || '')
      .text(order.email || '')
      .text(order.phone || '')
      .text(order.shippingAddress || order.loc || '');
    doc.moveDown(1.5);

    const lineItems = pdfLineItemRows(order.lineItems, { description: order.items || 'Goods / services', amount: Number(order.total) || 0 });
    if (Number(order.discountAmount) > 0) {
      const base = order.discountLabel || 'Discount';
      const label = order.discountType === 'fixed' ? base : `${base} (${Number(order.discountValue) || 0}%)`;
      lineItems.push({ description: label, qty: null, unit: null, amount: -Number(order.discountAmount) });
    }

    const colDescX = 50, colAmountX = 460, colWidth = 500;
    let y = drawPdfLineItemTable(doc, lineItems, { fmtMoney, headerFill: OCHRE });

    const paid = (order.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const balance = (Number(order.total) || 0) - paid;
    doc.font('Helvetica-Bold').fillColor('#222').text('Total', colDescX + 6, y, { width: colWidth - 95 - 6 });
    doc.text(fmtMoney(order.total), colAmountX, y, { width: 79, align: 'right' });
    y += 20;
    doc.font('Helvetica').fillColor('#444').text('Paid', colDescX + 6, y, { width: colWidth - 95 - 6 });
    doc.text(fmtMoney(paid), colAmountX, y, { width: 79, align: 'right' });
    y += 24;
    doc.rect(50, y - 6, 495, 28).fill(balance > 0 ? '#fbe9e4' : '#eaf3ea');
    doc.font('Helvetica-Bold').fontSize(12).fillColor(balance > 0 ? RUST : '#2e7d32').text(balance > 0 && dueDate ? `Balance Due by ${dueDate}` : 'Balance Due', colDescX + 6, y, { width: colWidth - 95 - 6 });
    doc.text(fmtMoney(balance), colAmountX, y, { width: 79, align: 'right' });
    y += 40;

    if (shop.bankBsb || shop.bankAccountNumber) {
      doc.font('Helvetica-Bold').fontSize(10).fillColor(RUST).text('Payment Details', 50, y);
      y += 16;
      doc.font('Helvetica').fontSize(10).fillColor('#222');
      if (shop.bankAccountName) { doc.text(`Account name: ${shop.bankAccountName}`, 50, y); y += 14; }
      if (shop.bankBsb) { doc.text(`BSB: ${shop.bankBsb}`, 50, y); y += 14; }
      if (shop.bankAccountNumber) { doc.text(`Account number: ${shop.bankAccountNumber}`, 50, y); y += 14; }
      doc.text(`Reference: ${order.id}`, 50, y);
      y += 30;
    }

    doc.font('Helvetica-Oblique').fontSize(12).fillColor(RUST)
      .text('Thanks for your order, we appreciate your business!', 50, y, { width: 495, align: 'center' });

    doc.end();
  });
}

function buildQuotePdf(quote, shop) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST = '#b5451b';
    const OCHRE = '#d39a37';
    const fmtMoney = n => { const v = Number(n) || 0; return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
    const shopName = String(shop.tradingName || '').trim();
    const shopAddress = shop.address || [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo = fs.existsSync(logoPath);

    // Header band
    doc.rect(0, 0, doc.page.width, 110).fill(RUST);
    if (hasLogo) {
      try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {}
    }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(20).text(shopName, hasLogo ? 130 : 50, 30, { width: 280 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress || '', hasLogo ? 130 : 50, 56, { width: 280 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 70, { width: 280 });

    const quoteRef = quote.quoteRef || quote.id || '';
    const validDays = quote.validDays || 30;
    const validUntil = new Date(Date.now() + validDays * 24 * 60 * 60 * 1000)
      .toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });

    doc.font('Helvetica-Bold').fontSize(26).fillColor('#fff').text('QUOTE', 0, 30, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(10).fillColor('#fde6d6')
      .text(`Quote #: ${quoteRef}`, 0, 64, { width: 545, align: 'right' })
      .text(`Valid until: ${validUntil}`, 0, 78, { width: 545, align: 'right' });

    doc.fillColor('#000');
    doc.y = 140;

    if (shop.abn) {
      doc.font('Helvetica').fontSize(9).fillColor('#888').text(`ABN: ${shop.abn}`, 50, 140, { width: 495, align: 'right' });
    }

    doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST).text('Quote For', 50, 150);
    doc.font('Helvetica').fontSize(10).fillColor('#222')
      .text(quote.cust || quote.customerName || quote.name || '')
      .text(quote.email || quote.customerEmail || '')
      .text(quote.phone || '')
      .text(quote.shippingAddress || quote.loc || '');
    doc.moveDown(1.5);

    const lineItems = pdfLineItemRows(quote.lineItems, { description: quote.summary || quote.description || 'Goods / services', amount: Number(quote.total ?? quote.grandTotal) || 0 });
    if (Number(quote.discountAmount) > 0) {
      const base = quote.discountLabel || 'Discount';
      const label = quote.discountType === 'fixed' ? base : `${base} (${Number(quote.discountValue) || 0}%)`;
      lineItems.push({ description: label, qty: null, unit: null, amount: -Number(quote.discountAmount) });
    }

    const colDescX = 50, colAmountX = 460, colWidth = 500;
    let y = drawPdfLineItemTable(doc, lineItems, { fmtMoney, headerFill: OCHRE });

    doc.rect(50, y - 6, 495, 28).fill('#eaf3ea');
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#2e7d32').text('Total (AUD)', colDescX + 6, y, { width: colWidth - 95 - 6 });
    doc.text(fmtMoney(quote.total ?? quote.grandTotal), colAmountX, y, { width: 79, align: 'right' });
    y += 40;

    if (quote.notes) {
      doc.font('Helvetica-Bold').fontSize(10).fillColor(RUST).text('Notes', 50, y);
      y += 16;
      doc.font('Helvetica').fontSize(10).fillColor('#222').text(quote.notes, 50, y, { width: 495 });
      y = doc.y + 20;
    }

    doc.font('Helvetica-Oblique').fontSize(12).fillColor(RUST)
      .text('This quote is valid until the date shown above. Reply to accept or ask any questions!', 50, y, { width: 495, align: 'center' });

    doc.end();
  });
}

// ── Australian sole trader income tax estimate (2025-26 rates) ──────────────
function soleTradeMarginalRate(income) {
  if (income <= 18200)  return 0;
  if (income <= 45000)  return 0.16;
  if (income <= 135000) return 0.30;
  if (income <= 190000) return 0.37;
  return 0.45;
}

function estimateSoleTradeTax(netProfit) {
  if (netProfit <= 0) return {
    baseTax:0, lito:0, sbito:0, incomeTax:0, medicareLevy:0,
    totalTax:0, effectiveRate:0, quarterlySetAside:0,
    paygRequired:false, marginalRate:0,
    recommendedSuper:0, superTaxSaving:0, concessionalCap:30000,
  };

  // Marginal rates
  let baseTax = 0;
  if (netProfit <= 18200)        baseTax = 0;
  else if (netProfit <= 45000)   baseTax = (netProfit - 18200) * 0.16;
  else if (netProfit <= 135000)  baseTax = 4288  + (netProfit - 45000)  * 0.30;
  else if (netProfit <= 190000)  baseTax = 31288 + (netProfit - 135000) * 0.37;
  else                           baseTax = 51638 + (netProfit - 190000) * 0.45;

  // LITO
  let lito = 0;
  if (netProfit <= 37500)       lito = 700;
  else if (netProfit <= 45000)  lito = 700 - (netProfit - 37500) * 0.05;
  else if (netProfit <= 66667)  lito = 325 - (netProfit - 45000) * 0.015;

  // Small Business Income Tax Offset (SBITO): 16% of business tax, capped $1,000
  const taxBeforeOffset = Math.max(0, baseTax - lito);
  const sbito = Math.min(1000, taxBeforeOffset * 0.16);
  const incomeTax = Math.max(0, taxBeforeOffset - sbito);

  // Medicare levy (~2%; phase-in $28,011–$35,013 for singles, 2025-26)
  let medicareLevy = 0;
  if (netProfit > 35013)       medicareLevy = netProfit * 0.02;
  else if (netProfit > 28011)  medicareLevy = (netProfit - 28011) * 0.10;

  const totalTax = incomeTax + medicareLevy;
  const effectiveRate = (totalTax / netProfit) * 100;
  const quarterlySetAside = totalTax / 4;
  const paygRequired = totalTax > 4000;
  const marginalRate = soleTradeMarginalRate(netProfit);

  // Superannuation (personal deductible contribution)
  const concessionalCap = 30000; // 2025-26 cap
  const recommendedSuper = Math.min(concessionalCap, Math.round(netProfit * 0.12 * 100) / 100);
  // Tax saving = (marginal rate - 15% super tax) on the contribution
  const superTaxSaving = Math.round(recommendedSuper * Math.max(0, marginalRate - 0.15) * 100) / 100;

  return {
    baseTax, lito, sbito, incomeTax, medicareLevy,
    totalTax, effectiveRate, quarterlySetAside,
    paygRequired, marginalRate,
    recommendedSuper, superTaxSaving, concessionalCap,
  };
}

// ── Tax / P&L report helpers ─────────────────────────────────────────────────
function parseAuDateStr(s) {
  if (!s) return null;
  // ISO or RFC2822, let V8 handle it
  let d = new Date(s);
  if (!isNaN(d)) return d;
  // "DD Mon YYYY" (en-AU locale with month:'short') → "Mon DD YYYY"
  const mShort = String(s).match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);
  if (mShort) { d = new Date(`${mShort[2]} ${mShort[1].padStart(2,'0')} ${mShort[3]}`); if (!isNaN(d)) return d; }
  // "DD/MM/YYYY" (en-AU locale with month:'2-digit')
  const mSlash = String(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mSlash) { d = new Date(Number(mSlash[3]), Number(mSlash[2])-1, Number(mSlash[1])); if (!isNaN(d)) return d; }
  return null;
}
function parseOrderDateForReport(o) {
  if (o.createdAt) { const d = new Date(o.createdAt); if (!isNaN(d)) return d; }
  if (o.date) { const d = parseAuDateStr(o.date); if (d) return d; }
  return null;
}
function parsePaymentDateForReport(p) {
  if (p && p.date) { const d = new Date(p.date); if (!isNaN(d)) return d; }
  return null;
}
// Cash-basis: walks an order's payments (in the order they were recorded), running the
// same cumulative cap against o.total that orderCashReceived applies to the lifetime sum,
// but reports each payment's own incremental contribution against ITS OWN date, not the
// order's creation date. This matters for orders paid off via instalments (e.g. a custom
// build paid fortnightly): each instalment lands in the tax period it was actually paid in,
// instead of every instalment being lumped into whichever period the order was first created.
function forEachOrderPaymentDated(o, cb) {
  const orderTotal = Number(o.total) || 0;
  let cumPaid = 0;
  for (const p of (o.payments || [])) {
    const amt = Number(p.amount) || 0;
    if (!amt) continue;
    const before = cumPaid;
    cumPaid = amt > 0 ? Math.min(cumPaid + amt, orderTotal) : cumPaid + amt;
    const delta = cumPaid - before;
    if (!delta) continue;
    const d = parsePaymentDateForReport(p) || parseOrderDateForReport(o);
    cb(delta, d);
  }
}
function parseExpDateForReport(s) {
  if (!s) return null;
  const parts = s.split('/');
  if (parts.length === 3) {
    const [dd, mm, yyyy] = parts.map(Number);
    if (yyyy && mm && dd) return new Date(yyyy, mm - 1, dd);
  }
  const d = new Date(s); return isNaN(d) ? null : d;
}
function parseRepairDateForReport(r) {
  if (r.createdAt) { const d = new Date(r.createdAt); if (!isNaN(d)) return d; }
  const m = (r.id || '').match(/^J-(\d{10,})$/);
  if (m) { const d = new Date(parseInt(m[1])); if (!isNaN(d)) return d; }
  return null;
}

// ATO cents-per-km method: cap is 5,000 business km per financial year, applied
// across the whole FY regardless of what slice of it a report happens to cover.
const VEHICLE_KM_RATES = { 2021:0.72, 2022:0.78, 2023:0.85, 2024:0.88, 2025:0.88 };
const VEHICLE_KM_CAP   = 5000;
function vehicleKmRate(fy) { return VEHICLE_KM_RATES[fy] || 0.88; }
function vehicleFyForDate(d) { return d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1; }

// Walks every vehicle-log entry (not just those in range) so the per-FY 5,000km cap
// is applied against the true FY total, then returns only the dollar lines whose date
// falls in [from, to].
function vehicleDeductionLinesInRange(from, to) {
  const inRange = d => d && d >= from && d <= to;
  const byFy = {};
  for (const e of readVehicleLog()) {
    const d = e.date ? new Date(e.date + 'T00:00:00') : null;
    if (!d || isNaN(d)) continue;
    const fy = vehicleFyForDate(d);
    (byFy[fy] || (byFy[fy] = [])).push({ ...e, _date: d });
  }
  const lines = [];
  for (const fy of Object.keys(byFy)) {
    const rate = vehicleKmRate(Number(fy));
    let remainingCap = VEHICLE_KM_CAP;
    for (const e of byFy[fy].sort((a, b) => a._date - b._date)) {
      const km = Math.min(Math.max(Number(e.km) || 0, 0), remainingCap);
      remainingCap -= km;
      if (!km || !inRange(e._date)) continue;
      lines.push({
        date: e.date || '',
        description: `${e.from || 'Trip'} to ${e.to || ''}`.trim(),
        notes: e.purpose || '',
        amount: Math.round(km * rate * 100) / 100,
      });
    }
  }
  return lines;
}

function buildTaxReportData(fromStr, toStr) {
  const from = new Date(fromStr + 'T00:00:00');
  const to   = new Date(toStr   + 'T23:59:59');
  const inRange = d => d && d >= from && d <= to;

  // Orders
  let orderRevenue = 0, refundTotal = 0, orderCount = 0;
  const monthMap = {};
  const ensureMonth = k => { if (!monthMap[k]) monthMap[k] = { revenue: 0, expenses: 0 }; };
  for (const o of readOrders()) {
    if (!isOrderPaid(o)) continue; // cash-basis: only count money actually received
    let orderCounted = false;
    forEachOrderPaymentDated(o, (delta, d) => {
      if (!inRange(d)) return;
      orderRevenue += delta;
      if (!orderCounted) { orderCount++; orderCounted = true; }
      const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
      ensureMonth(key);
      monthMap[key].revenue += delta;
    });
    if (o.refund) {
      const refD = parsePaymentDateForReport(o.refund) || parseOrderDateForReport(o);
      if (inRange(refD)) {
        const refAmt = Number(o.refund.amount) || 0;
        refundTotal += refAmt;
        const key = `${refD.getFullYear()}-${String(refD.getMonth()+1).padStart(2,'0')}`;
        ensureMonth(key);
        monthMap[key].revenue -= refAmt;
      }
    }
  }
  const netOrderRevenue = orderRevenue - refundTotal;

  // Repairs (done column only)
  let repairRevenue = 0, repairCount = 0;
  for (const r of flatRepairs()) {
    if (r._colId !== 'done') continue;
    const d = parseRepairDateForReport(r);
    if (!inRange(d)) continue;
    const total = Number(r.total || r.cost) || 0;
    repairRevenue += total;
    repairCount++;
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    ensureMonth(key);
    monthMap[key].revenue += total;
  }

  const totalRevenue = netOrderRevenue + repairRevenue;

  // Expenses, skip anything linked to a cancelled order. The parts/costs were
  // never actually realised as part of a sale, so they shouldn't count as a
  // real business deduction just because a job card or expense was logged
  // before the order fell through.
  const cancelledOrderIds = new Set(readOrders().filter(o => o.cancelled).map(o => o.id));
  const expByCat = {};
  const expLines = {};
  let totalExpenses = 0, expenseCount = 0;
  for (const e of readExpenses()) {
    if (e.jobId && cancelledOrderIds.has(e.jobId)) continue;
    const d = parseExpDateForReport(e.date);
    if (!inRange(d)) continue;
    const amt = (Number(e.amount) || 0) * (Number(e.quantity) || 1);
    const cat = e.category || 'other';
    expByCat[cat] = (expByCat[cat] || 0) + amt;
    if (!expLines[cat]) expLines[cat] = [];
    expLines[cat].push({ date: e.date || '', description: e.description || '', notes: e.notes || '', amount: amt });
    totalExpenses += amt;
    expenseCount++;
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    ensureMonth(key);
    monthMap[key].expenses += amt;
  }

  // Vehicle log, ATO cents-per-km method (only trips logged within this report's own range)
  for (const line of vehicleDeductionLinesInRange(from, to)) {
    expByCat.vehicle = (expByCat.vehicle || 0) + line.amount;
    (expLines.vehicle || (expLines.vehicle = [])).push(line);
    totalExpenses += line.amount;
    expenseCount++;
    const d = new Date(line.date + 'T00:00:00');
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    ensureMonth(key);
    monthMap[key].expenses += line.amount;
  }

  const grossProfit   = totalRevenue - totalExpenses;

  // Trading stock adjustment (ATO business schedule): stock bought but not yet sold
  // at year-end isn't a real deduction yet, so an increase in stock on hand gets added
  // back (and a decrease gets subtracted) to reconcile with what's actually lodged.
  // Only meaningful, and only ever applied, when the report is exactly one financial year.
  let stockAdjustment = null;
  const fyMatch = fromStr.match(/^(\d{4})-07-01$/);
  if (fyMatch && toStr === `${Number(fyMatch[1]) + 1}-06-30`) {
    const fy = fyMatch[1];
    const stock = readTradingStock()[fy];
    if (stock && (Number(stock.opening) || Number(stock.closing))) {
      const opening = Number(stock.opening) || 0;
      const closing = Number(stock.closing) || 0;
      stockAdjustment = { opening, closing, delta: closing - opening };
    }
  }
  const adjustedGrossProfit = stockAdjustment ? grossProfit + stockAdjustment.delta : grossProfit;
  // Tax is estimated on the ATO-adjusted figure (post trading-stock adjustment) when available,
  // since that's the actual taxable income, not the raw cash-basis figure.
  const taxEstimate = estimateSoleTradeTax(adjustedGrossProfit);

  const monthly = Object.entries(monthMap)
    .sort(([a],[b]) => a < b ? -1 : 1)
    .map(([month, v]) => ({ month, revenue: v.revenue, expenses: v.expenses, profit: v.revenue - v.expenses }));

  return {
    from: fromStr, to: toStr,
    orderRevenue, refundTotal, netOrderRevenue, repairRevenue,
    totalRevenue, totalExpenses, grossProfit,
    stockAdjustment, adjustedGrossProfit,
    expByCat, expLines,
    taxEstimate,
    monthly,
    orderCount, repairCount, expenseCount,
  };
}

// ── BAS Worksheet builder ────────────────────────────────────────────────────
function buildBASData(fromStr, toStr) {
  const from = new Date(fromStr + 'T00:00:00');
  const to   = new Date(toStr   + 'T23:59:59');
  const inRange = d => d && d >= from && d <= to;

  // G1 – Total sales (all revenue, GST-inclusive)
  let G1 = 0;
  let refunds = 0;
  let orderCount = 0, repairCount = 0;
  for (const o of readOrders()) {
    if (!isOrderPaid(o)) continue; // cash-basis: only count money actually received
    let orderCounted = false;
    forEachOrderPaymentDated(o, (delta, d) => {
      if (!inRange(d)) return;
      G1 += delta;
      if (!orderCounted) { orderCount++; orderCounted = true; }
    });
    if (o.refund) {
      const refD = parsePaymentDateForReport(o.refund) || parseOrderDateForReport(o);
      if (inRange(refD)) refunds += Number(o.refund.amount) || 0;
    }
  }
  for (const r of flatRepairs()) {
    if (r._colId !== 'done') continue;
    const d = parseRepairDateForReport(r);
    if (!inRange(d)) continue;
    G1 += Number(r.total || r.cost) || 0;
    repairCount++;
  }
  G1 -= refunds; // net of credit notes / refunds

  // G2 – Export sales (assumed nil for domestic-only business)
  const G2 = 0;
  // G3 – Other GST-free sales (user may adjust; defaulting to 0)
  const G3 = 0;
  // G4 – Input-taxed sales (financial supply etc; assumed nil)
  const G4 = 0;
  // G5 – Taxable sales = G1 - G2 - G3 - G4
  const G5 = Math.max(0, G1 - G2 - G3 - G4);
  // 1A – GST on sales = G5 / 11
  const box1A = G5 / 11;

  // G10 – Capital purchases (tools, equipment - typically assets ≥ $1k in value)
  // G11 – Non-capital purchases (parts, software, other running costs)
  let G10 = 0, G11 = 0;
  let expenseCount = 0;
  for (const e of readExpenses()) {
    const d = parseExpDateForReport(e.date);
    if (!inRange(d)) continue;
    const amt = (Number(e.amount) || 0) * (Number(e.quantity) || 1);
    const cat = e.category || 'other';
    if (cat === 'tools' || cat === 'equipment') G10 += amt;
    else G11 += amt;
    expenseCount++;
  }
  const G6 = G10 + G11; // total purchases (GST-inclusive)
  // 1B – GST credits = G6 / 11
  const box1B = G6 / 11;
  // Net GST payable (positive = you owe ATO; negative = ATO owes you)
  const netGST = box1A - box1B;

  return {
    from: fromStr, to: toStr,
    G1, G2, G3, G4, G5, G6, G10, G11,
    box1A, box1B, netGST,
    refunds, orderCount, repairCount, expenseCount,
  };
}

function parseSmartctlJson(raw) {
  let text = String(raw || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) throw new Error('no_json');
  text = text.slice(start, end + 1);
  const j = JSON.parse(text);

  const out = {};
  const humanBytes = (n) => {
    if (n == null) return undefined;
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let v = Number(n), i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v < 10 && i > 0 ? v.toFixed(2) : Math.round(v)} ${units[i]}`;
  };
  const ataAttr = (id) => {
    const table = j.ata_smart_attributes && j.ata_smart_attributes.table;
    if (!Array.isArray(table)) return null;
    return table.find(a => a.id === id) || null;
  };

  if (j.model_name) out.driveModel = j.model_name;
  if (j.serial_number) out.driveSerial = j.serial_number;
  if (j.user_capacity && j.user_capacity.bytes) out.driveCapacity = humanBytes(j.user_capacity.bytes);
  if (j.form_factor && j.form_factor.name) out.driveFormFactor = j.form_factor.name;

  const protocol = j.device && j.device.protocol;
  if (protocol === 'NVMe') out.driveInterface = 'NVMe';
  else if (protocol === 'ATA' || protocol === 'SATA') out.driveInterface = (j.sata_version && j.sata_version.string) || 'SATA';
  else if (protocol) out.driveInterface = protocol;

  if (j.smart_status && typeof j.smart_status.passed === 'boolean') {
    out.smartStatus = j.smart_status.passed ? 'PASS' : 'FAIL';
  }

  if (j.power_on_time && j.power_on_time.hours != null) out.powerOnHours = j.power_on_time.hours;
  else { const a = ataAttr(9); if (a) out.powerOnHours = a.raw.value; }

  if (j.power_cycle_count != null) out.powerCycles = j.power_cycle_count;
  else { const a = ataAttr(12); if (a) out.powerCycles = a.raw.value; }

  if (j.temperature && j.temperature.current != null) out.temperature = j.temperature.current;
  else { const a = ataAttr(194); if (a) out.temperature = a.raw.value; }

  const realloc = ataAttr(5); if (realloc) out.reallocatedSectors = realloc.raw.value;
  const pending = ataAttr(197); if (pending) out.pendingSectors = pending.raw.value;
  const uncorrect = ataAttr(198); if (uncorrect) out.uncorrectableSectors = uncorrect.raw.value;

  const udmaCrc = ataAttr(199); if (udmaCrc) out.udmaCrcErrors = udmaCrc.raw.value;
  const reportedUncorrect = ataAttr(187); if (reportedUncorrect) out.reportedUncorrect = reportedUncorrect.raw.value;
  const spinRetry = ataAttr(10); if (spinRetry) out.spinRetryCount = spinRetry.raw.value;
  const loadCycle = ataAttr(193); if (loadCycle) out.loadCycleCount = loadCycle.raw.value;
  const startStop = ataAttr(4); if (startStop) out.startStopCount = startStop.raw.value;
  const gSense = ataAttr(191); if (gSense) out.gSenseErrorRate = gSense.raw.value;
  const totalLbasWritten = ataAttr(241);
  if (totalLbasWritten) out.totalBytesWritten = humanBytes(totalLbasWritten.raw.value * (j.logical_block_size || 512));

  const noteLines = [];
  if (j.firmware_version) noteLines.push(`Firmware: ${j.firmware_version}`);
  if (typeof j.rotation_rate === 'number') {
    noteLines.push(j.rotation_rate === 0 ? 'Solid state drive (no moving parts)' : `Rotational speed: ${j.rotation_rate} RPM`);
  }
  if (j.nvme_smart_health_information_log) {
    const n = j.nvme_smart_health_information_log;
    if (n.media_errors != null) out.uncorrectableSectors = n.media_errors;
    if (n.power_on_hours != null && out.powerOnHours == null) out.powerOnHours = n.power_on_hours;
    if (n.power_cycles != null && out.powerCycles == null) out.powerCycles = n.power_cycles;
    if (n.critical_warning != null) noteLines.push(`Critical warning flags: ${n.critical_warning}`);
    if (n.available_spare != null) noteLines.push(`Available spare: ${n.available_spare}% (threshold ${n.available_spare_threshold ?? '-'}%)`);
    if (n.percentage_used != null) { noteLines.push(`Percentage used (wear): ${n.percentage_used}%`); out.wearPercent = n.percentage_used; }
    if (n.unsafe_shutdowns != null) noteLines.push(`Unsafe shutdowns: ${n.unsafe_shutdowns}`);
    if (n.data_units_written != null) out.totalBytesWritten = humanBytes(n.data_units_written * 512000);
  }
  const table = j.ata_smart_attributes && j.ata_smart_attributes.table;
  if (Array.isArray(table)) {
    const failing = table.filter(a => a.when_failed);
    if (failing.length) noteLines.push(`Attributes at/below threshold: ${failing.map(a => a.name).join(', ')}`);
  }
  if (out.udmaCrcErrors > 0) noteLines.push('UDMA CRC errors present, usually a cable/connection issue, not the drive itself. Worth reseating or swapping the SATA cable before condemning the drive.');
  const selfTest = j.ata_smart_self_test_log && j.ata_smart_self_test_log.standard;
  if (selfTest && Array.isArray(selfTest.table) && selfTest.table.length) {
    const last = selfTest.table[0];
    noteLines.push(`Last self-test: ${(last.type && last.type.string) || 'test'} - ${(last.status && last.status.string) || 'unknown'}`);
  }
  if (noteLines.length) out.smartNotes = noteLines.join('\n');

  // Suggest an overall verdict from what we found. It's a starting point, not a
  // certification, a drive can pass SMART and still fail on physical inspection,
  // so the tech can still override it before saving.
  const nvmeLog = j.nvme_smart_health_information_log;
  // UDMA CRC errors are deliberately excluded here, they usually indicate a bad cable/
  // connection, not a failing drive, so they shouldn't push the verdict down on their own.
  const hasBadSectors = out.reallocatedSectors > 0 || out.pendingSectors > 0 || out.uncorrectableSectors > 0
    || out.reportedUncorrect > 0 || out.spinRetryCount > 0 || out.gSenseErrorRate > 0;
  const nvmeWarning = !!(nvmeLog && ((nvmeLog.critical_warning && nvmeLog.critical_warning !== 0) || (nvmeLog.percentage_used != null && nvmeLog.percentage_used >= 80)));
  if (out.smartStatus === 'FAIL') out.verdict = 'failing';
  else if (out.smartStatus === 'PASS' && (hasBadSectors || nvmeWarning)) out.verdict = 'degraded';
  else if (out.smartStatus === 'PASS') out.verdict = 'healthy';

  // The JSON can be well-formed but still carry no real SMART data, e.g. a USB bridge
  // chip that smartctl detects but can't actually pass NVMe/ATA commands through. Surface
  // that as a specific failure rather than reporting a hollow "success" with 0-1 fields.
  const gotRealData = out.driveModel || out.driveSerial || out.smartStatus || out.reallocatedSectors != null
    || out.pendingSectors != null || out.uncorrectableSectors != null || j.nvme_smart_health_information_log || table;
  if (!gotRealData) {
    const errMsgs = ((j.smartctl && j.smartctl.messages) || []).filter(m => m.severity === 'error').map(m => m.string);
    const err = new Error(errMsgs.length
      ? `smartctl could not read this drive: ${errMsgs[0]}. This is common with USB enclosure bridge chips that don't pass SMART commands through, try a different -d type from smartctl --scan, a different adapter, or connect the drive directly.`
      : 'smartctl returned no readable SMART data for this drive.');
    err.userMessage = err.message;
    throw err;
  }

  return out;
}

function buildHddReportPdf(report, shop) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST = '#b5451b';
    const OCHRE = '#d39a37';
    const VERDICT_STYLE = {
      healthy:  { bg: '#eaf3ea', fg: '#2e7d32', label: 'HEALTHY' },
      degraded: { bg: '#fbf1de', fg: '#8a6116', label: 'DEGRADED' },
      failing:  { bg: '#fbe9e4', fg: RUST,      label: 'FAILING' },
    };
    const pageBottom = doc.page.height - 50; // matches the bottom margin
    const shopName = String(shop.tradingName || '').trim();
    const shopAddress = shop.address || [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo = fs.existsSync(logoPath);

    // Header band
    doc.rect(0, 0, doc.page.width, 110).fill(RUST);
    if (hasLogo) {
      try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {}
    }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(18).text(shopName, hasLogo ? 130 : 50, 26, { width: 220 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress || '', hasLogo ? 130 : 50, 50, { width: 220 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 64, { width: 220 });

    const reportDate = report.createdAt ? new Date(report.createdAt).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }) : new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });

    doc.font('Helvetica-Bold').fontSize(18).fillColor('#fff').text('CONDITION REPORT', 0, 26, { width: 545, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text('HARD DRIVE DIAGNOSTIC', 0, 50, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(`Report #: ${report.id || 'DRAFT'}`, 0, 66, { width: 545, align: 'right' })
      .text(`Date: ${reportDate}`, 0, 80, { width: 545, align: 'right' });

    doc.fillColor('#000');
    doc.y = 140;

    const isRepair = report.type === 'repair';
    if (isRepair && (report.customerName || report.customerEmail || report.customerPhone || report.repairJobId)) {
      doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST).text('Prepared For', 50, 140);
      doc.font('Helvetica').fontSize(10).fillColor('#222')
        .text(report.customerName || '')
        .text(report.customerEmail || '')
        .text(report.customerPhone || '');
      if (report.repairJobId) doc.text(`Repair job: ${report.repairJobId}`);
      doc.moveDown(1.2);
    } else {
      doc.font('Helvetica').fontSize(9).fillColor('#888').text('Pre-sale drive inspection', 50, 140);
      doc.moveDown(1.2);
    }

    const sectionTitle = (label, y) => { doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST).text(label, 50, y); return y + 18; };

    // Drive identification table
    let y = doc.y + 4;
    y = sectionTitle('Drive Identification', y);
    const driveRows = [
      ['Model', report.driveModel || '-'],
      ['Serial number', report.driveSerial || '-'],
      ['Capacity', report.driveCapacity || '-'],
      ['Interface', report.driveInterface || '-'],
      ['Form factor', report.driveFormFactor || '-'],
      ['Manufacture date', report.driveManufactureDate || '-'],
    ];
    doc.font('Helvetica').fontSize(10);
    driveRows.forEach(([label, val], i) => {
      if (i % 2 === 1) doc.rect(50, y - 4, 495, 18).fill('#f7f1e8');
      doc.fillColor('#666').text(label, 56, y, { width: 160 });
      doc.fillColor('#222').text(val, 220, y, { width: 320 });
      y += 18;
    });
    y += 16;

    // SMART summary
    y = sectionTitle('S.M.A.R.T. Summary', y);
    const smartRows = [
      ['Overall status', report.smartStatus || '-'],
      ['Reallocated sectors', report.reallocatedSectors ?? '-'],
      ['Pending sectors', report.pendingSectors ?? '-'],
      ['Uncorrectable sectors', report.uncorrectableSectors ?? '-'],
      ['UDMA CRC errors', report.udmaCrcErrors ?? '-'],
      ['Reported uncorrectable', report.reportedUncorrect ?? '-'],
      ['Spin retry count', report.spinRetryCount ?? '-'],
      ['G-sense error rate', report.gSenseErrorRate ?? '-'],
      ['Power-on hours', report.powerOnHours ?? '-'],
      ['Power cycles', report.powerCycles ?? '-'],
      ['Temperature', report.temperature ? `${report.temperature}°C` : '-'],
    ];
    if (report.loadCycleCount) smartRows.push(['Load cycle count', report.loadCycleCount]);
    if (report.startStopCount) smartRows.push(['Start/stop count', report.startStopCount]);
    if (report.wearPercent !== '' && report.wearPercent != null) smartRows.push(['SSD/NVMe wear', `${report.wearPercent}%`]);
    if (report.totalBytesWritten) smartRows.push(['Total bytes written', report.totalBytesWritten]);
    doc.font('Helvetica').fontSize(10);
    smartRows.forEach(([label, val], i) => {
      if (i % 2 === 1) doc.rect(50, y - 4, 495, 18).fill('#f7f1e8');
      doc.fillColor('#666').text(label, 56, y, { width: 160 });
      doc.fillColor('#222').text(String(val), 220, y, { width: 320 });
      y += 18;
    });
    y += 8;
    if (report.smartNotes) {
      doc.font('Helvetica').fontSize(9).fillColor('#444').text(report.smartNotes, 56, y, { width: 489 });
      y = doc.y + 12;
    }
    y += 8;

    if (y > pageBottom - 90) { doc.addPage(); y = 50; }

    if (report.conditionNotes) {
      y = sectionTitle('Physical Condition', y);
      doc.font('Helvetica').fontSize(10).fillColor('#222').text(report.conditionNotes, 50, y, { width: 495 });
      y = doc.y + 16;
    }

    if (y > pageBottom - 50) { doc.addPage(); y = 50; }

    const verdict = VERDICT_STYLE[report.verdict] || VERDICT_STYLE.healthy;
    doc.rect(50, y - 6, 495, 28).fill(verdict.bg);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(verdict.fg).text('Overall Verdict', 56, y, { width: 300 });
    doc.text(verdict.label, 460, y, { width: 79, align: 'right' });
    y += 30;

    if (isRepair && report.recommendation) {
      // Guard before the heading, not just the block after - otherwise PDFKit's own
      // overflow handling can orphan the title alone at the bottom of a page.
      if (y > pageBottom - 60) { doc.addPage(); y = 50; }
      y = sectionTitle('Recommendation', y);
      doc.font('Helvetica').fontSize(10).fillColor('#222').text(report.recommendation, 50, y, { width: 495 });
      y = doc.y + 20;
    }

    if (report.notes) {
      if (y > pageBottom - 60) { doc.addPage(); y = 50; }
      doc.font('Helvetica-Bold').fontSize(10).fillColor(RUST).text('Notes', 50, y);
      y += 16;
      doc.font('Helvetica').fontSize(10).fillColor('#222').text(report.notes, 50, y, { width: 495 });
      y = doc.y + 20;
    }

    const signerName = report.signedBy || report.technician || '';
    if (signerName) {
      y += 4;
      // Reserve room for the full block: signature image (~55pt) + line + two
      // trailing text lines (~31pt) ≈ 86pt measured, plus a small safety margin.
      if (y > pageBottom - 92) { doc.addPage(); y = 50; }

      let signatureImagePath = null;
      if (report.signedByStaffId) {
        const candidate = path.join(__dirname, 'assets/signatures', `${report.signedByStaffId}.png`);
        if (fs.existsSync(candidate)) signatureImagePath = candidate;
      }

      let lineY;
      if (signatureImagePath) {
        try { doc.image(signatureImagePath, 50, y, { fit: [180, 50] }); lineY = y + 55; }
        catch { doc.font('Helvetica-Oblique').fontSize(20).fillColor('#222').text(signerName, 50, y, { width: 300 }); lineY = y + 30; }
      } else {
        doc.font('Helvetica-Oblique').fontSize(20).fillColor('#222').text(signerName, 50, y, { width: 300 });
        lineY = y + 30;
      }
      doc.moveTo(50, lineY).lineTo(300, lineY).strokeColor('#999').stroke();
      doc.font('Helvetica').fontSize(9).fillColor('#888').text(`Technician: ${signerName}`, 50, lineY + 6);
      if (report.signedAt) {
        const signedDateStr = new Date(report.signedAt).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
        doc.text(`Signed electronically · ${signedDateStr}`, 50, lineY + 20);
      }
    }

    doc.end();
  });
}

// Dangerous-device release notice. Printed, signed by hand at collection, and kept
// as the written acknowledgment clause 7 of the Repair Intake Terms reserves the
// right to require before an unsafe device goes back into service.
// A staff member's saved signature, ready to place on a PDF: the transparent
// margin the signature pad leaves around the strokes is trimmed off, so the
// ink can be sat directly on the signature line. Null when there is none.
async function signatureForPdf(sigPath) {
  if (!sigPath) return null;
  try { return await sharp(sigPath).trim({ threshold: 10 }).png().toBuffer(); }
  catch { try { return fs.readFileSync(sigPath); } catch { return null; } }
}
// Draws a trimmed signature so its bottom edge rests just above the rule at
// lineY, scaled to fit the space above it.
function drawSignatureOnLine(doc, img, x, lineY) {
  doc.image(img, x, lineY - 31, { fit: [160, 29], align: 'left', valign: 'bottom' });
}

function buildSafetyNoticePdf(notice, shop, sigImage, custSig = null) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST = '#b5451b';
    const pageBottom = doc.page.height - 50;
    const shopName = String(shop.tradingName || '').trim();
    const shopAddress = shop.address || [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo = fs.existsSync(logoPath);
    const fmtDate = (v) => new Date(v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });

    // Header band, same treatment as the condition report and invoice
    doc.rect(0, 0, doc.page.width, 110).fill(RUST);
    if (hasLogo) { try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {} }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(18).text(shopName, hasLogo ? 130 : 50, 26, { width: 220 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress || '', hasLogo ? 130 : 50, 50, { width: 220 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 64, { width: 220 });
    doc.font('Helvetica-Bold').fontSize(16).fillColor('#fff').text('DANGEROUS DEVICE NOTICE', 0, 26, { width: 545, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text('SEVERE ELECTRICAL FAULT', 0, 48, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(`Notice #: ${notice.id || 'DRAFT'}`, 0, 66, { width: 545, align: 'right' })
      .text(`Date: ${fmtDate(notice.createdAt || Date.now())}`, 0, 80, { width: 545, align: 'right' });

    let y = 126;
    const sectionTitle = (label, yy) => {
      doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST).text(label, 50, yy);
      return yy + 14;
    };
    const para = (text, yy, opts = {}) => {
      doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.size || 10).fillColor(opts.color || '#222')
        .text(text, 50, yy, { width: 495, align: 'justify', lineGap: 1.5 });
      return doc.y + (opts.gap == null ? 8 : opts.gap);
    };

    // Warning banner
    doc.rect(50, y, 495, 46).fill('#fbe9e4');
    doc.rect(50, y, 4, 46).fill(RUST);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(RUST)
      .text('DO NOT USE THIS DEVICE', 66, y + 9, { width: 465 });
    doc.font('Helvetica').fontSize(9).fillColor('#7a2f13')
      .text('This device has a severe electrical fault, is unsafe to operate, and is being returned unrepaired.', 66, y + 27, { width: 465 });
    y += 50;

    // Device and customer
    y = sectionTitle('Device and Customer', y);
    const rows = [
      ['Customer', notice.customerName || ''],
      ['Contact', [notice.customerEmail, notice.customerPhone].filter(Boolean).join('  ·  ')],
      ['Device', notice.deviceDescription || ''],
      ['Serial / identifier', notice.deviceSerial || ''],
      ['Repair job', notice.repairJobId || ''],
      ['Order', notice.orderId || ''],
      ['Quoted repair', notice.quotedRepair || ''],
      ['Quoted amount', notice.quotedAmount ? `$${Number(notice.quotedAmount).toLocaleString('en-AU', { minimumFractionDigits: 2 })}` : ''],
    ].filter(r => r[1]);
    doc.font('Helvetica').fontSize(10);
    for (const [label, value] of rows) {
      doc.fillColor('#888').text(label, 50, y, { width: 130 });
      doc.fillColor('#222').text(value, 185, y, { width: 360 });
      y = Math.max(doc.y, y + 11) + 1;
    }
    y += 6;

    // The finding
    y = sectionTitle('Fault Identified', y);
    y = para(notice.faultDescription || 'A severe electrical fault was identified during assessment of this device.', y);
    if (notice.riskDetail) {
      y = sectionTitle('Specific Risk', y);
      y = para(notice.riskDetail, y);
    }

    // Says who did the assessment and on what authority. Without it the notice
    // reads as though the fault were found by someone unqualified.
    y = para(`Assessed by ${notice.signedBy || 'a technician'} of ${shopName}. Extra Low Voltage and Low Voltage work requires no electrical licence and is within our scope. Mains-voltage work does require a licensed electrician and is outside it.`, y, { size: 8.5, color: '#5c5348', gap: 6 });

    if (y > pageBottom - 300) { doc.addPage(); y = 50; }

    // Declaration
    y = sectionTitle('Customer Declaration and Assumption of Risk', y);
    y = para('I acknowledge and declare that:', y, { gap: 4 });
    const decls = [
      `${shopName} has advised me that the device described above has been found to have a severe electrical fault and has warned me that it is unsafe to operate.`,
      // Default on. The usual case is a fault that arrived with the device, and the
      // notice is materially weaker if it does not say so on its face.
      notice.faultPreExisting === false ? null
        : `I understand that the fault was identified during assessment, that it was present in the device when it was submitted, and that it was not caused by ${shopName}. No repair to the faulty components has been carried out.`,
      notice.repairDeclined === false ? null
        : 'I have been quoted for the parts and work required to make the device serviceable, and I have declined that repair. I have asked for the device to be returned to me unrepaired.',
      // Mains-connected by default: a desktop PC is the common case, and the
      // referral is about the mains side, not about the assessment already done.
      notice.mainsConnected === false
        ? 'I have been advised not to use, power on, charge, or connect the device.'
        : 'I have been advised not to use, power on, or connect the device. Because this device draws power from the mains supply, I have been advised that a licensed electrician should be consulted before it is connected to mains power again.',
      'I am taking possession of the device against that advice, of my own free choice, and with full knowledge of the risk.',
      'I accept full responsibility for the device from the moment it is released to me, and for any loss, damage to property, fire, personal injury, or death that may result from its possession, use, storage, charging, or disposal.',
      `I release ${shopName} from liability for any such loss, damage, injury, or death arising from my use or possession of the device after its release to me, and I accept that ${shopName} has not repaired, made safe, or certified this device as fit for use.`,
    ].filter(Boolean);
    doc.font('Helvetica').fontSize(9).fillColor('#222');
    for (const line of decls) {
      if (y > pageBottom - 40) { doc.addPage(); y = 50; }
      doc.circle(56, y + 4.2, 1.7).fill('#222');
      doc.fillColor('#222').text(line, 66, y, { width: 479, align: 'justify', lineGap: 0.8 });
      y = doc.y + 3;
    }
    y += 2;

    // Carve-out, signature rules, and their labels are one indivisible block:
    // signatures must never sit on a sheet away from the declaration they
    // attest to. The height is derived from the very constants used to draw it
    // below, so the guard cannot drift out of step with the layout again. An
    // under-estimate here is what silently spills the notice onto extra pages.
    const CARVE_H = 46;      // shaded box plus the gap after it
    const SIG_TITLE_H = 14;  // "Signatures" heading
    const SIG_TOP_OFF = 46;  // heading baseline down to the signature rule
    const NAME_OFF = 30;     // signature rule down to the print-name rule
    const DATE_OFF = 30;     // print-name rule down to the date rule
    const DATE_LABEL_H = 14; // "Date" caption under the last rule
    const SIGN_BLOCK_H = CARVE_H + SIG_TITLE_H + SIG_TOP_OFF + NAME_OFF + DATE_OFF + DATE_LABEL_H;
    if (y > pageBottom - SIGN_BLOCK_H) { doc.addPage(); y = 50; }

    // Statutory carve-out, matching the position taken across our policy documents
    doc.rect(50, y, 495, 34).fill('#f6f3ee');
    doc.font('Helvetica').fontSize(8).fillColor('#5c5348')
      .text('Nothing in this declaration excludes, restricts, or modifies any guarantee, right, or remedy you have under the Australian Consumer Law that cannot lawfully be excluded, including in respect of liability for death or personal injury caused by negligence. This document records the warning given to you and your decision to take the device notwithstanding that warning.', 60, y + 7, { width: 475, align: 'justify', lineGap: 0.5 });
    y += CARVE_H;

    // Signature blocks
    doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST).text('Signatures', 50, y);
    y += SIG_TITLE_H;
    const sigLine = (label, x, yy, width) => {
      doc.moveTo(x, yy).lineTo(x + width, yy).strokeColor('#999').lineWidth(0.8).stroke();
      doc.font('Helvetica').fontSize(8).fillColor('#888').text(label, x, yy + 5, { width });
    };

    const colW = 232;
    const rightX = 50 + colW + 31;
    const sigTop = y + SIG_TOP_OFF;

    doc.font('Helvetica-Bold').fontSize(9).fillColor('#222').text('Customer', 50, y);
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#222').text(`For ${shopName}`, rightX, y);

    // Company signature: use the signer's stored e-signature where one exists,
    // otherwise leave a blank rule to sign by hand on the printed copy.
    let companySigDrawn = false;
    if (sigImage) {
      try { drawSignatureOnLine(doc, sigImage, rightX, sigTop); companySigDrawn = true; } catch {}
    }
    if (!companySigDrawn && notice.signedBy) {
      doc.font('Helvetica-Oblique').fontSize(16).fillColor('#222').text(notice.signedBy, rightX, sigTop - 26, { width: colW });
    }

    drawCustomerSig(doc, custSig, 50, sigTop, colW);
    sigLine('Signature', 50, sigTop, colW);
    sigLine('Signature', rightX, sigTop, colW);

    const nameY = sigTop + NAME_OFF;
    doc.font('Helvetica').fontSize(9).fillColor('#222')
      .text((custSig && custSig.name) || notice.customerName || '', 50, nameY - 12, { width: colW });
    doc.font('Helvetica').fontSize(9).fillColor('#222')
      .text(notice.signedBy || '', rightX, nameY - 12, { width: colW });
    sigLine('Print name', 50, nameY, colW);
    sigLine('Print name', rightX, nameY, colW);

    const dateY = nameY + DATE_OFF;
    // Our side is filled in; the customer dates their own line by hand.
    doc.font('Helvetica').fontSize(9).fillColor('#222')
      .text(fmtDate(notice.signedAt || notice.createdAt || Date.now()), rightX, dateY - 12, { width: colW });
    if (custSig) doc.font('Helvetica').fontSize(9).fillColor('#222').text(fmtDate(custSig.signedAt), 50, dateY - 12, { width: colW });
    sigLine('Date', 50, dateY, colW);
    sigLine('Date', rightX, dateY, colW);

    // Identify every sheet, so a notice that runs to two pages cannot have a
    // signature page floating free of the declaration it belongs to.
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      // Writing into the bottom margin makes PDFKit spill onto a fresh page, so
      // drop the margin for the stamp and put it back afterwards.
      const keepBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(7.5).fillColor('#999')
        .text(`${shopName}  ·  Dangerous Device Notice ${notice.id || 'DRAFT'}`, 50, pageBottom + 16, { width: 300, lineBreak: false })
        .text(`Page ${i + 1} of ${range.count}`, 245, pageBottom + 16, { width: 300, align: 'right', lineBreak: false });
      doc.page.margins.bottom = keepBottom;
    }
    doc.flushPages();

    doc.end();
  });
}

// A loan phone's accessories, each with its own replacement value, as stored
// on the device: [{ name, value }].
function cleanLoanAccessories(list) {
  return (Array.isArray(list) ? list : [])
    .map(a => ({ name: String(a && a.name || '').trim().slice(0, 80), value: a && a.value !== '' && a.value != null ? Math.round((Number(a.value) || 0) * 100) / 100 : '' }))
    .filter(a => a.name);
}
// Everything a loan makes the customer liable for: the device, then each
// accessory supplied, with its replacement value.
function loanLiabilityItems(loan) {
  return [{ name: loan.loanDevice || 'Loan device', value: loan.loanDeviceValue }, ...cleanLoanAccessories(loan.accessoriesSupplied)];
}

// The courtesy loan agreement. One page in the normal case: details, terms,
// signatures, and a return box filled in by hand when the device comes back.
function buildDeviceLoanPdf(loan, shop, sigImage, custSig = null) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST = '#b5451b';
    const pageBottom = doc.page.height - 50;
    const shopName = String(shop.tradingName || '').trim();
    const us = shopName || 'the business';
    const shopAddress = [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo = fs.existsSync(logoPath);
    const fmtDate = (v) => new Date(v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
    const money = (n) => `$${(Number(n) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    doc.rect(0, 0, doc.page.width, 92).fill(RUST);
    if (hasLogo) { try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {} }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(18).text(shopName, hasLogo ? 130 : 50, 26, { width: 220 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress, hasLogo ? 130 : 50, 50, { width: 220 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 64, { width: 220 });
    doc.font('Helvetica-Bold').fontSize(16).fillColor('#fff').text('LOAN DEVICE AGREEMENT', 0, 26, { width: 545, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text('COURTESY DEVICE DURING REPAIR', 0, 48, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(`Loan #: ${loan.id || 'DRAFT'}   ·   Date of loan: ${fmtDate(loan.loanDate || loan.createdAt || Date.now())}`, 0, 64, { width: 545, align: 'right' })
      .text(`Return: ${loan.expectedReturn ? `by ${fmtDate(loan.expectedReturn)}` : 'when collecting own device'}`, 0, 77, { width: 545, align: 'right' });

    let y = 104;
    const sectionTitle = (label, yy) => {
      doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST).text(label, 50, yy);
      return yy + 14;
    };
    // Label/value rows in a column starting at x, so two short blocks can sit
    // side by side and keep the agreement on one page.
    const rowsAt = (rows, yy, x, labelW, valW) => {
      for (const [label, val] of rows.filter(r => r[1])) {
        doc.font('Helvetica').fontSize(9.5).fillColor('#888').text(label, x, yy, { width: labelW });
        doc.font('Helvetica').fillColor('#222').text(val, x + labelW, yy, { width: valW });
        yy = Math.max(doc.y, yy + 11);
      }
      return yy;
    };
    const rowsBlock = (rows, yy) => {
      doc.font('Helvetica').fontSize(9.5);
      for (const [label, val, bold] of rows.filter(r => r[1])) {
        doc.font('Helvetica').fillColor('#888').text(label, 50, yy, { width: 130 });
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor('#222').text(val, 185, yy, { width: 360 });
        yy = Math.max(doc.y, yy + 11);
      }
      return yy + 4;
    };

    const leftX = 50, rightColX = 305;
    sectionTitle('Customer', y);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST).text('Customer\'s Device (in for repair)', rightColX, y);
    const yLeft = rowsAt([
      ['Name', loan.customerName || ''],
      ['Phone', loan.customerPhone || ''],
      ['Email', loan.customerEmail || ''],
      ['ID sighted', loan.idSighted || ''],
    ], y + 14, leftX, 62, 180);
    const yRight = rowsAt([
      ['Device', loan.ownDevice || ''],
      ['Serial / IMEI', loan.ownDeviceSerial || ''],
      ['Repair job', loan.repairJobId || ''],
      ['Order', loan.orderId || ''],
    ], y + 14, rightColX, 70, 170);
    y = Math.max(yLeft, yRight) + 6;

    y = sectionTitle('Loan Device', y);
    y = rowsBlock([
      ['Device', [loan.loanDevice, loan.loanDeviceSerial && `Serial / IMEI ${loan.loanDeviceSerial}`].filter(Boolean).join('   ·   ')],
      ['Condition when lent', loan.conditionOut || ''],
    ], y);

    // What the customer is taking, each item at its replacement value.
    const items = loanLiabilityItems(loan);
    const total = items.reduce((t, it) => t + (Number(it.value) || 0), 0);
    y -= 2;
    doc.rect(50, y, 495, 18).fill('#f6f3ee');
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#5c5348')
      .text('ITEM SUPPLIED', 58, y + 5, { width: 320 })
      .text('REPLACEMENT VALUE (MAXIMUM CHARGE)', 300, y + 5, { width: 237, align: 'right' });
    y += 22;
    for (const it of items) {
      doc.font('Helvetica').fontSize(9.5).fillColor('#222').text(it.name, 58, y, { width: 320 });
      doc.text(money(it.value), 380, y, { width: 157, align: 'right' });
      y = Math.max(doc.y, y + 11);
    }
    doc.moveTo(50, y).lineTo(545, y).strokeColor('#ccc').lineWidth(0.6).stroke();
    y += 4;
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#222').text('Total', 58, y, { width: 320 });
    doc.text(money(total), 380, y, { width: 157, align: 'right' });
    y += 16;

    // The customer initials the condition right where the items are listed,
    // as evidence if pre-existing damage is disputed later.
    const ackText = 'Customer acknowledgement of device condition: I confirm that I have received the device and accessories listed above, have inspected their condition, and acknowledge the condition recorded in this agreement.';
    doc.font('Helvetica').fontSize(8.5);
    const ackH = doc.heightOfString(ackText, { width: 360 }) + 12;
    doc.rect(50, y, 495, ackH).strokeColor('#ccc').lineWidth(0.8).stroke();
    doc.font('Helvetica').fontSize(8.5).fillColor('#222').text(ackText, 58, y + 6, { width: 360, lineGap: 0.2 });
    doc.moveTo(435, y + ackH - 12).lineTo(537, y + ackH - 12).strokeColor('#999').lineWidth(0.8).stroke();
    doc.font('Helvetica').fontSize(7.5).fillColor('#888').text('Customer initials', 435, y + ackH - 9, { width: 102 });
    y += ackH + 8;

    const CARVE_H = 6, SIG_TITLE_H = 0, SIG_TOP_OFF = 34, NAME_OFF = 26, DATE_OFF = 0, DATE_LABEL_H = 16, RETURN_H = 44;
    // Height of everything under the terms, drawn exactly as below: gap,
    // signature space, print-name row, and the return box (RETURN_H - 10 tall).
    const SIGN_BLOCK_H = CARVE_H + SIG_TITLE_H + SIG_TOP_OFF + NAME_OFF + DATE_OFF + DATE_LABEL_H + 4 + RETURN_H - 10;

    y = sectionTitle('Loan Terms', y);
    doc.font('Helvetica').fontSize(9).fillColor('#222').text('I agree that:', 50, y);
    y = doc.y + 3;
    // Worded by the owner. The business name comes from Settings, Shop.
    // Each loan keeps the terms version it was created with (loan.termsVersion,
    // missing = 1), so a signed agreement reprints exactly as it was signed.
    // Never edit an existing version: add a new one and bump
    // LOAN_TERMS_VERSION instead.
    const TERMS_BY_VERSION = {
      1: [
        `The loan device is provided free of charge, as a courtesy, so I can make calls and send text messages while my own device is being repaired. It remains the property of ${us}.`,
        `I will take reasonable care of the loan device and all supplied accessories. I am responsible for loss, theft or damage while the items are in my care, except where the loss or damage is attributable to a pre-existing defect, ordinary wear and tear, an inherent fault, or an act or omission of ${us}.`,
        `If an item is damaged, I may be required to pay the reasonable cost of repairing that damage. If an item is lost, destroyed or damaged beyond economical repair, I may be required to pay the reasonable cost of an equivalent replacement. Either way, the amount for an item will not exceed the replacement value listed for it above, and will reflect the actual circumstances and reasonable loss.`,
        `I agree to return the loan device and all supplied accessories when collecting my own device, or by another return date agreed with ${us}. Any outstanding liability for missing or damaged items may be pursued separately.`,
        `The loan device is a basic, low-cost device. ${us} does not guarantee that it matches my own device in features, performance, storage, camera quality, battery life or other specifications.`,
        `I understand that the loan device may not provide the same scam, spam or nuisance-call filtering, app compatibility, network performance or other functionality as my own device. ${us} does not guarantee uninterrupted operation, network coverage, delivery of calls or messages, or compatibility with particular applications. I should maintain an alternative means of contacting emergency services where practicable.`,
        `No SIM card is supplied with the loan device. I must supply and use my own SIM card, and I will remove it before returning the device. Any call, text or data charges incurred through my SIM card remain my responsibility.`,
        `I will use the loan device lawfully, will not lend or transfer it to another person, and will not root, modify, network-unlock or otherwise alter its software or hardware without written permission from ${us}.`,
        `I understand that the loan device will be factory reset after its return. I am responsible for backing up any information I wish to retain and signing out of my accounts. ${us} will take reasonable care when handling the device and its data but is not responsible for data loss to the extent permitted by law.`,
        `Nothing in this agreement excludes, restricts or modifies any guarantee, right or remedy under the Australian Consumer Law or any other applicable law that cannot lawfully be excluded, restricted or modified.`,
      ],
      2: [
        `The loan device is provided free of charge, as a courtesy, so I can make calls and send text messages while my own device is being repaired. It remains the property of ${us}.`,
        `The loan device is provided on the condition that I proceed with the agreed repair and pay any required deposit by the agreed payment date.`,
        `I will take reasonable care of the loan device and all supplied accessories. I am responsible for loss, theft or damage while the items are in my care, except where the loss or damage is attributable to a pre-existing defect, ordinary wear and tear, an inherent fault, or an act or omission of ${us}.`,
        `If an item is damaged, I may be required to pay the reasonable cost of repairing that damage. If an item is lost, destroyed or damaged beyond economical repair, I may be required to pay the reasonable cost of an equivalent replacement. Either way, the amount for an item will not exceed the replacement value listed for it above, and will reflect the actual circumstances and reasonable loss.`,
        `I agree to return the loan device and all supplied accessories when collecting my own device, or by another return date agreed with ${us}. Any outstanding liability for missing or damaged items may be pursued separately.`,
        `${us} may end this loan if I fail to pay an agreed deposit, cancel the repair, or materially breach this agreement.`,
        `If I receive written notice that the loan has been ended, I must return the loan device and all supplied accessories within 48 hours, unless otherwise agreed in writing.`,
        `The loan device is a basic, low-cost device. ${us} does not guarantee that it matches my own device in features, performance, storage, camera quality, battery life or other specifications.`,
        `I understand that the loan device may not provide the same scam, spam or nuisance-call filtering, app compatibility, network performance or other functionality as my own device. ${us} does not guarantee uninterrupted operation, network coverage, delivery of calls or messages, or compatibility with particular applications. I should maintain an alternative means of contacting emergency services where practicable.`,
        `No SIM card is supplied with the loan device. I must supply and use my own SIM card, and I will remove it before returning the device. Any call, text or data charges incurred through my SIM card remain my responsibility.`,
        `I will use the loan device lawfully, will not lend or transfer it to another person, and will not root, jailbreak, modify, network-unlock or otherwise alter its software or hardware without written permission from ${us}.`,
        `Before returning the loan device, I must sign out of and remove all of my personal accounts (such as an Apple ID or Google account), turn off any device-finding or anti-theft feature (such as Find My on an iPhone or Find My Device on an Android phone), and remove any screen lock, passcode or other security restriction, including Activation Lock or Factory Reset Protection, that would prevent ${us} from resetting and reusing the device.`,
        `I understand that the loan device will be factory reset after its return. I am responsible for backing up any information I wish to retain and signing out of my accounts. ${us} will take reasonable care when handling the device and its data but is not responsible for data loss to the extent permitted by law.`,
        `Nothing in this agreement excludes, restricts or modifies any guarantee, right or remedy under the Australian Consumer Law or any other applicable law that cannot lawfully be excluded, restricted or modified.`,
      ],
    };
    // A version above the newest (from a build that briefly had one) prints the newest.
    const terms = TERMS_BY_VERSION[Math.min(Number(loan.termsVersion) || 1, LOAN_TERMS_VERSION)];
    // A loan with a lot of detail above (long notes, many accessories) would
    // otherwise push the signatures onto a second page and leave page one
    // half empty. Measure the terms and step their text size down just enough
    // to keep the whole agreement on one sheet; normal loans keep 8.3pt.
    const termOpts = { width: 477, align: 'justify', lineGap: 0 };
    const termsHeight = (size) => {
      doc.font('Helvetica').fontSize(size);
      return terms.reduce((h, line) => h + doc.heightOfString(line, termOpts) + 2.5, 0);
    };
    const room = pageBottom - y - 2 - SIGN_BLOCK_H;
    let termSize = 8.3;
    while (termSize > 6.6 && termsHeight(termSize) > room) termSize = Math.round((termSize - 0.1) * 10) / 10;
    terms.forEach((line, n) => {
      if (y > pageBottom - 40) { doc.addPage(); y = 50; }
      doc.font('Helvetica-Bold').fontSize(termSize).fillColor('#222').text(`${n + 1}.`, 50, y, { width: 14, align: 'right' });
      doc.font('Helvetica').fontSize(termSize).fillColor('#222').text(line, 68, y, termOpts);
      y = doc.y + 2.5;
    });
    y += 2;

    // Signatures and the return box stay together on one sheet.
    if (y > pageBottom - SIGN_BLOCK_H) { doc.addPage(); y = 50; }

    y += CARVE_H;

    // No "Signatures" heading: each line is labelled underneath.
    y += SIG_TITLE_H;
    const colW = 232, rightX = 50 + colW + 31, sigTop = y + SIG_TOP_OFF;
    const sigLine = (label, x, yy) => {
      doc.moveTo(x, yy).lineTo(x + colW, yy).strokeColor('#999').lineWidth(0.8).stroke();
      doc.font('Helvetica').fontSize(8).fillColor('#888').text(label, x, yy + 5, { width: colW });
    };
    // Who signs where is said under each line, which leaves the whole gap
    // above the line free for the signature itself.
    // Our side is always the signer's saved signature; the route refuses to
    // print without one, so there is no hand-sign fallback here.
    if (sigImage) { try { drawSignatureOnLine(doc, sigImage, rightX, sigTop); } catch {} }
    drawCustomerSig(doc, custSig, 50, sigTop, colW);
    sigLine('Customer signature', 50, sigTop);
    sigLine(shopName ? `Signed for ${shopName}` : 'Signed for the business', rightX, sigTop);
    // Print name and date share one line on each side.
    const nameY = sigTop + NAME_OFF;
    const nameW = 150, dateX = (x) => x + nameW + 12, dateW = colW - nameW - 12;
    const shortLine = (label, x, yy, w) => {
      doc.moveTo(x, yy).lineTo(x + w, yy).strokeColor('#999').lineWidth(0.8).stroke();
      doc.font('Helvetica').fontSize(8).fillColor('#888').text(label, x, yy + 5, { width: w });
    };
    doc.font('Helvetica').fontSize(9).fillColor('#222').text((custSig && custSig.name) || loan.customerName || '', 50, nameY - 12, { width: nameW });
    if (custSig) doc.font('Helvetica').fontSize(9).fillColor('#222').text(fmtDate(custSig.signedAt), dateX(50), nameY - 12, { width: dateW });
    doc.font('Helvetica').fontSize(9).fillColor('#222').text(loan.signedBy || '', rightX, nameY - 12, { width: nameW });
    doc.font('Helvetica').fontSize(9).fillColor('#222').text(fmtDate(loan.signedAt || loan.createdAt || Date.now()), dateX(rightX), nameY - 12, { width: dateW });
    shortLine('Print name', 50, nameY, nameW);
    shortLine('Date', dateX(50), nameY, dateW);
    shortLine('Print name', rightX, nameY, nameW);
    shortLine('Date', dateX(rightX), nameY, dateW);
    y = nameY + DATE_LABEL_H + 4;

    // Filled in by hand at handback, so the paper copy records the return too.
    doc.rect(50, y, 495, RETURN_H - 10).strokeColor('#ccc').lineWidth(0.8).stroke();
    doc.font('Helvetica-Bold').fontSize(9).fillColor(RUST).text('ON RETURN (office use)', 60, y + 6);
    const rl = (label, x, yy, w) => {
      doc.font('Helvetica').fontSize(8).fillColor('#888').text(label, x, yy - 9, { width: w });
      doc.moveTo(x, yy + 6).lineTo(x + w, yy + 6).strokeColor('#bbb').lineWidth(0.6).stroke();
    };
    rl('Date returned', 60, y + 27, 80);
    rl('All items back (Y/N)', 150, y + 27, 85);
    rl('Received by', 245, y + 27, 90);
    rl('Condition on return / damage noted', 345, y + 27, 190);

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const keepBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(7.5).fillColor('#999')
        .text(`${shopName ? `${shopName}  ·  ` : ''}Loan Device Agreement ${loan.id || 'DRAFT'}`, 50, pageBottom + 16, { width: 300, lineBreak: false })
        .text(`Page ${i + 1} of ${range.count}`, 245, pageBottom + 16, { width: 300, align: 'right', lineBreak: false });
      doc.page.margins.bottom = keepBottom;
    }
    doc.flushPages();
    doc.end();
  });
}

// The printed certificate, normally one page. Drafts and voided certificates
// carry a large watermark so they can never pass for an issued one.
// The printed second-hand purchase declaration. It runs to as many pages as
// the item list needs; the declaration and both signatures stay together.
function buildPurchaseDeclPdf(decl, shop, staffSig, sellerSig = null, signedItems = null) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST = '#b5451b';
    const pageBottom = doc.page.height - 50;
    const shopName = String(shop.tradingName || '').trim();
    const us = shopName || 'the buyer';
    const shopAddress = [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo = fs.existsSync(logoPath);
    const fmtDate = (v) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? v + 'T00:00:00' : v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
    const money = (n) => `$${(Number(n) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    // Header band
    doc.rect(0, 0, doc.page.width, 92).fill(RUST);
    if (hasLogo) { try { doc.image(logoPath, 50, 20, { width: 62 }); } catch {} }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(17).text(shopName, hasLogo ? 124 : 50, 24, { width: 200, height: 22, ellipsis: true });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress, hasLogo ? 124 : 50, 48, { width: 220 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 124 : 50, 61, { width: 220 })
      .text(shop.abn ? `ABN ${shop.abn}` : '', hasLogo ? 124 : 50, 74, { width: 220 });
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#fff').text('SECOND-HAND PURCHASE', 320, 22, { width: 225, align: 'right' })
      .text('AND OWNERSHIP DECLARATION', 320, 37, { width: 225, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(`Declaration #: ${decl.id || 'DRAFT'}`, 0, 58, { width: 545, align: 'right' })
      .text(`Date of purchase: ${fmtDate(decl.purchaseDate || Date.now())}`, 0, 71, { width: 545, align: 'right' });

    let y = 108;
    const title = (label, yy) => { doc.font('Helvetica-Bold').fontSize(10.5).fillColor(RUST).text(label, 50, yy); return yy + 15; };
    const rowsAt = (rows, yy, x, labelW, valW) => {
      for (const [label, val] of rows.filter(r => r[1])) {
        doc.font('Helvetica').fontSize(9).fillColor('#888').text(label, x, yy, { width: labelW });
        doc.font('Helvetica').fillColor('#222').text(val, x + labelW, yy, { width: valW });
        yy = Math.max(doc.y, yy + 12);
      }
      return yy;
    };

    // Seller and purchase details side by side
    title('Seller', y);
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(RUST).text('Purchase', 305, y);
    const idText = decl.idType && decl.idType !== 'Not sighted' ? `${decl.idType}${decl.idNumber ? `, ${decl.idNumber}` : ''}` : (decl.idType || '');
    const yL = rowsAt([
      ['Name', decl.sellerName || ''],
      ['Business', decl.sellerBusiness || ''],
      ['ABN', decl.sellerAbn || ''],
      ['Address', decl.sellerAddress || ''],
      ['Phone', decl.sellerPhone || ''],
      ['Email', decl.sellerEmail || ''],
      ['ID sighted', idText],
    ], y + 15, 50, 62, 180);
    const itemCount = (decl.items || []).reduce((t, it) => t + (Number(it.qty) || 1), 0);
    const yR = rowsAt([
      ['Date', fmtDate(decl.purchaseDate || Date.now())],
      ['Items', `${itemCount} item${itemCount === 1 ? '' : 's'} in ${(decl.items || []).length} line${(decl.items || []).length === 1 ? '' : 's'}`],
      ['Total paid', decl.totalPaid === '' || decl.totalPaid == null ? '' : money(decl.totalPaid)],
      ['Paid by', decl.paymentMethod || ''],
    ], y + 15, 305, 70, 170);
    y = Math.max(yL, yR) + 6;
    if (decl.source) {
      doc.font('Helvetica').fontSize(9).fillColor('#888').text('How the seller obtained these items', 50, y);
      y = doc.y + 2;
      doc.font('Helvetica').fontSize(9.5).fillColor('#222').text(decl.source, 50, y, { width: 495 });
      y = doc.y + 8;
    }

    // Items table, continuing over pages with its header repeated. When the
    // list was changed after the seller signed, the current list is shown and
    // the list as signed follows it, so both are on record.
    const itemsKey = list => JSON.stringify((list || []).map(it => [it.description, it.qty, it.serial, it.condition]));
    const changedSinceSigning = Array.isArray(signedItems) && itemsKey(signedItems) !== itemsKey(decl.items);
    y = title('Items Purchased', y + 2);
    if (changedSinceSigning) {
      doc.font('Helvetica').fontSize(8.3).fillColor('#5c5348').text(`Updated by ${us}${decl.itemsEditedAt ? ` on ${fmtDate(decl.itemsEditedAt)}` : ''}${decl.itemsEditedBy ? ` (${decl.itemsEditedBy})` : ''} after the seller signed, to record what the batch actually contained. The list the seller signed is shown further below.`, 50, y, { width: 495 });
      y = doc.y + 5;
    }
    const COL = { n: 50, desc: 72, qty: 290, serial: 322, cond: 452 };
    const W = { n: 20, desc: 212, qty: 28, serial: 126, cond: 93 };
    const head = () => {
      doc.rect(50, y, 495, 16).fill('#f6f3ee');
      doc.font('Helvetica-Bold').fontSize(7.8).fillColor('#5c5348')
        .text('#', COL.n + 2, y + 4.5, { width: W.n }).text('DESCRIPTION', COL.desc, y + 4.5, { width: W.desc })
        .text('QTY', COL.qty, y + 4.5, { width: W.qty }).text('SERIAL / IMEI', COL.serial, y + 4.5, { width: W.serial })
        .text('CONDITION', COL.cond, y + 4.5, { width: W.cond });
      y += 19;
    };
    const drawItems = (list) => { head(); (list || []).forEach((it, i) => {
      const serial = it.serial || 'Not known at purchase';
      doc.font('Helvetica').fontSize(8.6);
      const h = Math.max(doc.heightOfString(it.description, { width: W.desc }), doc.heightOfString(serial, { width: W.serial }), doc.heightOfString(it.condition || '-', { width: W.cond })) + 6;
      if (y + h > pageBottom - 10) { doc.addPage(); y = 50; head(); }
      doc.font('Helvetica').fontSize(8.6).fillColor('#888').text(String(i + 1), COL.n + 2, y, { width: W.n });
      doc.fillColor('#222').text(it.description, COL.desc, y, { width: W.desc });
      doc.text(String(it.qty || 1), COL.qty, y, { width: W.qty });
      doc.fillColor(it.serial ? '#222' : '#999').font(it.serial ? 'Helvetica' : 'Helvetica-Oblique').text(serial, COL.serial, y, { width: W.serial });
      doc.font('Helvetica').fillColor('#222').text(it.condition || '-', COL.cond, y, { width: W.cond });
      y += h;
      doc.moveTo(50, y - 3).lineTo(545, y - 3).strokeColor('#eee').lineWidth(0.5).stroke();
    }); y += 6; };
    drawItems(decl.items);
    if (changedSinceSigning) {
      if (y + 60 > pageBottom) { doc.addPage(); y = 50; }
      y = title('Items As Listed When The Seller Signed', y);
      doc.font('Helvetica').fontSize(8.3).fillColor('#5c5348').text(`The list exactly as it stood when the seller signed${sellerSig ? ` on ${fmtDate(sellerSig.signedAt)}` : ''}. The declaration below covers every item in this batch.`, 50, y, { width: 495 });
      y = doc.y + 5;
      drawItems(signedItems);
    }

    // Identifiers recorded after the seller signed, kept apart so the signed
    // declaration itself is never altered.
    const later = Array.isArray(decl.laterIdentifiers) ? decl.laterIdentifiers : [];
    if (later.length) {
      if (y + 40 > pageBottom) { doc.addPage(); y = 50; }
      y = title('Device Details Recorded After Purchase', y);
      doc.font('Helvetica').fontSize(8.3).fillColor('#5c5348').text(`Models, serial numbers and IMEIs identified by ${us} while inspecting the items above. Each is dated when recorded.`, 50, y, { width: 495 });
      y = doc.y + 4;
      for (const li of later) {
        const found = [li.model, li.serial && `Serial / IMEI ${li.serial}`].filter(Boolean).join('   ·   ');
        const line = `From item "${li.description || 'Item'}":  ${found}`;
        const when = `${fmtDate(li.recordedAt)}${li.recordedBy ? `, ${li.recordedBy}` : ''}`;
        doc.font('Helvetica').fontSize(8.6);
        const h = doc.heightOfString(line, { width: 360 }) + 5;
        if (y + h > pageBottom - 10) { doc.addPage(); y = 50; }
        doc.fillColor('#222').text(line, 58, y, { width: 360 });
        doc.fillColor('#888').text(when, 420, y, { width: 125, align: 'right' });
        y += h;
      }
      y += 6;
    }

    // Declaration and signatures stay together.
    const terms = [
      `I am the lawful owner of every item listed in this declaration, or I am authorised by its owner to sell it, and I have the right to sell it to ${us}.`,
      `To the best of my knowledge, none of the items is stolen, has been reported lost or stolen, is blacklisted, or is subject to any finance, lease, security interest or other claim by anyone else.`,
      `I obtained the items lawfully, as described above.`,
      `I am selling the items as a batch, for refurbishment or for parts. I understand that serial numbers, IMEIs and other identifiers may not be known at the time of sale and that ${us} will record them as the items are inspected. This declaration applies to every item in the batch, including any whose identifiers are recorded after I sign.`,
      `If any item is found to be stolen or to belong to someone else, I will refund ${us} the amount paid for that item, and I will cooperate with ${us} and the police. ${us} may hand any such item to the police.`,
      `${us} may keep this declaration and my details, and may give them to the police or another lawful authority on request.`,
      `The information I have given in this declaration is true and correct. I understand that knowingly giving false information may be an offence.`,
    ];
    const termOpts = { width: 477, align: 'justify' };
    doc.font('Helvetica').fontSize(8.6);
    const termsH = terms.reduce((h, t) => h + doc.heightOfString(t, termOpts) + 3, 0) + 34;
    const SIGN_H = 100;
    if (y + termsH + SIGN_H > pageBottom) { doc.addPage(); y = 50; }
    y = title('Seller Declaration', y);
    doc.font('Helvetica').fontSize(9).fillColor('#222').text('I declare that:', 50, y);
    y = doc.y + 3;
    terms.forEach((t, n) => {
      doc.font('Helvetica-Bold').fontSize(8.6).fillColor('#222').text(`${n + 1}.`, 50, y, { width: 14, align: 'right' });
      doc.font('Helvetica').fontSize(8.6).fillColor('#222').text(t, 68, y, termOpts);
      y = doc.y + 3;
    });

    // Signatures: the seller on the left, the shop on the right.
    const colW = 232, rightX = 50 + colW + 31, sigTop = y + 40;
    const sigLine = (label, x, yy, w = colW) => {
      doc.moveTo(x, yy).lineTo(x + w, yy).strokeColor('#999').lineWidth(0.8).stroke();
      doc.font('Helvetica').fontSize(8).fillColor('#888').text(label, x, yy + 5, { width: w });
    };
    drawCustomerSig(doc, sellerSig, 50, sigTop, colW);
    if (staffSig) { try { drawSignatureOnLine(doc, staffSig, rightX, sigTop); } catch {} }
    sigLine('Seller signature', 50, sigTop);
    sigLine(shopName ? `Received for ${shopName}` : 'Received for the buyer', rightX, sigTop);
    const nameY = sigTop + 30;
    doc.font('Helvetica').fontSize(9).fillColor('#222').text((sellerSig && sellerSig.name) || decl.sellerName || '', 50, nameY - 12, { width: 150 });
    if (sellerSig) doc.text(fmtDate(sellerSig.signedAt), 212, nameY - 12, { width: 70 });
    doc.text(decl.createdBy || '', rightX, nameY - 12, { width: 150 });
    doc.text(fmtDate(decl.createdAt || Date.now()), rightX + 162, nameY - 12, { width: 70 });
    sigLine('Print name', 50, nameY, 150); sigLine('Date', 212, nameY, 70);
    sigLine('Print name', rightX, nameY, 150); sigLine('Date', rightX + 162, nameY, 70);

    // Footer on every page
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const keep = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(7.5).fillColor('#999')
        .text(`${shopName ? `${shopName}  ·  ` : ''}Second-Hand Purchase Declaration ${decl.id || 'DRAFT'}`, 50, pageBottom + 16, { width: 330, lineBreak: false })
        .text(`Page ${i + 1} of ${range.count}`, 395, pageBottom + 16, { width: 150, align: 'right', lineBreak: false });
      doc.page.margins.bottom = keep;
    }
    doc.flushPages();
    doc.end();
  });
}

function buildDeviceCertPdf(cert, shop, sigImage, custSig = null) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST = '#b5451b';
    const pageBottom = doc.page.height - 50;
    const shopName = String(shop.tradingName || '').trim();
    const us = shopName || 'the inspecting business';
    const shopAddress = [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const website = String(shop.siteUrl || '').trim().replace(/\/+$/, '');
    const logoPath = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo = fs.existsSync(logoPath);
    const fmtDate = (v) => new Date(v).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
    const issued = cert.status === 'issued' || cert.status === 'void';
    const inspected = fmtDate(cert.inspectedAt || cert.createdAt || Date.now());

    doc.rect(0, 0, doc.page.width, 92).fill(RUST);
    if (hasLogo) { try { doc.image(logoPath, 50, 20, { width: 62 }); } catch {} }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(17).text(shopName, hasLogo ? 124 : 50, 24, { width: 200, height: 22, ellipsis: true });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress, hasLogo ? 124 : 50, 48, { width: 220 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 124 : 50, 61, { width: 220 })
      .text(shop.abn ? `ABN ${shop.abn}` : '', hasLogo ? 124 : 50, 74, { width: 220 });
    // Smaller than the other documents' titles: it is longer, and must never run into the business name.
    doc.font('Helvetica-Bold').fontSize(12.5).fillColor('#fff').text('DEVICE SECURITY CERTIFICATE', 330, 27, { width: 215, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(`Certificate #: ${cert.id || 'DRAFT'}`, 0, 50, { width: 545, align: 'right' })
      .text(`Inspected: ${inspected}${issued && cert.issuedAt ? `   ·   Issued: ${fmtDate(cert.issuedAt)}` : ''}`, 0, 63, { width: 545, align: 'right' });

    let y = 106;
    // Outcome banner
    const OUT = {
      cleared:    ['CLEARED', '#2e7d32', '#e8f3e6', `No signs of compromise were found on this device at the time of inspection.`],
      remediated: ['CLEARED AFTER REMEDIATION', '#2e7d32', '#e8f3e6', `Security issues were found and dealt with. No remaining signs of compromise were found at the time of inspection.`],
      notCleared: ['NOT CLEARED', RUST, '#fbe9e4', `This device could not be cleared. It should not be used for banking or other sensitive services until the issues below are resolved.`],
    }[cert.outcome] || ['OUTCOME NOT YET RECORDED', '#7a5d10', '#fff4d6', 'This inspection has not been completed.'];
    doc.rect(50, y, 495, 44).fill(OUT[2]);
    doc.rect(50, y, 4, 44).fill(OUT[1]);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(OUT[1]).text(OUT[0], 64, y + 8, { width: 470 });
    doc.font('Helvetica').fontSize(8.8).fillColor('#333').text(OUT[3], 64, y + 26, { width: 470 });
    y += 54;

    const title = (label, x, yy) => { doc.font('Helvetica-Bold').fontSize(10.5).fillColor(RUST).text(label, x, yy); return yy + 14; };
    const rowsAt = (rows, yy, x, labelW, valW) => {
      for (const [label, val] of rows.filter(r => r[1])) {
        doc.font('Helvetica').fontSize(9).fillColor('#888').text(label, x, yy, { width: labelW });
        doc.font('Helvetica').fillColor('#222').text(val, x + labelW, yy, { width: valW });
        yy = Math.max(doc.y, yy + 11);
      }
      return yy;
    };
    title('Customer', 50, y);
    title('Device', 305, y);
    const yL = rowsAt([
      ['Name', cert.customerName || ''],
      ['Phone', cert.customerPhone || ''],
      ['Email', cert.customerEmail || ''],
      ['Repair job', cert.repairJobId || ''],
      ['Order', cert.orderId || ''],
    ], y + 14, 50, 62, 180);
    const yR = rowsAt([
      ['Device', cert.device || ''],
      ['Serial / IMEI', cert.deviceSerial || ''],
      ['OS version', cert.osVersion || ''],
      ['Security patch', cert.patchLevel || ''],
      ['Factory reset', cert.factoryReset === 'yes' ? 'Yes, performed during inspection' : cert.factoryReset === 'no' ? 'No' : ''],
    ], y + 14, 305, 78, 162);
    y = Math.max(yL, yR) + 4;
    if (cert.requestedBy || cert.requestRef) {
      y = rowsAt([['Requested by', [cert.requestedBy, cert.requestRef && `reference ${cert.requestRef}`].filter(Boolean).join(', ')]], y, 50, 78, 417) + 4;
    }

    // Fit to one page: shrink the check rows, findings, actions and limitations
    // text only as far as needed to keep everything on the first page.
    const limits = `This certificate records the result of an inspection of the device described above, carried out by ${us} on ${inspected}. It reflects the device's condition at that time only and is not a guarantee of its future security. It does not cover accounts, passwords or services that may have been compromised through other devices or channels. The customer has been advised to change the passwords of important accounts, keep two-step verification turned on, install apps only from the official app store, and never give remote access to anyone who contacts them unexpectedly.`;
    const VERIFY_H = 34, SIG_H = 66;
    // Blank lines between paragraphs become a small gap instead of a full empty line.
    const paraText = (t) => String(t || '').trim().split(/\n\s*\n+/).map(x => x.trim()).filter(Boolean).join('\n');
    const checkNote = (key, desc) => String(((cert.checks || {})[key] || {}).note || '').trim() || desc;
    const neededAt = (k) => {
      let h = 2 + 14 + 19;
      doc.font('Helvetica').fontSize(8.3 * k);
      const pad = 5 * k;
      for (const [key, label, desc] of DEVICE_CERT_CHECKS) {
        h += Math.max(doc.heightOfString(label, { width: 150 }), doc.heightOfString(checkNote(key, desc), { width: 274 })) + pad;
      }
      h += 4;
      doc.fontSize(8.8 * k);
      for (const t of [cert.findings, cert.actionsTaken]) if (paraText(t)) h += doc.heightOfString(paraText(t), { width: 495, paragraphGap: 3 * k }) + 20;
      doc.fontSize(7.8 * k);
      h += doc.heightOfString(limits, { width: 479 }) + 12 + SIG_H + VERIFY_H + 10;
      return h;
    };
    let k = 1;
    while (k > 0.7 && y + neededAt(k) > pageBottom) k = Math.round((k - 0.02) * 100) / 100;
    const checkSize = 8.3 * k, rowPad = 5 * k, paraSize = 8.8 * k, limSize = 7.8 * k;

    // Checks
    y = title('Inspection Checks', 50, y + 2);
    doc.rect(50, y, 495, 16).fill('#f6f3ee');
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#5c5348')
      .text('CHECK', 58, y + 4.5, { width: 150 }).text('RESULT', 212, y + 4.5, { width: 50 }).text('NOTES', 266, y + 4.5, { width: 274 });
    y += 19;
    const resultColour = { pass: '#2e7d32', fixed: '#2e7d32', fail: RUST, na: '#888' };
    for (const [key, label, desc] of DEVICE_CERT_CHECKS) {
      const c = (cert.checks || {})[key] || {};
      const note = checkNote(key, desc);
      doc.font('Helvetica').fontSize(checkSize);
      const h = Math.max(doc.heightOfString(label, { width: 150 }), doc.heightOfString(note, { width: 274 })) + rowPad;
      if (y + h > pageBottom - 40) { doc.addPage(); y = 50; }
      doc.font('Helvetica-Bold').fontSize(checkSize).fillColor('#222').text(label, 58, y, { width: 150 });
      doc.font('Helvetica-Bold').fillColor(resultColour[c.result] || '#888').text(DEVICE_CERT_RESULTS[c.result] || '-', 212, y, { width: 50 });
      doc.font('Helvetica').fillColor(c.note ? '#222' : '#888').text(note, 266, y, { width: 274 });
      y += h;
      doc.moveTo(50, y - 2).lineTo(545, y - 2).strokeColor('#eee').lineWidth(0.5).stroke();
    }
    y += 4;

    const para = (label, text) => {
      text = paraText(text);
      if (!text) return;
      doc.font('Helvetica').fontSize(paraSize);
      const h = doc.heightOfString(text, { width: 495, paragraphGap: 3 * k }) + 16;
      if (y + h > pageBottom - 40) { doc.addPage(); y = 50; }
      y = title(label, 50, y);
      doc.font('Helvetica').fontSize(paraSize).fillColor('#222').text(text, 50, y, { width: 495, align: 'justify', paragraphGap: 3 * k });
      y = doc.y + 6;
    };
    para('Findings', cert.findings);
    para('Actions Taken', cert.actionsTaken);

    // Limitations, signatures and verification stay together.
    doc.font('Helvetica').fontSize(limSize);
    const limH = doc.heightOfString(limits, { width: 479 }) + 12;
    if (y + limH + SIG_H + VERIFY_H + 10 > pageBottom) { doc.addPage(); y = 50; }
    doc.rect(50, y, 495, limH).fill('#f6f3ee');
    doc.font('Helvetica').fontSize(limSize).fillColor('#5c5348').text(limits, 58, y + 6, { width: 479, align: 'justify' });
    y += limH + 8;

    const colW = 232, rightX = 50 + colW + 31, sigTop = y + 34;
    const line = (label, x, yy, w) => {
      doc.moveTo(x, yy).lineTo(x + w, yy).strokeColor('#999').lineWidth(0.8).stroke();
      doc.font('Helvetica').fontSize(7.8).fillColor('#888').text(label, x, yy + 4, { width: w });
    };
    if (sigImage && issued) { try { drawSignatureOnLine(doc, sigImage, 50, sigTop); } catch {} }
    line(`Inspected and certified by${shopName ? ` (for ${shopName})` : ''}`, 50, sigTop, colW);
    drawCustomerSig(doc, custSig, rightX, sigTop, colW);
    line('Customer acknowledges receipt of this certificate and advice', rightX, sigTop, colW);
    doc.font('Helvetica').fontSize(9).fillColor('#222')
      .text(`${cert.signedBy || ''}${issued && cert.issuedAt ? `   ·   ${fmtDate(cert.issuedAt)}` : ''}`, 50, sigTop + 16, { width: colW });
    doc.font('Helvetica').fontSize(9).fillColor('#222').text(`${(custSig && custSig.name) || cert.customerName || ''}${custSig ? `   ·   ${fmtDate(custSig.signedAt)}` : ''}`, rightX, sigTop + 16, { width: colW });
    y = sigTop + 32;

    // Verification
    doc.rect(50, y, 495, VERIFY_H - 6).strokeColor('#ccc').lineWidth(0.8).stroke();
    const verifyText = issued && cert.verifyCode
      ? `Verify this certificate${website ? ` at ${website}/verify` : ` with ${us}`}   ·   Certificate ${cert.id}   ·   Code ${cert.verifyCode}`
      : 'Draft: not issued, and not valid as a certificate.';
    doc.font('Helvetica-Bold').fontSize(8.6).fillColor('#222').text(verifyText, 58, y + 5, { width: 479, align: 'center' });
    const contact = [shop.phone, shop.email].filter(Boolean).join(' or ');
    if (contact) doc.font('Helvetica').fontSize(7.6).fillColor('#666').text(`Questions about this certificate: contact ${us} on ${contact}.`, 58, y + 16, { width: 479, align: 'center' });

    // Watermark and footer on every page
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const keepBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      if (cert.status !== 'issued') {
        doc.save();
        doc.rotate(-35, { origin: [297, 420] });
        doc.font('Helvetica-Bold').fontSize(110).fillColor(cert.status === 'void' ? RUST : '#999').opacity(0.18)
          .text(cert.status === 'void' ? 'VOID' : 'DRAFT', 0, 360, { width: 595, align: 'center', lineBreak: false });
        doc.restore();
        doc.opacity(1);
      }
      doc.font('Helvetica').fontSize(7.5).fillColor('#999')
        .text(`${shopName ? `${shopName}  ·  ` : ''}Device Security Certificate ${cert.id || 'DRAFT'}`, 50, pageBottom + 16, { width: 300, lineBreak: false })
        .text(`Page ${i + 1} of ${range.count}`, 245, pageBottom + 16, { width: 300, align: 'right', lineBreak: false });
      doc.page.margins.bottom = keepBottom;
    }
    doc.flushPages();
    doc.end();
  });
}

function buildBASPdf(data, shop) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end',  () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST  = '#b5451b';
    const OCHRE = '#d39a37';
    const ATO_BLUE = '#003087';
    const fmtMoney = n => `$${(Number(n)||0).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
    const shopName    = String(shop.tradingName || '').trim();
    const shopAddress = shop.address || [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath    = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo     = fs.existsSync(logoPath);

    const fmtDateStr = s => new Date(s+'T00:00:00').toLocaleDateString('en-AU',{day:'2-digit',month:'short',year:'numeric'});
    const periodLabel = `${fmtDateStr(data.from)} – ${fmtDateStr(data.to)}`;

    // Detect quarter label
    const [fY,fM,fD] = data.from.split('-').map(Number);
    const [tY,tM,tD] = data.to.split('-').map(Number);
    const fyStart = fM >= 7 ? fY : fY - 1;
    const quarterLabel = (() => {
      if (fM===7&&fD===1&&tM===9&&tD===30)  return `Q1 ${fyStart}–${String(fyStart+1).slice(2)} (Jul–Sep)`;
      if (fM===10&&fD===1&&tM===12&&tD===31) return `Q2 ${fyStart}–${String(fyStart+1).slice(2)} (Oct–Dec)`;
      if (fM===1&&fD===1&&tM===3&&tD===31)   return `Q3 ${fyStart}–${String(fyStart+1).slice(2)} (Jan–Mar)`;
      if (fM===4&&fD===1&&tM===6&&tD===30)   return `Q4 ${fyStart}–${String(fyStart+1).slice(2)} (Apr–Jun)`;
      return null;
    })();

    // ── Header ──
    doc.rect(0, 0, doc.page.width, 110).fill(RUST);
    if (hasLogo) { try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {} }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(20)
      .text(shopName, hasLogo ? 130 : 50, 30, { width: 280 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress || '', hasLogo ? 130 : 50, 56, { width: 280 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 70, { width: 280 });
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#fff').text('BAS WORKSHEET', 0, 26, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(quarterLabel || '', 0, 52, { width: 545, align: 'right' })
      .text(periodLabel, 0, 66, { width: 545, align: 'right' });
    if (shop.abn) {
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text(`ABN  ${shop.abn}`, 0, 82, { width: 545, align: 'right' });
    }

    let y = 128;

    // ── Notice banner ──
    doc.rect(50, y, 495, 28).fill('#fff8e1');
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#7a5d10')
      .text('WORKSHEET ONLY - NOT AN OFFICIAL ATO FORM', 56, y+5);
    doc.font('Helvetica').fontSize(8).fillColor('#9a7a30')
      .text('Use these figures to complete your BAS via myGov Business Portal or your registered BAS/tax agent.', 56, y+16);
    y += 38;

    const W = 495;
    const labelX = 50, codeW = 30, labelW = 330, amtX = 430, amtW = 115;

    // Row helper
    const row = (code, label, value, opts = {}) => {
      const rowH = 20;
      if (opts.shade) doc.rect(labelX, y, W, rowH).fill(opts.shade);
      if (opts.topLine) { doc.moveTo(labelX, y).lineTo(labelX+W, y).strokeColor('#bbb').lineWidth(0.5).stroke(); }
      const codeColor = opts.highlight ? '#fff' : '#555';
      const labelColor = opts.highlight ? '#fff' : (opts.dim ? '#999' : '#222');
      const valColor   = opts.highlight ? '#fff' : (opts.dim ? '#999' : '#111');
      doc.font('Helvetica-Bold').fontSize(9).fillColor(codeColor).text(code, labelX+4, y+5, { width: codeW });
      doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(labelColor).text(label, labelX+codeW+4, y+5, { width: labelW });
      if (value !== null) {
        doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(valColor)
          .text(fmtMoney(value), amtX, y+5, { width: amtW, align: 'right' });
      }
      y += rowH;
    };
    const sectionBand = label => {
      doc.rect(labelX, y, W, 18).fill(OCHRE);
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#fff').text(label, labelX+6, y+4);
      y += 18;
    };

    // ── Section 1: GST on Sales ──
    sectionBand('SECTION 1  -  GST ON SALES');
    row('G1',  'Total sales (all revenue, including GST where applicable)', data.G1);
    row('G2',  'Export sales (GST-free)',                                   data.G2, { dim: data.G2===0 });
    row('G3',  'Other GST-free sales',                                      data.G3, { dim: data.G3===0 });
    row('G4',  'Input-taxed sales',                                         data.G4, { dim: data.G4===0 });
    row('G5',  'G1 minus (G2 + G3 + G4)  -  Taxable sales',               data.G5, { shade:'#f5f5f5', bold:true });
    y += 4;
    doc.rect(labelX, y, W, 22).fill(ATO_BLUE);
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fff')
      .text('1A', labelX+4, y+5, { width: codeW })
      .text('GST on sales  =  G5 ÷ 11', labelX+codeW+4, y+5, { width: labelW })
      .text(fmtMoney(data.box1A), amtX, y+5, { width: amtW, align: 'right' });
    y += 22;

    y += 10;

    // ── Section 2: GST on Purchases ──
    sectionBand('SECTION 2  -  GST CREDITS ON PURCHASES');
    row('G10', 'Capital purchases (tools & equipment)', data.G10, { dim: data.G10===0 });
    row('G11', 'Non-capital purchases (parts, software, other)', data.G11, { dim: data.G11===0 });
    row('G6',  'Total purchases  (G10 + G11)',           data.G6,  { shade:'#f5f5f5', bold:true });
    y += 4;
    doc.rect(labelX, y, W, 22).fill(ATO_BLUE);
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fff')
      .text('1B', labelX+4, y+5, { width: codeW })
      .text('GST credits  =  G6 ÷ 11', labelX+codeW+4, y+5, { width: labelW })
      .text(fmtMoney(data.box1B), amtX, y+5, { width: amtW, align: 'right' });
    y += 22;

    y += 10;

    // ── Net GST ──
    const netBg  = data.netGST >= 0 ? '#c62828' : '#2e7d32';
    doc.rect(labelX, y, W, 28).fill(netBg);
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#fff')
      .text('9', labelX+4, y+7, { width: codeW })
      .text(data.netGST >= 0 ? 'Net GST payable  (1A minus 1B)' : 'Net GST refundable  (1B minus 1A)', labelX+codeW+4, y+7, { width: labelW })
      .text(fmtMoney(Math.abs(data.netGST)), amtX, y+7, { width: amtW, align: 'right' });
    y += 36;

    // ── PAYG Withholding ──
    y += 4;
    sectionBand('SECTION 3  -  PAYG WITHHOLDING  (employees)');
    doc.font('Helvetica').fontSize(9).fillColor('#888')
      .text('W1  Total salary, wages and other payments               N/A - no employees', labelX+6, y+4);
    doc.text('W2  Amount withheld from payments                         N/A, no employees', labelX+6, y+16);
    y += 30;

    // ── Assumptions ──
    y += 6;
    doc.rect(labelX, y, W, 1).fill('#ddd'); y += 6;
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#555').text('ASSUMPTIONS & NOTES', labelX, y);
    y += 12;
    const notes = [
      '• G1 includes all shop orders and completed repair jobs for the period, net of any refunds.',
      '• All sales assumed to be fully taxable at 10% GST (G5 = G1). Adjust G2/G3/G4 if you have GST-free or export sales.',
      '• G10 (capital) = tools & equipment expenses; G11 (non-capital) = parts, software, and other categories.',
      '• All purchases assumed to be GST-inclusive. Exclude second-hand goods purchased from unregistered sellers from G10/G11.',
      '• PAYG instalments: if the ATO has issued a T7 instalment amount, enter it in the T7 box on your actual BAS.',
      '• Lodge your BAS via myGov (business.gov.au) or through a registered BAS/tax agent by the due date.',
    ];
    for (const n of notes) {
      doc.font('Helvetica').fontSize(8).fillColor('#666').text(n, labelX, y, { width: W });
      y += 12;
    }

    // ── Footer ──
    const genDate = new Date().toLocaleDateString('en-AU',{day:'2-digit',month:'long',year:'numeric'});
    doc.font('Helvetica').fontSize(8).fillColor('#aaa')
      .text(`Generated ${genDate} · ${shopName} · BAS Worksheet, internal reference only`, 50, y+8, { width: 495, align: 'center' });

    doc.end();
  });
}

function buildTaxReportPdf(data, shop) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end',  () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST  = '#b5451b';
    const OCHRE = '#d39a37';
    const fmtMoney = n => `$${(Number(n)||0).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
    const shopName    = String(shop.tradingName || '').trim();
    const shopAddress = shop.address || [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath    = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo     = fs.existsSync(logoPath);

    const fmtDateStr = s => {
      const d = new Date(s + 'T00:00:00');
      return d.toLocaleDateString('en-AU', { day:'2-digit', month:'short', year:'numeric' });
    };
    const periodLabel = `${fmtDateStr(data.from)} – ${fmtDateStr(data.to)}`;
    const fyLabel = (() => {
      const [fY,fM,fD] = data.from.split('-').map(Number);
      const [tY,tM,tD] = data.to.split('-').map(Number);
      if (fM===7&&fD===1&&tM===6&&tD===30) return `Financial Year ${fY}–${String(tY).slice(2)}`;
      return null;
    })();

    // Header band
    doc.rect(0, 0, doc.page.width, 110).fill(RUST);
    if (hasLogo) { try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {} }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(20)
      .text(shopName, hasLogo ? 130 : 50, 30, { width: 280 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress || '', hasLogo ? 130 : 50, 56, { width: 280 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 70, { width: 280 });

    doc.font('Helvetica-Bold').fontSize(18).fillColor('#fff').text('PROFIT & LOSS', 0, 26, { width: 545, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text('STATEMENT', 0, 50, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(fyLabel || '', 0, 66, { width: 545, align: 'right' })
      .text(periodLabel, 0, 78, { width: 545, align: 'right' });

    doc.fillColor('#000');
    let y = 130;
    if (shop.abn) {
      doc.font('Helvetica').fontSize(9).fillColor('#888').text(`ABN: ${shop.abn}`, 50, y, { width: 495, align: 'right' });
    }
    y = 150;

    const PAGE_BOTTOM = doc.page.height - doc.page.margins.bottom;
    const ensureSpace = neededHeight => { if (y + neededHeight > PAGE_BOTTOM) { doc.addPage(); y = 50; } };

    const sectionHeader = label => {
      doc.rect(50, y, 495, 20).fill(OCHRE);
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#fff').text(label, 56, y + 5);
      y += 20;
    };
    const dataRow = (label, value, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(bold ? '#111' : '#333');
      doc.text(label, 56, y, { width: 360 });
      doc.text(value, 0, y, { width: 540, align: 'right' });
      y += 18;
    };
    const divider = () => { doc.moveTo(50, y+2).lineTo(545, y+2).strokeColor('#ccc').stroke(); y += 10; };
    const highlight = (label, value, bg, fg) => {
      doc.rect(50, y-4, 495, 26).fill(bg);
      doc.font('Helvetica-Bold').fontSize(11).fillColor(fg).text(label, 56, y);
      doc.text(value, 0, y, { width: 540, align: 'right' });
      y += 30;
    };

    // Income
    sectionHeader('INCOME');
    y += 4;
    dataRow(`Shop Orders (${data.orderCount})`, fmtMoney(data.orderRevenue));
    if (data.refundTotal > 0) dataRow('Less: Refunds', `(${fmtMoney(data.refundTotal)})`);
    if (data.repairRevenue > 0) dataRow(`Repair Jobs (${data.repairCount} completed)`, fmtMoney(data.repairRevenue));
    divider();
    highlight('TOTAL INCOME', fmtMoney(data.totalRevenue), '#eaf3ea', '#2e7d32');
    y += 8;

    // Expenses
    sectionHeader('EXPENSES');
    y += 4;
    const catLabels = { tools:'Tools', equipment:'Equipment', parts:'Parts & Components', software:'Software', vehicle:'Vehicle (cents/km)', other:'Other' };
    const sortedExp = Object.entries(data.expByCat).sort(([,a],[,b]) => b - a);
    if (sortedExp.length === 0) {
      dataRow('No expenses recorded in this period', '');
    } else {
      for (const [cat, amt] of sortedExp) {
        dataRow(catLabels[cat] || (cat.charAt(0).toUpperCase()+cat.slice(1)), `(${fmtMoney(amt)})`);
      }
    }
    divider();
    highlight('TOTAL EXPENSES', `(${fmtMoney(data.totalExpenses)})`, '#fbe9e4', RUST);
    y += 8;

    // Net profit
    const profitBg  = data.grossProfit >= 0 ? '#d8e7d0' : '#f3d5c5';
    const profitFg  = data.grossProfit >= 0 ? '#2e7d32' : RUST;
    const profitLbl = data.grossProfit >= 0 ? 'NET PROFIT' : 'NET LOSS';
    doc.rect(50, y-4, 495, 32).fill(profitBg);
    doc.font('Helvetica-Bold').fontSize(13).fillColor(profitFg).text(profitLbl, 56, y+2);
    doc.text(fmtMoney(Math.abs(data.grossProfit)), 0, y+2, { width: 540, align: 'right' });
    y += 42;

    // Trading stock adjustment (ATO business schedule), only shown when opening/closing stock is on file
    if (data.stockAdjustment) {
      ensureSpace(112);
      sectionHeader('TRADING STOCK ADJUSTMENT');
      y += 4;
      dataRow(`Cash-basis ${data.grossProfit >= 0 ? 'profit' : 'loss'} (above)`, fmtMoney(data.grossProfit));
      const delta = data.stockAdjustment.delta;
      dataRow(`Closing stock ${fmtMoney(data.stockAdjustment.closing)} - Opening stock ${fmtMoney(data.stockAdjustment.opening)}`,
        delta >= 0 ? fmtMoney(delta) : `(${fmtMoney(Math.abs(delta))})`);
      divider();
      const adjBg = data.adjustedGrossProfit >= 0 ? '#d8e7d0' : '#f3d5c5';
      const adjFg = data.adjustedGrossProfit >= 0 ? '#2e7d32' : RUST;
      highlight(`ATO-ADJUSTED ${data.adjustedGrossProfit >= 0 ? 'PROFIT' : 'LOSS'}`, fmtMoney(Math.abs(data.adjustedGrossProfit)), adjBg, adjFg);
      y += 8;
    }

    // Income Tax Estimate (sole trader, 2025-26 rates)
    const tx = data.taxEstimate || {};
    y += 6;
    ensureSpace(226);
    sectionHeader('INCOME TAX ESTIMATE (SOLE TRADER - 2025-26 RATES)');
    y += 4;
    dataRow('Taxable income (net profit)', fmtMoney(data.adjustedGrossProfit));
    dataRow('Base income tax (brackets)', `(${fmtMoney(tx.baseTax || 0)})`);
    if ((tx.lito || 0) > 0) dataRow('Low Income Tax Offset (LITO)', fmtMoney(tx.lito));
    if ((tx.sbito || 0) > 0) dataRow('Small Business Income Tax Offset (SBITO)', fmtMoney(tx.sbito));
    dataRow('Medicare levy (2%)', `(${fmtMoney(tx.medicareLevy || 0)})`);
    divider();
    highlight('ESTIMATED TAX PAYABLE', fmtMoney(tx.totalTax || 0), '#fbe9e4', RUST);
    dataRow(`Effective rate: ${(tx.effectiveRate || 0).toFixed(1)}%  ·  Marginal rate: ${((tx.marginalRate||0)*100).toFixed(0)}%`, '');
    dataRow('Recommended quarterly set-aside', fmtMoney(tx.quarterlySetAside || 0));
    if (tx.paygRequired) {
      doc.rect(50, y-2, 495, 18).fill('#fff8e1');
      doc.font('Helvetica').fontSize(9).fillColor('#7a5d10')
        .text('PAYG Instalments: Your estimated tax exceeds $4,000. The ATO will likely issue a PAYG instalment schedule. Lodge via myGov Business Portal.', 56, y+1, { width: 483 });
      y += 22;
    }
    y += 6;
    ensureSpace(106);
    sectionHeader('SUPERANNUATION ESTIMATE');
    y += 4;
    dataRow(`Recommended contribution (12% of profit, capped $${(tx.concessionalCap||30000).toLocaleString()})`, fmtMoney(tx.recommendedSuper || 0));
    dataRow(`Estimated tax saving (marginal rate ${((tx.marginalRate||0)*100).toFixed(0)}% less 15% super tax)`, fmtMoney(tx.superTaxSaving || 0));
    doc.font('Helvetica-Oblique').fontSize(8).fillColor('#888')
      .text('Personal super contributions are tax-deductible up to the concessional cap if a "Notice of intent to claim a deduction" is lodged with your fund. Consult a financial adviser.', 56, y, { width: 483 });
    y += 20;
    doc.font('Helvetica-Oblique').fontSize(8).fillColor('#888')
      .text('Tax estimate based on 2025-26 Australian individual rates. Assumes this profit is your only income. Consult a registered tax agent for your actual liability.', 50, y, { width: 495 });
    y += 20;

    // GST, not registered
    y += 4;
    ensureSpace(26);
    doc.rect(50, y, 495, 20).fill('#e0e0e0');
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#888').text('GST', 56, y + 5);
    doc.text('Not registered - N/A', 0, y + 5, { width: 540, align: 'right' });
    y += 26;

    // Monthly breakdown
    if (data.monthly.length > 0) {
      y += 4;
      ensureSpace(42 + data.monthly.length * 16);
      sectionHeader('MONTHLY BREAKDOWN');
      y += 4;
      const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      doc.rect(50, y, 495, 18).fill('#f5ede3');
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#555')
        .text('Month',         56,  y+4, { width:100 })
        .text('Revenue',      230,  y+4, { width:100, align:'right' })
        .text('Expenses',     340,  y+4, { width:100, align:'right' })
        .text('Profit/(Loss)',450,  y+4, { width:90,  align:'right' });
      y += 18;
      for (let i=0; i<data.monthly.length; i++) {
        const m = data.monthly[i];
        const [yr,mo] = m.month.split('-');
        const lbl = `${monthNames[parseInt(mo)-1]} ${yr}`;
        if (i%2===1) doc.rect(50, y-2, 495, 16).fill('#fdf9f5');
        doc.font('Helvetica').fontSize(9).fillColor('#222')
          .text(lbl,                  56,  y, { width:100 })
          .text(fmtMoney(m.revenue), 230,  y, { width:100, align:'right' })
          .text(`(${fmtMoney(m.expenses)})`, 340, y, { width:100, align:'right' });
        const pFg = m.profit>=0 ? '#2e7d32' : RUST;
        doc.fillColor(pFg).text(fmtMoney(m.profit), 450, y, { width:90, align:'right' });
        y += 16;
      }
    }

    // Footer
    ensureSpace(20);
    const genDate = new Date().toLocaleDateString('en-AU',{day:'2-digit',month:'long',year:'numeric'});
    doc.font('Helvetica').fontSize(8).fillColor('#aaa')
      .text(`Generated ${genDate} · ${shopName} · For internal reference only`, 50, y+16, { width:495, align:'center' });

    doc.end();
  });
}

// ── Receivables report ────────────────────────────────────────────────────────
function buildReceivablesData() {
  const now = new Date();
  const items = [];

  // Orders with an outstanding balance
  for (const o of readOrders()) {
    if (o.gratis || o.cancelled) continue; // complimentary or cancelled, not a receivable
    const balance = orderRemainingBalance(o);
    if (balance <= 0) continue; // fully cleared
    const received = orderCashReceived(o);
    const d = parseOrderDateForReport(o);
    items.push({
      type: 'order',
      ref: o.id || '-',
      customer: (o.customer && o.customer.name) || o.customerName || o.email || '-',
      description: `Shop order ${o.id || ''}`.trim(),
      amount: balance,
      date: d ? d.toISOString().slice(0,10) : null,
      status: received > 0 ? 'part-paid' : (o.status || 'pending'),
      ageDays: d ? Math.floor((now - d) / 86400000) : null,
    });
  }

  // Repair jobs in progress (not done, not cancelled) with an estimated amount
  for (const r of flatRepairs()) {
    if (r._colId === 'done') continue;
    const amt = Number(r.total || r.cost || r.estimatedCost || r.quote) || 0;
    if (amt <= 0) continue;
    const d = parseRepairDateForReport(r);
    items.push({
      type: 'repair',
      ref: r.id || '-',
      customer: r.customer || r.customerName || '-',
      description: r.title || r.device || `Repair job ${r.id || ''}`.trim(),
      amount: amt,
      date: d ? d.toISOString().slice(0,10) : null,
      status: r._colLabel || r._colId,
      ageDays: d ? Math.floor((now - d) / 86400000) : null,
    });
  }

  items.sort((a,b) => {
    if (!a.date && !b.date) return 0;
    if (!a.date) return 1;
    if (!b.date) return -1;
    return a.date < b.date ? -1 : 1;
  });

  const total    = items.reduce((s,i) => s + i.amount, 0);
  const current  = items.filter(i => i.ageDays == null || i.ageDays <= 30).reduce((s,i) => s+i.amount, 0);
  const over30   = items.filter(i => i.ageDays != null && i.ageDays > 30).reduce((s,i) => s+i.amount, 0);
  const over60   = items.filter(i => i.ageDays != null && i.ageDays > 60).reduce((s,i) => s+i.amount, 0);
  const over90   = items.filter(i => i.ageDays != null && i.ageDays > 90).reduce((s,i) => s+i.amount, 0);

  return { asAt: now.toISOString().slice(0,10), items, total, current, over30, over60, over90 };
}

function buildReceivablesPdf(data, shop) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end',  () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST  = '#b5451b';
    const OCHRE = '#d39a37';
    const fmtMoney = n => `$${(Number(n)||0).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
    const shopName    = String(shop.tradingName || '').trim();
    const shopAddress = shop.address || [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath    = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo     = fs.existsSync(logoPath);

    // Header
    doc.rect(0, 0, doc.page.width, 110).fill(RUST);
    if (hasLogo) { try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {} }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(20)
      .text(shopName, hasLogo ? 130 : 50, 30, { width: 280 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress || '', hasLogo ? 130 : 50, 56, { width: 280 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 70, { width: 280 });
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#fff').text('RECEIVABLES', 0, 26, { width: 545, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text('OUTSTANDING REPORT', 0, 50, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6').text(`As at ${new Date(data.asAt+'T00:00:00').toLocaleDateString('en-AU',{day:'2-digit',month:'long',year:'numeric'})}`, 0, 66, { width: 545, align: 'right' });
    if (shop.abn) {
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text(`ABN  ${shop.abn}`, 0, 82, { width: 545, align: 'right' });
    }

    let y = 130;
    if (shop.abn) {
      doc.font('Helvetica').fontSize(9).fillColor('#888').text(`ABN: ${shop.abn}`, 50, y, { width: 495, align: 'right' });
    }
    y = 148;

    const fmtDateStr = s => s ? new Date(s+'T00:00:00').toLocaleDateString('en-AU',{day:'2-digit',month:'short',year:'numeric'}) : '-';

    // Ageing summary
    doc.rect(50, y, 495, 20).fill(OCHRE);
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fff').text('AGEING SUMMARY', 56, y+5);
    y += 24;
    const ageItems = [
      ['Total outstanding', data.total],
      ['> 30 days',         data.over30],
      ['> 60 days',         data.over60],
      ['> 90 days',         data.over90],
    ];
    for (const [lbl, amt] of ageItems) {
      const isTotal = lbl === 'Total outstanding';
      if (isTotal) doc.rect(50, y-2, 495, 20).fill('#fbe9e4');
      doc.font(isTotal ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor(isTotal ? RUST : '#333')
        .text(lbl, 56, y, { width: 360 })
        .text(fmtMoney(amt), 0, y, { width: 540, align: 'right' });
      y += 18;
    }
    y += 10;

    if (data.items.length === 0) {
      doc.font('Helvetica').fontSize(11).fillColor('#555').text('No outstanding receivables.', 56, y);
      y += 20;
    } else {
      // Table header
      doc.rect(50, y, 495, 18).fill('#f5ede3');
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#555')
        .text('Ref',        56, y+4, { width:60 })
        .text('Customer',   116, y+4, { width:130 })
        .text('Description',246, y+4, { width:130 })
        .text('Date',       376, y+4, { width:60 })
        .text('Status',     436, y+4, { width:60 })
        .text('Amount',     0,   y+4, { width:540, align:'right' });
      y += 18;

      for (let i=0; i<data.items.length; i++) {
        const it = data.items[i];
        if (y > 750) { doc.addPage(); y = 50; }
        if (i%2===1) doc.rect(50, y-1, 495, 16).fill('#fdf9f5');
        const ageLbl = it.ageDays != null ? `${it.ageDays}d` : '';
        const ageColor = it.ageDays > 90 ? RUST : it.ageDays > 60 ? '#c67c00' : '#333';
        doc.font('Helvetica').fontSize(8).fillColor('#222')
          .text(it.ref,           56,  y, { width:60 })
          .text(it.customer,      116, y, { width:130 })
          .text(it.description,   246, y, { width:130 })
          .text(fmtDateStr(it.date), 376, y, { width:60 });
        doc.fillColor('#555').text(it.status || '-', 436, y, { width:50 });
        doc.fillColor('#111').font('Helvetica-Bold').text(fmtMoney(it.amount), 0, y, { width:540, align:'right' });
        if (ageLbl) doc.fillColor(ageColor).font('Helvetica').text(ageLbl, 486, y, { width:54, align:'right' });
        y += 16;
      }

      // Total row
      doc.moveTo(50, y+2).lineTo(545, y+2).strokeColor('#ccc').stroke(); y += 8;
      doc.rect(50, y-2, 495, 22).fill('#fbe9e4');
      doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST)
        .text('TOTAL OUTSTANDING', 56, y+2)
        .text(fmtMoney(data.total), 0, y+2, { width:540, align:'right' });
      y += 28;
    }

    // Footer
    const genDate = new Date().toLocaleDateString('en-AU',{day:'2-digit',month:'long',year:'numeric'});
    doc.font('Helvetica').fontSize(8).fillColor('#aaa')
      .text(`Generated ${genDate} · ${shopName} · Internal reference only`, 50, y+10, { width:495, align:'center' });

    doc.end();
  });
}

// ── Trading stock report ──────────────────────────────────────────────────────
function buildTradingStockData() {
  const products = readProducts();
  const lines = [];
  let totalSellValue = 0, totalCostValue = 0;

  for (const p of products) {
    if (p.createdBy) continue; // belongs to an external seller, not your stock
    if (p.variants && p.variants.length > 0) {
      for (const v of p.variants) {
        const qty = Number(v.stock) || 0;
        if (qty <= 0) continue;
        const sellPrice = Number(v.price || p.price) || 0;
        const costPrice = Number(v.costPrice || p.costPrice) || 0;
        const sellValue = sellPrice * qty;
        const costValue = costPrice ? costPrice * qty : sellValue;
        lines.push({ sku: v.sku || p.sku || '-', name: `${p.name || p.title || '-'} - ${v.name || ''}`, qty, sellPrice, costPrice: costPrice || null, sellValue, costValue, hasCost: !!costPrice });
        totalSellValue += sellValue;
        totalCostValue += costValue;
      }
    } else {
      if (p.digital || p.infiniteStock) continue;
      const qty = Number(p.stock) || 0;
      if (qty <= 0) continue;
      const sellPrice = Number(p.price) || 0;
      const costPrice = Number(p.costPrice) || 0;
      const sellValue = sellPrice * qty;
      const costValue = costPrice ? costPrice * qty : sellValue;
      lines.push({ sku: p.sku || '-', name: p.name || p.title || '-', qty, sellPrice, costPrice: costPrice || null, sellValue, costValue, hasCost: !!costPrice });
      totalSellValue += sellValue;
      totalCostValue += costValue;
    }
  }

  lines.sort((a,b) => a.name.localeCompare(b.name));
  const hasCostPrices = lines.some(l => l.hasCost);
  const asAt = new Date().toISOString().slice(0,10);
  return { asAt, lines, totalSellValue, totalCostValue, hasCostPrices, itemCount: lines.length };
}

function buildTradingStockPdf(data, shop) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end',  () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST  = '#b5451b';
    const OCHRE = '#d39a37';
    const fmtMoney = n => `$${(Number(n)||0).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
    const shopName    = String(shop.tradingName || '').trim();
    const shopAddress = shop.address || [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath    = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo     = fs.existsSync(logoPath);
    const asAtLabel   = new Date(data.asAt+'T00:00:00').toLocaleDateString('en-AU',{day:'2-digit',month:'long',year:'numeric'});

    // Header
    doc.rect(0, 0, doc.page.width, 110).fill(RUST);
    if (hasLogo) { try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {} }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(20)
      .text(shopName, hasLogo ? 130 : 50, 30, { width: 280 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress || '', hasLogo ? 130 : 50, 56, { width: 280 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 70, { width: 280 });
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#fff').text('TRADING STOCK', 0, 26, { width: 545, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text('YEAR-END STOCKTAKE', 0, 50, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6').text(`As at ${asAtLabel}`, 0, 66, { width: 545, align: 'right' });
    if (shop.abn) {
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text(`ABN  ${shop.abn}`, 0, 82, { width: 545, align: 'right' });
    }

    let y = 148;

    // Value summary
    doc.rect(50, y, 495, 20).fill(OCHRE);
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fff').text('STOCK VALUATION SUMMARY', 56, y+5);
    y += 24;
    doc.font('Helvetica').fontSize(10).fillColor('#333').text('Total items in stock', 56, y, { width: 360 });
    doc.text(String(data.lines.length), 0, y, { width: 540, align: 'right' });
    y += 18;
    if (data.hasCostPrices) {
      doc.text('Total value at cost price', 56, y, { width: 360 }).text(fmtMoney(data.totalCostValue), 0, y, { width: 540, align: 'right' });
      y += 18;
    }
    doc.rect(50, y-2, 495, 20).fill('#fbe9e4');
    doc.font('Helvetica-Bold').fontSize(10).fillColor(RUST)
      .text('Total value at selling price', 56, y, { width: 360 })
      .text(fmtMoney(data.totalSellValue), 0, y, { width: 540, align: 'right' });
    y += 28;

    if (data.lines.length === 0) {
      doc.font('Helvetica').fontSize(11).fillColor('#555').text('No stock on hand.', 56, y);
      y += 20;
    } else {
      // Column widths
      const skuX = 50, nameX = 100, qtyX = 340, sellX = 390, costX = 450, valX = 0;
      doc.rect(50, y, 495, 18).fill('#f5ede3');
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#555')
        .text('SKU',        skuX, y+4, { width:50 })
        .text('Product',    nameX, y+4, { width:230 })
        .text('Qty',        qtyX, y+4, { width:45, align:'right' })
        .text('Sell $',     sellX, y+4, { width:55, align:'right' })
        .text('Cost $',     costX, y+4, { width:55, align:'right' })
        .text('Value',      valX, y+4, { width:540, align:'right' });
      y += 18;

      for (let i=0; i<data.lines.length; i++) {
        const ln = data.lines[i];
        if (y > 750) { doc.addPage(); y = 50; }
        if (i%2===1) doc.rect(50, y-1, 495, 16).fill('#fdf9f5');
        doc.font('Helvetica').fontSize(8).fillColor('#222')
          .text(ln.sku,                      skuX, y, { width:50 })
          .text(ln.name,                     nameX, y, { width:230 })
          .text(String(ln.qty),              qtyX, y, { width:45, align:'right' })
          .text(fmtMoney(ln.sellPrice),      sellX, y, { width:55, align:'right' })
          .text(ln.costPrice ? fmtMoney(ln.costPrice) : '-', costX, y, { width:55, align:'right' })
          .text(fmtMoney(ln.hasCost ? ln.costValue : ln.sellValue), valX, y, { width:540, align:'right' });
        y += 16;
      }

      doc.moveTo(50, y+2).lineTo(545, y+2).strokeColor('#ccc').stroke(); y += 8;
      doc.rect(50, y-2, 495, 22).fill('#fbe9e4');
      doc.font('Helvetica-Bold').fontSize(11).fillColor(RUST)
        .text(data.hasCostPrices ? 'TOTAL AT COST' : 'TOTAL AT SELLING PRICE', 56, y+2)
        .text(fmtMoney(data.hasCostPrices ? data.totalCostValue : data.totalSellValue), 0, y+2, { width:540, align:'right' });
      y += 30;
    }

    // Note
    doc.font('Helvetica-Oblique').fontSize(8).fillColor('#888')
      .text(data.hasCostPrices
        ? 'Stock valued at cost price. ATO accepts cost, market value, or replacement value - use the same method consistently year to year.'
        : 'No cost prices set, stock valued at selling price (market value method, acceptable to ATO). Add cost prices in Admin → Products for more accurate COGS reporting.',
        50, y, { width: 495 });
    y += 20;

    // Footer
    const genDate = new Date().toLocaleDateString('en-AU',{day:'2-digit',month:'long',year:'numeric'});
    doc.font('Helvetica').fontSize(8).fillColor('#aaa')
      .text(`Generated ${genDate} · ${shopName} · Internal reference only`, 50, y+10, { width:495, align:'center' });

    doc.end();
  });
}

// ── GST threshold tracker ─────────────────────────────────────────────────────
function buildGSTThresholdData() {
  const now = new Date();
  const revMap = {};
  for (const o of readOrders()) {
    if (!isOrderPaid(o)) continue; // cash-basis: only count money actually received
    forEachOrderPaymentDated(o, (delta, d) => {
      if (!d) return;
      const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
      revMap[key] = (revMap[key]||0) + delta;
    });
    if (o.refund) {
      const refD = parsePaymentDateForReport(o.refund) || parseOrderDateForReport(o);
      if (refD) {
        const key = `${refD.getFullYear()}-${String(refD.getMonth()+1).padStart(2,'0')}`;
        revMap[key] = (revMap[key]||0) - (Number(o.refund.amount) || 0);
      }
    }
  }
  for (const r of flatRepairs()) {
    if (r._colId !== 'done') continue;
    const d = parseRepairDateForReport(r);
    if (!d) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    revMap[key] = (revMap[key]||0) + (Number(r.total||r.cost)||0);
  }
  // Build last 13 months
  const months = [];
  for (let i = 12; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    months.push({ month: key, revenue: revMap[key]||0 });
  }
  const rolling12 = months.slice(1).reduce((s,m) => s + m.revenue, 0);
  const threshold = 75000;
  return {
    asAt: now.toISOString().slice(0,10),
    months: months.slice(1),
    rolling12,
    threshold,
    pct: Math.round((rolling12 / threshold) * 100),
  };
}

// ── Year-over-year comparison ────────────────────────────────────────────────
function buildYoYData(fyYear) {
  const curr = buildTaxReportData(`${fyYear}-07-01`,   `${fyYear+1}-06-30`);
  const prev = buildTaxReportData(`${fyYear-1}-07-01`, `${fyYear}-06-30`);
  return { fyYear, curr, prev };
}

// ── Vehicle log PDF ──────────────────────────────────────────────────────────
const ATO_KM_RATES = { 2021: 0.72, 2022: 0.78, 2023: 0.85, 2024: 0.88, 2025: 0.88 };

function buildVehicleLogPdf(entries, fyYear, shop) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end',  () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const RUST = '#b5451b', OCHRE = '#d39a37';
    const rate = ATO_KM_RATES[fyYear] || 0.88;
    const fmtMoney = n => `$${(Number(n)||0).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
    const shopName    = String(shop.tradingName || '').trim();
    const shopAddress = shop.address || [shop.streetAddress, shop.suburb, shop.state, shop.postcode].filter(Boolean).join(' ');
    const logoPath = path.join(__dirname, 'assets', 'logo.png');
    const hasLogo  = fs.existsSync(logoPath);

    const fyFrom = new Date(`${fyYear}-07-01`);
    const fyTo   = new Date(`${fyYear+1}-06-30T23:59:59`);
    const fyEntries = entries
      .filter(e => { const d = e.date ? new Date(e.date) : null; return d && d >= fyFrom && d <= fyTo; })
      .sort((a,b) => a.date < b.date ? -1 : 1);
    const totalKm  = fyEntries.reduce((s,e) => s + (Number(e.km)||0), 0);
    const cappedKm = Math.min(5000, totalKm);
    const deduction = cappedKm * rate;

    // Header
    doc.rect(0, 0, doc.page.width, 110).fill(RUST);
    if (hasLogo) { try { doc.image(logoPath, 50, 22, { width: 66 }); } catch {} }
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(20)
      .text(shopName, hasLogo ? 130 : 50, 30, { width: 280 });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(shopAddress || '', hasLogo ? 130 : 50, 56, { width: 280 })
      .text([shop.phone, shop.email].filter(Boolean).join('  ·  '), hasLogo ? 130 : 50, 70, { width: 280 });
    doc.font('Helvetica-Bold').fontSize(18).fillColor('#fff').text('VEHICLE LOG', 0, 26, { width: 545, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6')
      .text(`FY ${fyYear}–${String(fyYear+1).slice(2)}  ·  CENTS-PER-KM METHOD`, 0, 50, { width: 545, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#fde6d6')
      .text(`ATO rate: ${(rate*100).toFixed(0)}c/km  ·  Maximum: 5,000 km`, 0, 66, { width: 545, align: 'right' });
    if (shop.abn) doc.font('Helvetica-Bold').fontSize(10).fillColor('#fde6d6').text(`ABN  ${shop.abn}`, 0, 82, { width: 545, align: 'right' });

    let y = 148;

    // Summary band
    doc.rect(50, y, 495, 20).fill(OCHRE);
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#fff').text('SUMMARY', 56, y+5);
    y += 24;
    const sumRow = (label, value, highlight) => {
      if (highlight) doc.rect(50, y-2, 495, 22).fill('#fbe9e4');
      doc.font(highlight ? 'Helvetica-Bold' : 'Helvetica').fontSize(highlight ? 11 : 10)
        .fillColor(highlight ? RUST : '#333')
        .text(label, 56, y, { width: 360 }).text(value, 0, y, { width: 540, align: 'right' });
      y += highlight ? 26 : 18;
    };
    sumRow('Total trips recorded', String(fyEntries.length));
    sumRow('Total kilometres driven', `${totalKm.toFixed(1)} km`);
    if (totalKm > 5000) {
      doc.rect(50, y-2, 495, 18).fill('#fff8e1');
      doc.font('Helvetica').fontSize(9).fillColor('#7a5d10')
        .text('⚠  Exceeds 5,000 km - capped for cents-per-km method. Consider using the full logbook method for a higher deduction.', 56, y+1, { width: 483 });
      y += 22;
    }
    sumRow(`Deductible amount  (${cappedKm.toFixed(1)} km × ${(rate*100).toFixed(0)}c)`, fmtMoney(deduction), true);

    if (fyEntries.length === 0) {
      doc.font('Helvetica').fontSize(11).fillColor('#555').text('No trips recorded for this financial year.', 56, y);
      y += 20;
    } else {
      y += 8;
      // Table header
      doc.rect(50, y, 495, 18).fill('#f5ede3');
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#555')
        .text('Date',    56,  y+4, { width: 65 })
        .text('From',   121,  y+4, { width: 100 })
        .text('To',     221,  y+4, { width: 100 })
        .text('km',     321,  y+4, { width: 44, align: 'right' })
        .text('Purpose',370,  y+4, { width: 175 });
      y += 18;

      for (let i = 0; i < fyEntries.length; i++) {
        const e = fyEntries[i];
        if (y > 750) { doc.addPage(); y = 50; }
        if (i % 2 === 1) doc.rect(50, y-1, 495, 16).fill('#fdf9f5');
        const dateStr = e.date ? new Date(e.date+'T00:00:00').toLocaleDateString('en-AU',{day:'2-digit',month:'short',year:'numeric'}) : '-';
        doc.font('Helvetica').fontSize(8).fillColor('#222')
          .text(dateStr,                 56,  y, { width: 65 })
          .text(e.from    || '-',       121,  y, { width: 100 })
          .text(e.to      || '-',       221,  y, { width: 100 })
          .text((Number(e.km)||0).toFixed(1), 321, y, { width: 44, align: 'right' })
          .text(e.purpose || '-',       370,  y, { width: 175 });
        y += 16;
      }
      doc.moveTo(50, y+2).lineTo(545, y+2).strokeColor('#ccc').stroke(); y += 8;
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#111')
        .text('Total', 56, y, { width: 300 })
        .text(`${totalKm.toFixed(1)} km`, 321, y, { width: 44, align: 'right' });
      y += 20;
    }

    const genDate = new Date().toLocaleDateString('en-AU',{day:'2-digit',month:'long',year:'numeric'});
    doc.font('Helvetica').fontSize(8).fillColor('#aaa')
      .text(`Generated ${genDate} · ${shopName} · Keep with your tax records for 5 years`, 50, y+10, { width: 495, align: 'center' });
    doc.end();
  });
}

function getPortalUrl() {
  const base = getSiteUrl();
  if (process.env.PORTAL_URL) return process.env.PORTAL_URL;
  if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)(:\d+)?/.test(base))
    return base.replace(/(:\d+)?(\/|$)/, ':8083$2');
  return base.replace(/^(https?:\/\/)/, '$1portal.');
}
function getGamesUrl() {
  if (GAMES_URL) return GAMES_URL;
  const base = getSiteUrl();
  if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)(:\d+)?/.test(base))
    return base.replace(/(:\d+)?(\/|$)/, ':8084$2');
  return base.replace(/^(https?:\/\/)/, '$1games.');
}
function getToolsUrl() {
  if (TOOLS_URL) return TOOLS_URL;
  const base = getSiteUrl();
  if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)(:\d+)?/.test(base))
    return base.replace(/(:\d+)?(\/|$)/, ':8085$2');
  return base.replace(/^(https?:\/\/)/, '$1tools.');
}
function getWeatherUrl() {
  if (WEATHER_URL) return WEATHER_URL;
  const base = getSiteUrl();
  if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)(:\d+)?/.test(base))
    return base.replace(/(:\d+)?(\/|$)/, ':8089$2');
  return base.replace(/^(https?:\/\/)/, '$1weather.');
}
// Resolve a service URL: explicit env override wins, else derive from the
// configured site URL (subdomain in prod, port on localhost).
function subUrl(override, port, sub) {
  return override || _defaultSubUrl(getSiteUrl(), port, sub);
}
// Aggregated map of every service URL. Returned by /api/shop-info on every
// server so any frontend (especially the hub launcher) can cross-link without
// hard-coding hostnames. Localhost falls back to ports; production to subdomains.
function serviceUrls() {
  return {
    siteUrl:     getSiteUrl(),
    forumUrl:    FORUM_PUBLIC_URL,
    portalUrl:   subUrl(process.env.PORTAL_URL,   PORTAL_PORT,     'portal'),
    gamesUrl:    subUrl(process.env.GAMES_URL,    GAMES_PORT,      'games'),
    toolsUrl:    subUrl(process.env.TOOLS_URL,    TOOLS_PORT,      'tools'),
    weatherUrl:  subUrl(process.env.WEATHER_URL,  WEATHER_PORT,    'weather'),
    aiUrl:       subUrl(process.env.AI_URL,       AI_GATEWAY_PORT, 'ai'),
    hubUrl:      subUrl(process.env.HUB_URL,      HUB_PORT,        'hub'),
    driveUrl:    subUrl(process.env.DRIVE_URL,    DRIVE_PORT,      'drive'),
    photosUrl:   subUrl(process.env.PHOTOS_URL,   PHOTOS_PORT,     'photos'),
    skyUrl:      subUrl(process.env.SKY_URL,      SKY_PORT,        'sky'),
    coverageUrl: subUrl(process.env.COVERAGE_URL, COVERAGE_PORT,   'coverage'),
    mapsUrl:     subUrl(process.env.MAPS_URL,     MAPS_PORT,       'maps'),
    solarUrl:    subUrl(process.env.SOLAR_URL,    SOLAR_PORT,      'solar'),
    beaconUrl:   subUrl(process.env.BEACON_URL,   BEACON_PORT,     'beacon'),
    fireUrl:     subUrl(process.env.FIRE_URL,     FIRE_PORT,       'fire'),
    radioUrl:    subUrl(process.env.RADIO_URL,    RADIO_PORT,      'radio'),
    swapUrl:     subUrl(process.env.SWAP_URL,     SWAP_PORT,       'swap'),
  };
}
function getAdminUsername() {
  try { return readSettings().security?.adminUsername || ADMIN_USERNAME; } catch { return ADMIN_USERNAME; }
}
function getAdminPasswordHash() {
  try { return readSettings().security?.adminPasswordHash || ADMIN_PASSWORD_HASH; } catch { return ADMIN_PASSWORD_HASH; }
}

function stripeRequest(method, path, params, idempotencyKey) {
  return new Promise((resolve, reject) => {
    const body = params ? new URLSearchParams(params).toString() : '';
    const req = https.request({
      hostname: 'api.stripe.com',
      path,
      method,
      headers: {
        'Authorization': `Bearer ${getStripeKey()}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch { reject(new Error('stripe_parse_error')); }
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function readRawBody(req, maxSize = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalSize = 0;
    req.on('data', c => {
      totalSize += c.length;
      if (totalSize > maxSize) {
        req.destroy();
        return reject(new Error('request_body_too_large'));
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function verifyStripeSignature(rawBody, sigHeader, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(sigHeader.split(',').map(p => p.split('=')));
  if (!parts.t || !parts.v1) return false;

  const signedTime = parseInt(parts.t, 10);
  const now = Math.floor(Date.now() / 1000);
  if (isNaN(signedTime) || Math.abs(now - signedTime) > toleranceSeconds) {
    return false;
  }

  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
  const actualBuf = Buffer.from(parts.v1, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

// ── Shared customer auth handlers (used by all five servers) ─────────────────
// Single source of truth for register / login / logout / me.
// Any server that needs these just calls the function, no duplicate logic.

async function handleCustomerRegister(req, res) {
  if (publicRateLimited(getIp(req), 'register')) return json(res, 429, { error: 'too_many_requests' });
  let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
  if (!body || typeof body !== 'object') return json(res, 422, { error: 'invalid_payload', message: 'Payload must be a JSON object.' });
  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const firstName = typeof body.firstName === 'string' ? body.firstName.trim() : '';
  const lastName  = typeof body.lastName  === 'string' ? body.lastName.trim()  : '';
  let email       = typeof body.email     === 'string' ? body.email.trim().toLowerCase() : '';
  // Registration from an order-tracking link: the client sends the token and the
  // server resolves the email itself, so the address is never exposed client-side.
  if (typeof body.orderToken === 'string' && body.orderToken) {
    const tokenOrder = readOrders().find(o => o.trackingToken === body.orderToken && o.trackingTokenExpiry > Date.now());
    if (!tokenOrder || !tokenOrder.email) return json(res, 400, { error: 'invalid_token', message: 'This link is invalid or has expired.' });
    email = String(tokenOrder.email).trim().toLowerCase();
  }
  const phone     = typeof body.phone     === 'string' ? body.phone.trim()     : '';
  const address   = typeof body.address   === 'string' ? body.address.trim()   : '';
  if (!firstName) return json(res, 422, { error: 'invalid_payload', message: 'First name is required.' });
  if (!lastName)  return json(res, 422, { error: 'invalid_payload', message: 'Last name is required.' });
  if (!email)     return json(res, 422, { error: 'invalid_payload', message: 'Email address is required.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 422, { error: 'invalid_payload', message: 'Email address is invalid.' });
  if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) return json(res, 422, { error: 'invalid_payload', message: 'Username must be 3–30 characters, letters, numbers and underscores only.' });
  if (password.length < 8) return json(res, 422, { error: 'invalid_payload', message: 'Password must be at least 8 characters.' });
  const displayName = `${firstName} ${lastName}`.trim();
  const users = readUsers();
  if (users.find(u => u.username && u.username.toLowerCase() === username.toLowerCase()))
    return json(res, 409, { error: 'username_taken', message: 'That username is already taken.' });
  if (users.find(u => u.email && u.email === email))
    return json(res, 409, { error: 'email_taken', message: 'An account with that email address already exists.' });
  const user = { id: 'U-' + Date.now(), username, firstName, lastName, displayName, email, phone, address, passwordHash: hashPassword(password), createdAt: new Date().toISOString() };
  users.push(user);
  writeUsers(users);
  grantRewardPoints(email, 50, 'bonus', 'Welcome bonus', `signup-${user.id}`);
  setCustomerSessionCookies(res, user, req);
  sendEmail({ to: email, ...emailPortalWelcome({ username: user.username, displayName: user.displayName }) });
  return json(res, 201, { ok: true, user: { id: user.id, username: user.username, displayName: user.displayName, createdAt: user.createdAt } });
}

async function handleCustomerLogin(req, res) {
  const ip = getIp(req);
  const loginKey = `customer:${ip}`;
  const lockEntry = loginAttempts.get(loginKey);
  if (lockEntry && lockEntry.lockedUntil && lockEntry.lockedUntil > now()) {
    const retryAfterSec = Math.ceil((lockEntry.lockedUntil - now()) / 1000);
    res.setHeader('Retry-After', retryAfterSec);
    return json(res, 429, { error: 'locked_out', retryAfterSec });
  }
  let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
  // Accept username, email, or usernameOrEmail field - any server's form will work
  const credential = typeof body?.usernameOrEmail === 'string' ? body.usernameOrEmail.trim()
    : (typeof body?.email === 'string' && body.email.trim() ? body.email.trim()
    : (typeof body?.username === 'string' ? body.username.trim() : ''));
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!credential) return json(res, 422, { error: 'missing_fields', message: 'Username or email is required.' });
  const users = readUsers();
  const isEmail = credential.includes('@');
  const user = isEmail
    ? users.find(u => u.email && u.email.toLowerCase() === credential.toLowerCase())
    : users.find(u => u.username && u.username.toLowerCase() === credential.toLowerCase());
  if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
    trackFailure(loginKey);
    return json(res, 401, { ok: false, message: 'Invalid username/email or password.' });
  }
  clearFailures(loginKey);
  setCustomerSessionCookies(res, user, req);
  return json(res, 200, { ok: true, user: { id: user.id, username: user.username, displayName: user.displayName, createdAt: user.createdAt } });
}

function handleCustomerLogout(req, res) {
  const portalSession = getPortalSession(req);
  clearCustomerSessionCookies(res, req, portalSession?.sid);
  return json(res, 200, { ok: true });
}

function handleCustomerMe(req, res) {
  const session = getPortalSession(req);
  if (!session) return json(res, 200, { user: null });
  return json(res, 200, { user: { id: session.id, username: session.username, displayName: session.displayName, createdAt: session.createdAt } });
}

// ── Main server (8080) ────────────────────────────────────────────────────────

const mainServer = http.createServer(async (req, res) => {
  try {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (checkMaintenance(req, res, url)) return;

  if (req.method === 'GET' && url.pathname === '/robots.txt') {
    const aiCrawlers = [
      'GPTBot', 'ChatGPT-User', 'OAI-SearchBot',
      'CCBot',
      'Google-Extended',
      'ClaudeBot', 'Claude-Web', 'anthropic-ai',
      'Bytespider',
      'PerplexityBot',
      'Amazonbot',
      'Applebot-Extended',
      'Meta-ExternalAgent', 'Meta-ExternalFetcher',
    ];
    const txt = [
      'User-agent: *',
      'Disallow: /api/',
      'Disallow: /assets/uploads/',
      '',
      ...aiCrawlers.flatMap(ua => [`User-agent: ${ua}`, 'Disallow: /']),
      `Sitemap: ${ogBaseUrl()}/sitemap.xml`,
    ].join('\n') + '\n';
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'Expires': new Date(Date.now() + 3600 * 1000).toUTCString() });
    return res.end(txt);
  }

  if (req.method === 'GET' && url.pathname === '/.well-known/security.txt') {
    const { shop } = readSettings();
    const contact = ((shop && shop.email) ? shop.email.trim() : '') || NOTIFY_EMAIL || '';
    const expires = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const lines = [`Expires: ${expires}`, 'Preferred-Languages: en'];
    if (contact) lines.unshift(`Contact: mailto:${contact}`);
    const txt = lines.join('\n') + '\n';
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
    return res.end(txt);
  }

  if (req.method === 'GET' && url.pathname === '/sitemap.xml') {
    const now = new Date().toISOString().slice(0, 10);
    const staticUrls = Object.keys(STATIC_OG).map(p => `  <url><loc>${escOg(ogBaseUrl() + p)}</loc><lastmod>${now}</lastmod><changefreq>weekly</changefreq><priority>${p === '/' || p === '/home' ? '1.0' : '0.8'}</priority></url>`);
    let productUrls = [];
    try {
      productUrls = readProducts()
        .filter(p => p.status === 'published' && (p.sku || p.id))
        .map(p => {
          const id = encodeURIComponent(p.sku || p.id);
          return `  <url><loc>${escOg(ogBaseUrl() + '/product/' + id)}</loc><lastmod>${now}</lastmod><changefreq>weekly</changefreq><priority>0.7</priority></url>`;
        });
    } catch {}
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...staticUrls,
      ...productUrls,
      '</urlset>',
    ].join('\n');
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'Expires': new Date(Date.now() + 3600 * 1000).toUTCString() });
    return res.end(xml);
  }

  if (req.method === 'GET' && url.pathname === '/api/csrf-token') {
    const token = ensureCsrfCookie(req, res);
    return json(res, 200, { token });
  }

  if (['POST', 'PATCH', 'DELETE'].includes(req.method) && url.pathname !== '/api/stripe/webhook' && url.pathname !== '/api/analytics/event' && url.pathname !== '/api/ai-chat' && url.pathname !== '/api/tutorials/view') {
    if (!verifyCsrf(req, res)) return;
  }

  if (req.method === 'GET' && url.pathname === '/api/testimonial') {
    const customers = readCustomers();
    const featured = customers.find(c => c.testimonialFeatured && c.testimonial);
    if (!featured) return json(res, 200, { testimonial: null });
    return json(res, 200, { testimonial: { quote: featured.testimonial, name: featured.name, loc: featured.loc } });
  }

  // A rotation of quotes for the homepage: staff-curated customer testimonials
  // first, then approved customer reviews (so real reviews surface here too).
  if (req.method === 'GET' && url.pathname === '/api/testimonials') {
    const out = [];
    for (const c of readCustomers()) {
      if (c.testimonialFeatured && c.testimonial) out.push({ quote: c.testimonial, name: c.name || 'Customer', loc: c.loc || '', rating: 5 });
    }
    const reviews = readReviews()
      .filter(r => r.status === 'approved' && r.body)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    for (const r of reviews) {
      out.push({ quote: r.body, name: (r.customerName || '').split(' ')[0] || 'Customer', loc: r.productName || 'Verified order', rating: r.rating });
    }
    return json(res, 200, { testimonials: out.slice(0, 12) });
  }

  // Lets a bank confirm a device security certificate is genuine and current.
  // Needs both the certificate number and its code, and returns no customer
  // details: just what the certificate says about the device.
  // Customer signing page: view the document and sign it on their own device.
  if (req.method === 'GET' && url.pathname === '/api/sign/doc') {
    if (publicRateLimited(getIp(req), 'sign/view')) return json(res, 429, { error: 'too_many_requests', message: 'Too many attempts, please try again later.' });
    const r = signRequestByToken(url.searchParams.get('t'));
    const doc = r && signDocFor(r.kind, r.docId);
    if (!r || !doc || signDocProblem(r.kind, doc)) return json(res, 404, { error: 'not_found', message: 'This signing link is not valid. It may have been replaced by a newer link.' });
    // Once signed the link is closed: nothing about the document is shown.
    if (r.signedAt) return json(res, 410, { error: 'signed', message: 'This document has been signed, so this link is now closed. Contact us if you need a copy.' });
    return json(res, 200, {
      kind: r.kind, label: SIGN_KINDS[r.kind].label, agree: SIGN_KINDS[r.kind].agree,
      id: r.docId, customerName: doc.customerName || doc.sellerName || '',
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/sign/pdf') {
    if (publicRateLimited(getIp(req), 'sign/view')) return json(res, 429, { error: 'too_many_requests', message: 'Too many attempts, please try again later.' });
    const r = signRequestByToken(url.searchParams.get('t'));
    const doc = r && signDocFor(r.kind, r.docId);
    // A signed link is closed and no longer shows the document.
    if (!r || !doc || signDocProblem(r.kind, doc) || r.signedAt) return json(res, 404, { error: 'not_found', message: 'This signing link is not valid.' });
    const pdf = await savedDocPdf(r.kind, r.docId);
    if (!pdf) return json(res, 404, { error: 'not_found' });
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${pdf.filename.replace(/[^a-zA-Z0-9_.-]+/g, '-')}"`,
      'Content-Length': pdf.buffer.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    });
    res.end(pdf.buffer);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/sign/submit') {
    if (publicRateLimited(getIp(req), 'sign/submit')) return json(res, 429, { error: 'too_many_requests', message: 'Too many attempts, please try again later.' });
    let body; try { body = await readJson(req, 1.5e6); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const name = String(body.name || '').trim().slice(0, 120);
    if (!name) return json(res, 422, { error: 'name_required', message: 'Please type your full name.' });
    if (body.agree !== true) return json(res, 422, { error: 'agree_required', message: 'Please tick the box to confirm.' });
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ''));
    if (!m) return json(res, 422, { error: 'signature_required', message: 'Please sign in the box.' });
    // Re-encode the drawing so only a clean, trimmed PNG is ever stored.
    let png;
    try {
      const raw = Buffer.from(m[1], 'base64');
      if (raw.length > 1e6) throw new Error('too_big');
      const meta = await sharp(raw).metadata();
      if (meta.format !== 'png' || meta.width > 2000 || meta.height > 1000) throw new Error('bad');
      const stats = await sharp(raw).stats();
      // A blank pad has the same value everywhere in every channel.
      if (stats.channels.every(c => c.min === c.max)) return json(res, 422, { error: 'signature_required', message: 'Please sign in the box.' });
      png = await sharp(raw).trim({ threshold: 10 }).resize({ width: 800, height: 300, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    } catch { return json(res, 422, { error: 'signature_invalid', message: 'That signature could not be read. Please clear it and sign again.' }); }
    const result = await withFileLock(CUSTOMER_SIGS_LOCK, async () => {
      const requests = readCustomerSigs();
      const t = String(body.t || '');
      const r = /^[A-Za-z0-9_-]{32}$/.test(t) ? requests.find(x => x.token === t && !x.revokedAt) : null;
      const doc = r && signDocFor(r.kind, r.docId);
      if (!r || !doc || signDocProblem(r.kind, doc)) return { status: 404, error: 'not_found', message: 'This signing link is not valid. It may have been replaced by a newer link.' };
      if (r.signedAt) return { status: 410, error: 'signed', message: 'This document has already been signed, so this link is now closed.' };
      Object.assign(r, {
        signedAt: new Date().toISOString(), signedName: name, image: png.toString('base64'),
        ip: getIp(req), userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
        agreedTo: SIGN_KINDS[r.kind].agree, docSnapshot: doc,
      });
      writeCustomerSigs(requests);
      return { ok: true, r };
    });
    if (result.error) return json(res, result.status, { error: result.error, message: result.message });
    const { r } = result;
    sendEmail({
      to: getNotifyEmail(),
      subject: `${SIGN_KINDS[r.kind].label} ${r.docId} signed by ${r.signedName}`,
      html: `<p>${escHtml(r.signedName)} signed ${escHtml(SIGN_KINDS[r.kind].label.toLowerCase())} ${escHtml(r.docId)} on ${escHtml(new Date(r.signedAt).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane' }))}.</p><p>The signed copy can be printed from the admin dashboard.</p>`,
    }).catch(() => {});
    return json(res, 200, { ok: true, signedAt: r.signedAt });
  }
  if (req.method === 'GET' && url.pathname === '/api/certificate/verify') {
    if (publicRateLimited(getIp(req), 'certificate/verify')) return json(res, 429, { error: 'too_many_requests', message: 'Too many attempts, please try again later.' });
    const id = String(url.searchParams.get('id') || '').trim().toUpperCase();
    const code = String(url.searchParams.get('code') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cert = readDeviceCerts().find(c => c.id === id && c.status !== 'draft');
    const stored = cert ? String(cert.verifyCode || '').replace(/[^A-Z0-9]/g, '') : '';
    const match = cert && stored.length === code.length && crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(code));
    if (!match) return json(res, 200, { found: false });
    const serial = String(cert.deviceSerial || '').replace(/\s/g, '');
    return json(res, 200, {
      found: true, id: cert.id, status: cert.status,
      outcome: DEVICE_CERT_OUTCOMES[cert.outcome] || '',
      device: cert.device, serialEnding: serial ? serial.slice(-4) : '',
      inspectedAt: cert.inspectedAt, issuedAt: cert.issuedAt,
      voidedAt: cert.status === 'void' ? cert.voidedAt : null,
      issuedBy: shopName(),
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/sponsorship') {
    return json(res, 200, publicSponsorship());
  }
  if (req.method === 'POST' && url.pathname === '/api/sponsorship/enquire') {
    if (publicRateLimited(getIp(req), 'sponsorship/enquire')) return json(res, 429, { error: 'too_many_requests', message: 'Too many enquiries, please try again later.' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const str = (v, max) => String(v ?? '').trim().slice(0, max);
    const enq = {
      fullName: str(body.fullName, 120), businessName: str(body.businessName, 120),
      email: str(body.email, 200), phone: str(body.phone, 40),
      itemId: str(body.itemId, 80), message: str(body.message, 3000),
    };
    const missing = [!enq.fullName && 'full name', !enq.email && 'email address', !enq.phone && 'contact phone number'].filter(Boolean);
    if (missing.length) return json(res, 422, { error: 'missing_fields', message: `Please enter your ${missing.join(', ')}.` });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(enq.email)) return json(res, 422, { error: 'invalid_email', message: 'That email address doesn\'t look right.' });
    if (enq.phone.replace(/\D/g, '').length < 8) return json(res, 422, { error: 'invalid_phone', message: 'Please enter a phone number we can reach you on.' });
    const saved = await withFileLock(SPONSORSHIP_LOCK, async () => {
      const data = readSponsorship();
      const item = data.items.find(i => i.id === enq.itemId);
      const rec = {
        ...enq, itemId: item ? item.id : '', itemName: item ? item.name : '',
        itemAmountAud: item ? Number(item.amountAud) || 0 : 0, itemStatus: item ? item.status || 'available' : '',
        id: 'spe-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex'),
        status: 'new', createdAt: new Date().toISOString(), emailStatus: 'pending',
      };
      data.enquiries.push(rec);
      writeSponsorship(data);
      return rec;
    });
    sendEmail({ to: getNotifyEmail(), replyTo: saved.email, ...emailStaffSponsorshipEnquiry(saved) })
      .then(ok => recordEmailOutcome(SPONSORSHIP_LOCK, readSponsorship, writeSponsorship, saved.id, ok));
    return json(res, 200, { ok: true, itemName: saved.itemName });
  }

  if (req.method === 'GET' && url.pathname === '/api/clients') {
    const items = readClients()
      .filter(c => c.active !== false && c.name)
      .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map(c => ({ id: c.id, name: c.name, subtitle: c.subtitle || '', description: c.description || '', since: c.since || '', url: c.url || '', logoUrl: c.logoUrl || '', logoAlt: c.logoAlt || '' }));
    return json(res, 200, { items });
  }

  // Public analytics event ingestion
  if (req.method === 'POST' && url.pathname === '/api/analytics/event') {
    if (publicRateLimited(getIp(req), 'analytics')) return json(res, 429, { error: 'rate_limited' });
    let body;
    try { body = await readJson(req); } catch { return json(res, 400, { error: 'bad_request' }); }
    const type = typeof body.type === 'string' ? body.type.slice(0, 64) : null;
    if (!type) return json(res, 400, { error: 'missing_type' });
    const page = typeof body.page === 'string' ? body.page.slice(0, 256) : '';
    const referrer = typeof body.referrer === 'string' ? body.referrer.slice(0, 256) : '';
    const ua = (req.headers['user-agent'] || '').slice(0, 256);
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    // Rough bot detection, don't record bot traffic
    if (/bot|crawl|spider|slurp|headless/i.test(ua)) return json(res, 204, {});
    appendAnalyticsEvent({ ts: Date.now(), type, page, referrer, ua, ip });
    return json(res, 204, {});
  }

  if (req.method === 'GET' && url.pathname === '/api/metrics') {
    const repairs = readRepairs();
    const ewaste = readEwaste();
    const repairCount = (repairs.columns || []).reduce((sum, col) => sum + ((col.cards || []).length), 0);
    const ewasteTonnes = ewaste.reduce((sum, item) => sum + (Number(item.weightKg) || Number(item.kg) || 0), 0) / 1000;
    const resaleable = ewaste.filter(item => item.tier && item.tier !== 'D' && item.tier !== 'recycle').length;
    const resalePercent = ewaste.length > 0 ? Math.round((resaleable / ewaste.length) * 100) : null;
    return json(res, 200, { repairCount, ewasteTonnes, resalePercent });
  }


  if (req.method === 'GET' && url.pathname === '/api/forum/recent') {
    try {
      const httpsM = require('https');
      const data = await new Promise((resolve, reject) => {
        const r2 = httpsM.get('https://forum.outbackelectronics.com.au/latest.json?order=created', {
          headers: { 'Accept': 'application/json', 'User-Agent': 'OutbackElectronics/1.0' },
        }, r => {
          let buf = '';
          r.on('data', c => buf += c);
          r.on('end', () => { try { resolve(JSON.parse(buf)); } catch { reject(new Error('parse')); } });
        });
        r2.on('error', reject);
        r2.setTimeout(5000, () => { r2.destroy(); reject(new Error('timeout')); });
      });
      const topics = (data?.topic_list?.topics || [])
        .filter(t => !t.pinned)
        .slice(0, 5)
        .map(t => ({ id: t.id, title: t.title, slug: t.slug, reply_count: t.reply_count || 0, views: t.views || 0, created_at: t.created_at }));
      return json(res, 200, { topics });
    } catch {
      return json(res, 200, { topics: [] });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/catalog/products') {
    // Sweep here too, not only at checkout: an abandoned checkout would
    // otherwise hold its units until the next customer happened to check out,
    // leaving the product showing as sold out in the meantime.
    try { releaseExpiredReservations(); } catch (err) { console.error('[reservations]', err && err.message); }
    return json(res, 200, { items: readProducts().filter(p => p.status === 'published') });
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/catalog/products/')) {
    const id = decodeURIComponent(url.pathname.split('/').pop() || '').trim();
    const product = readProducts().find(p => p.id === id && p.status === 'published');
    if (!product) return json(res, 404, { error: 'product_not_found' });
    return json(res, 200, { item: product });
  }
  if (req.method === 'GET' && url.pathname === '/api/catalog/services') {
    return json(res, 200, { items: readServices().filter(s => s.status === 'published') });
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/catalog/services/')) {
    const id = decodeURIComponent(url.pathname.split('/').pop() || '').trim();
    const service = readServices().find(s => s.id === id && s.status === 'published');
    if (!service) return json(res, 404, { error: 'service_not_found' });
    return json(res, 200, { item: service });
  }
  if (req.method === 'GET' && url.pathname === '/api/catalog/filters') {
    const products = readProducts().filter(p => p.status === 'published');
    const categories = [...new Set(products.map(p => p.category).filter(Boolean))].sort();
    const brands     = [...new Set(products.map(p => p.brand).filter(Boolean))].sort();
    const conditions = [...new Set(products.map(p => p.cond).filter(Boolean))].sort();
    return json(res, 200, { categories, brands, conditions });
  }
  if (req.method === 'GET' && url.pathname === '/api/memberships') {
    const { tiers } = readMemberships();
    return json(res, 200, { items: tiers.filter(t => t.status === 'published') });
  }
  if (req.method === 'GET' && url.pathname === '/api/software') {
    return json(res, 200, { items: readSoftware().filter(i => i.live) });
  }
  if (req.method === 'GET' && url.pathname === '/api/tutorials') {
    const tutorialPortalSession = getPortalSession(req);
    const tutorialUsername = tutorialPortalSession ? tutorialPortalSession.username : null;
    const allTutorials = readTutorials().filter(i => i.status === 'Published');
    const tutorialItems = allTutorials.map(t => {
      // Tutorials saved before read-time was auto-calculated may still have
      // no duration on disk, backfill it on read rather than requiring staff
      // to re-open and re-save every old tutorial.
      if (!t.duration && t.format !== 'info') {
        t = { ...t, duration: t.format === 'steps'
          ? estimateReadTime(t.intro, (Array.isArray(t.tools) ? t.tools.join(' ') : ''), ...(Array.isArray(t.steps) ? t.steps.map(s => `${s.title || ''} ${s.body || ''}`) : []))
          : estimateReadTime(t.body) };
      }
      if (memberCanAccess(tutorialUsername, t.requiredTierId)) return t;
      // User lacks access, strip every prose/content field, not just body,
      // so gated step-by-step guides don't leak their steps over the wire.
      const { body: _body, content: _content, intro: _intro, steps: _steps, tools: _tools, ...rest } = t;
      return { ...rest, locked: true };
    });
    return json(res, 200, { items: tutorialItems });
  }
  if (req.method === 'POST' && url.pathname === '/api/tutorials/view') {
    if (publicRateLimited(getIp(req), 'tutorials/view')) return json(res, 429, { error: 'rate_limited' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) return json(res, 400, { error: 'missing_id' });
    const items = readTutorials();
    const idx = items.findIndex(t => t.id === id && t.status === 'Published');
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    items[idx].views = (Number(items[idx].views) || 0) + 1;
    writeTutorials(items);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && url.pathname === '/api/ai') {
    return json(res, 200, readAI());
  }
  if (req.method === 'GET' && url.pathname === '/api/groups') {
    const groupPortalSession = getPortalSession(req);
    const groupUsername = groupPortalSession ? groupPortalSession.username : null;
    const groupItems = readGroups().map(g => {
      if (!memberCanAccess(groupUsername, g.requiredTierId)) return { ...g, locked: true };
      return g;
    });
    return json(res, 200, { items: groupItems });
  }
  if (req.method === 'GET' && url.pathname === '/api/policies') {
    return json(res, 200, { items: getEffectivePolicies().filter(p => p.status === 'published') });
  }
  if (req.method === 'GET' && /^\/api\/policies\/[^/]+\/[^/]+$/.test(url.pathname)) {
    const [audience, slug] = url.pathname.split('/').slice(-2);
    const decodedAudience = decodeURIComponent(audience || '').trim().toLowerCase();
    const decodedSlug = decodeURIComponent(slug || '').trim();
    const policy = getEffectivePolicies().find(p => p.audience === decodedAudience && normalizePolicySlug(p.slug) === normalizePolicySlug(decodedSlug));
    if (!policy || policy.status !== 'published') return json(res, 404, { error: 'policy_not_found' });
    return json(res, 200, { item: policy });
  }

  if (req.method === 'GET' && url.pathname === '/api/shop-info') {
    const { shop, flags } = readSettings();
    return json(res, 200, {
      shop,
      flags: flags || {},
      portalUrl: getPortalUrl(),
      gamesUrl: getGamesUrl(),
      toolsUrl: getToolsUrl(),
      forumUrl: FORUM_PUBLIC_URL,
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/public-job-log') {
    const repairs = readRepairs();
    const jobs = [];
    for (const col of (repairs.columns || [])) {
      for (const card of (col.cards || [])) {
        if (card.public) {
          jobs.push({ id: card.id || card.jobId || '-', item: card.title || card.item || '-', status: col.title || card.status || '-' });
        }
      }
    }
    return json(res, 200, { jobs: jobs.slice(0, 10) });
  }

  if (req.method === 'GET' && url.pathname === '/api/announcement') {
    const { announcement } = readSettings();
    if (!announcement.enabled) return json(res, 200, { active: false });
    if (announcement.expiresAt) {
      const expires = new Date(announcement.expiresAt);
      if (!isNaN(expires) && expires < new Date()) return json(res, 200, { active: false });
    }
    return json(res, 200, { active: true, text: announcement.text });
  }

  // ── AusPost: shipping quote ──────────────────────────────────────────────────
  if (req.method === 'POST' && url.pathname === '/api/shipping/quote') {
    if (publicRateLimited(getIp(req), 'shipping/quote')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }

    const { toPostcode, items } = body;
    if (!toPostcode || !/^\d{4}$/.test(String(toPostcode).trim())) {
      return json(res, 422, { error: 'invalid_postcode', message: 'Please enter a valid 4-digit Australian postcode.' });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return json(res, 422, { error: 'missing_items' });
    }

    const auspostKey = getAuspostKey();
    if (!auspostKey) return json(res, 503, { error: 'auspost_not_configured', message: 'Shipping quotes are not available at this time.' });

    const catalog = readProducts();
    const quote = await fetchAuspostServices(toPostcode, items, catalog);
    if (!quote.hasPhysical) return json(res, 200, { services: [], digital: true });
    if (quote.error === 'auspost_not_configured') return json(res, 503, { error: 'auspost_not_configured', message: 'Shipping quotes are not available at this time.' });
    if (quote.error) return json(res, 502, { error: 'auspost_error', message: 'Could not retrieve shipping quotes. Please try again.' });

    return json(res, 200, {
      services: quote.services,
      fromPostcode: quote.fromPostcode,
      toPostcode: String(toPostcode).trim(),
      totalWeightKg: quote.totalWeightKg,
    });
  }

  // ── Stripe: session lookup (for success page) ───────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/checkout/session') {
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured' });
    const sid = url.searchParams.get('id') || '';
    if (!sid.startsWith('cs_')) return json(res, 400, { error: 'invalid_session_id' });
    const resp = await stripeRequest('GET', `/v1/checkout/sessions/${encodeURIComponent(sid)}?expand[]=customer_details`, null).catch(() => null);
    if (!resp || resp.status !== 200) return json(res, 502, { error: 'stripe_error' });
    const s = resp.body;
    // Include our order number (created by the Stripe webhook) so the success
    // page can show the customer a reference for pickup/support.
    const matchedOrder = readOrders().find(o => o.stripeSessionId === sid);
    return json(res, 200, {
      amountAud: (s.amount_total || 0) / 100,
      customerName: s.customer_details?.name || '',
      customerEmail: s.customer_details?.email || '',
      orderId: matchedOrder ? matchedOrder.id : null,
    });
  }

  // ── Stripe: create checkout session ─────────────────────────────────────────
  if (req.method === 'POST' && url.pathname === '/api/checkout') {
    if (publicRateLimited(getIp(req), 'checkout')) return json(res, 429, { error: 'too_many_requests', message: 'Too many requests. Please wait a moment and try again.' });
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured', message: 'Payment is not configured. Please contact us.' });
    // Guest checkout is no longer allowed, every order must be tied to a portal account.
    const checkoutPortalSession = getPortalSession(req);
    if (!checkoutPortalSession) return json(res, 401, { error: 'login_required', message: 'Please sign in or create an account to check out.' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }

    const { productId, name, priceAud, quantity = 1, customerEmail: bodyCustomerEmail, items, giftCardCode, shippingAmount, shippingService, redeemPoints: redeemPointsBody, rewardsToken: rewardsTokenBody, redeemStoreCredit: redeemStoreCreditBody } = body;
    // Every checkout is now tied to a real portal account, the account's own
    // email is authoritative, never the client-supplied one.
    const portalAccount = readUsers().find(u => u.id === checkoutPortalSession.id);
    const customerEmail = (portalAccount && portalAccount.email) || bodyCustomerEmail || '';

    // Normalise to a line-items array (multi-item cart or legacy single-item)
    const rawLineItems = Array.isArray(items) && items.length > 0
      ? items
      : (name && priceAud ? [{ name, priceAud, quantity, productId: productId || '' }] : null);
    if (!rawLineItems) return json(res, 422, { error: 'missing_fields', message: 'items array or name+priceAud required' });
    if (rawLineItems.length > 100) return json(res, 422, { error: 'too_many_items', message: 'A checkout can contain at most 100 line items.' });

    // Hand back stock held by abandoned checkouts before reading availability.
    try { releaseExpiredReservations(); } catch (err) { console.error('[reservations]', err && err.message); }
    // Resolve authoritative server-side prices from the catalog.
    // Client-supplied priceAud is ignored for any item with a recognised productId.
    const catalogProducts = readProducts();
    const catalogServices = readServices();
    const { tiers: membershipTiers } = readMemberships();
    // `stock` is null for anything without a stock pool (services, membership
    // tiers, unlimited digital goods) - those skip the availability check.
    function lookupCatalogPrice(pid, variantSku, qty = 1) {
      if (!pid) return null;
      const prod = catalogProducts.find(p => p.id === pid && p.status === 'published');
      if (prod) {
        if (prod.variants && prod.variants.length > 0) {
          // Price lives on the variant, must identify it server-side; never trust client price.
          const variant = variantSku
            ? (prod.variants.find(v => v.sku === variantSku) || prod.variants.find(v => v.name === variantSku))
            : null;
          if (!variant) return null;
          const price = applyBulkPrice(variant, qty, Number(variant.price));
          return price > 0 ? { priceAud: price, name: `${prod.name}${variant.name ? ` - ${variant.name}` : ''}`, stock: variant.stock == null ? null : Number(variant.stock) || 0, allowBackorder: !!prod.allowBackorder } : null;
        }
        const price = applyBulkPrice(prod, qty, Number(prod.priceAud ?? prod.price));
        const stock = (prod.infiniteStock || prod.stock == null) ? null : Number(prod.stock) || 0;
        return price > 0 ? { priceAud: price, name: prod.name, stock, allowBackorder: !!prod.allowBackorder } : null;
      }
      const svc = catalogServices.find(s => s.id === pid && s.status === 'published');
      if (svc) { const price = Number(svc.priceAud); return price > 0 ? { priceAud: price, name: svc.name, stock: null } : null; }
      const tier = membershipTiers.find(t => t.id === pid && t.status === 'published');
      if (tier) { const price = Number(tier.priceAud); return price > 0 ? { priceAud: price, name: tier.name, stock: null } : null; }
      return null;
    }
    const lineItems = [];
    for (const li of rawLineItems) {
      const pid = String(li.productId || '');
      const qty = Math.floor(Number(li.quantity) || 0);
      if (qty < 1 || qty > 999) return json(res, 422, { error: 'invalid_quantity', message: `Quantity for item ${pid || '(unknown)'} must be between 1 and 999.` });
      if (pid.startsWith('gc-')) {
        // Gift card denominations: price is the chosen denomination value.
        // Look up in catalog; fall back to client value only if not found (admin-created custom GC).
        const catalogEntry = lookupCatalogPrice(pid);
        const resolvedPrice = catalogEntry ? catalogEntry.priceAud : Number(li.priceAud);
        if (!resolvedPrice || resolvedPrice <= 0) return json(res, 422, { error: 'invalid_item', message: `Invalid gift card: ${pid}` });
        lineItems.push({ ...li, priceAud: resolvedPrice, name: li.name || (catalogEntry ? catalogEntry.name : `Gift Card`), quantity: qty, productId: pid });
      } else if (pid) {
        const variantSku = li.variantSku ? String(li.variantSku) : null;
        const catalogEntry = lookupCatalogPrice(pid, variantSku, qty);
        if (!catalogEntry) return json(res, 422, { error: 'invalid_item', message: `Product not found or variant not specified: ${pid}` });
        // Stock is only decremented after payment, so without this an order
        // could be placed for more units than exist, which would also let a
        // customer claim a bulk price the remaining stock can no longer reach.
        if (catalogEntry.stock != null && !catalogEntry.allowBackorder && qty > catalogEntry.stock) {
          return json(res, 422, {
            error: 'insufficient_stock',
            message: catalogEntry.stock > 0
              ? `Only ${catalogEntry.stock} of "${catalogEntry.name}" ${catalogEntry.stock === 1 ? 'is' : 'are'} available.`
              : `"${catalogEntry.name}" is no longer in stock.`,
          });
        }
        const resolvedPrice = Number(catalogEntry.priceAud);
        if (!Number.isFinite(resolvedPrice) || resolvedPrice <= 0) return json(res, 422, { error: 'invalid_item', message: `"${catalogEntry.name}" has no valid price set. Please contact us.` });
        lineItems.push({ ...li, priceAud: resolvedPrice, name: catalogEntry.name, quantity: qty, productId: pid });
      } else {
        // No productId, reject; all purchasable items must be in the catalog.
        return json(res, 422, { error: 'invalid_item', message: 'All cart items must have a valid productId.' });
      }
    }

    // Apply member discount if applicable
    let memberDiscountPercent = 0;
    let memberDiscountTierName = '';
    if (checkoutPortalSession) {
      const { tiers: mTiers, subscriptions: mSubs } = readMemberships();
      const mSub = (mSubs || []).find(s => s.username === checkoutPortalSession.username && s.status === 'active');
      if (mSub) {
        const mTier = (mTiers || []).find(t => t.id === mSub.tierId);
        if (mTier) {
          memberDiscountPercent = Number(mTier.discountPercent) || 0;
          memberDiscountTierName = mTier.name || '';
        }
      }
    }
    // Only apply discount if cart doesn't consist solely of membership items
    const onlyMembershipItems = lineItems.every(li => membershipTiers.some(t => t.id === li.productId));
    if (memberDiscountPercent > 0 && !onlyMembershipItems) {
      const discountableTotal = lineItems.reduce((s, li) => s + Math.round(Number(li.priceAud) * 100) * (li.quantity || 1), 0) / 100;
      const discountAmount = Math.round(discountableTotal * memberDiscountPercent / 100 * 100) / 100;
      if (discountAmount > 0) {
        lineItems.push({
          name: `Member discount (${memberDiscountPercent}%)`,
          priceAud: -discountAmount,
          quantity: 1,
          productId: '',
          _isMemberDiscount: true,
        });
      }
    }

    // Validate and apply gift card if provided
    // Validate shipping amount, re-quoted live from AusPost server-side, never
    // trusted from the client. A digital-only cart always ships free.
    const cartHasPhysical = rawLineItems.some(li => {
      const prod = catalogProducts.find(p => p.id === String(li.productId || ''));
      return prod && !prod.digital;
    });
    let validatedShipping = 0;
    if (cartHasPhysical && Number(shippingAmount) > 0) {
      const toPostcode = String(body.toPostcode || '').trim();
      const shippingCode = String(body.shippingCode || '').trim();
      if (!/^\d{4}$/.test(toPostcode) || !shippingCode) {
        return json(res, 422, { error: 'invalid_shipping', message: 'Shipping details are missing. Please re-select a shipping method.' });
      }
      const quote = await fetchAuspostServices(toPostcode, rawLineItems, catalogProducts);
      if (quote.error) return json(res, 502, { error: 'auspost_error', message: 'Could not verify shipping cost. Please try again.' });
      const matchedService = (quote.services || []).find(s => s.code === shippingCode);
      if (!matchedService) return json(res, 422, { error: 'invalid_shipping', message: 'Selected shipping method is no longer available. Please get a new quote.' });
      validatedShipping = matchedService.price;
    }
    if (validatedShipping < 0 || validatedShipping > 200) return json(res, 422, { error: 'invalid_shipping', message: 'Shipping amount is outside the accepted range.' });
    // Travel/callout fee, calculated server-side from reported one-way distance.
    // Fuel: $0.60/km round trip ($120/tank ÷ 400km × 2). Free within 10km.
    // Daily allowance (D > 400km): $150/day, 6h driving/day at ~80km/h = 480km/day; ×2 for return.
    const CALLOUT_FREE_KM = 10;
    const CALLOUT_FUEL_RATE = 240 / 400;  // $0.60/km round trip
    const CALLOUT_KM_PER_DAY = 480;        // 6h × 80km/h
    const CALLOUT_DAILY_RATE = 150;
    const CALLOUT_DAILY_THRESHOLD_KM = 400;
    const CALLOUT_LOCAL_CAP_KM = 200;      // cap for services under $10k
    const CALLOUT_HIVAL_THRESHOLD = 10000; // jobs at or above this go anywhere
    const reportedDistanceKm = Number(body.travelDistanceKm) || 0;
    if (reportedDistanceKm < 0 || reportedDistanceKm > 5000) {
      return json(res, 422, { error: 'invalid_distance', message: 'Invalid distance value.' });
    }
    // Enforce distance cap for lower-value services
    if (reportedDistanceKm > CALLOUT_LOCAL_CAP_KM) {
      // Look up the service being booked to check its value
      const bookedService = rawLineItems && rawLineItems.length === 1
        ? catalogServices.find(s => s.id === rawLineItems[0].productId && s.status === 'published')
        : null;
      const serviceValue = bookedService ? Number(bookedService.priceAud) : 0;
      if (serviceValue < CALLOUT_HIVAL_THRESHOLD) {
        return json(res, 422, {
          error: 'outside_callout_range',
          message: `On-site bookings for this service are limited to ${CALLOUT_LOCAL_CAP_KM}km. For longer distances, please post your device or request a quote.`,
        });
      }
    }
    let validatedTravelFee = 0;
    if (reportedDistanceKm > CALLOUT_FREE_KM) {
      const fuelCost = reportedDistanceKm * CALLOUT_FUEL_RATE;
      const dailyCost = reportedDistanceKm > CALLOUT_DAILY_THRESHOLD_KM
        ? Math.ceil(reportedDistanceKm / CALLOUT_KM_PER_DAY) * 2 * CALLOUT_DAILY_RATE
        : 0;
      validatedTravelFee = Math.round(fuelCost + dailyCost);
    }

    let gcDiscount = 0;
    let gcCodeNorm = '';
    let gcObject = null;
    if (giftCardCode) {
      gcCodeNorm = String(giftCardCode).trim().toUpperCase();
      const gcList = readGiftCards();
      gcObject = gcList.find(c => c.code === gcCodeNorm && !c.isVoid && c.balance > 0);
      if (!gcObject) return json(res, 422, { error: 'invalid_gift_card', message: 'Gift card code is invalid, already used, or has no remaining balance.' });
      const cartTotal = lineItems.reduce((s, li) => s + Math.round(Number(li.priceAud) * 100) * (li.quantity || 1), 0) / 100;
      const orderTotal = cartTotal + validatedShipping;
      gcDiscount = Math.min(gcObject.balance, orderTotal);
    }

    // If gift card covers the entire order, skip Stripe and create order directly
    const cartGross = lineItems.reduce((s, li) => s + Math.round(Number(li.priceAud) * 100) * (li.quantity || 1), 0) / 100;
    const orderGross = cartGross + validatedShipping + validatedTravelFee;

    // Validate rewards token and compute discount (100 pts = $1)
    let rewardsDiscount = 0;
    let validatedRewardsToken = null;
    let rewardsUserId = null;
    const rewardsTokenRaw = typeof rewardsTokenBody === 'string' ? rewardsTokenBody : '';
    const redeemPointsRaw = Math.max(0, Math.floor(Number(redeemPointsBody) || 0));
    if (rewardsTokenRaw && redeemPointsRaw > 0) {
      const tokenData = rewardsTokens.get(rewardsTokenRaw);
      if (tokenData && tokenData.expiresAt > Date.now() && tokenData.points >= redeemPointsRaw) {
        const maxDiscount = Math.max(0, orderGross - gcDiscount);
        const requestedDiscount = redeemPointsRaw / 100;
        rewardsDiscount = Math.min(requestedDiscount, maxDiscount);
        const actualPoints = Math.round(rewardsDiscount * 100);
        if (actualPoints > 0) {
          validatedRewardsToken = rewardsTokenRaw;
          rewardsUserId = tokenData.userId;
        }
      }
    }

    // Validate store-credit token and compute discount (1:1 AUD). Reuses the
    // same rewards token; store credit applies after gift card and points.
    let storeCreditDiscount = 0;
    let storeCreditUserId = null;
    const redeemStoreCreditRaw = roundCents(redeemStoreCreditBody);
    if (rewardsTokenRaw && redeemStoreCreditRaw > 0) {
      const tokenData = rewardsTokens.get(rewardsTokenRaw);
      if (tokenData && tokenData.expiresAt > Date.now() && (tokenData.storeCredit || 0) >= redeemStoreCreditRaw) {
        const maxDiscount = Math.max(0, roundCents(orderGross - gcDiscount - rewardsDiscount));
        storeCreditDiscount = roundCents(Math.min(redeemStoreCreditRaw, maxDiscount));
        if (storeCreditDiscount > 0) storeCreditUserId = tokenData.userId;
      }
    }

    if (gcDiscount >= orderGross && gcObject) {
      // Hold the checkout lock for the entire read-modify-write so concurrent
      // requests with the same gift card code cannot both succeed.
      const gcResult = await withFileLock(CHECKOUT_LOCK, async () => {
        // Re-read and re-validate inside the lock to prevent double-spend.
        const gcList = readGiftCards();
        const gcIdx = gcList.findIndex(c => c.code === gcCodeNorm && !c.isVoid && c.balance >= gcDiscount);
        if (gcIdx < 0) return null; // balance already spent by a concurrent request
        const allOrders = readOrders();
        const newOrderId = nextOrderId(allOrders);
        gcList[gcIdx].balance = Math.max(0, Math.round((gcList[gcIdx].balance - gcDiscount) * 100) / 100);
        gcList[gcIdx].redemptions = [...(gcList[gcIdx].redemptions || []), { orderId: newOrderId, amount: gcDiscount, date: new Date().toISOString() }];
        writeGiftCards(gcList);
        const gcOnlyOrder = {
          id: newOrderId,
          warrantyToken: crypto.randomBytes(16).toString('hex'),
          cust: customerEmail || 'Online customer',
          email: customerEmail || '',
          items: lineItems.map(li => li.name).join(', '),
          reviewItems: buildReviewItems(lineItems.map(li => li.productId)),
          total: orderGross,
          date: new Date().toLocaleDateString('en-AU', { day:'2-digit', month:'short', year:'numeric' }),
          invoiceDueDate: invoiceDueFrom(new Date(), 0), // paid at purchase
          source: 'website',
          fulfilment: 'pending',
          payments: [{ amount: gcDiscount, method: 'Gift Card', note: gcCodeNorm, date: new Date().toLocaleDateString('en-AU', { day:'2-digit', month:'short', year:'numeric' }) }],
        };
        allOrders.push(gcOnlyOrder);
        writeOrders(allOrders);
        return newOrderId;
      });
      if (!gcResult) return json(res, 422, { error: 'invalid_gift_card', message: 'Gift card has already been used or has insufficient balance.' });
      if (validatedRewardsToken && rewardsUserId) {
        const pts = Math.round(rewardsDiscount * 100);
        if (pts > 0) deductRewardPoints(rewardsUserId, pts, `Order ${gcResult}`, `redeem-${gcResult}`);
        rewardsTokens.delete(validatedRewardsToken);
      }
      // Decrement stock for gift-card-covered orders
      const gcStockItems = lineItems.filter(li => li.productId && !li.productId.startsWith('gc-') && !membershipTiers.some(t => t.id === li.productId));
      if (gcStockItems.length > 0) {
        const prods = readProducts();
        let stockChanged = false;
        for (const si of gcStockItems) {
          const idx = prods.findIndex(p => p.id === si.productId);
          if (idx < 0) continue;
          const prod = prods[idx];
          if (prod.infiniteStock) continue;
          const vsku = si.variantSku || null;
          if (vsku && prod.variants && prod.variants.length > 0) {
            const vi = prod.variants.findIndex(v => v.sku === vsku);
            if (vi >= 0 && prod.variants[vi].stock != null) {
              prod.variants[vi] = { ...prod.variants[vi], stock: Math.max(0, prod.variants[vi].stock - (si.quantity || 1)) };
              prods[idx] = prod;
              stockChanged = true;
            }
          } else if (prod.stock != null) {
            prods[idx] = { ...prod, stock: Math.max(0, prod.stock - (si.quantity || 1)) };
            stockChanged = true;
          }
        }
        if (stockChanged) writeProducts(prods);
      }
      return json(res, 200, { url: `${getSiteUrl()}/order-success?order_id=${gcResult}`, sessionId: null, fullyCoveredByGiftCard: true });
    }

    const params = {
      'mode': 'payment',
      'success_url': `${getSiteUrl()}/order-success?session_id={CHECKOUT_SESSION_ID}`,
      'cancel_url': `${getSiteUrl()}/order-cancelled`,
      'payment_intent_data[metadata][source]': 'website',
      'metadata[source]': 'website',
      'shipping_address_collection[allowed_countries][0]': 'AU',
      'phone_number_collection[enabled]': 'true',
    };
    if (gcCodeNorm) {
      params['payment_intent_data[metadata][giftCardCode]'] = gcCodeNorm;
      params['metadata[giftCardCode]'] = gcCodeNorm;
    }
    if (gcDiscount > 0) {
      params['payment_intent_data[metadata][giftCardDiscount]'] = String(gcDiscount);
      params['metadata[giftCardDiscount]'] = String(gcDiscount);
    }

    // Store gift card product IDs so the webhook can issue codes (max 500 chars in metadata)
    const gcProductIds = lineItems
      .filter(li => String(li.productId || '').startsWith('gc-'))
      .flatMap(li => Array(li.quantity || 1).fill(`${li.productId}:${li.priceAud}`));
    if (gcProductIds.length > 0) {
      params['payment_intent_data[metadata][gcItems]'] = gcProductIds.join(',').slice(0, 500);
      params['metadata[gcItems]'] = gcProductIds.join(',').slice(0, 500);
    }

    // Tag membership purchases so the webhook can activate the subscription
    const membershipLineItem = lineItems.find(li => membershipTiers.some(t => t.id === li.productId));
    if (membershipLineItem) {
      params['payment_intent_data[metadata][membershipTierId]'] = membershipLineItem.productId;
      params['metadata[membershipTierId]'] = membershipLineItem.productId;
    }
    // Mirror productId and shipping onto session metadata for webhook access
    if (lineItems.length === 1) params['metadata[productId]'] = lineItems[0].productId || '';
    // Encode all physical (non-gc, non-membership, non-discount) items for stock decrement in webhook
    const stockableItems = lineItems.filter(li => li.productId && !li.productId.startsWith('gc-') && !li._isMemberDiscount && !membershipTiers.some(t => t.id === li.productId));
    if (stockableItems.length > 0) {
      const encoded = stockableItems.map(li => `${li.productId}:${li.variantSku || '_'}:${li.quantity || 1}`).join('|').slice(0, 500);
      params['metadata[cartItems]'] = encoded;
      params['payment_intent_data[metadata][cartItems]'] = encoded;
    }
    if (validatedShipping > 0) params['metadata[shippingAmount]'] = String(validatedShipping);
    if (shippingService) params['metadata[shippingService]'] = String(shippingService).slice(0, 80);
    if (rewardsDiscount > 0 && rewardsUserId) {
      const rewardsPtsUsed = Math.round(rewardsDiscount * 100);
      params['metadata[rewardsUserId]'] = rewardsUserId;
      params['metadata[rewardsPoints]'] = String(rewardsPtsUsed);
      params['payment_intent_data[metadata][rewardsUserId]'] = rewardsUserId;
      params['payment_intent_data[metadata][rewardsPoints]'] = String(rewardsPtsUsed);
      rewardsTokens.delete(validatedRewardsToken);
    }
    if (storeCreditDiscount > 0 && storeCreditUserId) {
      params['metadata[storeCreditUserId]'] = storeCreditUserId;
      params['metadata[storeCreditAmount]'] = String(storeCreditDiscount);
      params['payment_intent_data[metadata][storeCreditUserId]'] = storeCreditUserId;
      params['payment_intent_data[metadata][storeCreditAmount]'] = String(storeCreditDiscount);
    }
    const shippingServiceName = shippingService ? String(shippingService).slice(0, 80) : '';

    // Build line items; if a gift card covers the full amount, add a $0.50 minimum line item
    // so Stripe doesn't reject a $0 session, instead we add a discount coupon approach via negative line item
    const adjustedLineItems = [...lineItems];
    if (validatedShipping > 0) {
      adjustedLineItems.push({
        name: shippingServiceName || 'Shipping',
        priceAud: validatedShipping,
        quantity: 1,
        productId: '',
      });
    }
    if (validatedTravelFee > 0) {
      adjustedLineItems.push({ name: 'Callout / Travel Fee', priceAud: validatedTravelFee, quantity: 1, productId: '' });
    }
    if (gcDiscount > 0) {
      adjustedLineItems.push({
        name: `Gift Card (${gcCodeNorm})`,
        priceAud: -gcDiscount,
        quantity: 1,
        productId: '',
      });
    }
    if (rewardsDiscount > 0) {
      adjustedLineItems.push({
        name: `Rewards Points (${Math.round(rewardsDiscount * 100)} pts)`,
        priceAud: -rewardsDiscount,
        quantity: 1,
        productId: '',
        _isRewardsDiscount: true,
      });
    }
    if (storeCreditDiscount > 0) {
      adjustedLineItems.push({
        name: `Store Credit (−$${storeCreditDiscount.toFixed(2)})`,
        priceAud: -storeCreditDiscount,
        quantity: 1,
        productId: '',
        _isStoreCreditDiscount: true,
      });
    }
    // Add member discount metadata to Stripe
    const memberDiscountItem = lineItems.find(li => li._isMemberDiscount);
    if (memberDiscountItem) {
      const memberDiscountAmt = Math.abs(memberDiscountItem.priceAud);
      params['payment_intent_data[metadata][memberDiscount]'] = String(memberDiscountAmt);
      params['metadata[memberDiscount]'] = String(memberDiscountAmt);
      if (memberDiscountTierName) {
        params['payment_intent_data[metadata][memberDiscountTier]'] = memberDiscountTierName;
        params['metadata[memberDiscountTier]'] = memberDiscountTierName;
      }
    }

    // Stripe doesn't support negative unit_amount; use a free line item workaround:
    // we compute net total and replace all line items with a single "Order total" line when a GC or member discount is applied
    let finalLineItems = adjustedLineItems;
    const hasMemberDiscount = memberDiscountItem && Math.abs(memberDiscountItem.priceAud) > 0;
    if (gcDiscount > 0 || hasMemberDiscount || rewardsDiscount > 0) {
      const productCents = lineItems.filter(li => !li._isMemberDiscount).reduce((s, li) => s + Math.round(Number(li.priceAud) * 100) * (li.quantity || 1), 0);
      const shippingCents = Math.round(validatedShipping * 100);
      const memberDiscountCents = hasMemberDiscount ? Math.round(Math.abs(memberDiscountItem.priceAud) * 100) : 0;
      const rewardsCents = Math.round(rewardsDiscount * 100);
      const netCents = Math.max(50, productCents + shippingCents - Math.round(gcDiscount * 100) - memberDiscountCents - rewardsCents); // Stripe min 50c
      const nonDiscountItems = lineItems.filter(li => !li._isMemberDiscount);
      finalLineItems = [{ name: `${shopName()} Order`.trim(), priceAud: netCents / 100, quantity: 1, productId: nonDiscountItems.length === 1 ? (nonDiscountItems[0].productId || '') : '' }];
    }

    finalLineItems.forEach((li, idx) => {
      const unitAmount = Math.round(Number(li.priceAud) * 100);
      if (!Number.isFinite(unitAmount) || unitAmount < 0) {
        throw new Error(`Invalid price for item "${li.name}": ${li.priceAud}`);
      }
      params[`line_items[${idx}][price_data][currency]`] = 'aud';
      params[`line_items[${idx}][price_data][unit_amount]`] = String(unitAmount);
      params[`line_items[${idx}][price_data][product_data][name]`] = li.name;
      params[`line_items[${idx}][quantity]`] = String(li.quantity || 1);
    });
    if (lineItems.length === 1) params['payment_intent_data[metadata][productId]'] = lineItems[0].productId || '';
    if (validatedShipping > 0) params['payment_intent_data[metadata][shippingAmount]'] = String(validatedShipping);
    if (shippingServiceName) params['payment_intent_data[metadata][shippingService]'] = shippingServiceName;
    if (customerEmail) params['customer_email'] = customerEmail;

    // Take the stock now, not when payment lands. Whoever reaches this line
    // first gets the units; anyone behind them is refused above rather than
    // paying for something that has already gone.
    const reservationItems = stockableItems.map(li => ({
      productId: li.productId, variantSku: li.variantSku || null, quantity: li.quantity || 1,
    }));
    const reservationKey = 'pending-' + crypto.randomBytes(12).toString('hex');
    if (reservationItems.length > 0) {
      const soldOut = reserveStock(reservationKey, reservationItems);
      if (soldOut) {
        return json(res, 409, { error: 'insufficient_stock', message: `"${soldOut}" is no longer in stock.` });
      }
      params['metadata[reservationKey]'] = reservationKey;
      params['payment_intent_data[metadata][reservationKey]'] = reservationKey;
      // Give the units back well before Stripe's own session expiry, so an
      // abandoned checkout does not sit on stock for a day.
      params['expires_at'] = String(Math.floor((Date.now() + 30 * 60 * 1000) / 1000));
    }

    let resp;
    try { resp = await stripeRequest('POST', '/v1/checkout/sessions', params); }
    catch (err) {
      console.error('[checkout] stripeRequest threw:', err);
      releaseReservation(reservationKey);
      return json(res, 502, { error: 'stripe_error', message: 'Payment provider unreachable. Please try again.' });
    }
    if (!resp || resp.status !== 200) {
      const stripeMsg = resp?.body?.error?.message || '';
      console.error('[checkout] Stripe error response:', resp?.status, stripeMsg);
      releaseReservation(reservationKey);
      return json(res, 502, { error: 'stripe_error', message: stripeMsg || 'Payment provider error. Please try again.' });
    }
    return json(res, 200, { url: resp.body.url, sessionId: resp.body.id });
  }

  // Checkout with an instalment plan instead of paying in full. Creates the
  // order directly (no Stripe session, no money is collected upfront; the
  // first instalment is collected like any other, via its due date), mirroring
  // the gift-card-covers-the-order branch of /api/checkout above. Gift cards,
  // rewards points, and store credit aren't supported on this path, those
  // redemptions are for "pay in full" checkout only.
  //
  // Self-service payment plans are CLOSED. Per the Payment Plans policy a plan
  // exists only where the customer asked for one and we set it up for them, so
  // there is no instalment option at checkout and this endpoint refuses every
  // request. Staff still create plans on an order via
  // /api/admin/orders/payment-plan/save. The handler below is kept intact
  // rather than deleted so the path can be reopened if that policy changes.
  if (req.method === 'POST' && url.pathname === '/api/checkout/payment-plan') {
    return json(res, 403, { error: 'plan_not_self_service', message: 'Payment plans are arranged with us directly, they are not set up at checkout. Get in touch and we will sort one out for you.' });
  }
  if (false && req.method === 'POST' && url.pathname === '/api/checkout/payment-plan') {
    if (publicRateLimited(getIp(req), 'checkout')) return json(res, 429, { error: 'too_many_requests', message: 'Too many requests. Please wait a moment and try again.' });
    const checkoutPortalSession = getPortalSession(req);
    if (!checkoutPortalSession) return json(res, 401, { error: 'login_required', message: 'Please sign in or create an account to check out.' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }

    const portalAccount = readUsers().find(u => u.id === checkoutPortalSession.id);
    const customerEmail = (portalAccount && portalAccount.email) || '';
    const { productId, name, priceAud, quantity = 1, items, shippingAmount, shippingService, paymentPlan: planReq } = body;

    if (!planReq) return json(res, 400, { error: 'payment_plan_required' });
    if (!['weekly', 'fortnightly', 'monthly'].includes(planReq.frequency)) return json(res, 422, { error: 'invalid_frequency' });
    if (!['manual', 'customer', 'auto'].includes(planReq.collectionMethod)) return json(res, 422, { error: 'invalid_collection_method' });
    if (!(Number(planReq.installmentAmount) > 0)) return json(res, 422, { error: 'invalid_amount', message: 'Instalment amount must be greater than zero.' });
    if (planReq.collectionMethod === 'auto' && !(portalAccount && portalAccount.stripePaymentMethodId)) {
      return json(res, 422, { error: 'no_saved_card', message: 'Add a saved card in your account before choosing auto-charge.' });
    }

    const rawLineItems = Array.isArray(items) && items.length > 0
      ? items
      : (name && priceAud ? [{ name, priceAud, quantity, productId: productId || '' }] : null);
    if (!rawLineItems) return json(res, 422, { error: 'missing_fields', message: 'items array or name+priceAud required' });
    if (rawLineItems.length > 100) return json(res, 422, { error: 'too_many_items', message: 'A checkout can contain at most 100 line items.' });

    const catalogProducts = readProducts();
    const catalogServices = readServices();
    const { tiers: membershipTiers } = readMemberships();
    function lookupCatalogPricePlan(pid, variantSku, qty = 1) {
      if (!pid) return null;
      const prod = catalogProducts.find(p => p.id === pid && p.status === 'published');
      if (prod) {
        if (prod.variants && prod.variants.length > 0) {
          const variant = variantSku
            ? (prod.variants.find(v => v.sku === variantSku) || prod.variants.find(v => v.name === variantSku))
            : null;
          if (!variant) return null;
          const price = applyBulkPrice(variant, qty, Number(variant.price));
          return price > 0 ? { priceAud: price, name: `${prod.name}${variant.name ? ` - ${variant.name}` : ''}`, stock: variant.stock == null ? null : Number(variant.stock) || 0, allowBackorder: !!prod.allowBackorder } : null;
        }
        const price = applyBulkPrice(prod, qty, Number(prod.priceAud ?? prod.price));
        const stock = (prod.infiniteStock || prod.stock == null) ? null : Number(prod.stock) || 0;
        return price > 0 ? { priceAud: price, name: prod.name, stock, allowBackorder: !!prod.allowBackorder } : null;
      }
      const svc = catalogServices.find(s => s.id === pid && s.status === 'published');
      if (svc) { const price = Number(svc.priceAud); return price > 0 ? { priceAud: price, name: svc.name, stock: null } : null; }
      return null;
    }
    const lineItems = [];
    for (const li of rawLineItems) {
      const pid = String(li.productId || '');
      const qty = Math.floor(Number(li.quantity) || 0);
      if (qty < 1 || qty > 999) return json(res, 422, { error: 'invalid_quantity', message: `Quantity for item ${pid || '(unknown)'} must be between 1 and 999.` });
      if (!pid || pid.startsWith('gc-') || membershipTiers.some(t => t.id === pid)) {
        return json(res, 422, { error: 'invalid_item', message: 'Gift cards and memberships can\'t be bought on a payment plan, check out those separately.' });
      }
      const catalogEntry = lookupCatalogPricePlan(pid, li.variantSku ? String(li.variantSku) : null, qty);
      if (!catalogEntry) return json(res, 422, { error: 'invalid_item', message: `Product not found or variant not specified: ${pid}` });
      if (catalogEntry.stock != null && !catalogEntry.allowBackorder && qty > catalogEntry.stock) {
        return json(res, 422, {
          error: 'insufficient_stock',
          message: catalogEntry.stock > 0
            ? `Only ${catalogEntry.stock} of "${catalogEntry.name}" ${catalogEntry.stock === 1 ? 'is' : 'are'} available.`
            : `"${catalogEntry.name}" is out of stock.`,
        });
      }
      lineItems.push({ ...li, priceAud: catalogEntry.priceAud, name: catalogEntry.name, quantity: qty, productId: pid });
    }

    let memberDiscountPercent = 0;
    const mSub = (readMemberships().subscriptions || []).find(s => s.username === checkoutPortalSession.username && s.status === 'active');
    if (mSub) {
      const mTier = membershipTiers.find(t => t.id === mSub.tierId);
      if (mTier) memberDiscountPercent = Number(mTier.discountPercent) || 0;
    }
    const cartHasPhysical = rawLineItems.some(li => {
      const prod = catalogProducts.find(p => p.id === String(li.productId || ''));
      return prod && !prod.digital;
    });
    let validatedShipping = 0;
    if (cartHasPhysical && Number(shippingAmount) > 0) {
      const toPostcode = String(body.toPostcode || '').trim();
      const shippingCode = String(body.shippingCode || '').trim();
      if (!/^\d{4}$/.test(toPostcode) || !shippingCode) {
        return json(res, 422, { error: 'invalid_shipping', message: 'Shipping details are missing. Please re-select a shipping method.' });
      }
      const quote = await fetchAuspostServices(toPostcode, rawLineItems, catalogProducts);
      if (quote.error) return json(res, 502, { error: 'auspost_error', message: 'Could not verify shipping cost. Please try again.' });
      const matchedService = (quote.services || []).find(s => s.code === shippingCode);
      if (!matchedService) return json(res, 422, { error: 'invalid_shipping', message: 'Selected shipping method is no longer available. Please get a new quote.' });
      validatedShipping = matchedService.price;
    }
    if (validatedShipping < 0 || validatedShipping > 200) return json(res, 422, { error: 'invalid_shipping', message: 'Shipping amount is outside the accepted range.' });

    const cartGross = lineItems.reduce((s, li) => s + Math.round(Number(li.priceAud) * 100) * (li.quantity || 1), 0) / 100;
    const discountAmount = memberDiscountPercent > 0 ? Math.round(cartGross * memberDiscountPercent / 100 * 100) / 100 : 0;
    const orderGross = Math.round((cartGross - discountAmount + validatedShipping) * 100) / 100;

    const paymentPlanMinTotal = Number((readSettings().shop || {}).paymentPlanMinTotal) || 300;
    if (orderGross < paymentPlanMinTotal) {
      return json(res, 422, { error: 'below_minimum', message: `Payment plans are only available on orders of $${paymentPlanMinTotal} or more.` });
    }

    const order = await withFileLock(CHECKOUT_LOCK, async () => {
      const orders = readOrders();
      const newOrderId = nextOrderId(orders);
      const nowStr = new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
      const newOrder = {
        id: newOrderId,
        warrantyToken: crypto.randomBytes(16).toString('hex'),
        cust: customerEmail || 'Online customer',
        email: customerEmail || '',
        items: lineItems.map(li => li.name).join(', '),
        total: orderGross,
        date: nowStr,
        fulfilment: 'pending',
        payments: [],
        paymentPlan: {
          status: 'active',
          frequency: planReq.frequency,
          collectionMethod: planReq.collectionMethod,
          startDate: ymd(new Date()),
          schedule: buildInstallmentSchedule({ total: orderGross, installmentAmount: Number(planReq.installmentAmount), frequency: planReq.frequency, startDate: ymd(new Date()) }),
          reminderDaysBefore: 3,
          lastReminderSentFor: null,
          lastAutoAttempt: null,
          createdAt: new Date().toISOString(),
          createdBy: 'customer',
        },
      };
      orders.push(newOrder);
      writeOrders(orders);
      // Decrement stock, same as the gift-card-covers-the-order branch above.
      const prods = readProducts();
      let stockChanged = false;
      for (const li of lineItems) {
        const idx = prods.findIndex(p => p.id === li.productId);
        if (idx < 0) continue;
        const prod = prods[idx];
        if (prod.infiniteStock) continue;
        const vsku = li.variantSku || null;
        if (vsku && prod.variants && prod.variants.length > 0) {
          const vi = prod.variants.findIndex(v => v.sku === vsku);
          if (vi >= 0 && prod.variants[vi].stock != null) {
            prod.variants[vi] = { ...prod.variants[vi], stock: Math.max(0, prod.variants[vi].stock - (li.quantity || 1)) };
            prods[idx] = prod;
            stockChanged = true;
          }
        } else if (prod.stock != null) {
          prods[idx] = { ...prod, stock: Math.max(0, prod.stock - (li.quantity || 1)) };
          stockChanged = true;
        }
      }
      if (stockChanged) writeProducts(prods);
      return newOrder;
    });

    return json(res, 200, { ok: true, orderId: order.id, url: `${getSiteUrl()}/order-success?order_id=${order.id}` });
  }

  // ── Stripe: webhook ──────────────────────────────────────────────────────────
  if (req.method === 'POST' && url.pathname === '/api/stripe/webhook') {
    const stripeWebhookSecret = getStripeWebhookSecret();
    const sig = req.headers['stripe-signature'];
    if (!sig || !stripeWebhookSecret) return json(res, 400, { error: 'missing_signature' });

    let rawBody;
    try { rawBody = await readRawBody(req); }
    catch (err) {
      console.error('Stripe webhook body read error:', err);
      return json(res, 413, { error: 'payload_too_large' });
    }

    let valid = false;
    try { valid = verifyStripeSignature(rawBody, sig, stripeWebhookSecret); } catch (err) {
      console.error('Stripe signature verification error:', err);
    }
    if (!valid) return json(res, 400, { error: 'invalid_signature' });

    let event;
    try { event = JSON.parse(rawBody.toString()); } catch { return json(res, 400, { error: 'invalid_json' }); }

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const details = session.customer_details || {};
      const amountAud = (session.amount_total || 0) / 100;
      const meta = session.metadata || {};
      const productId = meta.productId || '';
      const gcCode = meta.giftCardCode || '';
      const gcDiscount = Number(meta.giftCardDiscount || 0);

      // Build shipping address outside the lock (pure computation, no I/O).
      const shippingDetails = session.shipping_details || session.shipping || {};
      const shipAddr = shippingDetails.address || details.address || {};
      const shippingAddress = [
        shippingDetails.name || details.name || '',
        shipAddr.line1 || '',
        shipAddr.line2 || '',
        [shipAddr.city, shipAddr.state, shipAddr.postal_code].filter(Boolean).join(' '),
        shipAddr.country || '',
      ].filter(Boolean).join(', ');

      // All order/GC/rewards writes are held under CHECKOUT_LOCK to prevent
      // concurrent webhook deliveries from generating duplicate order IDs or
      // double-spending the same gift card balance.
      const webhookEmails = await withFileLock(CHECKOUT_LOCK, async () => {
        const orders = readOrders();
        const existingOrderId = meta.existingOrderId || '';
        const existingIdx = existingOrderId
          ? orders.findIndex(o => o.id === existingOrderId)
          : orders.findIndex(o => o.stripeSessionId === session.id);

        if (existingIdx >= 0 && existingOrderId) {
          // Payment for a pre-existing order (e.g. from accepted quote)
          const existing = orders[existingIdx];
          const payment = { amount: amountAud, method: 'Stripe', note: `Session ${session.id}`, date: new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }) };
          orders[existingIdx] = { ...existing, stripeSessionId: session.id, payments: [...(existing.payments || []), payment] };
          writeOrders(orders);
          const existingProductId = meta.productId || '';
          if (existingProductId) {
            const prod = readProducts().find(p => p.id === existingProductId);
            if (prod && prod.createdBy && prod.sellerPrice != null) {
              const txns = readSellerLedger();
              txns.push({
                id: 'txn-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'),
                sellerId: prod.createdBy,
                type: 'sale_credit',
                amount: prod.sellerPrice,
                description: `Sale: ${prod.name || existingProductId}`,
                date: new Date().toISOString(),
                orderId: existing.id,
                status: 'ok',
              });
              writeSellerLedger(txns);
            }
          }
          return { type: 'existing', orderId: existing.id, cust: existing.cust, email: existing.email || details.email, items: existing.items, amountAud };
        }

        if (orders.find(o => o.stripeSessionId === session.id)) return null; // already processed (idempotent)

        // Generate a collision-free order ID from the freshly-read list.
        const order = {
          id: nextOrderId(orders),
          warrantyToken: crypto.randomBytes(16).toString('hex'),
          stripeSessionId: session.id,
          stripePaymentIntent: session.payment_intent || '',
          cust: details.name || details.email || 'Online customer',
          email: details.email || '',
          phone: details.phone || '',
          loc: [shipAddr.city, shipAddr.state].filter(Boolean).join(', ') || [details.address?.city, details.address?.country].filter(Boolean).join(', ') || '',
          shippingAddress,
          items: productId || 'Online order',
          reviewItems: buildReviewItems(meta.cartItems ? meta.cartItems.split('|').map(e => e.split(':')[0]) : (productId ? [productId] : [])),
          total: amountAud + gcDiscount,
          date: new Date().toLocaleDateString('en-AU', { day: '2-digit', month: '2-digit', year: 'numeric' }),
          invoiceDueDate: invoiceDueFrom(new Date(), 0), // paid at purchase
          fulfilment: 'pending',
          payments: [{
            amount: amountAud,
            method: 'Stripe',
            note: `Session ${session.id}`,
            date: new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }),
          }],
        };
        if (gcCode && gcDiscount > 0) {
          order.payments.push({
            amount: gcDiscount,
            method: 'Gift Card',
            note: gcCode,
            date: new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }),
          });
        }
        orders.push(order);
        writeOrders(orders);

        // Credit seller if this product was listed by a seller
        if (productId) {
          const prod = readProducts().find(p => p.id === productId);
          if (prod && prod.createdBy && prod.sellerPrice != null) {
            const txns = readSellerLedger();
            txns.push({
              id: 'txn-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'),
              sellerId: prod.createdBy,
              type: 'sale_credit',
              amount: prod.sellerPrice,
              description: `Sale: ${prod.name || productId}`,
              date: new Date().toISOString(),
              orderId: order.id,
              status: 'ok',
            });
            writeSellerLedger(txns);
          }
        }

        // Decrement stock for purchased products
        const cartItemsMeta = meta.cartItems || '';
        const stockItems = cartItemsMeta
          ? cartItemsMeta.split('|').map(entry => { const [pid, vsku, qty] = entry.split(':'); return { productId: pid, variantSku: vsku === '_' ? null : vsku, quantity: Number(qty) || 1 }; })
          : (productId && !productId.startsWith('gc-') ? [{ productId, variantSku: null, quantity: 1 }] : []);
        // The units were taken when the checkout session was created, so the
        // sale only needs to drop the reservation. Older sessions created
        // before reservations existed still fall through to decrementing here.
        const reserved = meta.reservationKey ? consumeReservation(meta.reservationKey) : false;
        if (stockItems.length > 0 && !reserved) {
          const prods = readProducts();
          let stockChanged = false;
          for (const si of stockItems) {
            const idx = prods.findIndex(p => p.id === si.productId);
            if (idx < 0) continue;
            const prod = prods[idx];
            if (prod.infiniteStock) continue;
            if (si.variantSku && prod.variants && prod.variants.length > 0) {
              const vi = prod.variants.findIndex(v => v.sku === si.variantSku);
              if (vi >= 0 && prod.variants[vi].stock != null) {
                prod.variants[vi] = { ...prod.variants[vi], stock: Math.max(0, prod.variants[vi].stock - si.quantity) };
                prods[idx] = prod;
                stockChanged = true;
              }
            } else if (prod.stock != null) {
              prods[idx] = { ...prod, stock: Math.max(0, prod.stock - si.quantity) };
              stockChanged = true;
            }
          }
          if (stockChanged) writeProducts(prods);
        }

        // If a purchased line is linked to a "for sale" HDD condition report, flag the
        // order so staff know a printed certificate is owed, and email the PDF now.
        let hddCertificate = null;
        if (stockItems.length > 0) {
          const hddReports = readHddReports();
          hddCertificate = hddReports.find(r => r.type === 'sale' && stockItems.some(si =>
            r.linkedProductId && r.linkedProductId === si.productId &&
            (!r.linkedVariantSku || r.linkedVariantSku === si.variantSku)
          )) || null;
          if (hddCertificate) {
            const updatedOrders = readOrders();
            const oIdx = updatedOrders.findIndex(o => o.id === order.id);
            if (oIdx >= 0) {
              updatedOrders[oIdx] = { ...updatedOrders[oIdx], pendingCertificatePrint: {
                reportId: hddCertificate.id, driveModel: hddCertificate.driveModel, driveSerial: hddCertificate.driveSerial,
              } };
              writeOrders(updatedOrders);
            }
          }
        }

        // Deduct rewards points if redeemed at checkout
        const rewardsUserId = meta.rewardsUserId || '';
        const rewardsPoints = Math.floor(Number(meta.rewardsPoints || 0));
        if (rewardsUserId && rewardsPoints > 0) {
          deductRewardPoints(rewardsUserId, rewardsPoints, `Order ${order.id}`, `redeem-${order.id}`);
        }

        // Deduct store credit if redeemed at checkout
        const storeCreditUserId = meta.storeCreditUserId || '';
        const storeCreditAmount = roundCents(meta.storeCreditAmount);
        if (storeCreditUserId && storeCreditAmount > 0) {
          deductStoreCredit(storeCreditUserId, storeCreditAmount, `Order ${order.id}`, `redeem-${order.id}`);
        }

        // Deduct gift card balance (re-read inside lock so balance is current)
        if (gcCode && gcDiscount > 0) {
          const gcList = readGiftCards();
          const gc = gcList.find(c => c.code === gcCode);
          if (gc) {
            gc.balance = Math.max(0, gc.balance - gcDiscount);
            gc.redemptions = gc.redemptions || [];
            gc.redemptions.push({ orderId: order.id, amount: gcDiscount, date: new Date().toISOString() });
            writeGiftCards(gcList);
          }
        }

        // Issue gift cards for any gc- items purchased
        const gcItemsMeta = meta.gcItems || '';
        const gcLineItems = gcItemsMeta
          ? gcItemsMeta.split(',').map(entry => {
              const [pid, price] = entry.split(':');
              return { productId: pid, priceAud: Number(price) || 0, quantity: 1 };
            }).filter(li => li.productId.startsWith('gc-'))
          : (productId.startsWith('gc-') ? [{ productId, priceAud: amountAud + gcDiscount, quantity: 1 }] : []);
        issueGiftCards(gcLineItems, order.id, details.email, details.name);

        // Activate membership subscription if this was a membership purchase
        const membershipTierId = meta.membershipTierId || '';
        let membershipWelcomeEmail = null;
        if (membershipTierId && details.email) {
          const mb = readMemberships();
          const tier = mb.tiers.find(t => t.id === membershipTierId);
          if (tier) {
            const user = readUsers().find(u => u.email && u.email.toLowerCase() === details.email.toLowerCase());
            if (user) {
              mb.subscriptions = mb.subscriptions.map(s =>
                s.username === user.username && s.status === 'active'
                  ? { ...s, status: 'cancelled', cancelledAt: new Date().toISOString(), cancelReason: 'replaced_by_new_purchase' }
                  : s
              );
              mb.subscriptions.push({
                id: 'sub-' + Date.now(),
                username: user.username,
                tierId: membershipTierId,
                startDate: new Date().toISOString(),
                status: 'active',
                orderId: order.id,
              });
              writeMemberships(mb);
              membershipWelcomeEmail = { to: user.email, tmpl: emailMembershipWelcome({ customerName: user.displayName || user.username, tierName: tier.name }) };
            } else {
              // No portal account yet, tag the order so admin can activate manually
              const updatedOrders = readOrders();
              const idx = updatedOrders.findIndex(o => o.stripeSessionId === session.id);
              if (idx >= 0) {
                updatedOrders[idx] = { ...updatedOrders[idx], pendingMembershipActivation: { tierId: membershipTierId, email: details.email } };
                writeOrders(updatedOrders);
              }
            }
          }
        }

        return { type: 'new', order, membershipWelcomeEmail, hddCertificate };
      });

      // Send emails outside the lock.
      if (webhookEmails) {
        if (webhookEmails.type === 'existing') {
          const { orderId, cust, email: custEmail, items, amountAud: amt } = webhookEmails;
          if (custEmail) sendEmail({ to: custEmail, ...emailOrderConfirmation({ orderId, customerName: cust || details.name, amountAud: amt, items }) });
          sendEmail({ to: getNotifyEmail(), ...emailStaffNewOrder({ orderId, customerName: cust || details.name || details.email, amountAud: amt, items }) });
        } else if (webhookEmails.type === 'new') {
          const { order, membershipWelcomeEmail, hddCertificate } = webhookEmails;
          if (membershipWelcomeEmail) sendEmail({ to: membershipWelcomeEmail.to, ...membershipWelcomeEmail.tmpl });
          if (details.email) sendEmail({ to: details.email, ...emailOrderConfirmation({ orderId: order.id, customerName: details.name, amountAud: order.total, items: order.items }) });
          sendEmail({ to: getNotifyEmail(), ...emailStaffNewOrder({ orderId: order.id, customerName: details.name || details.email, amountAud: order.total, items: order.items }) });
          if (hddCertificate && details.email) {
            const { shop } = readSettings();
            buildHddReportPdf(hddCertificate, shop).then(buffer => {
              sendEmail({
                to: details.email,
                ...emailHddCertificate({ orderId: order.id, customerName: details.name, driveModel: hddCertificate.driveModel }),
                attachments: [{ filename: `hdd-certificate-${hddCertificate.id}.pdf`, content: buffer }],
              });
            }).catch(err => console.error('[hdd-certificate] pdf build failed →', err.message));
          }
        }
      }
    }

    return json(res, 200, { received: true });
  }

  // ── Gift card: denominations (public) ────────────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/shop/gift-card-denominations') {
    return json(res, 200, { items: readDenominations().filter(d => d.status === 'published') });
  }

// ── Gift card: balance lookup ────────────────────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/gift-card/balance') {
    if (publicRateLimited(getIp(req), 'gift-card/balance')) return json(res, 429, { error: 'too_many_requests' });
    const code = (url.searchParams.get('code') || '').trim().toUpperCase();
    const emailParam = (url.searchParams.get('email') || '').trim().toLowerCase();
    if (!code) return json(res, 400, { error: 'missing_code' });
    if (!emailParam) return json(res, 400, { error: 'missing_email' });
    const gc = readGiftCards().find(c => c.code === code);
    // Always do the email comparison to prevent timing-based code enumeration
    const gcEmail = gc ? (gc.recipientEmail || '').toLowerCase() : '';
    const emailMatch = gcEmail && gcEmail === emailParam;
    if (!gc || !emailMatch) return json(res, 404, { error: 'not_found' });
    if (gc.isVoid) return json(res, 200, { code: gc.code, balance: 0, originalBalance: gc.originalBalance, isVoid: true });
    return json(res, 200, { code: gc.code, balance: gc.balance, originalBalance: gc.originalBalance, isVoid: false });
  }

  // ── Gift card: apply (validate + preview discount) ───────────────────────────
  if (req.method === 'POST' && url.pathname === '/api/gift-card/apply') {
    if (publicRateLimited(getIp(req), 'gift-card/apply')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const code = (body.code || '').trim().toUpperCase();
    const cartTotal = Number(body.cartTotal) || 0;
    if (!code) return json(res, 400, { error: 'missing_code' });
    const gc = readGiftCards().find(c => c.code === code && !c.isVoid && c.balance > 0);
    if (!gc) return json(res, 422, { error: 'invalid_gift_card', message: 'Gift card code is invalid, already used, or has no remaining balance.' });
    const discount = cartTotal > 0 ? Math.min(gc.balance, cartTotal) : gc.balance;
    return json(res, 200, { valid: true, code: gc.code, balance: gc.balance, discount });
  }

  // Re-resolve a browser's stored cart against the live catalog. The cart
  // lives in localStorage and can be weeks old, so its prices, stock and
  // availability are all potentially stale by the time it is opened again.
  if (req.method === 'POST' && url.pathname === '/api/cart/validate') {
    if (publicRateLimited(getIp(req), 'cart/validate')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!Array.isArray(body.items)) return json(res, 422, { error: 'invalid_items' });
    try { releaseExpiredReservations(); } catch (err) { console.error('[reservations]', err && err.message); }
    if (body.items.length > 100) return json(res, 422, { error: 'too_many_items' });
    const liveProducts = readProducts();
    const liveServices = readServices();
    const items = body.items.slice(0, 100).map(i => {
      const pid = String(i.id || i.sku || '');
      const variantSku = i._variantSku ? String(i._variantSku) : null;
      const key = String(i.key || '');
      const prod = liveProducts.find(p => p.id === pid && p.status === 'published');
      if (prod) {
        if (prod.variants && prod.variants.length > 0) {
          const variant = variantSku
            ? (prod.variants.find(v => v.sku === variantSku) || prod.variants.find(v => v.name === variantSku))
            : null;
          if (!variant) return { key, available: false, reason: 'variant_unavailable' };
          return {
            key, available: true,
            name: `${prod.name}${variant.name ? ` - ${variant.name}` : ''}`,
            price: Number(variant.price) || 0,
            stock: variant.stock == null ? null : Number(variant.stock) || 0,
            allowBackorder: !!prod.allowBackorder, backorderWeeks: prod.backorderWeeks ?? null, backorderEta: prod.backorderEta || '',
            bulkQty: variant.bulkQty ?? null, bulkPrice: variant.bulkPrice ?? null,
          };
        }
        return {
          key, available: true,
          name: prod.name,
          price: Number(prod.priceAud ?? prod.price) || 0,
          stock: (prod.infiniteStock || prod.stock == null) ? null : Number(prod.stock) || 0,
          allowBackorder: !!prod.allowBackorder, backorderWeeks: prod.backorderWeeks ?? null, backorderEta: prod.backorderEta || '',
          bulkQty: prod.bulkQty ?? null, bulkPrice: prod.bulkPrice ?? null,
        };
      }
      const svc = liveServices.find(x => x.id === pid && x.status === 'published');
      if (svc) return { key, available: true, name: svc.name, price: Number(svc.priceAud) || 0, stock: null, bulkQty: null, bulkPrice: null };
      return { key, available: false, reason: 'not_found' };
    });
    return json(res, 200, { items });
  }

  // Browsers report which products are sitting in their cart so staff can see
  // demand before it becomes an order. Anonymous: an opaque per-browser id and
  // product ids only, no customer identity and nothing about quantities.
  if (req.method === 'POST' && url.pathname === '/api/cart/activity') {
    if (publicRateLimited(getIp(req), 'cart/activity')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const cartId = String(body.cartId || '').slice(0, 40);
    if (!/^[a-zA-Z0-9_-]{8,40}$/.test(cartId)) return json(res, 400, { error: 'invalid_cart_id' });
    const productIds = Array.isArray(body.productIds)
      ? [...new Set(body.productIds.map(x => String(x || '').slice(0, 80)).filter(Boolean))].slice(0, 100)
      : [];
    const carts = readCartActivity().filter(c => c.cartId !== cartId);
    if (productIds.length > 0) carts.push({ cartId, productIds, ts: Date.now() });
    writeCartActivity(carts);
    return json(res, 200, { ok: true });
  }

  // ── Shared carts ─────────────────────────────────────────────────────────────
  if (req.method === 'POST' && url.pathname === '/api/cart/save') {
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!Array.isArray(body.items) || body.items.length === 0) return json(res, 422, { error: 'empty_cart' });
    if (body.items.length > 100) return json(res, 422, { error: 'too_many_items', message: 'A cart can contain at most 100 line items.' });
    const cartProducts = readProducts();
    const cartServices = readServices();
    const items = [];
    // Anything that can't be resolved used to vanish without a word, so a
    // shared cart could arrive short of items with no explanation.
    const dropped = [];
    for (const i of body.items) {
      const pid = String(i.id || i.sku || '');
      const variantSku = i._variantSku ? String(i._variantSku) : null;
      const qty = Math.min(999, Math.max(1, Math.floor(Number(i.qty) || 1)));
      // Resolve price and name authoritatively from catalog
      const prod = cartProducts.find(p => p.id === pid && p.status === 'published');
      if (prod) {
        let price, name;
        if (prod.variants && prod.variants.length > 0) {
          const variant = variantSku
            ? (prod.variants.find(v => v.sku === variantSku) || prod.variants.find(v => v.name === variantSku))
            : prod.variants[0];
          if (!variant) continue; // skip unresolvable variant
          price = Number(variant.price);
          name = `${prod.name}${variant.name ? ` - ${variant.name}` : ''}`;
        } else {
          // Products created through the admin editor store the price under
          // `price`; older records use `priceAud`.
          price = Number(prod.priceAud ?? prod.price);
          name = prod.name;
        }
        if (!price || price <= 0) { dropped.push(i.name || prod.name || pid); continue; }
        items.push({ id: prod.id, sku: variantSku || prod.sku || '', name, price, qty, _variantSku: variantSku || undefined, cond: i.cond || '' });
        continue;
      }
      const svc = cartServices.find(s => s.id === pid && s.status === 'published');
      if (svc) {
        const price = Number(svc.priceAud);
        if (!price || price <= 0) { dropped.push(svc.name || pid); continue; }
        items.push({ id: svc.id, sku: svc.sku || '', name: svc.name, price, qty, cond: i.cond || '' });
        continue;
      }
      dropped.push(i.name || pid);
    }
    if (items.length === 0) return json(res, 422, { error: 'empty_cart' });
    const id = crypto.randomBytes(4).toString('hex');
    const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    const carts = readCarts().filter(c => c.expiresAt > Date.now());
    carts.push({ id, items, expiresAt });
    writeCarts(carts);
    return json(res, 200, { id, dropped });
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/cart/')) {
    if (publicRateLimited(getIp(req), 'cart/get')) return json(res, 429, { error: 'too_many_requests' });
    const id = url.pathname.split('/api/cart/')[1];
    if (!id || !/^[0-9a-f]{8}$/.test(id)) return json(res, 404, { error: 'not_found' });
    const cart = readCarts().find(c => c.id === id && c.expiresAt > Date.now());
    if (!cart) return json(res, 404, { error: 'not_found' });
    return json(res, 200, { items: cart.items });
  }

  // ── Back-in-stock notification requests ──────────────────────────────────────
  if (req.method === 'POST' && url.pathname === '/api/stock-notify') {
    if (publicRateLimited(getIp(req), 'stock-notify')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const email = String(body.email || '').trim().toLowerCase();
    const productId = String(body.productId || '').trim();
    const variantSku = String(body.variantSku || '').trim();
    if (!email || !productId) return json(res, 422, { error: 'missing_fields' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 422, { error: 'invalid_email', message: 'Email address is invalid.' });
    const product = readProducts().find(p => (p.id === productId || p.sku === productId) && p.status === 'published');
    if (!product) return json(res, 404, { error: 'not_found', message: 'Product not found.' });
    const requests = readStockNotify();
    const exists = requests.some(r => r.email === email && r.productId === product.id && (r.variantSku || '') === variantSku && !r.notifiedAt);
    if (!exists) {
      requests.push({
        id: 'sn-' + Date.now(),
        email,
        productId: product.id,
        productName: product.name,
        ...(variantSku ? { variantSku } : {}),
        createdAt: new Date().toISOString(),
      });
      writeStockNotify(requests);
    }
    return json(res, 201, { ok: true });
  }

  // ── Reviews ───────────────────────────────────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/review/context') {
    const orderId = url.searchParams.get('order') || '';
    const token = url.searchParams.get('token') || '';
    if (!orderId || !token) return json(res, 400, { error: 'missing_fields' });
    const order = readOrders().find(o => o.id === orderId && o.warrantyToken && o.warrantyToken === token);
    if (!order) return json(res, 404, { error: 'not_found' });
    return json(res, 200, { ok: true, customerName: order.cust || '', orderId: order.id, products: deriveOrderReviewItems(order) });
  }

  if (req.method === 'POST' && url.pathname === '/api/review/upload-photo') {
    if (publicRateLimited(getIp(req), 'review/upload-photo')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req, 15e6); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const orderId = String(body.orderId || '').trim();
    const token = String(body.token || '').trim();
    if (!orderId || !token) return json(res, 400, { error: 'missing_fields' });
    const order = readOrders().find(o => o.id === orderId && o.warrantyToken && o.warrantyToken === token);
    if (!order) return json(res, 404, { error: 'not_found' });
    try {
      // SVG excluded, see /api/admin/upload for why. No PDFs here: reviews take photos, not documents.
      const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
      const ALLOWED_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);
      const MAX_BYTES = 10 * 1024 * 1024; // 10 MB
      const dataUri = body.data || '';
      const mimeMatch = dataUri.match(/^data:([^;]+);base64,/);
      if (!mimeMatch) return json(res, 400, { error: 'invalid_data_uri' });
      const mime = mimeMatch[1].toLowerCase();
      if (!ALLOWED_MIME.has(mime)) return json(res, 400, { error: 'unsupported_mime_type' });
      const origName = (body.filename || 'photo').replace(/[^a-zA-Z0-9._-]/g, '_');
      const ext = path.extname(origName).toLowerCase();
      if (!ALLOWED_EXT.has(ext)) return json(res, 400, { error: 'unsupported_file_extension' });
      const raw = dataUri.slice(mimeMatch[0].length);
      const buf = Buffer.from(raw, 'base64');
      if (buf.length > MAX_BYTES) return json(res, 400, { error: 'file_too_large' });
      const outBuf = await sharp(buf)
        // Apply the EXIF orientation flag before resizing. Phone cameras store
        // portrait shots as landscape pixels plus an orientation tag; sharp drops
        // that tag on output, so without .rotate() the photo comes out sideways.
        .rotate()
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer();
      const baseName = path.basename(origName, ext);
      const safeFilename = 'review-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + '-' + baseName + '.webp';
      fs.writeFileSync(path.join(__dirname, 'assets/uploads', safeFilename), outBuf);
      return json(res, 200, { url: '/assets/uploads/' + safeFilename });
    } catch { return json(res, 500, { error: 'upload_failed' }); }
  }

  if (req.method === 'POST' && url.pathname === '/api/review/submit') {
    if (publicRateLimited(getIp(req), 'review/submit')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const orderId = String(body.orderId || '').trim();
    const token = String(body.token || '').trim();
    if (!orderId || !token) return json(res, 400, { error: 'missing_fields' });
    const order = readOrders().find(o => o.id === orderId && o.warrantyToken && o.warrantyToken === token);
    if (!order) return json(res, 404, { error: 'not_found' });
    const rating = Math.round(Number(body.rating));
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json(res, 422, { error: 'invalid_rating', message: 'Rating must be between 1 and 5.' });
    const reviewText = String(body.body || '').trim();
    if (!reviewText) return json(res, 422, { error: 'missing_fields', message: 'Please write a few words about your experience.' });
    if (reviewText.length > 2000) return json(res, 422, { error: 'body_too_long', message: 'Review must be 2000 characters or fewer.' });
    const title = String(body.title || '').trim().slice(0, 120);
    const productId = String(body.productId || '').trim();
    let productName = null;
    if (productId) {
      const product = readProducts().find(p => p.id === productId);
      if (!product) return json(res, 422, { error: 'invalid_product', message: 'That product could not be found.' });
      productName = product.name;
    } else if (body.productName) {
      // An order item that isn't a linkable catalog product, keep its name so
      // staff still know which item the review is about.
      productName = String(body.productName).trim().slice(0, 200) || null;
    }
    // Only accept URLs this same endpoint's own upload step could have produced
    // stops the review body from being used to smuggle in arbitrary URLs/markup.
    const photos = Array.isArray(body.photos)
      ? body.photos.filter(p => typeof p === 'string' && /^\/assets\/uploads\/review-[a-zA-Z0-9._-]+\.webp$/.test(p)).slice(0, 5)
      : [];
    const reviews = readReviews();
    reviews.push({
      id: 'rev-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'),
      orderId: order.id,
      customerName: order.cust || '',
      customerEmail: order.email || '',
      productId: productId || null,
      productName,
      photos,
      rating,
      title,
      body: reviewText,
      status: 'pending',
      createdAt: new Date().toISOString(),
    });
    writeReviews(reviews);
    const staffTmpl = emailStaffNewReview({ reviewerName: order.cust, productName, rating });
    sendEmail({ to: getNotifyEmail(), ...staffTmpl });
    return json(res, 201, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/reviews') {
    // With a productId → that product's reviews (product page). Without one →
    // every approved review, for the public all-reviews page.
    const productId = url.searchParams.get('productId') || '';
    const items = readReviews()
      .filter(r => r.status === 'approved' && (productId ? r.productId === productId : true))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map(r => ({ id: r.id, rating: r.rating, title: r.title, body: r.body, photos: r.photos || [], customerName: (r.customerName || '').split(' ')[0] || 'Customer', productName: r.productName || null, createdAt: r.createdAt }));
    return json(res, 200, { items });
  }

  // ── Callout fee estimate (keeps pricing constants server-side) ───────────────
  if (req.method === 'GET' && url.pathname === '/api/callout-fee') {
    const FREE_KM = 10, LOCAL_CAP_KM = 200, HIVAL_THRESHOLD = 10000;
    const FUEL_RATE = 240 / 400, KM_PER_DAY = 480, DAILY_RATE = 150, DAILY_THRESHOLD_KM = 400;
    const lat = parseFloat(url.searchParams.get('lat'));
    const lng = parseFloat(url.searchParams.get('lng'));
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return json(res, 422, { error: 'invalid_coords' });
    const shop = await getShopCoords();
    if (!shop) return json(res, 503, SHOP_LOCATION_UNSET);
    const distKm = Math.round(haversineKm(shop.lat, shop.lng, lat, lng));
    const fuel = distKm > FREE_KM ? distKm * FUEL_RATE : 0;
    const days = distKm > DAILY_THRESHOLD_KM ? Math.ceil(distKm / KM_PER_DAY) : 0;
    const fee = distKm <= FREE_KM ? 0 : Math.round(fuel + days * 2 * DAILY_RATE);
    return json(res, 200, { distKm, fee, days, freeKm: FREE_KM, localCapKm: LOCAL_CAP_KM, hiValThreshold: HIVAL_THRESHOLD, dailyRate: DAILY_RATE });
  }

  // ── Contact quick-message ────────────────────────────────────────────────────
  if (req.method === 'POST' && url.pathname === '/api/quote/request') {
    if (publicRateLimited(getIp(req), 'quote/request')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { name, email, loc, kind, budget, urgency, desc, intakeTermsAccepted } = body || {};
    if (!name || !email || !desc) return json(res, 422, { error: 'missing_fields' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) return json(res, 422, { error: 'invalid_email', message: 'Email address is invalid.' });
    if (String(desc).trim().length > 2000) return json(res, 422, { error: 'description_too_long', message: 'Description must be 2000 characters or fewer.' });
    const quotes = readQuotes();
    const quote = {
      id: 'quot-' + Date.now(),
      name: String(name).trim(),
      email: String(email).trim(),
      loc: String(loc || '').trim(),
      kind: String(kind || '').trim(),
      budget: String(budget || '').trim(),
      urgency: String(urgency || '').trim(),
      description: String(desc).trim(),
      intakeTermsAcceptedAt: intakeTermsAccepted ? new Date().toISOString() : null,
      status: 'new',
      createdAt: new Date().toISOString(),
    };
    quotes.push(quote);
    writeQuotes(quotes);
    const custTmpl = emailQuoteReceived({ quoteId: quote.id, customerName: quote.name, description: quote.description });
    sendEmail({ to: quote.email, ...custTmpl });
    const staffTmpl = emailStaffNewQuote({ quoteId: quote.id, name: quote.name, email: quote.email, description: `[${quote.kind} · ${quote.budget} · ${quote.urgency}] ${quote.description}` });
    sendEmail({ to: getNotifyEmail(), ...staffTmpl });
    return json(res, 201, { ok: true, id: quote.id });
  }

  if (req.method === 'GET' && url.pathname === '/api/availability/slots') {
    const dateParam = (url.searchParams.get('date') || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) return json(res, 422, { error: 'invalid_date' });
    const durationMinutes = Math.max(SLOT_MINUTES, parseInt(url.searchParams.get('durationMinutes'), 10) || SLOT_MINUTES);
    const lat = parseFloat(url.searchParams.get('lat'));
    const lng = parseFloat(url.searchParams.get('lng'));
    let travelMinutesEach = 0;
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      const shop = await getShopCoords();
      if (!shop) return json(res, 503, SHOP_LOCATION_UNSET);
      travelMinutesEach = await getDrivingMinutes(shop.lat, shop.lng, lat, lng);
    }
    const result = computeSlotsForDate(dateParam, { durationMinutes, travelMinutesEach });
    return json(res, 200, { ...result, travelMinutesEach });
  }

  if (req.method === 'POST' && url.pathname === '/api/bookings/request') {
    if (publicRateLimited(getIp(req), 'bookings/request')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { type, name, email, phone, preferredDate, preferredTime, device, address, notes, durationMinutes: rawDuration, lat: rawLat, lng: rawLng, intakeTermsAccepted } = body || {};
    const BOOKING_TYPES = ['dropoff', 'appointment', 'callout'];
    if (!name || !email || !preferredDate) return json(res, 422, { error: 'missing_fields' });
    if (!BOOKING_TYPES.includes(type)) return json(res, 422, { error: 'invalid_type' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) return json(res, 422, { error: 'invalid_email', message: 'Email address is invalid.' });
    if (type === 'callout' && !String(address || '').trim()) return json(res, 422, { error: 'missing_address', message: 'Address is required for an on-site callout.' });
    if (String(notes || '').trim().length > 2000) return json(res, 422, { error: 'notes_too_long', message: 'Notes must be 2000 characters or fewer.' });
    const durationMinutes = Math.max(SLOT_MINUTES, parseInt(rawDuration, 10) || SLOT_MINUTES);
    const lat = parseFloat(rawLat);
    const lng = parseFloat(rawLng);
    let travelMinutesEach = 0;
    if (type === 'callout') {
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return json(res, 422, { error: 'missing_coords', message: 'Could not pin down your address on the map, please re-enter it.' });
      const shop = await getShopCoords();
      if (!shop) return json(res, 503, SHOP_LOCATION_UNSET);
      travelMinutesEach = await getDrivingMinutes(shop.lat, shop.lng, lat, lng);
    }
    const dateStr = String(preferredDate).trim();
    const slotInfo = computeSlotsForDate(dateStr, { durationMinutes, travelMinutesEach });
    if (slotInfo.closed) return json(res, 422, { error: 'date_unavailable', message: 'We are not available on that date - please call us to arrange a booking.' });
    const preferredTimeTrimmed = String(preferredTime || '').trim();
    if (preferredTimeTrimmed && !slotInfo.slots.includes(preferredTimeTrimmed)) {
      return json(res, 422, { error: 'time_unavailable', message: 'That time is no longer available - please pick another slot.' });
    }
    let blockedSlots = [];
    if (preferredTimeTrimmed) {
      const avail = readAvailability();
      blockedSlots = getBlockSlots(avail, dateStr, preferredTimeTrimmed, durationMinutes, travelMinutesEach) || [];
      if (blockedSlots.length) {
        const existing = new Set(avail.blockedSlots[dateStr] || []);
        for (const s of blockedSlots) existing.add(s);
        avail.blockedSlots[dateStr] = Array.from(existing);
        writeAvailability(avail);
      }
    }
    const db = readBookings();
    const booking = {
      id: 'bkg-' + Date.now(),
      type,
      name: String(name).trim(),
      email: String(email).trim(),
      phone: String(phone || '').trim(),
      preferredDate: dateStr,
      preferredTime: preferredTimeTrimmed,
      durationMinutes,
      travelMinutesEach,
      device: String(device || '').trim(),
      address: String(address || '').trim(),
      notes: String(notes || '').trim(),
      blockedSlots,
      // Timestamped here rather than trusting a client-supplied time, this is the
      // record that the customer saw the storage-fee and uncollected-goods terms.
      intakeTermsAcceptedAt: intakeTermsAccepted ? new Date().toISOString() : null,
      status: 'new',
      createdAt: new Date().toISOString(),
    };
    db.bookings.push(booking);
    writeBookings(db);
    return json(res, 201, { ok: true, id: booking.id });
  }

  if (req.method === 'GET' && url.pathname === '/api/warranty/order-lookup') {
    if (publicRateLimited(getIp(req), 'warranty/order-lookup')) return json(res, 429, { error: 'too_many_requests' });
    const tokenParam = (url.searchParams.get('token') || '').trim();
    const emailParam = (url.searchParams.get('email') || '').trim().toLowerCase();
    if (!tokenParam) return json(res, 400, { error: 'missing_token' });
    if (!emailParam) return json(res, 400, { error: 'missing_email' });
    const orders = readOrders();
    // Only match by warrantyToken to prevent enumeration of sequential order IDs.
    const order = orders.find(o => o.warrantyToken === tokenParam);
    // Always compare email regardless of whether order was found (constant-time guard).
    const orderEmail = order ? (order.email || '').toLowerCase() : '';
    const emailMatch = orderEmail && orderEmail === emailParam;
    if (!order || !emailMatch) return json(res, 404, { found: false });
    const expenses = readExpenses().filter(e => e.jobId === order.id);
    return json(res, 200, {
      found: true,
      order: { id: order.id, date: order.date },
      expenses: expenses.map(e => ({ description: e.description, isSecondHand: !!e.isSecondHand, category: e.category || 'parts' })),
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/warranty/register') {
    if (publicRateLimited(getIp(req), 'warranty/register')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { name, email, orderId, receivedDate, expenses, notes } = body || {};
    if (!name || !email || !orderId || !receivedDate) return json(res, 422, { error: 'missing_fields', message: 'Name, email, order ID, and date received are required.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) return json(res, 422, { error: 'invalid_email', message: 'Email address is invalid.' });
    const safeExpenses = Array.isArray(expenses) ? expenses.slice(0, 100).map(e => ({ description: String(e.description || '').trim().slice(0, 200), isSecondHand: !!e.isSecondHand })) : [];
    const submittedAt = new Date().toISOString();
    const regId = 'wrnt-' + Date.now();
    const custTmpl = emailWarrantyConfirmation({ regId, customerName: String(name).trim(), orderId: String(orderId).trim(), receivedDate: String(receivedDate).trim(), submittedAt, expenses: safeExpenses });
    sendEmail({ to: String(email).trim(), ...custTmpl });
    const staffTmpl = emailStaffWarrantyRegistration({ regId, name: String(name).trim(), email: String(email).trim(), orderId: String(orderId).trim(), receivedDate: String(receivedDate).trim(), submittedAt, expenses: safeExpenses, notes: String(notes || '').trim() });
    sendEmail({ to: getNotifyEmail(), ...staffTmpl });
    return json(res, 201, { ok: true, id: regId });
  }

  if (req.method === 'POST' && url.pathname === '/api/contact/quick-message') {
    if (publicRateLimited(getIp(req), 'contact/quick-message')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const name = String(body?.name ?? '').trim().slice(0, 120);
    const email = String(body?.email ?? '').trim().slice(0, 200);
    const msg = String(body?.msg ?? '').trim().slice(0, 20000);
    if (!name || !email || !msg) return json(res, 422, { error: 'missing_fields' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 422, { error: 'invalid_email', message: 'Email address is invalid.' });
    const saved = await withFileLock(CONTACT_MESSAGES_LOCK, async () => {
      const messages = readContactMessages();
      const rec = {
        id: 'msg-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex'),
        name, email, msg, source: body?.source === 'chat' ? 'chat' : 'contact',
        status: 'new', createdAt: new Date().toISOString(), emailStatus: 'pending',
      };
      messages.push(rec);
      writeContactMessages(messages);
      return rec;
    });
    sendEmail({ to: getNotifyEmail(), replyTo: email, ...emailStaffContactMessage({ name, email, msg }) })
      .then(ok => recordEmailOutcome(CONTACT_MESSAGES_LOCK, readContactMessages, writeContactMessages, saved.id, ok));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/settings') {
    const s = readSettings();
    const stripeIntegration = (s.integrations || []).find(r => r[0] === 'Stripe');
    const stripePublishableKey = (stripeIntegration && stripeIntegration[3] && stripeIntegration[3].publishableKey) || STRIPE_PUBLISHABLE_KEY || '';
    // Resolved (defaults merged, placeholders filled) so the SPA renders exactly
    // what the server-rendered shell does. Admin edits the raw values through
    // GET /api/admin/settings instead.
    return json(res, 200, { siteContent: getSiteContent(), stripePublishableKey });
  }


  // Inject per-route OG tags for social crawlers (Facebook, Slack, iMessage, etc.)
  if (req.method === 'GET') {
    const og = resolveOgTags(url.pathname);
    if (og) return serveIndexWithOg(req, res, og, url.pathname);
  }

  // ── Universal customer auth (same endpoints on every server) ─────────────────
  if (req.method === 'GET'  && url.pathname === '/api/auth/me')       return handleCustomerMe(req, res);
  if (req.method === 'POST' && url.pathname === '/api/auth/register') return handleCustomerRegister(req, res);
  if (req.method === 'POST' && url.pathname === '/api/auth/login')    return handleCustomerLogin(req, res);
  if (req.method === 'POST' && url.pathname === '/api/auth/logout')   return handleCustomerLogout(req, res);

  // ── Rewards: return balance for already-logged-in portal session ─────────────
  if (req.method === 'GET' && url.pathname === '/api/rewards/me') {
    const session = getPortalSession(req);
    if (!session) return json(res, 200, { loggedIn: false });
    const db = readRewards();
    const entry = db.entries.find(e => e.userId === session.id);
    const points = entry ? entry.points : 0;
    const scEntry = readStoreCredits().entries.find(e => e.userId === session.id);
    const storeCredit = scEntry ? scEntry.balance : 0;
    const token = randomId();
    for (const [k, v] of rewardsTokens) { if (v.expiresAt < Date.now()) rewardsTokens.delete(k); }
    rewardsTokens.set(token, { email: '', userId: session.id, points, storeCredit, expiresAt: Date.now() + 30 * 60 * 1000 });
    return json(res, 200, { loggedIn: true, points, storeCredit, token, displayName: session.displayName || session.username });
  }

  // ── Rewards: verify account credentials and return points balance + token ────
  if (req.method === 'POST' && url.pathname === '/api/rewards/lookup') {
    if (publicRateLimited(getIp(req), 'register')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) return json(res, 422, { error: 'missing_fields', message: 'Email and password are required.' });
    const usersDb = readUsers();
    const user = usersDb.find(u => String(u.email || '').toLowerCase() === email);
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return json(res, 401, { error: 'invalid_credentials', message: 'Email or password is incorrect.' });
    }
    const db = readRewards();
    const entry = db.entries.find(e => e.userId === user.id);
    const points = entry ? entry.points : 0;
    const scEntry = readStoreCredits().entries.find(e => e.userId === user.id);
    const storeCredit = scEntry ? scEntry.balance : 0;
    const token = randomId();
    for (const [k, v] of rewardsTokens) { if (v.expiresAt < Date.now()) rewardsTokens.delete(k); }
    rewardsTokens.set(token, { email, userId: user.id, points, storeCredit, expiresAt: Date.now() + 30 * 60 * 1000 });
    setCustomerSessionCookies(res, user, req);
    return json(res, 200, { ok: true, points, storeCredit, token, displayName: user.displayName || user.username });
  }

  // GET /api/thumb?src=/assets/uploads/...&w=N, resized image cache
  if (req.method === 'GET' && url.pathname === '/api/thumb') {
    const src = url.searchParams.get('src') || '';
    const w = Math.min(Math.max(parseInt(url.searchParams.get('w') || '600', 10), 32), 1200);
    // Optional per-image quality (clamped). Larger LCP images (e.g. the hero)
    // request a higher quality so they don't look soft after downscaling.
    const qParam = parseInt(url.searchParams.get('q') || '', 10);
    if (!src.startsWith('/assets/uploads/') || src.includes('..') || src.includes('\0')) {
      return json(res, 400, { error: 'invalid_src' });
    }
    const srcPath = path.join(__dirname, src.replace(/^\//, ''));
    const uploadsDir = path.resolve(path.join(__dirname, 'assets/uploads'));
    if (!path.resolve(srcPath).startsWith(uploadsDir + path.sep)) return json(res, 403, { error: 'forbidden' });
    const thumbsDir = path.join(__dirname, 'assets/uploads/.thumbs');
    try { fs.mkdirSync(thumbsDir, { recursive: true }); } catch {}
    const baseName = path.basename(src, path.extname(src));
    const THUMB_QUALITY = Number.isFinite(qParam) ? Math.min(Math.max(qParam, 40), 90) : 55;
    // Quality is part of the cache key so tuning it regenerates variants
    // instead of serving stale higher-weight files.
    const thumbPath = path.join(thumbsDir, `${baseName}-w${w}-q${THUMB_QUALITY}.webp`);
    const serveThumb = (buf) => {
      res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable', 'Expires': new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString(), 'X-Content-Type-Options': 'nosniff', 'Vary': 'Accept-Encoding' });
      res.end(buf);
    };
    try {
      if (fs.existsSync(thumbPath)) return serveThumb(fs.readFileSync(thumbPath));
      const buf = fs.readFileSync(srcPath);
      const thumb = await sharp(buf).rotate().resize({ width: w, withoutEnlargement: true }).webp({ quality: THUMB_QUALITY }).toBuffer();
      try { fs.writeFileSync(thumbPath, thumb); } catch {}
      serveThumb(thumb);
    } catch (thumbErr) {
      console.error('[thumb] failed:', src, thumbErr.message || thumbErr);
      try {
        const fallback = fs.readFileSync(srcPath);
        res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=60' });
        res.end(fallback);
      } catch { return json(res, 500, { error: 'thumb_failed' }); }
    }
  }

  if (req.method === 'POST' && url.pathname === '/api/ai-chat') {
    // Proxy to AI gateway (adds RAG, queue, rate limiting)
    const rawBody = await new Promise((resolve, reject) => {
      let b = ''; req.on('data', c => b += c); req.on('end', () => resolve(b)); req.on('error', reject);
    });
    await new Promise((resolve) => {
      const proxyReq = http.request({ hostname: '127.0.0.1', port: AI_GATEWAY_PORT, path: '/api/public-chat', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(rawBody), 'X-Forwarded-For': getIp(req) }, timeout: 120000 }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        proxyRes.pipe(res);
        proxyRes.on('end', resolve);
        proxyRes.on('error', resolve);
      });
      proxyReq.on('error', () => { if (!res.headersSent) json(res, 503, { error: 'ai_unavailable', message: 'AI service is currently offline.' }); resolve(); });
      proxyReq.on('timeout', () => { proxyReq.destroy(); if (!res.headersSent) json(res, 504, { error: 'ai_timeout', message: 'AI took too long to respond. Please try again.' }); resolve(); });
      proxyReq.write(rawBody); proxyReq.end();
    });
    return;
  }

  return serveStatic(req, res, url.pathname, '/dist/index.html', MAIN_SPA_ROUTES);
  } catch (err) {
    console.error('[mainServer] unhandled error:', err);
    if (!res.headersSent) json(res, 500, { error: 'server_error', message: 'An unexpected error occurred.' });
  }
});

// ── Discourse redirect server (8081) ─────────────────────────────────────────
// Redirects discourse.outbackelectronics.com.au → forum.outbackelectronics.com.au

const discourseRedirectServer = http.createServer((req, res) => {
  const target = FORUM_PUBLIC_URL + (req.url || '/');
  res.writeHead(301, { Location: target });
  res.end();
});

// ── Admin server (8082) ───────────────────────────────────────────────────────

const adminServer = http.createServer(async (req, res) => {
  try {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // Keep the admin dashboard out of search engines entirely.
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');

  if (url.pathname === '/robots.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('User-agent: *\nDisallow: /\n');
  }

  if (req.method === 'GET' && url.pathname === '/api/csrf-token') {
    const token = ensureCsrfCookie(req, res);
    return json(res, 200, { token });
  }

  if (req.method === 'GET' && url.pathname === '/api/shop-info') {
    const { shop, flags } = readSettings();
    return json(res, 200, { shop, flags: flags || {}, siteUrl: getSiteUrl(), portalUrl: getPortalUrl() });
  }

  if (['POST', 'PATCH', 'DELETE'].includes(req.method)) {
    // Login is pre-auth; CSRF provides no meaningful protection (attacker must
    // know the password anyway) and requiring it is fragile on first visit
    // before a CSRF cookie has been issued.
    if (url.pathname !== '/api/admin/login' && !verifyCsrf(req, res)) return;
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/login') {
    const ip = getIp(req);
    if (!isIpAllowed(ip)) return json(res, 403, { error: 'forbidden' });
    const entry = loginAttempts.get(ip);
    if (isLocked(ip)) {
      const retryAfterSec = Math.ceil((entry.lockedUntil - now()) / 1000);
      res.setHeader('Retry-After', retryAfterSec);
      return json(res, 429, { error: 'locked_out', retryAfterSec });
    }
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const suppliedPass = typeof body.password === 'string' ? body.password : '';
    const adminPassOk = getAdminPasswordHash() !== null &&
      body.username === getAdminUsername() &&
      verifyPassword(suppliedPass, getAdminPasswordHash());
    if (adminPassOk) {
      clearFailures(ip);
      const sid = randomId();
      sessions.set(sid, { username: body.username, role: 'owner', createdAt: now(), expiresAt: now() + SESSION_TTL_MS });
      saveSessionsToDisk(SESSIONS_DB_PATH, sessions);
      res.setHeader('Set-Cookie', sessionCookie('oe_admin_session', sid, Math.floor(SESSION_TTL_MS / 1000), req));
      return json(res, 200, { ok: true });
    }
    const staffData = readStaff();
    const member = staffData.members.find(m => m.status === 'active' && m.pinHash &&
      m.name.toLowerCase() === (body.username || '').toLowerCase()
    );
    if (!member || !verifyPassword(body.pin || '', member.pinHash)) {
      trackFailure(ip);
      return json(res, 401, { error: 'invalid_credentials' });
    }
    if ((ROLE_LEVELS[member.role] ?? 0) < 1) {
      return json(res, 403, { error: 'account_inactive', message: 'Your account does not have dashboard access.' });
    }
    clearFailures(ip);
    const sid = randomId();
    sessions.set(sid, { username: member.name, role: member.role || 'staff', staffId: member.id, createdAt: now(), expiresAt: now() + SESSION_TTL_MS });
    saveSessionsToDisk(SESSIONS_DB_PATH, sessions);
    res.setHeader('Set-Cookie', sessionCookie('oe_admin_session', sid, Math.floor(SESSION_TTL_MS / 1000), req));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/logout') {
    const session = requireRole(req, res, 'staff');
    if (!session) return;
    sessions.delete(session.sid);
    saveSessionsToDisk(SESSIONS_DB_PATH, sessions);
    res.setHeader('Set-Cookie', sessionCookie('oe_admin_session', '', 0, req));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/session') {
    const session = getSession(req);
    if (!session) return json(res, 401, { authenticated: false });
    return json(res, 200, { authenticated: true, username: session.username, role: session.role, staffId: session.staffId || null });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/catalog') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    try { releaseExpiredReservations(); } catch (err) { console.error('[reservations]', err && err.message); }
    const catalog = readCatalog();
    const cartCounts = cartCountsByProduct();
    catalog.products = catalog.products.map(p => ({ ...p, _inCarts: cartCounts[p.id] || 0 }));
    if (session.role === 'seller') {
      // Sellers only see their own products, with sellerPrice shown as the editable price
      const sellerProducts = catalog.products
        .filter(p => p.createdBy === session.staffId)
        .map(p => ({ ...p, priceAud: p.sellerPrice != null ? p.sellerPrice : p.priceAud }));
      return json(res, 200, { products: sellerProducts, services: [] });
    }
    return json(res, 200, catalog);
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/catalog/products/status') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const status = body.status === 'published' ? 'published' : 'draft';
    const products = readProducts().map(item => ({ ...item, status }));
    writeProducts(products);
    return json(res, 200, { ok: true, items: products });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/catalog/services/status') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const status = body.status === 'published' ? 'published' : 'draft';
    const services = readServices().map(item => ({ ...item, status }));
    writeServices(services);
    return json(res, 200, { ok: true, items: services });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/gift-cards') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readGiftCards() });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/gift-cards/void') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const code = (body.code || '').trim().toUpperCase();
    if (!code) return json(res, 400, { error: 'missing_code' });
    const gcList = readGiftCards();
    const gc = gcList.find(c => c.code === code);
    if (!gc) return json(res, 404, { error: 'not_found' });
    gc.isVoid = true;
    writeGiftCards(gcList);
    auditAdminAction({ req, session, action: 'gift-card.void', result: { status: 'ok', changed: { code } } });
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/gift-cards/issue') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const balance = Number(body.balance);
    const recipientEmail = (body.recipientEmail || '').trim();
    const note = (body.note || '').trim();
    if (!balance || balance <= 0) return json(res, 422, { error: 'invalid_balance' });
    const card = {
      code: generateGiftCardCode(),
      balance,
      originalBalance: balance,
      orderId: note || 'manual',
      recipientEmail,
      issuedAt: new Date().toISOString(),
      redemptions: [],
      isVoid: false,
    };
    const gcList = readGiftCards();
    gcList.push(card);
    writeGiftCards(gcList);
    if (recipientEmail) {
      const tmpl = emailGiftCard({ code: card.code, balance: card.originalBalance, customerName: '' });
      sendEmail({ to: recipientEmail, ...tmpl });
    }
    auditAdminAction({ req, session, action: 'gift-card.issue', result: { status: 'ok', changed: { code: card.code, balance, recipientEmail } } });
    return json(res, 201, { ok: true, card });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/gift-cards/denominations') {
    const session = requireAdmin(req, res); if (!session) return;
    return json(res, 200, { items: readDenominations() });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/gift-cards/denominations/save') {
    const session = requireAdmin(req, res); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { id, name, priceAud, description, status, imageUrl } = body || {};
    if (!id) return json(res, 422, { error: 'id_required' });
    const denoms = readDenominations();
    const idx = denoms.findIndex(d => d.id === id);
    const updated = { id, name: name || '', priceAud: Number(priceAud) || 0, description: description || '', status: status === 'published' ? 'published' : 'draft', imageUrl: imageUrl || '' };
    if (idx >= 0) denoms[idx] = updated; else denoms.push(updated);
    writeDenominations(denoms);
    return json(res, 200, { ok: true, item: updated });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/gift-cards/denominations/delete') {
    const session = requireAdmin(req, res); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { id } = body || {};
    if (!id) return json(res, 422, { error: 'id_required' });
    const denoms = readDenominations().filter(d => d.id !== id);
    writeDenominations(denoms);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/orders') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const quotes = readQuotes();
    const items = readOrders().map(o => hydrateOrder(o, quotes));
    return json(res, 200, { items });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/analytics') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    // Range: default last 30 days; supports ?days=N
    const days = Math.min(Math.max(parseInt(url.searchParams.get('days') || '30', 10) || 30, 1), 365);
    const since = Date.now() - days * 24 * 60 * 60 * 1000;
    const events = _analyticsEvents.filter(e => e.ts >= since && e.type === 'pageview');

    // Daily page views
    const dailyMap = {};
    for (const e of events) {
      const d = new Date(e.ts);
      const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      dailyMap[key] = (dailyMap[key] || 0) + 1;
    }
    const daily = Object.entries(dailyMap).sort(([a],[b]) => a < b ? -1 : 1).map(([date, views]) => ({ date, views }));

    // Top pages
    const pageMap = {};
    for (const e of events) {
      const p = e.page || '/';
      pageMap[p] = (pageMap[p] || 0) + 1;
    }
    const topPages = Object.entries(pageMap).sort(([,a],[,b]) => b - a).slice(0, 20).map(([page, views]) => ({ page, views }));

    // Top referrers
    const refMap = {};
    for (const e of events) {
      if (!e.referrer) continue;
      let host = e.referrer;
      try { host = new URL(e.referrer).hostname.replace(/^www\./, ''); } catch {}
      refMap[host] = (refMap[host] || 0) + 1;
    }
    const topReferrers = Object.entries(refMap).sort(([,a],[,b]) => b - a).slice(0, 10).map(([referrer, views]) => ({ referrer, views }));

    // Device breakdown via UA
    let mobile = 0, tablet = 0, desktop = 0;
    for (const e of events) {
      const ua = e.ua || '';
      if (/tablet|ipad/i.test(ua)) tablet++;
      else if (/mobile|android|iphone/i.test(ua)) mobile++;
      else desktop++;
    }

    const totalViews = events.length;
    // Unique IPs as a proxy for unique visitors
    const uniqueIps = new Set(events.map(e => e.ip)).size;

    return json(res, 200, { days, totalViews, uniqueVisitors: uniqueIps, daily, topPages, topReferrers, devices: { mobile, tablet, desktop } });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/audit-log') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const limit = Math.min(500, Math.max(1, parseInt(url.searchParams.get('limit') || '200')));
    const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0'));
    let lines = [];
    try {
      const raw = fs.readFileSync(ADMIN_AUDIT_LOG_PATH, 'utf8');
      lines = raw.split('\n').filter(Boolean);
    } catch { /* file may not exist yet */ }
    lines.reverse();
    const total = lines.length;
    const page = lines.slice(offset, offset + limit).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    return json(res, 200, { total, offset, limit, entries: page });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/metrics') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { ...buildAdminMetrics(), missingShopFields: missingShopFields() });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/customers') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const customers = readCustomers();
    const allOrders  = readOrders();
    const allRepairs = flatRepairs();
    const allQuotes  = readQuotes();
    function custMatches(cust, j) {
      const ce = (cust.email||'').toLowerCase().trim();
      const cp = normalisePhone(cust.phone||'');
      const cn = (cust.name||'').toLowerCase().trim();
      if (ce && ce === (j.email||'').toLowerCase().trim()) return true;
      if (cp && cp === normalisePhone(j.phone||j.mobile||'')) return true;
      if (cn && cn === (j.cust||j.name||j.customer||j.customerName||'').toLowerCase().trim()) return true;
      return (cust.manualLinks||[]).some(l => l === j.id || l === j.ref);
    }
    const items = customers.map(c => {
      const orders  = allOrders.filter(o => custMatches(c, o));
      const repairs = allRepairs.filter(r => custMatches(c, r));
      const spent   = orders.reduce((s, o) => s + (parseFloat(o.total)||0), 0)
                    + repairs.reduce((s, r) => s + (parseFloat(r.total||r.cost||0)||0), 0);
      const lastDate = [
        ...orders.map(o => parseAuDateStr(o.createdAt||o.date||'')),
        ...repairs.map(r => parseAuDateStr(r.createdAt||r.date||'')),
      ].filter(Boolean).reduce((best, d) => (!best || d > best) ? d : best, null);
      const last = lastDate ? lastDate.toISOString().slice(0,10) : (c.last||'');
      return { ...c, orders: orders.length + repairs.length, spent: Math.round(spent * 100) / 100, last };
    });
    return json(res, 200, { items });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/repairs') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, readRepairs());
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/repairs/next-id') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { id: nextRepairId(readRepairs()) });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/quotes') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    // Quotes saved before every quote kept a creation date show the one in
    // their id (quot-<milliseconds>) rather than no date at all.
    const items = readQuotes().map(q => {
      if (q.createdAt) return q;
      const m = /^quot-(\d{13})$/.exec(String(q.id || ''));
      return m ? { ...q, createdAt: new Date(Number(m[1])).toISOString() } : q;
    });
    return json(res, 200, { items });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/safety-notices') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readSafetyNotices() });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/device-certificates') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, {
      items: readDeviceCerts(),
      checks: DEVICE_CERT_CHECKS.map(([key, label, desc]) => ({ key, label, desc })),
      results: DEVICE_CERT_RESULTS, outcomes: DEVICE_CERT_OUTCOMES,
      signatureOnFile: !!staffSignaturePath(session.staffId),
    });
  }
  // ── Second-hand purchase declarations ─────────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/purchase-declarations') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readPurchaseDecls(), idTypes: PURCHASE_ID_TYPES, signatureOnFile: !!staffSignaturePath(session.staffId) });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/purchase-declarations/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req, 2e6); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const clean = cleanPurchaseDecl(body);
    if (!clean.sellerName) return json(res, 422, { error: 'seller_required', message: "Enter the seller's name." });
    if (!clean.items.length) return json(res, 422, { error: 'items_required', message: 'Add at least one item.' });
    const result = await withFileLock(PURCHASE_DECLS_LOCK, async () => {
      const list = readPurchaseDecls();
      const existing = body.id ? list.find(d => d.id === body.id) : null;
      if (body.id && !existing) return { status: 404, error: 'not_found', message: 'That declaration no longer exists.' };
      let decl;
      if (existing) {
        // Once the seller has signed, their details, the purchase details and
        // the declaration are locked. The item list can still be corrected
        // (e.g. an "assorted box" itemised into what was really in it); the
        // list as signed stays in the signature record and is printed too.
        const signed = signRequestStatus(currentSignRequest('purchase', existing.id)) === 'signed';
        if (signed) {
          const itemsKey = list => JSON.stringify((list || []).map(it => [it.description, it.qty, it.serial, it.condition]));
          const itemsChanged = itemsKey(clean.items) !== itemsKey(existing.items);
          decl = { ...existing, internalNotes: clean.internalNotes, items: clean.items };
          if (itemsChanged) { decl.itemsEditedAt = new Date().toISOString(); decl.itemsEditedBy = session.username; }
        } else {
          decl = { ...existing, ...clean };
        }
        decl.updatedAt = new Date().toISOString();
        list[list.indexOf(existing)] = decl;
      } else {
        decl = { id: nextPurchaseDeclId(list), ...clean, laterIdentifiers: [], createdAt: new Date().toISOString(), createdBy: session.username, staffId: session.staffId || null };
        list.push(decl);
      }
      writePurchaseDecls(list);
      return { decl };
    });
    if (result.error) return json(res, result.status, { error: result.error, message: result.message });
    auditAdminAction({ req, session, action: 'purchase-declaration.save', result: { status: 'ok', changed: { id: result.decl.id } } });
    return json(res, 200, { ok: true, item: result.decl });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/purchase-declarations/add-identifier') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const serial = String(body.serial || '').trim().slice(0, 200);
    const model = String(body.model || '').trim().slice(0, 200);
    if (!serial && !model) return json(res, 422, { error: 'details_required', message: 'Enter the model, the serial number or IMEI, or both.' });
    const result = await withFileLock(PURCHASE_DECLS_LOCK, async () => {
      const list = readPurchaseDecls();
      const decl = list.find(d => d.id === body.id);
      if (!decl) return { status: 404, error: 'not_found', message: 'That declaration no longer exists.' };
      const item = (decl.items || []).find(it => it.id === body.itemId);
      if (!item) return { status: 422, error: 'item_required', message: 'Pick which item it belongs to.' };
      decl.laterIdentifiers = [...(decl.laterIdentifiers || []), { itemId: item.id, description: item.description, model, serial, recordedAt: new Date().toISOString(), recordedBy: session.username }];
      writePurchaseDecls(list);
      return { decl };
    });
    if (result.error) return json(res, result.status, { error: result.error, message: result.message });
    auditAdminAction({ req, session, action: 'purchase-declaration.add-identifier', result: { status: 'ok', changed: { id: body.id, model, serial } } });
    return json(res, 200, { ok: true, item: result.decl });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/purchase-declarations/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    await withFileLock(PURCHASE_DECLS_LOCK, async () => { writePurchaseDecls(readPurchaseDecls().filter(d => d.id !== body.id)); });
    auditAdminAction({ req, session, action: 'purchase-declaration.delete', result: { status: 'ok', changed: { id: body.id } } });
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/purchase-declarations/pdf') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req, 2e6); } catch { return json(res, 400, { error: 'invalid_json' }); }
    let pdf;
    if (body.id && readPurchaseDecls().some(d => d.id === body.id)) pdf = await savedDocPdf('purchase', body.id);
    else {
      // An unsaved form prints as a draft with the viewer's own signature.
      const { shop } = readSettings();
      const draft = { ...cleanPurchaseDecl(body), id: '', createdBy: session.username, createdAt: new Date().toISOString() };
      const sigPath = staffSignaturePath(session.staffId);
      pdf = { buffer: await buildPurchaseDeclPdf(draft, shop, sigPath ? await signatureForPdf(sigPath) : null, null), filename: 'purchase-declaration-draft.pdf' };
    }
    if (!pdf) return json(res, 404, { error: 'not_found' });
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${pdf.filename}"`, 'Content-Length': pdf.buffer.length, 'X-Content-Type-Options': 'nosniff' });
    res.end(pdf.buffer);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/device-loans') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const data = readDeviceLoans();
    // Whether the person viewing has a saved signature, since a loan agreement
    // only prints with one.
    return json(res, 200, { ...data, signatureOnFile: !!staffSignaturePath(session.staffId) });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/safety-notices/next-id') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    return json(res, 200, { id: nextSafetyNoticeId(readSafetyNotices()) });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/hdd-reports') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readHddReports() });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/hdd-reports/next-id') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { id: nextHddReportId(readHddReports()) });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/hdd-reports/parse-smart') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    try {
      const fields = parseSmartctlJson(body.output || '');
      return json(res, 200, { ok: true, fields });
    } catch (e) {
      return json(res, 400, { error: 'parse_failed', message: e.userMessage || null });
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/reviews') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readReviews() });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/ewaste') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readEwaste() });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/sellers') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readSellers() });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/groups') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readGroups() });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/upload') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    let body; try { body = await readJson(req, 15e6); } catch { return json(res, 400, { error: 'invalid_json' }); }
    try {
      // SVG is excluded: SVGs can contain <script> tags and would be served with
      // image/svg+xml MIME, enabling stored XSS from the site's own origin.
      const ALLOWED_MIME = new Set([
        'image/jpeg', 'image/png', 'image/gif', 'image/webp',
        'application/pdf',
      ]);
      const ALLOWED_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf']);
      const MAX_BYTES = 10 * 1024 * 1024; // 10 MB

      const dataUri = body.data || '';
      const mimeMatch = dataUri.match(/^data:([^;]+);base64,/);
      if (!mimeMatch) return json(res, 400, { error: 'invalid_data_uri' });
      const mime = mimeMatch[1].toLowerCase();
      if (!ALLOWED_MIME.has(mime)) return json(res, 400, { error: 'unsupported_mime_type' });

      const origName = (body.filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_');
      const ext = path.extname(origName).toLowerCase();
      if (!ALLOWED_EXT.has(ext)) return json(res, 400, { error: 'unsupported_file_extension' });

      const raw = dataUri.slice(mimeMatch[0].length);
      const buf = Buffer.from(raw, 'base64');
      if (buf.length > MAX_BYTES) return json(res, 400, { error: 'file_too_large' });

      const RASTER_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
      let outBuf = buf;
      let outExt = ext;
      if (RASTER_MIME.has(mime)) {
        outExt = '.webp';
        outBuf = await sharp(buf)
          // Bake in the EXIF orientation before resizing, sharp strips the tag on
          // output, so a portrait phone photo would otherwise be saved sideways.
          .rotate()
          .resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 82 })
          .toBuffer();
      }

      const baseName = path.basename(origName, ext);
      const safeFilename = Date.now() + '-' + baseName + outExt;
      fs.writeFileSync(path.join(__dirname, 'assets/uploads', safeFilename), outBuf);
      return json(res, 200, { url: '/assets/uploads/' + safeFilename });
    } catch { return json(res, 500, { error: 'upload_failed' }); }
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/staff/signature') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    if (!session.staffId) return json(res, 400, { error: 'no_staff_record' });
    let body; try { body = await readJson(req, 15e6); } catch { return json(res, 400, { error: 'invalid_json' }); }
    try {
      const RASTER_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
      const MAX_BYTES = 5 * 1024 * 1024; // 5 MB, a signature is a small image
      const dataUri = body.data || '';
      const mimeMatch = dataUri.match(/^data:([^;]+);base64,/);
      if (!mimeMatch) return json(res, 400, { error: 'invalid_data_uri' });
      const mime = mimeMatch[1].toLowerCase();
      if (!RASTER_MIME.has(mime)) return json(res, 400, { error: 'unsupported_mime_type' });
      const raw = dataUri.slice(mimeMatch[0].length);
      const buf = Buffer.from(raw, 'base64');
      if (buf.length > MAX_BYTES) return json(res, 400, { error: 'file_too_large' });

      // Kept as PNG (not converted to WebP like the general upload endpoint), pdfkit
      // can only embed JPEG/PNG in the certificate PDF, and PNG preserves the
      // transparent background a signature stamp needs to look right on the page.
      const outBuf = await sharp(buf)
        .rotate()
        .resize({ width: 600, height: 240, fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer();

      // Filename is derived entirely from the authenticated session, a tech can only
      // ever overwrite their own signature file, never anyone else's, by construction.
      const signaturesDir = path.join(__dirname, 'assets/signatures');
      fs.mkdirSync(signaturesDir, { recursive: true });
      fs.writeFileSync(path.join(signaturesDir, `${session.staffId}.png`), outBuf);
      return json(res, 200, { url: `/assets/signatures/${session.staffId}.png` });
    } catch (err) {
      console.error('[staff/signature] upload failed →', err && err.message, err && err.stack);
      return json(res, 500, { error: 'upload_failed' });
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/staff/signature/delete') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    if (!session.staffId) return json(res, 400, { error: 'no_staff_record' });
    try { fs.unlinkSync(path.join(__dirname, 'assets/signatures', `${session.staffId}.png`)); } catch {}
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/upload/delete') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const filename = body.filename || '';
    if (path.basename(filename) !== filename || filename.includes('\0')) {
      return json(res, 400, { error: 'invalid_filename' });
    }
    const target = path.join(__dirname, 'assets/uploads', filename);
    const uploadsDir = path.resolve(path.join(__dirname, 'assets/uploads'));
    if (!path.resolve(target).startsWith(uploadsDir + path.sep) && path.resolve(target) !== uploadsDir) {
      return json(res, 400, { error: 'invalid_filename' });
    }
    try { fs.unlinkSync(target); } catch {}
    return json(res, 200, { ok: true });
  }

  // ---- Software binary file upload (chunked, supports up to 10 GB) ----------
  // Allowed extensions/MIME for software files (shared by chunk + finalize)
  const SW_ALLOWED_EXT = new Set([
    '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z',
    '.tar.gz', '.tar.bz2', '.tar.xz', '.tar.zst',
    '.iso', '.img',
    '.apk', '.aab',
    '.exe', '.msi',
    '.deb', '.rpm',
    '.dmg', '.pkg',
    '.appimage', '.run', '.sh',
    '.tar',
  ]);
  // uploadId must be safe to use as a directory name
  const validUploadId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(id);
  const swChunksRoot = path.join(__dirname, 'assets/uploads/software/.chunks');

  // GET /api/admin/software  - list all software items (admin)
  // GET /api/admin/software/list, same, used by membership access picker
  if (req.method === 'GET' && (url.pathname === '/api/admin/software' || url.pathname === '/api/admin/software/list')) {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, { items: readSoftware() });
  }

  // POST /api/admin/software/upload/chunk
  // Body: { uploadId, chunkIndex, totalChunks, filename, data (base64 data-URI of slice) }
  // Each chunk is up to 20 MB raw → ~27 MB base64. readJson cap: 30 MB.
  if (req.method === 'POST' && url.pathname === '/api/admin/software/upload/chunk') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req, 30e6); } catch { return json(res, 400, { error: 'invalid_json' }); }
    try {
      const { uploadId, chunkIndex, totalChunks, filename, data } = body;
      if (!validUploadId(uploadId)) return json(res, 400, { error: 'invalid_upload_id' });
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0) return json(res, 400, { error: 'invalid_chunk_index' });
      if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 550) return json(res, 400, { error: 'invalid_total_chunks' }); // 550 × 20 MB ≈ 11 GB max
      const origName = (filename || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
      const ext = origName.includes('.tar.') ? '.' + origName.split('.').slice(-2).join('.') : path.extname(origName).toLowerCase();
      if (!SW_ALLOWED_EXT.has(ext)) return json(res, 400, { error: 'unsupported_file_type' });

      const dataUri = data || '';
      const mimeMatch = dataUri.match(/^data:([^;]+);base64,/);
      if (!mimeMatch) return json(res, 400, { error: 'invalid_data_uri' });
      const raw = dataUri.slice(mimeMatch[0].length);
      const buf = Buffer.from(raw, 'base64');
      if (buf.length > 21 * 1024 * 1024) return json(res, 400, { error: 'chunk_too_large' });

      const chunkDir = path.join(swChunksRoot, uploadId);
      fs.mkdirSync(chunkDir, { recursive: true });
      fs.writeFileSync(path.join(chunkDir, String(chunkIndex).padStart(6, '0')), buf);
      return json(res, 200, { ok: true, chunk: chunkIndex });
    } catch (e) { return json(res, 500, { error: 'chunk_failed', detail: e?.message }); }
  }

  // POST /api/admin/software/upload/finalize
  // Body: { uploadId, filename, totalChunks }
  // Assembles chunks → assets/uploads/software/{timestamp}-{filename}
  if (req.method === 'POST' && url.pathname === '/api/admin/software/upload/finalize') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    try {
      const { uploadId, filename, totalChunks } = body;
      if (!validUploadId(uploadId)) return json(res, 400, { error: 'invalid_upload_id' });
      if (!Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 550) return json(res, 400, { error: 'invalid_total_chunks' });
      const origName = (filename || 'file').replace(/[^a-zA-Z0-9._-]/g, '_');
      const ext = origName.includes('.tar.') ? '.' + origName.split('.').slice(-2).join('.') : path.extname(origName).toLowerCase();
      if (!SW_ALLOWED_EXT.has(ext)) return json(res, 400, { error: 'unsupported_file_type' });

      const chunkDir = path.join(swChunksRoot, uploadId);
      // Verify all chunks are present and measure total size
      let totalSize = 0;
      for (let i = 0; i < totalChunks; i++) {
        const cf = path.join(chunkDir, String(i).padStart(6, '0'));
        let stat; try { stat = fs.statSync(cf); } catch { return json(res, 400, { error: 'missing_chunk', chunk: i }); }
        totalSize += stat.size;
      }
      const MAX_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
      if (totalSize > MAX_BYTES) {
        try { fs.rmSync(chunkDir, { recursive: true, force: true }); } catch {}
        return json(res, 400, { error: 'file_too_large', maxGB: 10 });
      }

      fs.mkdirSync(path.join(__dirname, 'assets/uploads/software'), { recursive: true });
      const safeFilename = Date.now() + '-' + origName;
      const outPath = path.join(__dirname, 'assets/uploads/software', safeFilename);
      // Stream chunks to final file without loading everything into memory at once
      const outStream = fs.createWriteStream(outPath);
      await new Promise((resolve, reject) => {
        let i = 0;
        const writeNext = () => {
          if (i >= totalChunks) { outStream.end(); return; }
          const cf = path.join(chunkDir, String(i++).padStart(6, '0'));
          const chunk = fs.readFileSync(cf);
          if (!outStream.write(chunk)) { outStream.once('drain', writeNext); } else { writeNext(); }
        };
        outStream.on('finish', resolve);
        outStream.on('error', reject);
        writeNext();
      });
      // Remove temp chunks
      try { fs.rmSync(chunkDir, { recursive: true, force: true }); } catch {}
      return json(res, 200, { ok: true, url: '/assets/uploads/software/' + safeFilename, filename: safeFilename, originalName: origName, size: totalSize });
    } catch { return json(res, 500, { error: 'finalize_failed' }); }
  }

  // POST /api/admin/software/upload/abort
  // Body: { uploadId }, cleans up temp chunks for a failed/cancelled upload
  if (req.method === 'POST' && url.pathname === '/api/admin/software/upload/abort') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { uploadId } = body;
    if (!validUploadId(uploadId)) return json(res, 400, { error: 'invalid_upload_id' });
    const chunkDir = path.join(swChunksRoot, uploadId);
    try { fs.rmSync(chunkDir, { recursive: true, force: true }); } catch {}
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/software/upload/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const filename = path.basename(body.filename || '');
    if (!filename || filename.includes('\0') || filename.includes('/')) {
      return json(res, 400, { error: 'invalid_filename' });
    }
    const swUploadsDir = path.resolve(path.join(__dirname, 'assets/uploads/software'));
    const target = path.resolve(path.join(__dirname, 'assets/uploads/software', filename));
    if (!target.startsWith(swUploadsDir + path.sep) && target !== swUploadsDir) {
      return json(res, 400, { error: 'invalid_filename' });
    }
    try { fs.unlinkSync(target); } catch {}
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/catalog/products/save') {
    const session = requireRole(req, res, 'seller'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    // "Was" price (struck-through former price) is a consumer-facing price representation
    // the Australian Consumer Law requires it to reflect a price genuinely charged for a
    // reasonable period, so require the admin to confirm that before it can be saved.
    if (body.was !== '' && body.was != null) {
      const was = Number(body.was);
      const current = Number(body.price) || 0;
      if (!(was > current) || !body.wasPriceConfirmed) {
        return json(res, 422, { error: 'invalid_was_price', message: 'The "was" price must be higher than the current price, and you must confirm it was a genuine price we actually charged.' });
      }
    } else {
      body.was = '';
      body.wasPriceConfirmed = false;
    }
    const products = readProducts();
    const idx = products.findIndex(p => p.id && p.id === body.id);
    assignMissingSkus(body, products);
    // SKUs identify a line in the cart and resolve a variant at checkout, so a
    // duplicate silently merges two different things. Reject rather than store.
    const skuOf = v => String(v || '').trim().toLowerCase();
    const mySku = skuOf(body.sku);
    if (mySku) {
      const clash = products.find((p, i) => i !== idx && skuOf(p.sku) === mySku);
      if (clash) return json(res, 422, { error: 'duplicate_sku', message: `SKU "${body.sku}" is already used by "${clash.name || clash.id}".` });
    }
    const variantSkus = (body.variants || []).map(v => skuOf(v.sku)).filter(Boolean);
    const dupVariant = variantSkus.find((v, i) => variantSkus.indexOf(v) !== i);
    if (dupVariant) return json(res, 422, { error: 'duplicate_sku', message: `Two variants share the SKU "${dupVariant}". Variant SKUs must be unique.` });
    const variantClash = (body.variants || []).find(v => skuOf(v.sku) && products.some((p, i) => i !== idx && (skuOf(p.sku) === skuOf(v.sku) || (p.variants || []).some(pv => skuOf(pv.sku) === skuOf(v.sku)))));
    if (variantClash) return json(res, 422, { error: 'duplicate_sku', message: `Variant SKU "${variantClash.sku}" is already used by another product.` });
    if (session.role === 'seller') {
      if (idx >= 0 && products[idx].createdBy !== session.staffId) return json(res, 403, { error: 'forbidden' });
      body.createdBy = session.staffId;
      // Sellers enter their own base price; customer-facing priceAud includes the 20% commission.
      // Store sellerPrice for payout tracking and display back to the seller.
      const settings = readSettings();
      const commissionPct = Number((settings.shop || {}).sellerCommissionPct) || 20;
      const sellerPrice = parseFloat(body.priceAud) || 0;
      body.sellerPrice = Math.round(sellerPrice * 100) / 100;
      body.priceAud = Math.round(sellerPrice * (1 + commissionPct / 100) * 100) / 100;
      // Sellers cannot publish their own listings, every seller save goes back
      // to draft and a manager must publish it.
      body.status = 'draft';
    }
    if (idx >= 0) { products[idx] = body; } else { body.id = 'prod-' + Date.now(); products.push(body); }
    writeProducts(products);
    // Return sellerPrice to the client so the seller's UI shows their own price
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/catalog/products/delete') {
    const session = requireRole(req, res, 'seller'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const products = readProducts();
    const product = products.find(p => p.id === body.id);
    if (session.role === 'seller' && product && product.createdBy !== session.staffId) return json(res, 403, { error: 'forbidden' });
    writeProducts(products.filter(p => p.id !== body.id));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/catalog/services/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.name) return json(res, 422, { error: 'name_required' });
    const services = readServices();
    const idx = body.id ? services.findIndex(s => s.id === body.id) : -1;
    if (idx >= 0) { services[idx] = body; } else { body.id = 'svc-' + Date.now(); services.push(body); }
    try { writeServices(services); } catch (err) {
      console.error('[services/save] write failed:', err);
      return json(res, 500, { error: 'write_failed' });
    }
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/catalog/services/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeServices(readServices().filter(s => s.id !== body.id));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/messages') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    return json(res, 200, { items: readContactMessages() });
  }
  // Only the staff-side fields change: the customer's message is never rewritten.
  if (req.method === 'POST' && url.pathname === '/api/admin/messages/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const saved = await withFileLock(CONTACT_MESSAGES_LOCK, async () => {
      const messages = readContactMessages();
      const rec = messages.find(m => m.id === body.id);
      if (!rec) return null;
      if (['new', 'replied', 'closed'].includes(body.status)) rec.status = body.status;
      if (typeof body.staffNotes === 'string') rec.staffNotes = body.staffNotes.slice(0, 5000);
      rec.updatedAt = new Date().toISOString();
      writeContactMessages(messages);
      return rec;
    });
    if (!saved) return json(res, 404, { error: 'not_found' });
    return json(res, 200, { ok: true, item: saved });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/messages/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    await withFileLock(CONTACT_MESSAGES_LOCK, async () => writeContactMessages(readContactMessages().filter(m => m.id !== body.id)));
    auditAdminAction({ req, session, action: 'message.delete', result: { status: 'ok', changed: { id: body.id } } });
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/sponsorship') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, readSponsorship());
  }
  // One save/delete pair for all four lists, keyed by `kind`, since they live
  // in one file and are edited from one admin section.
  if (req.method === 'POST' && url.pathname === '/api/admin/sponsorship/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const kind = body.kind;
    const item = body.item && typeof body.item === 'object' ? { ...body.item } : null;
    if (!SPONSORSHIP_KINDS.includes(kind) || !item) return json(res, 400, { error: 'invalid_request' });
    const nameKey = { items: 'name', sponsors: 'businessName', enquiries: 'fullName' }[kind];
    if (!String(item[nameKey] || '').trim()) return json(res, 422, { error: 'name_required' });
    // The email outcome is recorded by the server only, a stale copy from an
    // open admin drawer must not overwrite it.
    delete item.emailStatus; delete item.emailAttemptedAt;
    const saved = await withFileLock(SPONSORSHIP_LOCK, async () => {
      const data = readSponsorship();
      const list = data[kind];
      const idx = item.id ? list.findIndex(x => x.id === item.id) : -1;
      if (idx >= 0) list[idx] = { ...list[idx], ...item, updatedAt: new Date().toISOString() };
      else list.push({ ...item, id: 'sp' + kind[0] + '-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex'), createdAt: new Date().toISOString() });
      writeSponsorship(data);
      return idx >= 0 ? list[idx] : list[list.length - 1];
    });
    auditAdminAction({ req, session, action: `sponsorship.${kind}.save`, result: { status: 'ok', changed: { id: saved.id, name: saved[nameKey] } } });
    return json(res, 200, { ok: true, item: saved });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/sponsorship/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!SPONSORSHIP_KINDS.includes(body.kind) || !body.id) return json(res, 400, { error: 'invalid_request' });
    await withFileLock(SPONSORSHIP_LOCK, async () => {
      const data = readSponsorship();
      data[body.kind] = data[body.kind].filter(x => x.id !== body.id);
      writeSponsorship(data);
    });
    auditAdminAction({ req, session, action: `sponsorship.${body.kind}.delete`, result: { status: 'ok', changed: { id: body.id } } });
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/clients') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readClients() });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/clients/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.name) return json(res, 422, { error: 'name_required' });
    const clients = readClients();
    const idx = body.id ? clients.findIndex(c => c.id === body.id) : -1;
    if (idx >= 0) { clients[idx] = body; } else { body.id = 'client-' + Date.now(); clients.push(body); }
    try { writeClients(clients); } catch (err) {
      console.error('[clients/save] write failed:', err);
      return json(res, 500, { error: 'write_failed' });
    }
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/clients/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeClients(readClients().filter(c => c.id !== body.id));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/orders/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const orders = readOrders();
    const isNew = !!body._isNew;
    // _originalId lets the client rename an order's ID, find by original, save with new
    const lookupId = isNew ? null : (body._originalId || body.id);
    const idx = lookupId ? orders.findIndex(o => o.id && o.id === lookupId) : -1;
    const existing = idx >= 0 ? orders[idx] : null;
    const { draftQuote: _dq, _originalId: _oid, _isNew: _isNewFlag, ...bodyToStore } = body;
    // Every order needs a stable secret token for customer-facing links (warranty
    // registration, order lookup, review requests) - orders created via Stripe
    // checkout already get one, but manually-entered orders never did until now.
    if (!bodyToStore.warrantyToken) bodyToStore.warrantyToken = crypto.randomBytes(16).toString('hex');
    // Due date: a new order gets one (7 days from its date unless staff set a
    // later date for agreed extended terms). An existing order keeps the one it
    // has unless staff change it; orders from before the 7-day terms have none.
    if (isYmd(body.invoiceDueDate)) bodyToStore.invoiceDueDate = body.invoiceDueDate;
    else if (isNew && !bodyToStore.paymentPlan) bodyToStore.invoiceDueDate = invoiceDueFrom(bodyToStore.date);
    else if (existing && existing.invoiceDueDate && body.invoiceDueDate === undefined) bodyToStore.invoiceDueDate = existing.invoiceDueDate;
    else delete bodyToStore.invoiceDueDate;
    if (isNew) {
      // Never treat a same-ID match as "this row" for a brand-new order, another
      // request (e.g. a customer accepting a quote) may have claimed that number
      // between the admin opening the drawer and clicking Save. If so, silently
      // reassign the next free number rather than overwriting the other order.
      if (!bodyToStore.id || orders.some(o => o.id === bodyToStore.id)) {
        bodyToStore.id = nextOrderId(orders);
      }
      orders.push(bodyToStore);
    } else {
      // Check new ID isn't already taken by a different order
      if (bodyToStore.id && idx >= 0 && bodyToStore.id !== existing.id) {
        const collision = orders.find((o, i) => i !== idx && o.id === bodyToStore.id);
        if (collision) return json(res, 409, { error: 'id_taken', message: `Order number ${bodyToStore.id} is already in use.` });
      }
      if (idx >= 0) { orders[idx] = bodyToStore; } else { orders.push(bodyToStore); }
    }
    writeOrders(orders);
    // Financial fields are audited with before/after values so any change to an
    // order's total or recorded payments is traceable to a staff member.
    const sumPayments = o => (o && Array.isArray(o.payments) ? o.payments : []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    auditAdminAction({ req, session, action: existing ? 'order.update' : 'order.create', result: { status: 'ok', changed: {
      id: bodyToStore.id,
      totalBefore: existing ? Number(existing.total) || 0 : null,
      totalAfter: Number(bodyToStore.total) || 0,
      paymentsBefore: existing ? sumPayments(existing) : null,
      paymentsAfter: sumPayments(bodyToStore),
    } } });
    const justFulfilled = body.fulfilment === 'fulfilled' && existing && existing.fulfilment !== 'fulfilled';
    if (justFulfilled && body.email) {
      const pts = Math.floor(Number(body.total) || 0);
      if (pts > 0) grantRewardPoints(body.email, pts, 'order', `Order ${body.id}`, `order-${body.id}`);
    }
    const justShipped = body.fulfilment === 'shipped' && existing && existing.fulfilment !== 'shipped';
    if (justShipped && body.trackingNumber && body.email && isWebsiteOrder({ ...existing, ...bodyToStore })) {
      const tmpl = emailOrderShipped({ orderId: body.id, warrantyToken: body.warrantyToken, customerName: body.cust, trackingNumber: body.trackingNumber });
      sendEmail({ to: body.email, ...tmpl });
    }
    return json(res, 200, { ok: true, item: bodyToStore });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/orders/invoice') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const id = url.searchParams.get('id');
    const order = readOrders().find(o => o.id === id);
    if (!order) return json(res, 404, { error: 'not_found' });
    const { shop } = readSettings();
    const buffer = await buildInvoicePdf(order, shop);
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="invoice-${order.id}.pdf"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/orders/refund') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { id, method } = body || {};
    if (!id) return json(res, 422, { error: 'id_required' });
    if (method !== 'stripe' && method !== 'store-credit' && method !== 'cash') return json(res, 422, { error: 'invalid_method', message: 'Refund method must be "stripe", "store-credit" or "cash".' });
    const orders = readOrders();
    const idx = orders.findIndex(o => o.id === id);
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    const order = orders[idx];
    if (order.refund) return json(res, 409, { error: 'already_refunded', message: `Order ${id} has already been refunded.` });

    const stripePaid = roundCents((order.payments || []).filter(p => p.method === 'Stripe').reduce((s, p) => s + (Number(p.amount) || 0), 0));
    const totalPaid = roundCents((order.payments || []).filter(p => (Number(p.amount) || 0) > 0).reduce((s, p) => s + (Number(p.amount) || 0), 0));
    const orderTotal = roundCents(order.total);
    const maxRefund = method === 'stripe' ? stripePaid : method === 'cash' ? (totalPaid > 0 ? totalPaid : orderTotal) : orderTotal;
    const requested = body.amount != null ? roundCents(body.amount) : maxRefund;
    if (!(requested > 0)) return json(res, 422, { error: 'invalid_amount', message: 'Refund amount must be greater than zero.' });
    const maxLabel = method === 'stripe' ? 'Stripe' : method === 'cash' ? 'cash' : 'store credit';
    if (requested > maxRefund) return json(res, 422, { error: 'amount_too_high', message: `Maximum refundable via ${maxLabel} is $${maxRefund.toFixed(2)}.` });

    const nowStr = new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
    if (method === 'cash') {
      // Cash is handed back in person, nothing to call externally, we only record it.
    } else if (method === 'store-credit') {
      const ok = grantStoreCredit(order.email, requested, 'refund', `Refund for order ${id}`, `refund-${id}`);
      if (!ok) return json(res, 422, { error: 'no_account', message: 'Store credit requires the customer to have an account with this email. Use a Stripe refund instead, or ask the customer to register.' });
    } else {
      // Stripe refund, resolve the payment intent (older orders may only have a session id)
      let pi = order.stripePaymentIntent || '';
      if (!pi && order.stripeSessionId) {
        const sResp = await stripeRequest('GET', `/v1/checkout/sessions/${encodeURIComponent(order.stripeSessionId)}`, null).catch(() => null);
        pi = sResp && sResp.status === 200 ? (sResp.body.payment_intent || '') : '';
      }
      if (!pi) return json(res, 422, { error: 'no_payment_intent', message: 'No Stripe payment found for this order. It may have been paid another way, issue store credit instead.' });
      let rResp;
      try { rResp = await stripeRequest('POST', '/v1/refunds', { payment_intent: pi, amount: String(Math.round(requested * 100)) }); }
      catch { return json(res, 502, { error: 'stripe_error', message: 'Payment provider unreachable. Please try again.' }); }
      if (!rResp || rResp.status !== 200) {
        const msg = rResp?.body?.error?.message || 'Stripe refund failed.';
        return json(res, 502, { error: 'stripe_error', message: msg });
      }
    }

    order.fulfilment = 'refunded';
    order.refund = { method, amount: requested, date: new Date().toISOString(), by: session.username || session.role || 'admin' };
    const refundPayMethod = method === 'stripe' ? 'Stripe Refund' : method === 'cash' ? 'Cash Refund' : 'Store Credit';
    order.payments = [...(order.payments || []), { amount: -requested, method: refundPayMethod, note: `Refund for ${id}`, date: nowStr }];
    orders[idx] = order;
    writeOrders(orders);
    auditAdminAction({ req, session, action: 'order.refund', result: { status: 'ok', changed: { id, method, amount: requested } } });
    if (order.email) {
      const refundEmailMethod = method === 'stripe' ? 'your original payment method' : method === 'cash' ? 'cash' : 'store credit';
      const tmpl = emailOrderRefunded({ orderId: id, customerName: order.cust, amount: requested, method: refundEmailMethod });
      if (isWebsiteOrder(order)) sendEmail({ to: order.email, ...tmpl }).catch(() => {});
    }
    return json(res, 200, { ok: true, order });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/orders/payment-plan/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { orderId, frequency, installmentAmount, collectionMethod, startDate } = body || {};
    if (!orderId) return json(res, 400, { error: 'order_id_required' });
    if (!['weekly', 'fortnightly', 'monthly'].includes(frequency)) return json(res, 422, { error: 'invalid_frequency' });
    if (!['manual', 'customer', 'auto'].includes(collectionMethod)) return json(res, 422, { error: 'invalid_collection_method' });
    const amt = Math.round((Number(installmentAmount) || 0) * 100) / 100;
    if (!(amt > 0)) return json(res, 422, { error: 'invalid_amount', message: 'Instalment amount must be greater than zero.' });
    const orders = readOrders();
    const idx = orders.findIndex(o => o.id === orderId);
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    const order = orders[idx];
    const remaining = Math.max(0, Math.round(((Number(order.total) || 0) - orderCashReceived(order)) * 100) / 100);
    if (remaining <= 0) return json(res, 422, { error: 'already_paid', message: 'This order is already fully paid - there is nothing left to schedule.' });
    if (collectionMethod === 'auto') {
      // Only auto-charging needs a card on file - 'customer' collects via a fresh
      // Stripe Checkout page each time, same as any other portal payment.
      const custUser = readUsers().find(u => (u.email || '').toLowerCase() === (order.email || '').toLowerCase());
      if (!custUser || !custUser.stripePaymentMethodId) {
        return json(res, 422, { error: 'no_saved_card', message: 'This customer has no saved card yet. Use manual or customer-pays collection, or ask them to add a card in the portal first.' });
      }
    }
    const validStart = /^\d{4}-\d{2}-\d{2}$/.test(startDate || '') ? startDate : ymd(new Date());
    const schedule = buildInstallmentSchedule({ total: remaining, installmentAmount: amt, frequency, startDate: validStart });
    if (!schedule.length) return json(res, 422, { error: 'invalid_schedule', message: 'Could not build a schedule from the amounts given.' });
    const plan = {
      status: 'active',
      frequency,
      collectionMethod,
      startDate: validStart,
      schedule,
      // The schedule above covers `remaining`, not the order total, so record what
      // had already been paid and measure the schedule from there.
      priorPaid: orderCashReceived(order),
      reminderDaysBefore: 3,
      lastReminderSentFor: null,
      lastAutoAttempt: null,
      createdAt: new Date().toISOString(),
      createdBy: session.username || session.role || 'admin',
    };
    orders[idx] = { ...order, paymentPlan: plan };
    writeOrders(orders);
    auditAdminAction({ req, session, action: 'order.payment-plan.save', result: { status: 'ok', changed: { orderId, frequency, collectionMethod, installments: schedule.length } } });
    return json(res, 200, { ok: true, order: orders[idx], progress: paymentPlanProgress(orders[idx]) });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/orders/payment-plan/cancel') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.orderId) return json(res, 400, { error: 'order_id_required' });
    const orders = readOrders();
    const idx = orders.findIndex(o => o.id === body.orderId);
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    if (!orders[idx].paymentPlan) return json(res, 409, { error: 'no_plan', message: 'This order has no payment plan.' });
    orders[idx] = { ...orders[idx], paymentPlan: { ...orders[idx].paymentPlan, status: 'cancelled' } };
    writeOrders(orders);
    auditAdminAction({ req, session, action: 'order.payment-plan.cancel', result: { status: 'ok', changed: { orderId: body.orderId } } });
    return json(res, 200, { ok: true, order: orders[idx] });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/portal-users') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const items = readUsers().map(u => ({ username: u.username, displayName: u.displayName || u.username, email: u.email || '' }));
    return json(res, 200, { items });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/portal-users/lookup') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const email = String(url.searchParams.get('email') || '').toLowerCase().trim();
    if (!email) return json(res, 400, { error: 'email_required' });
    const user = readUsers().find(u => (u.email || '').toLowerCase() === email);
    if (!user) return json(res, 200, { exists: false, hasCard: false, cardLast4: '', cardBrand: '' });
    return json(res, 200, {
      exists: true,
      hasCard: !!user.stripePaymentMethodId,
      cardLast4: user.stripeCardLast4 || '',
      cardBrand: user.stripeCardBrand || '',
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/payment-plans') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    const orders = readOrders();
    const now = new Date(); now.setHours(0, 0, 0, 0);
    const in7d = new Date(now); in7d.setDate(in7d.getDate() + 7);
    const items = [];
    let overdueCount = 0, dueSoonCount = 0, needsAttention = 0;
    for (const o of orders) {
      const plan = o.paymentPlan;
      if (!plan || plan.status !== 'active') continue;
      const progress = paymentPlanProgress(o);
      if (progress.completed) continue;
      const failed = plan.lastAutoAttempt && plan.lastAutoAttempt.status === 'failed';
      let status = 'on-track';
      if (failed) status = 'failed';
      else if (progress.nextDue) {
        const due = new Date(progress.nextDue.dueDate + 'T00:00:00');
        if (due < now) status = 'overdue';
        else if (due <= in7d) status = 'due-soon';
      }
      if (status === 'overdue') overdueCount++;
      if (status === 'due-soon') dueSoonCount++;
      if (status === 'failed') needsAttention++;
      items.push({
        orderId: o.id,
        customer: o.cust || o.email || '-',
        email: o.email || '',
        frequency: plan.frequency,
        collectionMethod: plan.collectionMethod,
        nextDue: progress.nextDue,
        remaining: progress.remaining,
        total: Number(o.total) || 0,
        status,
      });
    }
    items.sort((a, b) => {
      const da = a.nextDue ? a.nextDue.dueDate : '9999-99-99';
      const db = b.nextDue ? b.nextDue.dueDate : '9999-99-99';
      return da < db ? -1 : da > db ? 1 : 0;
    });
    return json(res, 200, { items, activeCount: items.length, overdueCount, dueSoonCount, needsAttention });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/orders/payment-plan/charge-now') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    await runDuePaymentPlanCharges();
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/orders/check-tracking') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const orders = readOrders();
    const idx = orders.findIndex(o => o.id === body.id);
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    const order = orders[idx];
    // The number in the form is checked even before the order is saved.
    const trackingNumber = String(body.trackingNumber || order.trackingNumber || '').trim();
    const tracking = await checkOrderTracking(order, trackingNumber);
    if (tracking.error) return json(res, 502, { error: 'tracking_unavailable', message: tracking.error });
    const nowStr = new Date().toLocaleDateString('en-AU', { day:'2-digit', month:'short', year:'numeric' });
    const update = { lastTrackingStatus: tracking.raw, lastTrackingCheck: new Date().toISOString(), trackingEvents: tracking.events };
    if (isDeliveredStatus(tracking.status)) {
      update.fulfilment = 'fulfilled';
      if (order.email && order.fulfilment !== 'fulfilled') {
        // Delivery email only for website orders; points are granted either way.
        if (isWebsiteOrder(order)) {
          const tmpl = emailOrderDelivered({ orderId: order.id, customerName: order.cust, trackingNumber: order.trackingNumber });
          sendEmail({ to: order.email, ...tmpl }).catch(() => {});
        }
        const pts = Math.floor(Number(order.total) || 0);
        if (pts > 0) grantRewardPoints(order.email, pts, 'order', `Order ${order.id}`, `order-${order.id}`);
      }
    }
    orders[idx] = { ...order, ...update };
    writeOrders(orders);
    return json(res, 200, { ok: true, tracking, fulfilment: orders[idx].fulfilment });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/orders/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeOrders(readOrders().filter(o => o.id !== body.id));
    auditAdminAction({ req, session, action: 'order.delete', result: { status: 'ok', changed: { id: body.id } } });
    return json(res, 200, { ok: true });
  }

  // Emails the invoice PDF to the customer. Only ever sent from the Send
  // invoice button; it is the one order email for orders staff enter.
  // ── Overview quick actions: one click, no opening the order. Each changes
  // only the fields it is about, never the rest of the order.
  if (req.method === 'POST' && url.pathname === '/api/admin/quick/part-arrived') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const expenses = readExpenses();
    const ex = expenses.find(e => e.id === body.expenseId);
    if (!ex) return json(res, 404, { error: 'not_found', message: 'That part is no longer listed.' });
    if (ex.partStatus !== 'ordered') return json(res, 409, { error: 'not_ordered', message: 'That part is no longer marked as ordered.' });
    const today = new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
    ex.partStatus = 'arrived';
    ex.arrivedAt = today;
    writeExpenses(expenses);
    // The matching part on the order (same name) is marked delivered too, and
    // the order moves on to "building" once all its parts are in, as the
    // order page does when a part is marked delivered there.
    let orderUpdate = null;
    const orders = readOrders();
    const oi = ex.jobId ? orders.findIndex(o => o.id === ex.jobId) : -1;
    if (oi >= 0 && Array.isArray(orders[oi].parts)) {
      const norm = v => String(v || '').trim().toLowerCase();
      const o = orders[oi];
      const pi = o.parts.findIndex(p => norm(p.name) === norm(ex.description) && ['pending', 'ordered'].includes(p.status || 'pending'));
      if (pi >= 0) {
        const parts = o.parts.map((p, i) => i === pi ? { ...p, status: 'delivered', deliveredAt: p.deliveredAt || today } : p);
        const STAGES = ['pending', 'ordering', 'building', 'testing', 'packed', 'shipped', 'fulfilled', 'refunded'];
        let derived = o.fulfilment || 'pending';
        if (parts.some(p => ['ordered', 'delivered', 'installed'].includes(p.status))) derived = 'ordering';
        if (parts.every(p => ['delivered', 'installed'].includes(p.status))) derived = 'building';
        if (parts.every(p => p.status === 'installed')) derived = 'testing';
        const fulfilment = STAGES.indexOf(derived) > STAGES.indexOf(o.fulfilment || 'pending') ? derived : o.fulfilment;
        orders[oi] = { ...o, parts, fulfilment };
        writeOrders(orders);
        orderUpdate = { id: o.id, parts, fulfilment };
      }
    }
    auditAdminAction({ req, session, action: 'quick.part-arrived', result: { status: 'ok', changed: { expenseId: ex.id, jobId: ex.jobId || null } } });
    return json(res, 200, { ok: true, expense: ex, order: orderUpdate });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/quick/order-stage') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const STAGES = ['pending', 'ordering', 'building', 'testing', 'packed', 'shipped', 'fulfilled'];
    if (!STAGES.includes(body.fulfilment)) return json(res, 422, { error: 'invalid_stage' });
    const orders = readOrders();
    const idx = orders.findIndex(o => o.id === body.id);
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    const prev = orders[idx];
    if (prev.fulfilment === body.fulfilment) return json(res, 200, { ok: true, order: { id: prev.id, fulfilment: prev.fulfilment } });
    orders[idx] = { ...prev, fulfilment: body.fulfilment };
    writeOrders(orders);
    // Same side effects as saving the order page: points when delivered, and
    // the shipped email only for website orders that have a tracking number.
    if (body.fulfilment === 'fulfilled' && prev.email) {
      const pts = Math.floor(Number(prev.total) || 0);
      if (pts > 0) grantRewardPoints(prev.email, pts, 'order', `Order ${prev.id}`, `order-${prev.id}`);
    }
    if (body.fulfilment === 'shipped' && prev.trackingNumber && prev.email && isWebsiteOrder(prev)) {
      const tmpl = emailOrderShipped({ orderId: prev.id, warrantyToken: prev.warrantyToken, customerName: prev.cust, trackingNumber: prev.trackingNumber });
      sendEmail({ to: prev.email, ...tmpl }).catch(() => {});
    }
    auditAdminAction({ req, session, action: 'quick.order-stage', result: { status: 'ok', changed: { id: prev.id, from: prev.fulfilment || 'pending', to: body.fulfilment } } });
    return json(res, 200, { ok: true, order: { id: prev.id, fulfilment: body.fulfilment } });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/quick/order-paid') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const method = body.method === 'Cash' ? 'Cash' : body.method === 'Bank Transfer' ? 'Bank Transfer' : null;
    if (!method) return json(res, 422, { error: 'invalid_method' });
    const orders = readOrders();
    const idx = orders.findIndex(o => o.id === body.id);
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    const o = orders[idx];
    const paid = (o.payments || []).reduce((t, p) => t + (Number(p.amount) || 0), 0);
    const owed = Math.round(((Number(o.total) || 0) - paid) * 100) / 100;
    if (!(owed > 0)) return json(res, 409, { error: 'nothing_owing', message: 'Nothing is owing on this order.' });
    // Cash is rounded to the nearest 5 cents, as on the order page.
    const amount = method === 'Cash' ? Math.round(owed * 20) / 20 : owed;
    const payment = { amount, method, note: 'Paid in full', date: new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }) };
    orders[idx] = { ...o, payments: [...(o.payments || []), payment] };
    writeOrders(orders);
    auditAdminAction({ req, session, action: 'quick.order-paid', result: { status: 'ok', changed: { id: o.id, amount, method, paymentsBefore: paid, paymentsAfter: paid + amount } } });
    return json(res, 200, { ok: true, order: { id: o.id, payments: orders[idx].payments } });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/orders/send-invoice') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const orders = readOrders();
    const idx = orders.findIndex(o => o.id === body.id);
    if (idx < 0) return json(res, 404, { error: 'not_found', message: 'Save the order first.' });
    const order = orders[idx];
    if (!order.email) return json(res, 422, { error: 'no_email', message: 'This order has no customer email address.' });
    const { shop } = readSettings();
    const pdf = await buildInvoicePdf(order, shop);
    const sent = await sendEmail({ to: order.email, ...emailInvoice(order, shop), attachments: [{ filename: `invoice-${order.id}.pdf`, content: pdf, contentType: 'application/pdf' }] });
    if (!sent) return json(res, 502, { error: 'send_failed', message: 'The email could not be sent. Check the email settings in Settings, Integrations.' });
    orders[idx] = { ...order, invoiceSentAt: new Date().toISOString(), invoiceSentBy: session.username, invoiceSentTo: order.email };
    writeOrders(orders);
    auditAdminAction({ req, session, action: 'order.send-invoice', result: { status: 'ok', changed: { id: order.id, to: order.email } } });
    return json(res, 200, { ok: true, order: orders[idx] });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/orders/send-tracking-email') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const orders = readOrders();
    const idx = orders.findIndex(o => o.id === body.id);
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    const order = orders[idx];
    if (!order.email) return json(res, 422, { error: 'no_email', message: 'Order has no customer email address.' });
    // Generate a token valid for 7 days and store it on the order
    const trackingToken = randomId();
    const trackingTokenExpiry = Date.now() + 7 * 24 * 60 * 60 * 1000;
    orders[idx] = { ...order, trackingToken, trackingTokenExpiry };
    writeOrders(orders);
    const tmpl = emailOrderTracking({ customerName: order.cust, orderId: order.id, trackingToken });
    await sendEmail({ to: order.email, ...tmpl });
    return json(res, 200, { ok: true });
  }

  // Public: validate an order tracking token (used by portal registration flow).
  // PII is kept server-side: the email is masked for display and the register
  // endpoint resolves the real address from the token itself.
  if (req.method === 'GET' && url.pathname === '/api/order-token') {
    if (publicRateLimited(getIp(req), 'order-token')) return json(res, 429, { error: 'too_many_requests' });
    const token = url.searchParams.get('token');
    if (!token) return json(res, 400, { error: 'missing_token' });
    const orders = readOrders();
    const order = orders.find(o => o.trackingToken === token && o.trackingTokenExpiry > Date.now());
    if (!order) return json(res, 404, { error: 'invalid_or_expired', message: 'This link is invalid or has expired.' });
    const hasAccount = !!readUsers().find(u => u.email && u.email.toLowerCase() === order.email.toLowerCase());
    return json(res, 200, { ok: true, orderId: order.id, customerName: String(order.cust || '').split(' ')[0] || '', email: maskEmail(order.email), hasAccount });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/customers/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const customers = readCustomers();
    const idx = customers.findIndex(c => c.id && c.id === body.id);
    if (idx >= 0) { customers[idx] = body; } else { body.id = 'cust-' + Date.now(); customers.push(body); }
    writeCustomers(customers);
    // Auto-stamp jobs that match by name (but lack email/phone) with this customer's email,
    // so they will be found by email-based lookups going forward.
    const custEmail = (body.email||'').trim();
    const custPhone = normalisePhone(body.phone||'');
    const custName  = (body.name||'').toLowerCase().trim();
    if (custName && custEmail) {
      function needsStamp(j) {
        if ((j.email||'').trim()) return false; // already has email, don't overwrite
        const jName = (j.cust||j.name||j.customer||j.customerName||'').toLowerCase().trim();
        return jName && jName === custName;
      }
      const orders = readOrders();
      const stamped = orders.map(o => needsStamp(o) ? { ...o, email: custEmail } : o);
      if (stamped.some((o, i) => o !== orders[i])) writeOrders(stamped);
      const repairsBoard = readRepairs();
      let repairsDirty = false;
      repairsBoard.columns = (repairsBoard.columns||[]).map(col => ({
        ...col,
        cards: (col.cards||[]).map(c => { if (needsStamp(c)) { repairsDirty = true; return { ...c, email: custEmail }; } return c; })
      }));
      if (repairsDirty) writeRepairs(repairsBoard);
      const quotes = readQuotes();
      const stampedQ = quotes.map(q => needsStamp(q) ? { ...q, email: custEmail } : q);
      if (stampedQ.some((q, i) => q !== quotes[i])) writeQuotes(stampedQ);
    }
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/customers/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeCustomers(readCustomers().filter(c => c.id !== body.id));
    auditAdminAction({ req, session, action: 'customer.delete', result: { status: 'ok', changed: { id: body.id } } });
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/customers/backfill') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    backfillJobEmails();
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/customers/linked-jobs') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const custId = url.searchParams.get('id');
    const customers = readCustomers();
    const cust = customers.find(c => c.id === custId);
    const custEmail = (cust && cust.email || '').toLowerCase().trim();
    const custPhone = normalisePhone(cust && cust.phone || '');
    const custName  = (cust && cust.name  || '').toLowerCase().trim();
    const manualLinks = (cust && cust.manualLinks) || [];
    function matchesCust(j) {
      if (manualLinks.includes(j.id) || manualLinks.includes(j.ref)) return true;
      const jEmail = (j.email||'').toLowerCase().trim();
      const jPhone = normalisePhone(j.phone || j.mobile || '');
      const jName  = (j.cust || j.name || j.customer || j.customerName || '').toLowerCase().trim();
      if (custEmail && jEmail && custEmail === jEmail) return true;
      if (custPhone && jPhone && custPhone === jPhone) return true;
      if (custName  && jName  && custName  === jName)  return true;
      return false;
    }
    const orders = readOrders().filter(matchesCust)
      .map(o => ({ id: o.id, ref: o.ref || o.id, title: o.title || o.description, _type: 'order' }));
    const repairs = flatRepairs().filter(matchesCust)
      .map(r => ({ id: r.id, ref: r.id, service: r.service || r.customer || r.description, status: r._colLabel, _type: 'repair' }));
    const quotes = readQuotes().filter(matchesCust)
      .map(q => ({ id: q.id, ref: q.ref || q.id, service: q.service || q.description, _type: 'quote' }));
    return json(res, 200, { orders, repairs, quotes });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/customers/merge') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { keepId, deleteId, merged } = body;
    if (!keepId || !deleteId || keepId === deleteId) return json(res, 400, { error: 'invalid_ids' });
    let customers = readCustomers();
    const keepIdx = customers.findIndex(c => c.id === keepId);
    if (keepIdx < 0) return json(res, 404, { error: 'not_found' });
    const deleteCustomer = customers.find(c => c.id === deleteId);
    const oldEmail = (deleteCustomer && deleteCustomer.email || '').toLowerCase().trim();
    const oldPhone = normalisePhone(deleteCustomer && deleteCustomer.phone || '');
    const oldName  = (deleteCustomer && deleteCustomer.name  || '').toLowerCase().trim();
    const newEmail = (merged.email || customers[keepIdx].email || '').toLowerCase().trim();
    // Re-link orders, repairs, quotes by email, phone, or name
    function matchesDeleted(j) {
      const jEmail = (j.email||'').toLowerCase().trim();
      const jPhone = normalisePhone(j.phone || j.mobile || '');
      const jName  = (j.cust || j.name || j.customer || j.customerName || '').toLowerCase().trim();
      if (oldEmail && jEmail && oldEmail === jEmail) return true;
      if (oldPhone && jPhone && oldPhone === jPhone) return true;
      if (oldName  && jName  && oldName  === jName)  return true;
      return false;
    }
    const orders = readOrders().map(o => matchesDeleted(o) ? { ...o, email: newEmail } : o);
    writeOrders(orders);
    const repairsBoard = readRepairs();
    repairsBoard.columns = (repairsBoard.columns || []).map(col => ({
      ...col,
      cards: (col.cards || []).map(c => matchesDeleted(c) ? { ...c, email: newEmail } : c)
    }));
    writeRepairs(repairsBoard);
    const quotes = readQuotes().map(q => matchesDeleted(q) ? { ...q, email: newEmail } : q);
    writeQuotes(quotes);
    // Combine manual links from both
    const combinedManualLinks = [...new Set([
      ...((customers[keepIdx].manualLinks)||[]),
      ...((deleteCustomer && deleteCustomer.manualLinks)||[])
    ])];
    customers[keepIdx] = { ...customers[keepIdx], ...merged, id: keepId, manualLinks: combinedManualLinks };
    customers = customers.filter(c => c.id !== deleteId);
    writeCustomers(customers);
    auditAdminAction({ req, session, action: 'customer.merge', result: { status: 'ok', changed: { keepId, deleteId } } });
    return json(res, 200, { ok: true, item: customers[customers.findIndex(c => c.id === keepId)] });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/bookings/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const db = readBookings();
    const removed = db.bookings.find(b => b.id === body.id);
    if (removed) unblockBookingSlots(removed);
    db.bookings = db.bookings.filter(b => b.id !== body.id);
    writeBookings(db);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/quotes/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const quotes = readQuotes();
    const idx = quotes.findIndex(q => q.id && q.id === body.id);
    const prev = idx >= 0 ? quotes[idx] : null;
    // Every quote keeps the date it was created. Older admin quotes saved
    // without one get it back from their id (quot-<milliseconds>).
    const fromId = /^quot-(\d{13})$/.exec(String(body.id || ''));
    body.createdAt = (prev && prev.createdAt) || body.createdAt || (fromId ? new Date(Number(fromId[1])).toISOString() : new Date().toISOString());
    if (idx >= 0) { quotes[idx] = body; } else { body.id = 'quot-' + Date.now(); quotes.push(body); }
    writeQuotes(quotes);
    // Email customer if a reply was just added or status changed to replied/approved/declined
    const replyAdded = body.reply && body.reply.trim() && (!prev || prev.reply !== body.reply);
    const statusChanged = prev && prev.status !== body.status && ['replied','approved','declined'].includes(body.status);
    if ((replyAdded || statusChanged) && body.email) {
      const tmpl = emailQuoteReply({ quoteId: body.id, customerName: body.name, reply: body.reply || '', status: body.status });
      sendEmail({ to: body.email, ...tmpl });
    }
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/quotes/pdf') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { shop } = readSettings();
    const buffer = await buildQuotePdf(body, shop);
    const safeRef = String(body.quoteRef || body.id || 'draft').replace(/[^a-zA-Z0-9_-]+/g, '-');
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="quote-${safeRef}.pdf"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/quotes/delete') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeQuotes(readQuotes().filter(q => q.id !== body.id));
    return json(res, 200, { ok: true });
  }

  // ── PC builder ─────────────────────────────────────────────────────────────
  // Parts library and saved builds. Compatibility checking runs in the browser
  // (pc-compat.js) because it is live feedback while parts are picked, what is
  // stored here is the build itself plus the issue summary at save time.
  if (req.method === 'GET' && url.pathname === '/api/admin/pc-builder') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    const data = readPcBuilder();
    // The parts library runs to thousands of rows once a distributor feed is
    // imported, so it is not shipped with every page load. Parts are fetched
    // per category, per search or by id from /pc-builder/parts below.
    return json(res, 200, { builds: data.builds, suppliers: data.suppliers, partCount: data.parts.length });
  }

  // Parts query. `ids` resolves the exact parts a build references, otherwise
  // this is the category-filtered, searchable list behind the picker.
  if (req.method === 'GET' && url.pathname === '/api/admin/pc-builder/parts') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    const data = readPcBuilder();
    const idsParam = url.searchParams.get('ids');
    if (idsParam) {
      const want = new Set(idsParam.split(',').map(s => s.trim()).filter(Boolean));
      return json(res, 200, { items: data.parts.filter(p => want.has(p.id)), total: want.size });
    }
    const category = url.searchParams.get('category') || '';
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit')) || 100, 1), 500);
    const offset = Math.max(parseInt(url.searchParams.get('offset')) || 0, 0);
    let items = data.parts;
    if (category && category !== 'all') items = items.filter(p => p.category === category);
    // Compatibility constraints derived in the browser from the current build.
    // `total` stays the unfiltered count so the picker can say how many were
    // hidden and offer to show them.
    let filteredOutByFit = 0;
    // Colour is tracked separately from fit so the picker can say which of the
    // two hid a part. A part with no colour recorded still shows: most of a
    // freshly imported feed has none, and hiding those would empty the picker
    // the moment a build has a colour theme.
    let filteredOutByColour = 0;
    const colour = url.searchParams.get('colour');
    if (colour) {
      const before = items.length;
      items = items.filter(p => {
        const c = (p.specs || {}).colour;
        return !c || String(c) === colour;
      });
      filteredOutByColour = before - items.length;
    }
    const filterRaw = url.searchParams.get('filter');
    if (filterRaw) {
      let constraints = null;
      try { constraints = JSON.parse(filterRaw); } catch { constraints = null; }
      if (Array.isArray(constraints) && constraints.length) {
        const before = items.length;
        items = items.filter(p => pcPartMatchesFilter(p, constraints));
        filteredOutByFit = before - items.length;
      }
    }
    if (q) {
      // Every word must appear, in any order, anywhere in the part. A single
      // substring match meant typing a card the way a person says it
      // ("Zotac 4070 Ti Super Trinity") found nothing, because the listing
      // reads "Zotac GAMING Trinity GeForce RTX 4070 Ti SUPER" and the words
      // are not contiguous in that order.
      const terms = q.split(/\s+/).filter(Boolean);
      items = items.filter(p => {
        const specs = p.specs || {};
        const hay = [
          p.brand, p.name, p.sku, p.supplierSku, p.mpn, p.gtin,
          specs.chipset, specs.socket, specs.colour,
        ].filter(Boolean).join(' ').toLowerCase();
        return terms.every(t => hay.includes(t));
      });
    }
    const total = items.length;
    items = [...items].sort((a, b) =>
      (a.category || '').localeCompare(b.category || '') ||
      `${a.brand || ''} ${a.name || ''}`.localeCompare(`${b.brand || ''} ${b.name || ''}`)
    ).slice(offset, offset + limit);
    // Per-category counts drive the library's filter dropdown without a
    // second request.
    const counts = {};
    for (const p of data.parts) counts[p.category] = (counts[p.category] || 0) + 1;
    return json(res, 200, { items, total, counts, filteredOutByFit, filteredOutByColour, partCount: data.parts.length });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/suppliers/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.name || !String(body.name).trim()) return json(res, 400, { error: 'name_required' });
    const data = readPcBuilder();
    const idx = data.suppliers.findIndex(s => s.id && s.id === body.id);
    const item = {
      ...body,
      id: body.id || 'sup-' + Date.now(),
      name: String(body.name).trim(),
      columnMap: body.columnMap && typeof body.columnMap === 'object' ? body.columnMap : {},
      categoryRules: Array.isArray(body.categoryRules) ? body.categoryRules : DEFAULT_FEED_CATEGORY_RULES,
      markupPercent: Number(body.markupPercent) || 0,
      markupByCategory: body.markupByCategory && typeof body.markupByCategory === 'object' ? body.markupByCategory : {},
      gstPercent: body.gstPercent == null ? 10 : Number(body.gstPercent),
      priceIncludesGst: !!body.priceIncludesGst,
      updatedAt: new Date().toISOString(),
    };
    if (idx >= 0) { data.suppliers[idx] = item; } else { data.suppliers.push(item); }
    writePcBuilder(data);
    return json(res, 200, { ok: true, item });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/suppliers/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readPcBuilder();
    // Parts keep their supplierSku so a re-added supplier re-links cleanly.
    data.suppliers = data.suppliers.filter(s => s.id !== body.id);
    writePcBuilder(data);
    return json(res, 200, { ok: true });
  }

  // Step one of an import: read the file, report its columns and guess the
  // mapping. Nothing is written, this only tells staff what we think we see.
  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/feed/preview') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req, FEED_MAX_BYTES); } catch { return json(res, 400, { error: 'invalid_json', message: 'That file could not be read, it may be larger than 25MB.' }); }
    const text = String(body.csv || '');
    if (!text.trim()) return json(res, 400, { error: 'empty_file' });
    const delimiter = body.delimiter || detectDelimiter(text);
    const rows = parseDelimited(text, delimiter);
    if (rows.length < 2) return json(res, 422, { error: 'no_rows', message: 'No data rows found. Check the file is a CSV or tab-separated export.' });
    const headers = rows[0].map(h => String(h || '').trim());
    return json(res, 200, {
      ok: true,
      delimiter,
      headers,
      rowCount: rows.length - 1,
      sample: rows.slice(1, 6).map(r => headers.reduce((o, h, i) => { o[h] = r[i] ?? ''; return o; }, {})),
      suggestedMap: suggestFeedMapping(headers),
    });
  }

  // Step two: apply the mapping. Always runs as a dry run unless the caller
  // explicitly commits, so staff see the damage before it happens.
  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/feed/import') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req, FEED_MAX_BYTES); } catch { return json(res, 400, { error: 'invalid_json', message: 'That file could not be read, it may be larger than 25MB.' }); }
    const data = readPcBuilder();
    const supplier = data.suppliers.find(s => s.id === body.supplierId);
    if (!supplier) return json(res, 404, { error: 'supplier_not_found' });
    const map = body.columnMap || supplier.columnMap || {};
    if (!map.supplierSku || !map.name || !map.price) {
      return json(res, 422, { error: 'mapping_incomplete', message: 'Map at least the SKU, name and price columns before importing.' });
    }
    const text = String(body.csv || '');
    const delimiter = body.delimiter || detectDelimiter(text);
    const rows = parseDelimited(text, delimiter);
    if (rows.length < 2) return json(res, 422, { error: 'no_rows' });

    const headers = rows[0].map(h => String(h || '').trim());
    const colOf = (field) => headers.indexOf(map[field]);
    const idx = {
      sku: colOf('supplierSku'), name: colOf('name'), brand: colOf('brand'),
      price: colOf('price'), stock: colOf('stock'), category: colOf('category'),
    };
    if (idx.sku < 0 || idx.name < 0 || idx.price < 0) {
      return json(res, 422, { error: 'mapping_invalid', message: 'A mapped column is not present in this file. Re-check the mapping against the file you uploaded.' });
    }
    const rules = supplier.categoryRules || DEFAULT_FEED_CATEGORY_RULES;
    const commit = body.commit === true;

    // Existing parts from this supplier, keyed by SKU, so a re-import updates
    // rather than duplicates.
    const bySku = new Map();
    for (const p of data.parts) {
      if (p.supplierId === supplier.id && p.supplierSku) bySku.set(String(p.supplierSku).toLowerCase(), p);
    }

    const summary = { created: 0, priceChanged: 0, unchanged: 0, skippedNoCategory: 0, skippedBadPrice: 0, rows: rows.length - 1 };
    const samples = { created: [], priceChanged: [] };
    const now = new Date().toISOString();

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      const sku = String(row[idx.sku] ?? '').trim();
      // Distributor descriptions wrap across lines and pad with runs of spaces,
      // which would otherwise land verbatim in a part name and then in a quote.
      const name = String(row[idx.name] ?? '').replace(/\s+/g, ' ').trim();
      if (!sku || !name) continue;
      const cost = parseFeedNumber(row[idx.price]);
      const supplierCategory = idx.category >= 0 ? String(row[idx.category] ?? '') : '';
      const category = categoriseFeedRow(`${supplierCategory} ${name}`, rules);
      if (!category) { summary.skippedNoCategory++; continue; }
      if (cost == null) { summary.skippedBadPrice++; continue; }

      const brand = idx.brand >= 0 ? String(row[idx.brand] ?? '').replace(/\s+/g, ' ').trim() : '';
      const stock = idx.stock >= 0 ? parseFeedNumber(row[idx.stock]) : null;
      const existing = bySku.get(sku.toLowerCase());

      if (existing) {
        const sell = existing.priceLocked ? Number(existing.priceAud) || 0 : feedSellPrice(cost, supplier, existing.category || category);
        const changed = (Number(existing.cost) || 0) !== cost || (Number(existing.priceAud) || 0) !== sell;
        if (changed) {
          summary.priceChanged++;
          if (samples.priceChanged.length < 8) {
            samples.priceChanged.push({ name: existing.name, from: Number(existing.priceAud) || 0, to: sell, costFrom: Number(existing.cost) || 0, costTo: cost });
          }
          if (commit) {
            // Specs are staff-curated and a price file knows nothing about
            // socket or GPU clearance, so they are never touched here. The
            // category is left alone too, staff may have recategorised a row
            // the rules got wrong.
            existing.cost = cost;
            existing.priceAud = sell;
            if (stock != null) existing.stock = stock;
            existing.supplierPrice = cost;
            existing.feedName = name;
            existing.updatedAt = now;
          }
        } else {
          summary.unchanged++;
        }
        continue;
      }

      summary.created++;
      if (samples.created.length < 8) samples.created.push({ name, category, cost, price: feedSellPrice(cost, supplier, category) });
      if (commit) {
        data.parts.push({
          id: 'pcp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
          category,
          name,
          brand,
          sku,
          supplierId: supplier.id,
          supplierSku: sku,
          supplierPrice: cost,
          cost,
          priceAud: feedSellPrice(cost, supplier, category),
          stock: stock != null ? stock : null,
          specs: {},
          notes: '',
          feedName: name,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    if (commit) {
      const sIdx = data.suppliers.findIndex(s => s.id === supplier.id);
      data.suppliers[sIdx] = { ...supplier, columnMap: map, lastImportAt: now, lastImportCounts: summary };
      writePcBuilder(data);
    }

    return json(res, 200, { ok: true, dryRun: !commit, summary, samples });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/parts/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.name || !String(body.name).trim()) return json(res, 400, { error: 'name_required' });
    if (!body.category) return json(res, 400, { error: 'category_required' });
    const data = readPcBuilder();
    const idx = data.parts.findIndex(p => p.id && p.id === body.id);
    const prev = idx >= 0 ? data.parts[idx] : null;
    const specs = body.specs && typeof body.specs === 'object' ? body.specs : {};
    // Once a human has touched the specs of a part that came from the built-in
    // catalog, re-running the seed leaves it alone. Their figure was checked,
    // the shipped default was not.
    const specsTouched = !!prev && !!prev.seedId && JSON.stringify(prev.specs || {}) !== JSON.stringify(specs);
    const item = {
      ...body,
      id: body.id || 'pcp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      name: String(body.name).trim(),
      priceAud: Number(body.priceAud) || 0,
      cost: Number(body.cost) || 0,
      specs,
      specsEditedByStaff: (prev && prev.specsEditedByStaff) || specsTouched,
      // Editing the specs is the act of checking them, so the badge clears.
      specsNeedCheck: specsTouched ? false : (body.specsNeedCheck || false),
      updatedAt: new Date().toISOString(),
    };
    if (idx >= 0) { data.parts[idx] = item; } else { item.createdAt = item.updatedAt; data.parts.push(item); }
    writePcBuilder(data);
    return json(res, 200, { ok: true, item });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/parts/delete') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readPcBuilder();
    // A part still sitting in a saved build keeps that build readable through
    // the snapshot stored on the build item, so deleting is safe here.
    data.parts = data.parts.filter(p => p.id !== body.id);
    writePcBuilder(data);
    return json(res, 200, { ok: true });
  }

  // Bring catalog products in as parts so stock the shop already lists does not
  // have to be typed twice. Specs start empty and are filled in by staff.
  // Load the built-in component catalog (pc-parts-seed.js). Keyed by seedId so
  // re-running it corrects specs rather than duplicating parts. Specs a staff
  // member has edited are left alone: a shipped default must never overwrite a
  // figure someone checked against the manufacturer.
  // Look one part up in Icecat by part number. This is the route to the specs
  // no bulk dataset carries (case clearances, cooler heights, board M.2 counts),
  // and it is per-part on purpose: ordering per build means the useful question
  // is "what are the specs of this exact thing I am about to quote".
  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/icecat/lookup') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const category = body.category || 'other';
    // Falls back to the model name as the product code. Many component brands
    // use the model name as their Icecat product code, so this succeeds often
    // enough to be worth trying before asking someone to find the box.
    const result = await icecat.lookup({
      gtin: body.gtin, brand: body.brand, mpn: body.mpn || body.productName,
      credentials: getIcecatCredentials(),
    });
    if (!result.ok) {
      const status = result.reason === 'not_configured' || result.reason === 'bad_credentials' ? 503
        : result.reason === 'not_found' ? 404
        : result.reason === 'brand_restricted' ? 403 : 502;
      return json(res, status, { error: result.reason, message: result.message });
    }
    const mapped = icecat.mapIcecatFeatures(result.data, category);
    const info = result.data.GeneralInfo || {};
    return json(res, 200, {
      ok: true,
      title: info.Title || info.ProductName || '',
      brand: (info.Brand && (info.Brand.Value || info.Brand)) || body.brand || '',
      specs: mapped.specs,
      matched: mapped.matched,
      // So the UI can say whether this came from a real part number or a guess
      // at the model name, which is worth knowing before applying it.
      matchedBy: body.mpn ? 'part number' : body.gtin ? 'barcode' : 'model name',
      // Everything the datasheet had that this mapping does not know about, so
      // a spec we could be reading is visible rather than silently discarded.
      unmatched: mapped.unmatched.slice(0, 60),
    });
  }

  // Bulk enrichment. The builder is used before anything is ordered, so there
  // is no box and no supplier quote to read a part number off, and staff should
  // not be researching parts by hand. This walks the library looking up parts by
  // brand and model name, which is what many manufacturers use as their Icecat
  // product code, and fills in the fit specs no public dataset carries.
  //
  // Done in batches the client loops over, so progress is visible and a long
  // run can be stopped. Parts already tried are skipped, so repeated runs cost
  // nothing and only reach newly imported parts.
  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/icecat/enrich') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const creds = getIcecatCredentials();
    if (!creds.username) return json(res, 503, { error: 'not_configured', message: 'Add an Icecat integration under Settings, Integrations first.' });

    const category = body.category;
    if (!ICECAT_FIT_SPECS[category]) return json(res, 400, { error: 'bad_category' });
    const limit = Math.min(Math.max(parseInt(body.limit) || 20, 1), 50);
    // new     : parts never tried, or last tried over a month ago (the default)
    // retry   : also parts already tried and not found, ignoring the month wait
    // refresh : everything, including parts that already have their specs
    const mode = ['new', 'retry', 'refresh'].includes(body.mode) ? body.mode : 'new';
    const cutoff = Date.now() - 30 * 864e5;

    const now = new Date().toISOString();
    const data = readPcBuilder();
    const needed = ICECAT_FIT_SPECS[category];

    // Retry and refresh wipe the slate rather than tracking what has already
    // been re-attempted. Starting a retry clears the tried marks on the parts
    // it covers, putting them back to never-run, and the pass then behaves
    // exactly like a fresh one: the outstanding count starts high and drains.
    //
    // Tracking it any other way left the figure standing still, because the
    // work left in a retry is total minus complete, which retrying does not
    // change. The marker below exists only so the wipe happens once at the
    // start of a run and not on every batch.
    const passKey = `icecatPass:${category}`;
    const existingPass = data.sourceState[passKey];
    if (mode !== 'new' && (!existingPass || existingPass.mode !== mode)) {
      let cleared = 0;
      for (const p of data.parts) {
        if (p.category !== category || p.specsEditedByStaff) continue;
        // Refresh covers everything; retry covers what still lacks its specs.
        if (mode === 'retry' && hasAllSpecs(p, needed)) continue;
        if (p.icecatTriedAt || p.icecatOutcome) {
          delete p.icecatTriedAt;
          delete p.icecatOutcome;
          cleared++;
        }
      }
      data.sourceState[passKey] = { mode, startedAt: now, cleared };
    } else if (mode === 'new' && existingPass) {
      delete data.sourceState[passKey];
    }
    const hasAll = (p) => hasAllSpecs(p, needed);
    const candidates = data.parts.filter(p => {
      if (p.category !== category) return false;
      // A figure someone has checked is never re-fetched, in any mode.
      if (p.specsEditedByStaff) return false;
      if (ICECAT_MPN_ONLY.has(category) && !icecatHasMpn(p)) return false;
      if (mode !== 'refresh' && hasAll(p)) return false;
      // Applies in every mode now. Retry and refresh cleared the marks up
      // front, so anything still carrying one was done during this run.
      if (p.icecatTriedAt && Date.parse(p.icecatTriedAt) > cutoff) return false;
      return !!(p.brand && (p.sourceName || p.name));
    });

    // Least recently tried first, never-tried before that. Without this,
    // retry and refresh take the same head of the list on every batch: nothing
    // filters an already-tried part out in those modes, so a run would loop
    // over the first twenty-five parts and never reach the rest.
    const triedAt = (p) => (p.icecatTriedAt ? Date.parse(p.icecatTriedAt) || 0 : 0);
    if (mode !== 'new') candidates.sort((a, b) => triedAt(a) - triedAt(b));
    const batch = candidates.slice(0, limit);
    const summary = { tried: 0, found: 0, filled: 0, noMatch: 0, restricted: 0, failed: 0, remaining: Math.max(candidates.length - batch.length, 0) };
    const examples = [];

    // A few lookups in flight at once. Sequentially, a category of five
    // thousand parts takes close to half an hour at roughly a third of a
    // second each; this keeps it to a few minutes without hammering Icecat.
    const CONCURRENCY = 5;
    let aborted = null;
    const runOne = async (part) => {
      if (aborted) return;
      summary.tried++;
      const result = await icecat.lookup({
        brand: part.brand, mpn: pcProductCode(part), credentials: creds,
      });
      part.icecatTriedAt = now;
      if (!result.ok) {
        // Why it failed is kept on the part. "No such product" and "this brand
        // needs a paid subscription" are very different: the second is a
        // product Icecat holds and we are simply not entitled to read, so the
        // count of those is what says whether paying would be worth it.
        part.icecatOutcome = result.reason === 'brand_restricted' ? 'restricted'
          : result.reason === 'not_found' ? 'not_found' : 'error';
        if (result.reason === 'not_found') summary.noMatch++;
        else if (result.reason === 'brand_restricted') summary.restricted++;
        else summary.failed++;
        // A credentials problem affects every row, so stop rather than burning
        // through the library marking thousands of parts as tried.
        if (result.reason === 'bad_credentials' || result.reason === 'not_configured') aborted = result;
        return;
      }
      summary.found++;
      part.icecatOutcome = 'found';
      // Keep the identifiers the datasheet came back with. Nothing else in the
      // system supplies a part number: no public dataset carries one, so the
      // library had none at all, which made every part number field decorative
      // and any lookup depending on one impossible. A successful match is the
      // one moment the real code is known, so it is recorded, which makes the
      // part searchable by the number printed on its box and makes any later
      // lookup exact instead of a guess at the model name.
      const info = result.data.GeneralInfo || {};
      const partCode = info.BrandPartCode || info.ProductCode;
      if (!part.mpn && partCode) part.mpn = String(partCode).trim();
      const gtins = Array.isArray(info.GTIN) ? info.GTIN : (info.GTIN ? [info.GTIN] : []);
      if (!part.gtin && gtins.length) part.gtin = String(gtins[0]).trim();
      const mapped = icecat.mapIcecatFeatures(result.data, category);
      const before = JSON.stringify(part.specs || {});
      const owner = { ...(part.specOwner || {}) };
      const merged = { ...(part.specs || {}) };
      for (const [field, value] of Object.entries(mapped.specs)) {
        const cur = merged[field];
        const empty = cur === undefined || cur === null || cur === '';
        // Icecat is the manufacturer's own datasheet, so it outranks the
        // scraped listings, but never a figure a staff member has checked.
        if (empty || sourceRank('icecat') >= sourceRank(owner[field])) {
          merged[field] = value;
          owner[field] = 'icecat';
        }
      }
      if (JSON.stringify(merged) !== before) {
        part.specs = merged;
        part.specOwner = owner;
        part.specsNeedCheck = false;
        part.updatedAt = now;
        summary.filled++;
        if (examples.length < 6) examples.push({ name: part.name, gained: needed.filter(k => merged[k] != null) });
      }
    };

    for (let i = 0; i < batch.length; i += CONCURRENCY) {
      if (aborted) break;
      await Promise.all(batch.slice(i, i + CONCURRENCY).map(runOne));
    }
    summary.remaining = Math.max(candidates.length - batch.length, 0);
    if (summary.remaining === 0) delete data.sourceState[passKey];
    writePcBuilder(data);
    if (aborted) return json(res, 503, { error: aborted.reason, message: aborted.message });
    return json(res, 200, { ok: true, category, summary, examples });
  }

  // ── Manufacturer spec pages ────────────────────────────────────────────────
  //
  // Icecat's free tier leaves the fit specs empty for most cases, coolers and
  // power supplies, and those are the figures a build is wrong without. The
  // manufacturer publishes all of them, so this reads them from the source,
  // and takes the product photo from the same page while it is open.

  // Step one, run per vendor: collect the product URLs from the vendor's own
  // listing pages. Done once and cached, so matching a part to a page after
  // this costs no requests at all. Without it, every part would need a search
  // request before its page could even be found, which is four times the
  // traffic for the same result.
  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/vendor/index') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const v = vendor.VENDOR_BY_ID[body.vendorId];
    if (!v) return json(res, 400, { error: 'bad_vendor' });

    const result = await vendor.crawlVendor(v);
    const data = readPcBuilder();
    data.sourceState[`vendorIndex:${v.id}`] = {
      urls: result.urls,
      indexedAt: new Date().toISOString(),
      pagesFetched: result.pagesFetched,
      problems: result.problems.slice(0, 10),
    };
    writePcBuilder(data);
    return json(res, 200, {
      ok: true, vendorId: v.id, label: v.label,
      found: result.urls.length, pagesFetched: result.pagesFetched,
      problems: result.problems.slice(0, 10),
    });
  }

  // Step two: match parts to those URLs and read one page each.
  //
  // Batched like the Icecat pass so progress is visible and a run can be
  // stopped, but slower on purpose. Concurrency of two with a pause between
  // requests is roughly a browsing human, and a part is fetched once and never
  // again. Hammering a site in a loop is what got this business's own address
  // blocked by PCPartPicker, and that took the site away from staff browsers
  // across the whole network. Being slow costs nothing here.
  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/vendor/fetch') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const v = vendor.VENDOR_BY_ID[body.vendorId];
    if (!v) return json(res, 400, { error: 'bad_vendor' });
    const category = body.category;
    const limit = Math.min(Math.max(parseInt(body.limit) || 10, 1), 25);
    const mode = ['new', 'retry'].includes(body.mode) ? body.mode : 'new';

    const data = readPcBuilder();
    const index = data.sourceState[`vendorIndex:${v.id}`];
    if (!index || !index.urls?.length) {
      return json(res, 409, { error: 'not_indexed', message: `Index ${v.label} first.` });
    }
    const urls = index.urls.filter(u => !category || u.category === category).map(u => u.url);
    if (!urls.length) return json(res, 200, { ok: true, summary: { tried: 0, remaining: 0 }, note: 'No indexed pages for that category.' });

    const candidates = data.parts.filter(p => {
      if (category && p.category !== category) return false;
      if (!vendor.vendorMatchesPart(v, p)) return false;
      if (p.specsEditedByStaff) return false;
      if (mode === 'new' && p.vendorTriedAt) return false;
      return true;
    });

    const batch = candidates.slice(0, limit);
    const summary = { tried: 0, matched: 0, filled: 0, images: 0, noPage: 0, blocked: 0, failed: 0, remaining: Math.max(candidates.length - batch.length, 0) };
    const examples = [];
    const now = new Date().toISOString();
    let blockedRun = false;

    const runOne = async (part) => {
      if (blockedRun) return;
      summary.tried++;
      part.vendorTriedAt = now;
      const match = vendor.matchUrl(part, urls, v.brands);
      if (!match) { part.vendorOutcome = 'no_page'; summary.noPage++; return; }
      summary.matched++;

      const pageUrl = v.specPath ? v.specPath(match.url) : match.url;
      const page = await vendor.fetchPage(pageUrl);
      if (!page.ok) {
        part.vendorOutcome = page.reason === 'blocked' ? 'blocked' : 'error';
        if (page.reason === 'blocked') {
          summary.blocked++;
          // Bot protection applies to the whole site, not to one page, so
          // carrying on would mean marking every remaining part as tried
          // against a wall. Stop and say so instead.
          blockedRun = true;
        } else summary.failed++;
        return;
      }
      part.vendorUrl = match.url;

      const { specs: found } = vendor.extractSpecs(page.html, part.category);
      const owner = { ...(part.specOwner || {}) };
      const merged = { ...(part.specs || {}) };
      let changed = false;
      for (const [field, value] of Object.entries(found)) {
        const cur = merged[field];
        const empty = cur === undefined || cur === null || cur === '';
        // The manufacturer's own page is the best source there is, so it
        // outranks the scraped datasets and Icecat alike, but never a figure a
        // staff member has checked by hand.
        if (empty || sourceRank('vendor') >= sourceRank(owner[field])) {
          if (merged[field] !== value) changed = true;
          merged[field] = value;
          owner[field] = 'vendor';
        }
      }
      if (changed) {
        part.specs = merged;
        part.specOwner = owner;
        part.specsNeedCheck = false;
        part.updatedAt = now;
        summary.filled++;
        if (examples.length < 6) examples.push({ name: part.name, url: match.url, gained: Object.keys(found) });
      }

      // The picture, from the page already in hand. Keyed by what it shows
      // rather than by the part, so a memory line downloads once and every kit
      // in it points at the same file.
      const key = partImages.imageKey(part);
      if (!partImages.hasImage(key)) {
        // Some vendors split the specs and the pictures across two URLs. Asus
        // puts the table on a /spec tab that carries no images at all, which
        // is why it read specs for every board and stored no photo for any of
        // them. Where that is the case the product page is fetched as well.
        let imageHtml = page.html, imageBase = page.url;
        if (v.imagePath && v.imagePath(match.url) !== pageUrl) {
          const imgPage = await vendor.fetchPage(v.imagePath(match.url));
          if (imgPage.ok) { imageHtml = imgPage.html; imageBase = imgPage.url; }
        }
        // The part is passed in so the picture is chosen for this exact
        // colourway. Without it, every Meshify 3 shares one photo whatever
        // colour it is.
        const src = vendor.extractImage(imageHtml, imageBase, part, v.brands);
        if (src) {
          const img = await vendor.fetchBinary(src);
          if (img.ok) {
            const stored = await partImages.storeImage(key, img.buffer);
            if (stored.ok) summary.images++;
          }
        }
      }
      if (partImages.hasImage(key)) {
        part.imageKey = key;
        part.imageUrls = partImages.urlsFor(key);
      }
      part.vendorOutcome = changed ? 'found' : (part.imageKey ? 'image_only' : 'no_specs');
    };

    // Two at a time with a pause between rounds. A category of five thousand
    // parts is a long job at this rate, which is why it is batched and
    // resumable rather than sped up.
    const CONCURRENCY = 2;
    for (let i = 0; i < batch.length && !blockedRun; i += CONCURRENCY) {
      await Promise.all(batch.slice(i, i + CONCURRENCY).map(runOne));
      if (i + CONCURRENCY < batch.length) await vendor.sleep(600);
    }
    summary.remaining = Math.max(candidates.length - batch.length, 0);
    writePcBuilder(data);
    return json(res, 200, { ok: true, vendorId: v.id, category, summary, examples, blocked: blockedRun });
  }

  // Undo a bad fetch.
  //
  // The first version of the page parser paired a label with whatever text
  // followed it, which on a page that is a run of section headings pairs each
  // heading with the next one. Asus's spec tab is exactly that, and it wrote
  // chipset "Memory", memory type "Graphics" and socket "CPU" into the library
  // as though they were readings. The parser validates now, but values written
  // before it did are still sitting there, and a wrong spec is worse than a
  // missing one because the fit checks act on it.
  //
  // This re-checks every spec the vendor fetch owns and removes the ones that
  // could not be true, leaving specs from other sources and anything a staff
  // member has edited untouched. Parts it clears are put back to never-tried so
  // a later run can read them again properly.
  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/vendor/repair') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const data = readPcBuilder();
    let checked = 0, cleared = 0, partsAffected = 0;
    const examples = [];
    for (const part of data.parts) {
      if (!part.specOwner || part.specsEditedByStaff) continue;
      let touched = false;
      for (const [field, owner] of Object.entries(part.specOwner)) {
        if (owner !== 'vendor') continue;
        checked++;
        const value = (part.specs || {})[field];
        if (value === undefined || value === null || value === '') continue;
        if (vendor.validate(field, value) !== null) continue;
        if (examples.length < 10) examples.push({ name: part.name, field, was: value });
        delete part.specs[field];
        delete part.specOwner[field];
        cleared++;
        touched = true;
      }
      if (touched) {
        partsAffected++;
        // Back to never-tried, so the part is fetched again with the parser
        // that validates rather than being skipped as already done.
        delete part.vendorTriedAt;
        delete part.vendorOutcome;
      }
    }
    if (cleared) writePcBuilder(data);
    return json(res, 200, { ok: true, checked, cleared, partsAffected, examples });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/pc-builder/vendor/status') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    const data = readPcBuilder();
    const vendors = vendor.VENDORS.map(v => {
      const index = data.sourceState[`vendorIndex:${v.id}`];
      const parts = data.parts.filter(p => vendor.vendorMatchesPart(v, p));
      const byCategory = {};
      for (const p of parts) {
        const c = (byCategory[p.category] = byCategory[p.category] || { total: 0, tried: 0, filled: 0, withImage: 0, noPage: 0 });
        c.total++;
        if (p.vendorTriedAt) c.tried++;
        if (p.vendorOutcome === 'found') c.filled++;
        if (p.imageKey) c.withImage++;
        if (p.vendorOutcome === 'no_page') c.noPage++;
      }
      return {
        id: v.id, label: v.label,
        categories: v.roots.map(r => r.category),
        indexed: index ? { count: index.urls.length, at: index.indexedAt } : null,
        parts: parts.length,
        byCategory,
      };
    });
    // Images are counted off disk rather than from the library, so a figure
    // here is what actually exists rather than what was once recorded.
    return json(res, 200, {
      vendors,
      imagesStored: partImages.countStored(),
      resizerAvailable: partImages.sharpAvailable(),
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/pc-builder/icecat/status') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    // Progress is reported from the library itself rather than counted up
    // during a run. A run does 25 parts at a time out of thousands, so a
    // per-run counter resets to zero on every restart and never visibly moves,
    // which reads as though nothing was kept.
    const data = readPcBuilder();
    const progress = {};
    for (const [cat, needed] of Object.entries(ICECAT_FIT_SPECS)) {
      // For part-number-only categories, count only the parts that can
      // actually be looked up, so the totals do not imply work that cannot
      // happen.
      const parts = data.parts.filter(p => p.category === cat && (!ICECAT_MPN_ONLY.has(cat) || icecatHasMpn(p)));
      const complete = parts.filter(p => needed.every(k => {
        const v = (p.specs || {})[k];
        return v !== undefined && v !== null && v !== '';
      }));
      const done = new Set(complete);
      const tried = parts.filter(p => p.icecatTriedAt && !done.has(p));
      const restricted = tried.filter(p => p.icecatOutcome === 'restricted');
      const errored = tried.filter(p => p.icecatOutcome === 'error');
      progress[cat] = {
        mpnOnly: ICECAT_MPN_ONLY.has(cat),
        total: parts.length,
        complete: complete.length,
        tried: tried.length,
        // Held by Icecat but behind a Full Icecat subscription.
        restricted: restricted.length,
        // Looked up, no such product. Parts tried before this outcome was
        // recorded fall here too, since there is no way to tell retrospectively.
        notFound: tried.length - restricted.length - errored.length,
        errored: errored.length,
        outstanding: parts.length - complete.length - tried.length,
      };
      const openPass = data.sourceState[`icecatPass:${cat}`];
      if (openPass) progress[cat].pass = { mode: openPass.mode, startedAt: openPass.startedAt };
    }
    return json(res, 200, { configured: !!getIcecatCredentials().username, progress });
  }

  // ── External spec datasets ─────────────────────────────────────────────────
  // Sources are declared in pc-datasources.js. Syncing pulls each file, maps it
  // into our schema and upserts by seedId, so it can be re-run safely and never
  // clobbers a spec someone has checked.
  if (req.method === 'GET' && url.pathname === '/api/admin/pc-builder/sources') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    const data = readPcBuilder();
    return json(res, 200, {
      sources: DATA_SOURCES.map(src => ({
        id: src.id, label: src.label, category: src.category,
        provenance: src.provenance, gives: src.gives, url: src.url,
        state: data.sourceState[src.id] || null,
      })),
    });
  }

  // One source per request. The client drives the loop so it can show progress
  // and so a single slow dataset cannot time out the whole run.
  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/sources/sync') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const src = DATA_SOURCES.find(x => x.id === body.sourceId);
    if (!src) return json(res, 404, { error: 'source_not_found' });

    const started = Date.now();
    let items;
    try {
      if (src.kind === 'builtin') {
        // Built-in catalogs ship with the site, so they are read straight off
        // disk with no network involved and work even when nothing else does.
        items = parseSource(src, null);
      } else if (src.kind === 'bundle') {
        // Accessories and peripherals span several small files. One failing
        // file should not lose the rest, so each is caught on its own and the
        // failures are reported rather than silently dropped.
        items = [];
        const failed = [];
        for (const file of src.files()) {
          try {
            const rows = JSON.parse(await fetchDataset(file.url));
            items = items.concat(file.map(rows));
          } catch (err) {
            failed.push(`${file.url.split('/').pop()} (${err && err.message})`);
          }
        }
        if (!items.length && failed.length) throw new Error(failed.join('; '));
        if (failed.length) console.error('[pc-datasource]', src.id, 'partial:', failed.join('; '));
        // Same de-duplication the single-file path applies.
        const seen = new Set();
        items = items.filter(i => !seen.has(i.seedId) && seen.add(i.seedId));
      } else {
        items = parseSource(src, await fetchDataset(src.url));
      }
    } catch (err) {
      const data = readPcBuilder();
      const state = { lastAttemptAt: new Date().toISOString(), error: String(err && err.message || err).slice(0, 200) };
      data.sourceState[src.id] = { ...(data.sourceState[src.id] || {}), ...state };
      writePcBuilder(data);
      console.error('[pc-datasource]', src.id, err && err.message);
      return json(res, 502, { error: 'source_unavailable', message: `Could not read ${src.label}: ${state.error}` });
    }
    if (!items.length) return json(res, 422, { error: 'source_empty', message: `${src.label} returned no usable rows.` });

    const data = readPcBuilder();
    const summary = upsertSeedParts(data, items, { sourceId: src.id, mergeByName: !!src.mergeByName });
    data.sourceState[src.id] = {
      lastSyncAt: new Date().toISOString(),
      lastAttemptAt: new Date().toISOString(),
      rows: items.length,
      summary,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      error: null,
    };
    writePcBuilder(data);
    auditAdminAction({ req, session, action: 'pc-builder.source.sync', result: { status: 'ok', changed: { source: src.id, ...summary } } });
    return json(res, 200, { ok: true, sourceId: src.id, label: src.label, rows: items.length, summary, partCount: data.parts.length });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/parts/import') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const ids = Array.isArray(body.productIds) ? body.productIds : [];
    const category = body.category || 'other';
    if (!ids.length) return json(res, 400, { error: 'no_products' });
    const products = readProducts();
    const data = readPcBuilder();
    const now = new Date().toISOString();
    const added = [];
    for (const pid of ids) {
      const p = products.find(x => x.id === pid);
      if (!p) continue;
      if (data.parts.some(x => x.productId === pid)) continue;
      const item = {
        id: 'pcp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        category,
        name: p.name || p.title || p.sku || 'Product',
        brand: p.brand || '',
        sku: p.sku || '',
        priceAud: Number(p.priceAud ?? p.price) || 0,
        cost: Number(p.cost) || 0,
        productId: p.id,
        specs: {},
        notes: '',
        createdAt: now,
        updatedAt: now,
      };
      data.parts.push(item);
      added.push(item);
    }
    writePcBuilder(data);
    return json(res, 200, { ok: true, items: added, parts: data.parts });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/builds/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readPcBuilder();
    const idx = data.builds.findIndex(b => b.id && b.id === body.id);
    const item = {
      ...body,
      id: body.id || 'pcb-' + Date.now(),
      ref: body.ref || (idx >= 0 ? data.builds[idx].ref : nextPcBuildRef(data.builds)),
      name: String(body.name || '').trim() || 'Untitled build',
      items: Array.isArray(body.items) ? body.items : [],
      labour: Array.isArray(body.labour) ? body.labour : [],
      status: body.status || 'draft',
      updatedAt: new Date().toISOString(),
    };
    if (idx >= 0) { data.builds[idx] = item; } else { item.createdAt = item.updatedAt; data.builds.push(item); }
    writePcBuilder(data);
    return json(res, 200, { ok: true, item });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/builds/delete') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readPcBuilder();
    data.builds = data.builds.filter(b => b.id !== body.id);
    writePcBuilder(data);
    return json(res, 200, { ok: true });
  }

  // Turn a build into a real quote. Line items arrive priced from the browser
  // but are re-derived here from the stored part prices so a stale tab cannot
  // quote yesterday's numbers.
  if (req.method === 'POST' && url.pathname === '/api/admin/pc-builder/builds/quote') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readPcBuilder();
    const build = data.builds.find(b => b.id === body.buildId);
    if (!build) return json(res, 404, { error: 'build_not_found' });

    const partsById = new Map(data.parts.map(p => [p.id, p]));
    const lineItems = [];
    for (const it of build.items || []) {
      const part = partsById.get(it.partId) || it.snapshot;
      if (!part) continue;
      const qty = Math.max(1, Number(it.qty) || 1);
      lineItems.push({
        id: `pcb-${lineItems.length}-${part.id || 'part'}`,
        description: `${PC_PART_CATEGORY_LABELS[part.category] || 'Part'}: ${pcPartDisplayName(part)}`,
        amount: Number(part.priceAud) || 0,
        qty,
      });
    }
    for (const l of build.labour || []) {
      if (!l || (!l.description && !l.amount)) continue;
      lineItems.push({
        id: `pcb-labour-${lineItems.length}`,
        description: l.description || 'Assembly',
        amount: Number(l.amount) || 0,
        qty: Math.max(1, Number(l.qty) || 1),
      });
    }
    if (!lineItems.length) return json(res, 400, { error: 'build_empty' });

    const subtotal = Math.round(lineItems.reduce((s, i) => s + i.amount * i.qty, 0) * 100) / 100;
    const discountType = build.discountType || 'percent';
    const discountValue = Number(build.discountValue) || 0;
    const discountAmount = Math.round(
      (discountType === 'percent' ? subtotal * (discountValue / 100) : discountValue) * 100
    ) / 100;
    const total = Math.round((subtotal - Math.min(discountAmount, subtotal)) * 100) / 100;

    const quotes = readQuotes();
    // Re-quoting a build updates the quote it already produced rather than
    // leaving a trail of near-identical drafts behind.
    const existing = build.quoteId ? quotes.find(q => q.id === build.quoteId) : null;
    const quote = {
      ...(existing || {}),
      id: existing?.id || 'quot-' + Date.now(),
      quoteRef: existing?.quoteRef || nextQuoteRef(quotes),
      cust: build.cust || existing?.cust || '',
      email: build.email || existing?.email || '',
      phone: build.phone || existing?.phone || '',
      loc: build.loc || existing?.loc || '',
      shippingAddress: build.shippingAddress || existing?.shippingAddress || '',
      lineItems,
      validDays: Number(build.validDays) || 30,
      discountType,
      discountValue: discountValue || '',
      discountAmount: Math.min(discountAmount, subtotal),
      total,
      notes: build.notes || '',
      status: existing?.status || 'in-review',
      sourcePcBuildId: build.id,
      createdAt: existing?.createdAt || new Date().toISOString(),
      date: existing?.date || new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }),
    };
    const qIdx = quotes.findIndex(q => q.id === quote.id);
    if (qIdx >= 0) { quotes[qIdx] = quote; } else { quotes.push(quote); }
    writeQuotes(quotes);

    const bIdx = data.builds.findIndex(b => b.id === build.id);
    data.builds[bIdx] = { ...build, quoteId: quote.id, quoteRef: quote.quoteRef, status: build.status === 'draft' ? 'quoted' : build.status, updatedAt: new Date().toISOString() };
    writePcBuilder(data);

    return json(res, 200, { ok: true, quote, build: data.builds[bIdx] });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/safety-notices/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!String(body.customerName || '').trim()) return json(res, 422, { error: 'customer_required', message: 'Customer name is required.' });
    if (!String(body.deviceDescription || '').trim()) return json(res, 422, { error: 'device_required', message: 'Device description is required.' });
    const notices = readSafetyNotices();
    const idx = notices.findIndex(r => r.id && r.id === body.id);
    // The signer is taken from the authenticated session, never from the request
    // body, so the name on a signed notice cannot be altered by the client.
    body.signedBy = session.username;
    body.signedByStaffId = session.staffId || null;
    body.signedAt = new Date().toISOString();
    if (idx >= 0) { notices[idx] = body; } else {
      body.id = nextSafetyNoticeId(notices);
      body.createdAt = body.createdAt || new Date().toISOString();
      notices.push(body);
    }
    writeSafetyNotices(notices);
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/safety-notices/pdf') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    // An unsaved draft carries no session-derived signer, so stamp one for the
    // preview rather than printing a blank signer name.
    const notice = { ...body, signedBy: body.signedBy || session.username, signedByStaffId: body.signedByStaffId || session.staffId || null };
    const { shop } = readSettings();
    const buffer = await buildSafetyNoticePdf(notice, shop, await signatureForPdf(staffSignaturePath(notice.signedByStaffId)), body.id ? customerSigForPdf('ddn', body.id) : null);
    const safeRef = String(body.id || 'draft').replace(/[^a-zA-Z0-9_-]+/g, '-');
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="dangerous-device-notice-${safeRef}.pdf"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-certificates/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const missing = [!String(body.customerName || '').trim() && 'customer name', !String(body.device || '').trim() && 'the device'].filter(Boolean);
    if (missing.length) return json(res, 422, { error: 'missing_fields', message: `Fill in ${missing.join(' and ')}.` });
    const result = await withFileLock(DEVICE_CERTS_LOCK, async () => {
      const certs = readDeviceCerts();
      const existing = body.id ? certs.find(c => c.id === body.id) : null;
      if (existing && existing.status !== 'draft') return { error: 'An issued certificate can\'t be edited. Void it and issue a new one if something needs to change.' };
      const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);
      const checks = {};
      for (const [k] of DEVICE_CERT_CHECKS) {
        const c = (body.checks || {})[k] || {};
        checks[k] = { result: DEVICE_CERT_RESULTS[c.result] ? c.result : '', note: str(c.note, 300) };
      }
      const cert = {
        ...(existing || {}),
        customerName: str(body.customerName, 120), customerPhone: str(body.customerPhone, 40), customerEmail: str(body.customerEmail, 200),
        repairJobId: str(body.repairJobId, 40), orderId: str(body.orderId, 40),
        device: str(body.device, 160), deviceSerial: str(body.deviceSerial, 120), osVersion: str(body.osVersion, 80), patchLevel: str(body.patchLevel, 80),
        factoryReset: ['yes', 'no'].includes(body.factoryReset) ? body.factoryReset : '',
        requestedBy: str(body.requestedBy, 120), requestRef: str(body.requestRef, 80),
        inspectedAt: str(body.inspectedAt, 10) || new Date().toISOString().slice(0, 10),
        checks, findings: str(body.findings, 3000), actionsTaken: str(body.actionsTaken, 3000), notes: str(body.notes, 3000),
        outcome: DEVICE_CERT_OUTCOMES[body.outcome] ? body.outcome : '',
        status: 'draft',
        updatedAt: new Date().toISOString(),
      };
      if (!existing) { cert.id = nextDeviceCertId(certs); cert.createdAt = cert.updatedAt; cert.createdBy = session.username; certs.push(cert); }
      else certs[certs.indexOf(existing)] = cert;
      writeDeviceCerts(certs);
      return { cert };
    });
    if (result.error) return json(res, 409, { error: 'locked', message: result.error });
    return json(res, 200, { ok: true, item: result.cert });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-certificates/issue') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!staffSignaturePath(session.staffId)) return json(res, 422, { error: 'signature_required', message: 'You have no saved signature. Add one in Settings (your staff profile) before issuing a certificate.' });
    const result = await withFileLock(DEVICE_CERTS_LOCK, async () => {
      const certs = readDeviceCerts();
      const cert = certs.find(c => c.id === body.id);
      if (!cert) return { status: 404, error: 'Certificate not found. Save it first.' };
      if (cert.status !== 'draft') return { status: 409, error: 'This certificate has already been issued.' };
      const problem = deviceCertIssueProblem(cert);
      if (problem) return { status: 422, error: problem };
      // Signed by whoever issues it, from the session, never the request.
      cert.status = 'issued';
      cert.issuedAt = new Date().toISOString();
      cert.signedBy = session.username;
      cert.signedByStaffId = session.staffId || null;
      cert.verifyCode = newVerifyCode();
      writeDeviceCerts(certs);
      return { cert };
    });
    if (result.error) return json(res, result.status, { error: 'cannot_issue', message: result.error });
    auditAdminAction({ req, session, action: 'device-certificate.issue', result: { status: 'ok', changed: { id: result.cert.id, outcome: result.cert.outcome } } });
    return json(res, 200, { ok: true, item: result.cert });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-certificates/void') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const reason = String(body.reason || '').trim().slice(0, 500);
    if (!reason) return json(res, 422, { error: 'reason_required', message: 'Give a reason for voiding the certificate.' });
    const result = await withFileLock(DEVICE_CERTS_LOCK, async () => {
      const certs = readDeviceCerts();
      const cert = certs.find(c => c.id === body.id);
      if (!cert || cert.status !== 'issued') return { error: 'Only an issued certificate can be voided.' };
      Object.assign(cert, { status: 'void', voidedAt: new Date().toISOString(), voidedBy: session.username, voidReason: reason });
      writeDeviceCerts(certs);
      return { cert };
    });
    if (result.error) return json(res, 409, { error: 'cannot_void', message: result.error });
    auditAdminAction({ req, session, action: 'device-certificate.void', result: { status: 'ok', changed: { id: result.cert.id, reason } } });
    return json(res, 200, { ok: true, item: result.cert });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-certificates/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const result = await withFileLock(DEVICE_CERTS_LOCK, async () => {
      const certs = readDeviceCerts();
      const cert = certs.find(c => c.id === body.id);
      if (cert && cert.status !== 'draft') return { error: 'Issued certificates are kept as a record. Void it instead.' };
      writeDeviceCerts(certs.filter(c => c.id !== body.id));
      return {};
    });
    if (result.error) return json(res, 409, { error: 'cannot_delete', message: result.error });
    return json(res, 200, { ok: true });
  }
  // Customer e-signature links for certificates, loan agreements and notices.
  if (req.method === 'GET' && url.pathname === '/api/admin/customer-signing') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    const kind = url.searchParams.get('kind');
    if (!SIGN_KINDS[kind]) return json(res, 400, { error: 'invalid_kind' });
    const requests = readCustomerSigs();
    const id = url.searchParams.get('id');
    if (id) return json(res, 200, { item: signRequestSummary(currentSignRequest(kind, id, requests)) });
    // Without an id: the status of every document of that kind, for list views.
    const items = {};
    for (const r of requests) if (r.kind === kind && !r.revokedAt) items[r.docId] = signRequestStatus(r);
    return json(res, 200, { items });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/customer-signing/link') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const kind = String(body.kind || ''), id = String(body.id || '');
    if (!SIGN_KINDS[kind]) return json(res, 400, { error: 'invalid_kind' });
    const problem = signDocProblem(kind, signDocFor(kind, id));
    if (problem) return json(res, 422, { error: 'not_ready', message: problem });
    const result = await withFileLock(CUSTOMER_SIGS_LOCK, async () => {
      const requests = readCustomerSigs();
      const cur = currentSignRequest(kind, id, requests);
      if (cur && cur.signedAt && !body.again) return { status: 409, error: 'already_signed', message: 'The customer has already signed this document.' };
      // A new link replaces any earlier one, signed or not.
      const now = new Date().toISOString();
      for (const r of requests) if (r.kind === kind && r.docId === id && !r.revokedAt) { r.revokedAt = now; r.revokedBy = session.username; }
      const r = {
        token: crypto.randomBytes(24).toString('base64url'), kind, docId: id,
        createdAt: now, createdBy: session.username,
      };
      requests.push(r);
      writeCustomerSigs(requests);
      return { item: r };
    });
    if (result.error) return json(res, result.status, { error: result.error, message: result.message });
    auditAdminAction({ req, session, action: 'customer-signing.link', result: { status: 'ok', changed: { kind, id } } });
    return json(res, 200, { ok: true, item: signRequestSummary(result.item) });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/customer-signing/cancel') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const kind = String(body.kind || ''), id = String(body.id || '');
    if (!SIGN_KINDS[kind]) return json(res, 400, { error: 'invalid_kind' });
    const result = await withFileLock(CUSTOMER_SIGS_LOCK, async () => {
      const requests = readCustomerSigs();
      const cur = currentSignRequest(kind, id, requests);
      if (!cur) return { status: 404, error: 'not_found', message: 'There is no signing link for this document.' };
      // Removing a signature the customer already gave needs a manager.
      if (cur.signedAt && !(ROLE_LEVELS[session.role] >= ROLE_LEVELS.manager)) return { status: 403, error: 'forbidden', message: 'Only a manager can remove a customer\'s signature.' };
      cur.revokedAt = new Date().toISOString(); cur.revokedBy = session.username;
      writeCustomerSigs(requests);
      return { ok: true, wasSigned: !!cur.signedAt };
    });
    if (result.error) return json(res, result.status, { error: result.error, message: result.message });
    auditAdminAction({ req, session, action: result.wasSigned ? 'customer-signing.remove-signature' : 'customer-signing.cancel', result: { status: 'ok', changed: { kind, id } } });
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-certificates/pdf') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    // A saved certificate prints exactly as stored; an unsaved form prints as a draft.
    const saved = body.id ? readDeviceCerts().find(c => c.id === body.id) : null;
    const cert = saved || { ...body, status: 'draft' };
    const { shop } = readSettings();
    const sig = cert.status !== 'draft' ? await signatureForPdf(staffSignaturePath(cert.signedByStaffId)) : null;
    const buffer = await buildDeviceCertPdf(cert, shop, sig, saved ? customerSigForPdf('cert', saved.id) : null);
    const safeRef = String(cert.id || 'draft').replace(/[^a-zA-Z0-9_-]+/g, '-');
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="device-security-certificate-${safeRef}.pdf"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-loans/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const missing = [
      !String(body.customerName || '').trim() && 'customer name',
      !String(body.customerPhone || '').trim() && 'customer phone',
      !String(body.ownDevice || '').trim() && "the customer's device",
      !body.deviceId && 'the loan device',
    ].filter(Boolean);
    if (missing.length) return json(res, 422, { error: 'missing_fields', message: `Fill in ${missing.join(', ')}.` });
    const result = await withFileLock(DEVICE_LOANS_LOCK, async () => {
      const data = readDeviceLoans();
      const existing = body.id ? data.loans.find(l => l.id === body.id) : null;
      const device = data.devices.find(d => d.id === body.deviceId);
      if (!device && !(existing && existing.deviceId === body.deviceId)) return { error: 'That loan device no longer exists. Pick another one.' };
      if (body.deviceId && !body.returnedAt) {
        const clash = data.loans.find(l => l.deviceId === body.deviceId && !l.returnedAt && l.id !== body.id);
        if (clash) return { error: `That loan device is already out on ${clash.id} (${clash.customerName}). Mark it returned first.` };
      }
      const loan = {
        ...body,
        damageCharge: body.damageCharge === '' || body.damageCharge == null ? '' : Math.round((Number(body.damageCharge) || 0) * 100) / 100,
      };
      // The loan device's name, serial and value come from its record in the
      // device list, never from the request. Name and serial are identifiers,
      // so they follow the device record (e.g. an IMEI added later). The value
      // is copied onto the loan when it is created (or the device is changed)
      // so a signed agreement keeps the value it was printed with; a value
      // still blank is picked up once set.
      const prior = existing && existing.deviceId === body.deviceId ? existing : null;
      loan.loanDevice = device ? device.name : prior.loanDevice;
      loan.loanDeviceSerial = device ? (device.serial || '') : prior.loanDeviceSerial;
      loan.loanDeviceValue = prior && Number(prior.loanDeviceValue) > 0 ? prior.loanDeviceValue : (device && Number(device.value) > 0 ? device.value : '');
      // Accessories handed over, named in the request, priced from the device
      // record. An item already on this loan keeps the value it was given.
      const chosen = new Set((Array.isArray(body.accessoriesSupplied) ? body.accessoriesSupplied : []).map(a => String(a && a.name || a || '').trim()).filter(Boolean));
      const priorAcc = new Map(cleanLoanAccessories(prior && prior.accessoriesSupplied).map(a => [a.name, a]));
      const deviceAcc = cleanLoanAccessories(device ? device.accessories : []);
      loan.accessoriesSupplied = [...chosen].map(name => {
        const old = priorAcc.get(name);
        if (old && Number(old.value) > 0) return old;
        const fromDevice = deviceAcc.find(a => a.name === name);
        return { name, value: fromDevice ? fromDevice.value : (old ? old.value : '') };
      });
      // The agreement is signed by whoever created it, taken from the session
      // and never from the request, and stays theirs when the loan is updated.
      if (existing) {
        loan.signedBy = existing.signedBy; loan.signedByStaffId = existing.signedByStaffId; loan.signedAt = existing.signedAt;
        loan.createdAt = existing.createdAt;
        // The terms a loan was created with never change, whatever is sent.
        loan.termsVersion = Number(existing.termsVersion) || 1;
      } else {
        loan.termsVersion = LOAN_TERMS_VERSION;
        loan.id = nextDeviceLoanId(data.loans);
        loan.createdAt = new Date().toISOString();
        loan.signedBy = session.username; loan.signedByStaffId = session.staffId || null; loan.signedAt = loan.createdAt;
      }
      if (loan.returnedAt && !(existing && existing.returnedAt)) loan.returnedBy = session.username;
      if (!loan.returnedAt) { delete loan.returnedBy; }
      if (existing) data.loans[data.loans.indexOf(existing)] = loan; else data.loans.push(loan);
      writeDeviceLoans(data);
      return { loan };
    });
    if (result.error) return json(res, 409, { error: 'device_on_loan', message: result.error });
    return json(res, 200, { ok: true, item: result.loan });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-loans/pdf') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    // A saved loan prints exactly as stored, with its creator's signature. An
    // unsaved preview takes the device details from the device list and your
    // signature.
    const data = readDeviceLoans();
    const saved = body.id ? data.loans.find(l => l.id === body.id) : null;
    let loan;
    if (saved) {
      // Identifiers come from the current device record, as on save.
      const device = data.devices.find(d => d.id === saved.deviceId);
      loan = device ? { ...saved, loanDevice: device.name, loanDeviceSerial: device.serial || '' } : saved;
    }
    else {
      const device = data.devices.find(d => d.id === body.deviceId);
      if (!device) return json(res, 422, { error: 'device_required', message: 'Pick the loan device first.' });
      loan = { ...body, termsVersion: LOAN_TERMS_VERSION, loanDevice: device.name, loanDeviceSerial: device.serial || '', loanDeviceValue: device.value, signedBy: session.username, signedByStaffId: session.staffId || null };
    }
    if (!saved) {
      const device = data.devices.find(d => d.id === body.deviceId);
      const names = new Set((Array.isArray(body.accessoriesSupplied) ? body.accessoriesSupplied : []).map(a => String(a && a.name || a || '').trim()));
      loan.accessoriesSupplied = cleanLoanAccessories(device.accessories).filter(a => names.has(a.name));
    }
    const unpriced = loanLiabilityItems(loan).filter(it => !(Number(it.value) > 0)).map(it => it.name);
    if (unpriced.length) return json(res, 422, { error: 'value_required', message: `Set a replacement value for ${unpriced.join(', ')} in Loan devices before printing.` });
    const sig = staffSignaturePath(loan.signedByStaffId);
    if (!sig) {
      const who = loan.signedBy && loan.signedBy !== session.username ? `${loan.signedBy} has` : 'You have';
      return json(res, 422, { error: 'signature_required', message: `${who} no saved signature. Add one in Settings (your staff profile) before printing a loan agreement.` });
    }
    const { shop } = readSettings();
    const buffer = await buildDeviceLoanPdf(loan, shop, await signatureForPdf(sig), saved ? customerSigForPdf('loan', saved.id) : null);
    const safeRef = String(body.id || 'draft').replace(/[^a-zA-Z0-9_-]+/g, '-');
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="loan-agreement-${safeRef}.pdf"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-loans/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    await withFileLock(DEVICE_LOANS_LOCK, async () => {
      const data = readDeviceLoans();
      data.loans = data.loans.filter(l => l.id !== body.id);
      writeDeviceLoans(data);
    });
    auditAdminAction({ req, session, action: 'device-loan.delete', result: { status: 'ok', changed: { id: body.id } } });
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-loans/devices/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!String(body.name || '').trim()) return json(res, 422, { error: 'name_required', message: 'Give the device a name, e.g. its make and model.' });
    const saved = await withFileLock(DEVICE_LOANS_LOCK, async () => {
      const data = readDeviceLoans();
      const dev = { ...body, value: body.value === '' || body.value == null ? '' : Math.round((Number(body.value) || 0) * 100) / 100, accessories: cleanLoanAccessories(body.accessories) };
      const idx = dev.id ? data.devices.findIndex(d => d.id === dev.id) : -1;
      if (idx >= 0) data.devices[idx] = dev;
      else { dev.id = 'ld-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex'); data.devices.push(dev); }
      writeDeviceLoans(data);
      return dev;
    });
    return json(res, 200, { ok: true, item: saved });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/device-loans/devices/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    await withFileLock(DEVICE_LOANS_LOCK, async () => {
      const data = readDeviceLoans();
      data.devices = data.devices.filter(d => d.id !== body.id);
      writeDeviceLoans(data);
    });
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/safety-notices/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeSafetyNotices(readSafetyNotices().filter(r => r.id !== body.id));
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/hdd-reports/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const reports = readHddReports();
    const idx = reports.findIndex(r => r.id && r.id === body.id);
    // Signature is tied to the authenticated session, not the client-supplied body
    // it can't be spoofed by editing the "technician" text field.
    body.signedBy = session.username;
    body.signedByStaffId = session.staffId || null;
    body.signedAt = new Date().toISOString();
    if (idx >= 0) { reports[idx] = body; } else {
      body.id = nextHddReportId(reports);
      body.createdAt = body.createdAt || new Date().toISOString();
      reports.push(body);
    }
    writeHddReports(reports);
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/hdd-reports/pdf') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { shop } = readSettings();
    const buffer = await buildHddReportPdf(body, shop);
    const safeRef = String(body.id || 'draft').replace(/[^a-zA-Z0-9_-]+/g, '-');
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="hdd-report-${safeRef}.pdf"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/hdd-reports/delete') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeHddReports(readHddReports().filter(r => r.id !== body.id));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/reviews/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.id) return json(res, 422, { error: 'id_required' });
    const reviews = readReviews();
    const idx = reviews.findIndex(r => r.id === body.id);
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    reviews[idx] = { ...reviews[idx], ...body };
    writeReviews(reviews);
    return json(res, 200, { ok: true, item: reviews[idx] });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/reviews/delete') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeReviews(readReviews().filter(r => r.id !== body.id));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/quotes/send') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const email = body.email || body.customerEmail;
    if (!email) return json(res, 400, { error: 'customer_email_required' });
    const quotes = readQuotes();
    const existingQuote = body.id ? quotes.find(q => q.id === body.id) : null;
    const quoteRef = body.quoteRef || existingQuote?.quoteRef || nextQuoteRef(quotes);
    const now = new Date().toLocaleDateString('en-AU', { day:'2-digit', month:'short', year:'numeric' });
    const quoteToken = existingQuote?.quoteToken || randomId();
    const savedQuote = {
      ...existingQuote,
      ...body,
      id: body.id || existingQuote?.id || ('quot-' + Date.now()),
      createdAt: existingQuote?.createdAt || body.createdAt || new Date().toISOString(),
      email,
      status: 'quoted',
      quoteRef,
      quoteToken,
      age: '0m',
      date: now,
    };
    const idx = quotes.findIndex(q => q.id === savedQuote.id);
    if (idx >= 0) { quotes[idx] = savedQuote; } else { quotes.push(savedQuote); }
    writeQuotes(quotes);
    const tmpl = emailQuoteFormal({
      quoteRef,
      quoteId: savedQuote.id,
      quoteToken,
      customerName: savedQuote.cust || savedQuote.name,
      validDays: body.validDays || 30,
      lineItems: savedQuote.lineItems || [],
      discountAmount: savedQuote.discountAmount,
      discountLabel: savedQuote.discountLabel,
      discountType: savedQuote.discountType,
      discountValue: savedQuote.discountValue,
      total: savedQuote.total || 0,
      notes: savedQuote.notes || '',
    });
    const sent = await sendEmail({ to: email, ...tmpl });
    return json(res, 200, { ok: true, quoteRef, sent, item: savedQuote });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/ewaste/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const intakes = readEwaste();
    const idx = intakes.findIndex(e => e.id && e.id === body.id);
    const isNew = idx < 0;
    if (idx >= 0) { intakes[idx] = body; } else { body.id = 'ew-' + Date.now(); intakes.push(body); }
    writeEwaste(intakes);
    if (isNew) {
      if (body.email) {
        const tmpl = emailEwasteConfirmation({ intakeId: body.id, customerName: body.name, description: body.description });
        sendEmail({ to: body.email, ...tmpl });
      }
      const staffTmpl = emailStaffNewEwaste({ intakeId: body.id, name: body.name, email: body.email, description: body.description });
      sendEmail({ to: getNotifyEmail(), ...staffTmpl });
    }
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/ewaste/delete') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeEwaste(readEwaste().filter(e => e.id !== body.id));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/sellers/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const consignments = readSellers();
    const idx = consignments.findIndex(s => s.id && s.id === body.id);
    if (idx >= 0) { consignments[idx] = body; } else { body.id = 'sel-' + Date.now(); consignments.push(body); }
    writeSellers(consignments);
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/sellers/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeSellers(readSellers().filter(s => s.id !== body.id));
    return json(res, 200, { ok: true });
  }

  // ── Seller billing API ───────────────────────────────────────────────────────

  if (req.method === 'GET' && url.pathname === '/api/admin/seller/billing') {
    const session = requireRole(req, res, 'seller'); if (!session) return;
    const sellerId = session.staffId;
    const balance = getSellerBalance(sellerId);
    const allTxns = readSellerLedger().filter(t => t.sellerId === sellerId);
    allTxns.sort((a, b) => new Date(b.date) - new Date(a.date));
    return json(res, 200, { balance, transactions: allTxns.slice(0, 50) });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/seller/setup-intent') {
    const session = requireRole(req, res, 'seller'); if (!session) return;
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured' });
    const staffData = readStaff();
    const memberIdx = staffData.members.findIndex(m => m.id === session.staffId);
    if (memberIdx < 0) return json(res, 404, { error: 'not_found' });
    let seller = staffData.members[memberIdx];
    if (!seller.stripeCustomerId) {
      const custResp = await stripeRequest('POST', '/v1/customers', { email: seller.email || '', name: seller.name || '' }).catch(() => null);
      if (!custResp || custResp.status !== 200) return json(res, 502, { error: 'stripe_customer_failed' });
      seller = { ...seller, stripeCustomerId: custResp.body.id };
      staffData.members[memberIdx] = seller;
      writeStaff(staffData);
    }
    const siResp = await stripeRequest('POST', '/v1/setup_intents', { customer: seller.stripeCustomerId, 'payment_method_types[]': 'card' }).catch(() => null);
    if (!siResp || siResp.status !== 200) return json(res, 502, { error: 'stripe_setup_intent_failed' });
    return json(res, 200, { clientSecret: siResp.body.client_secret });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/seller/payment-method/save') {
    const session = requireRole(req, res, 'seller'); if (!session) return;
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { paymentMethodId } = body || {};
    if (!paymentMethodId) return json(res, 400, { error: 'paymentMethodId required' });
    const staffData = readStaff();
    const memberIdx = staffData.members.findIndex(m => m.id === session.staffId);
    if (memberIdx < 0) return json(res, 404, { error: 'not_found' });
    const seller = staffData.members[memberIdx];
    // Fetch PM from Stripe
    const pmResp = await stripeRequest('GET', `/v1/payment_methods/${encodeURIComponent(paymentMethodId)}`, null).catch(() => null);
    if (!pmResp || pmResp.status !== 200) return json(res, 502, { error: 'stripe_pm_fetch_failed' });
    const pm = pmResp.body;
    const last4 = (pm.card && pm.card.last4) || '';
    const brand = (pm.card && pm.card.brand) || '';
    // Attach PM to customer
    if (seller.stripeCustomerId) {
      await stripeRequest('POST', `/v1/payment_methods/${encodeURIComponent(paymentMethodId)}/attach`, { customer: seller.stripeCustomerId }).catch(() => null);
      await stripeRequest('POST', `/v1/customers/${encodeURIComponent(seller.stripeCustomerId)}`, { 'invoice_settings[default_payment_method]': paymentMethodId }).catch(() => null);
    }
    staffData.members[memberIdx] = { ...seller, stripePaymentMethodId: paymentMethodId, stripeCardLast4: last4, stripeCardBrand: brand };
    writeStaff(staffData);
    return json(res, 200, { ok: true, last4, brand });
  }

  if (req.method === 'DELETE' && url.pathname === '/api/admin/seller/payment-method') {
    const session = requireRole(req, res, 'seller'); if (!session) return;
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured' });
    const staffData = readStaff();
    const memberIdx = staffData.members.findIndex(m => m.id === session.staffId);
    if (memberIdx < 0) return json(res, 404, { error: 'not_found' });
    const seller = staffData.members[memberIdx];
    if (seller.stripePaymentMethodId) {
      await stripeRequest('POST', `/v1/payment_methods/${encodeURIComponent(seller.stripePaymentMethodId)}/detach`, {}).catch(() => null);
    }
    staffData.members[memberIdx] = { ...seller, stripePaymentMethodId: '', stripeCardLast4: '', stripeCardBrand: '' };
    writeStaff(staffData);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/seller-billing') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const staffData = readStaff();
    const products = readProducts();
    const sellers = staffData.members.filter(m => m.role === 'seller');
    const result = sellers.map(s => {
      const activeListings = products.filter(p => p.createdBy === s.id && p.status === 'published').length;
      return {
        id: s.id,
        name: s.name,
        email: s.email,
        balance: getSellerBalance(s.id),
        cardLast4: s.stripeCardLast4 || '',
        cardBrand: s.stripeCardBrand || '',
        hasCard: !!(s.stripePaymentMethodId),
        activeListings,
      };
    });
    return json(res, 200, { sellers: result });
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/admin/seller-billing/transactions/')) {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const sellerId = decodeURIComponent(url.pathname.split('/').pop() || '');
    const txns = readSellerLedger().filter(t => t.sellerId === sellerId);
    txns.sort((a, b) => new Date(b.date) - new Date(a.date));
    return json(res, 200, { transactions: txns });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/seller-billing/charge-now') {
    const session = requireAdmin(req, res); if (!session) return;
    await runMonthlyListingFees();
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/groups/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const groups = readGroups();
    const idx = groups.findIndex(g => g.id && g.id === body.id);
    if (idx >= 0) { groups[idx] = body; } else { body.id = 'grp-' + Date.now(); groups.push(body); }
    writeGroups(groups);
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/groups/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeGroups(readGroups().filter(g => g.id !== body.id));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/software/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const items = readSoftware(); const idx = items.findIndex(x => x.id && x.id === body.id);
    if (idx >= 0) items[idx] = body; else { body.id = 'sw-' + Date.now(); items.push(body); }
    writeSoftware(items); return json(res, 200, { ok: true, item: body });
  }

  // GET /api/admin/tutorials, list all tutorials (admin)
  // GET /api/admin/tutorials/list, same, used by the Groups access picker
  if (req.method === 'GET' && (url.pathname === '/api/admin/tutorials' || url.pathname === '/api/admin/tutorials/list')) {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, { items: readTutorials() });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/tutorials/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    // Sanitize prose fields and validate the video URL
    if (body.body) body.body = sanitizeTutorialHTML(body.body);
    if (body.intro) body.intro = sanitizeTutorialHTML(body.intro);
    if (body.description) body.description = sanitizeTutorialHTML(body.description);
    if (body.coverImageAlt) body.coverImageAlt = sanitizeTutorialHTML(body.coverImageAlt);
    if (Array.isArray(body.steps)) {
      body.steps = body.steps.map(s => ({ ...s, title: sanitizeTutorialHTML(s.title || ''), body: sanitizeTutorialHTML(s.body || ''), imageAlt: sanitizeTutorialHTML(s.imageAlt || '') }));
    }
    if (body.content) body.content = sanitizeTutorialHTML(body.content);
    if (body.videoUrl) body.videoUrl = validateVideoUrl(body.videoUrl);
    const items = readTutorials(); const idx = items.findIndex(x => x.id && x.id === body.id);
    // Slug always ends up clean (lowercase, punctuation/whitespace stripped to
    // hyphens) regardless of what the client sent, it flows straight into
    // the public /tutorial/:slug URL. Also guaranteed unique here: two
    // tutorials sharing a slug would make the public lookup resolve to
    // whichever comes first, silently showing the wrong content for the other.
    let slug = slugify(body.slug) || slugify(body.title);
    const takenSlugs = new Set(items.filter((x,i) => i !== idx).map(x => x.slug).filter(Boolean));
    if (takenSlugs.has(slug)) {
      let n = 2;
      while (takenSlugs.has(`${slug}-${n}`)) n++;
      slug = `${slug}-${n}`;
    }
    body.slug = slug;
    body.series = sanitizeTutorialHTML((body.series || '').trim());
    body.seriesOrder = body.series ? (Number(body.seriesOrder) || 1) : '';
    // Estimated read time is always derived from the content, never client-supplied.
    body.duration = body.format === 'info' ? '' : (body.format === 'steps'
      ? estimateReadTime(body.intro, (Array.isArray(body.tools) ? body.tools.join(' ') : ''), ...(Array.isArray(body.steps) ? body.steps.map(s => `${s.title || ''} ${s.body || ''}`) : []))
      : estimateReadTime(body.body));
    if (idx >= 0) items[idx] = body; else { body.id = 'tut-' + Date.now(); items.push(body); }
    writeTutorials(items); return json(res, 200, { ok: true, item: body });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/tutorials/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeTutorials(readTutorials().filter(t => t.id !== body.id));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/ai/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeAI({ models: body.models || [], boxes: body.boxes || [] });
    return json(res, 200, { ok: true, models: body.models || [], boxes: body.boxes || [] });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/policies/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const validationError = validatePolicyPayload(body);
    if (validationError) return json(res, 400, { error: 'invalid_policy', message: validationError });
    const items = readPolicies();
    const nowIso = new Date().toISOString();
    const normalizedSlug = normalizePolicySlug(body.slug);
    // A real (non-synthetic) id unambiguously identifies an already-persisted row,
    // even if its slug is being changed in this same save, match on it first so
    // renaming a slug updates that row instead of leaving it behind and inserting
    // a duplicate. Only fall back to audience+slug (e.g. first edit of a still-
    // default document, arriving with a synthetic `default:...` id, or a brand
    // new policy with no id at all) when there's no real id to anchor on.
    const hasRealId = typeof body.id === 'string' && body.id.trim() && !body.id.startsWith('default:');
    const idxById = hasRealId ? items.findIndex(x => x.id === body.id) : -1;
    const idx = idxById >= 0 ? idxById : items.findIndex(x => x.audience === body.audience && normalizePolicySlug(x.slug) === normalizedSlug);
    const duplicateSlug = items.some((item, itemIndex) => itemIndex !== idx && item.audience === body.audience && normalizePolicySlug(item.slug) === normalizedSlug);
    if (duplicateSlug) return json(res, 409, { error: 'slug_exists', message: 'A policy with this slug already exists for this audience.' });
    const existing = idx >= 0 ? items[idx] : null;
    const isPublished = body.status === 'published';
    const updated = {
      ...existing, ...body,
      id: existing?.id || `policy-${Date.now()}`,
      audience: body.audience,
      slug: normalizedSlug, title: body.title.trim(), body: body.body.trim(),
      status: isPublished ? 'published' : 'draft',
      updatedAt: nowIso, updatedBy: session.username,
      createdAt: existing?.createdAt || nowIso, createdBy: existing?.createdBy || session.username,
      publishedAt: isPublished ? (body.publishedAt || existing?.publishedAt || nowIso) : null,
      publishedBy: isPublished ? (body.publishedBy || existing?.publishedBy || session.username) : null,
    };
    // Fields that only ever exist on the client's view of a row (computed by
    // getEffectivePolicies, or scratch state on the admin form) must never be
    // persisted, even though the spreads above copy the request body wholesale.
    delete updated.isDefault;
    delete updated._slugTouched;
    if (idx >= 0) items[idx] = updated; else items.push(updated);
    writePolicies(items); return json(res, 200, { ok: true, item: updated });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/policies/publish') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body || typeof body.id !== 'string' || !body.id.trim()) return json(res, 400, { error: 'invalid_policy_id', message: 'Field "id" is required.' });
    if (!['published', 'draft'].includes(body.status)) return json(res, 400, { error: 'invalid_status', message: 'Field "status" must be "published" or "draft".' });
    // Resolve the true document (audience+slug) behind the id first, rather than
    // trusting the id as the row to update, the client may hand back a synthetic
    // `default:...` id, or a real id from before another session already
    // materialized this same document, and matching on a stale id would clone a
    // second row for the same audience+slug instead of updating the existing one.
    let target = getEffectivePolicies().find(p => p.id === body.id);
    if (!target) {
      // The id may be a synthetic `default:<audience>:<slug>` id that's gone
      // stale because another session already materialized this document since
      // the client's list was fetched, the effective view no longer has an
      // entry under that id (it's been replaced by the real override), but the
      // audience+slug it encodes still resolves to the document.
      const synthetic = /^default:([^:]+):(.+)$/.exec(body.id);
      if (synthetic) target = getEffectivePolicies().find(p => p.audience === synthetic[1] && normalizePolicySlug(p.slug) === normalizePolicySlug(synthetic[2]));
    }
    if (!target) return json(res, 404, { error: 'policy_not_found' });
    const items = readPolicies();
    const nowIso = new Date().toISOString();
    const idx = items.findIndex(x => x.audience === target.audience && normalizePolicySlug(x.slug) === normalizePolicySlug(target.slug));
    const next = idx >= 0
      ? { ...items[idx], status: body.status, updatedAt: nowIso, updatedBy: session.username,
          publishedAt: body.status === 'published' ? (items[idx].publishedAt || nowIso) : null,
          publishedBy: body.status === 'published' ? (items[idx].publishedBy || session.username) : null }
      : { id: `policy-${Date.now()}`, audience: target.audience, slug: target.slug, title: target.title, body: target.body,
          status: body.status, updatedAt: nowIso, updatedBy: session.username,
          createdAt: nowIso, createdBy: session.username,
          publishedAt: body.status === 'published' ? nowIso : null,
          publishedBy: body.status === 'published' ? session.username : null };
    if (idx >= 0) items[idx] = next; else items.push(next);
    writePolicies(items);
    return json(res, 200, { ok: true, item: { ...next, isDefault: false } });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/policies') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, { items: getEffectivePolicies() });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/settings') {
    const session = requireAdmin(req, res); if (!session) return;
    const settings = readSettings();
    const maskedPayload = {
      ...settings,
      integrations: settings.integrations.map(r => [r[0], r[1], r[2], maskIntegrationConfig(r[0], r[3])]),
      security: { adminUsername: settings.security?.adminUsername || '' },
    };
    return json(res, 200, maskedPayload);
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/settings/save') {
    const session = requireAdmin(req, res); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const existing = readSettings();
    const existingByName = Object.fromEntries((existing.integrations || []).map(r => [r[0], r[3] || {}]));
    const mergedIntegrations = (body.integrations || []).map(r => {
      const existingConfig = existingByName[r[0]] || {};
      const incomingConfig = r[3] || {};
      const config = { ...existingConfig };
      for (const [k, v] of Object.entries(incomingConfig)) {
        // Masked secrets round-tripped from the dashboard mean "unchanged"
        if (SENSITIVE_INTEGRATION_KEYS.has(k) && typeof v === 'string' && v.includes('••••')) continue;
        config[k] = v;
      }
      return [r[0], r[1], !!r[2], config];
    });
    const security = { ...(existing.security || {}) };
    if ((body.security?.adminUsername || '').trim()) security.adminUsername = body.security.adminUsername.trim();
    const newPass = (body.security?.adminPassword || '').trim();
    if (newPass && newPass !== '***') security.adminPasswordHash = hashPassword(newPass);
    const payload = { shop: body.shop || {}, announcement: body.announcement || { text: '', enabled: false, expiresAt: '' }, maintenance: body.maintenance || { enabled: false }, staff: body.staff || [], integrations: mergedIntegrations, siteContent: body.siteContent || {}, security };
    writeSettings(payload);
    pushMaintenanceEvent(!!(payload.maintenance && payload.maintenance.enabled));
    auditAdminAction({ req, session, action: 'settings.save', result: { status: 'ok', changed: { passwordChanged: !!(newPass && newPass !== '***'), usernameChanged: !!(body.security?.adminUsername || '').trim() } } });
    const maskedPayload = {
      ...payload,
      integrations: payload.integrations.map(r => [r[0], r[1], r[2], maskIntegrationConfig(r[0], r[3])]),
      security: { adminUsername: security.adminUsername || '' },
    };
    return json(res, 200, { ok: true, ...maskedPayload });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/maintenance') {
    const session = requireAdmin(req, res); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const enabled = body.enabled === true;
    const s = readSettings();
    writeSettings({ ...s, maintenance: { enabled } });
    pushMaintenanceEvent(enabled);
    auditAdminAction({ req, session, action: 'maintenance.toggle', result: { status: 'ok', changed: { enabled } } });
    return json(res, 200, { ok: true, enabled });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/expenses') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    return json(res, 200, { items: readExpenses() });
  }

  // ── Admin: distance from shop to a free-text customer address (for callout
  // line items, staff should never have to manually work out km themselves) ─
  if (req.method === 'GET' && url.pathname === '/api/admin/geocode-distance') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const address = String(url.searchParams.get('address') || '').trim();
    if (!address) return json(res, 422, { error: 'missing_address' });
    const coords = await geocodeAddress(address);
    if (!coords) return json(res, 404, { error: 'not_found', message: 'Could not locate that address.' });
    const shop = await getShopCoords();
    if (!shop) return json(res, 503, { error: 'shop_location_unset', message: 'Set the shop address (or map latitude/longitude) in Settings, Shop first.' });
    const distKm = Math.round(haversineKm(shop.lat, shop.lng, coords.lat, coords.lng));
    return json(res, 200, { distKm });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/expenses/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const items = readExpenses();
    const idx = items.findIndex(e => e.id && e.id === body.id);
    if (idx >= 0) { items[idx] = body; } else { body.id = nextExpenseId(items); items.push(body); }
    writeExpenses(items);
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/expenses/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    writeExpenses(readExpenses().filter(e => e.id !== body.id));
    return json(res, 200, { ok: true });
  }

  // ── Admin: Tax / P&L Report ─────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/tax-report') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const from = url.searchParams.get('from') || '';
    const to   = url.searchParams.get('to')   || '';
    if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return json(res, 422, { error: 'from and to (YYYY-MM-DD) are required' });
    }
    return json(res, 200, buildTaxReportData(from, to));
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/tax-report/pdf') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const from = url.searchParams.get('from') || '';
    const to   = url.searchParams.get('to')   || '';
    if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return json(res, 422, { error: 'from and to (YYYY-MM-DD) are required' });
    }
    const data = buildTaxReportData(from, to);
    const { shop } = readSettings();
    const buffer = await buildTaxReportPdf(data, shop);
    const filename = `profit-loss-${from}-to-${to}.pdf`;
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }

  // ── Admin: BAS Worksheet ────────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/bas-report') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const from = url.searchParams.get('from') || '';
    const to   = url.searchParams.get('to')   || '';
    if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return json(res, 422, { error: 'from and to (YYYY-MM-DD) are required' });
    }
    return json(res, 200, buildBASData(from, to));
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/bas-report/pdf') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const from = url.searchParams.get('from') || '';
    const to   = url.searchParams.get('to')   || '';
    if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return json(res, 422, { error: 'from and to (YYYY-MM-DD) are required' });
    }
    const data = buildBASData(from, to);
    const { shop } = readSettings();
    const buffer = await buildBASPdf(data, shop);
    const filename = `bas-worksheet-${from}-to-${to}.pdf`;
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }

  // ── Admin: GST threshold tracker ────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/gst-threshold') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, buildGSTThresholdData());
  }

  // ── Admin: Year-over-year comparison ────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/yoy-report') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const fyYear = parseInt(url.searchParams.get('fy') || '') || (new Date().getMonth() >= 6 ? new Date().getFullYear() : new Date().getFullYear() - 1);
    return json(res, 200, buildYoYData(fyYear));
  }

  // ── Admin: Vehicle log ──────────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/vehicle-log') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, { entries: readVehicleLog() });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/vehicle-log/add') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body || !body.date || !body.km) return json(res, 422, { error: 'date and km required' });
    const entries = readVehicleLog();
    const entry = {
      id: 'vl-' + Date.now(),
      date: String(body.date).slice(0,10),
      from: String(body.from || '').trim(),
      to:   String(body.to   || '').trim(),
      km:   Math.round(Number(body.km) * 10) / 10,
      purpose: String(body.purpose || '').trim(),
    };
    entries.push(entry);
    writeVehicleLog(entries);
    return json(res, 200, { ok: true, entry });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/vehicle-log/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body || !body.id) return json(res, 422, { error: 'id required' });
    const entries = readVehicleLog().filter(e => e.id !== body.id);
    writeVehicleLog(entries);
    return json(res, 200, { ok: true });
  }

  // ── Admin: Year-end checklist ──────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/yearend-checklist') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const fy = url.searchParams.get('fy') || '';
    const years = readYearEndChecklist();
    return json(res, 200, { checked: (fy && years[fy]) || {} });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/yearend-checklist/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const fy = String(body.fy || '');
    if (!fy || !body.checked || typeof body.checked !== 'object') return json(res, 422, { error: 'fy and checked required' });
    const years = readYearEndChecklist();
    years[fy] = body.checked;
    writeYearEndChecklist(years);
    return json(res, 200, { ok: true });
  }

  // ── Admin: Trading stock (opening/closing, for the ATO stock-on-hand adjustment) ──
  if (req.method === 'GET' && url.pathname === '/api/admin/trading-stock') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const fy = url.searchParams.get('fy') || '';
    const years = readTradingStock();
    return json(res, 200, { stock: (fy && years[fy]) || { opening: 0, closing: 0 } });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/trading-stock/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const fy = String(body.fy || '');
    if (!fy) return json(res, 422, { error: 'fy required' });
    const years = readTradingStock();
    years[fy] = { opening: Number(body.opening) || 0, closing: Number(body.closing) || 0 };
    writeTradingStock(years);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/vehicle-log/pdf') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const fyYear = parseInt(url.searchParams.get('fy') || '') || (new Date().getMonth() >= 6 ? new Date().getFullYear() : new Date().getFullYear() - 1);
    const entries = readVehicleLog();
    const { shop } = readSettings();
    const buffer = await buildVehicleLogPdf(entries, fyYear, shop);
    const filename = `vehicle-log-fy${fyYear}-${fyYear+1}.pdf`;
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }

  // ── Admin: Receivables report ───────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/receivables-report') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, buildReceivablesData());
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/receivables-report/pdf') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const data = buildReceivablesData();
    const { shop } = readSettings();
    const buffer = await buildReceivablesPdf(data, shop);
    const filename = `receivables-${data.asAt}.pdf`;
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }

  // ── Admin: Trading stock report ─────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/trading-stock-report') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, buildTradingStockData());
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/trading-stock-report/pdf') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const data = buildTradingStockData();
    const { shop } = readSettings();
    const buffer = await buildTradingStockPdf(data, shop);
    const filename = `trading-stock-${data.asAt}.pdf`;
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
    return;
  }

  // ── Admin: Memberships ──────────────────────────────────────
  if (req.method === 'GET' && url.pathname === '/api/admin/memberships') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, readMemberships());
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/memberships/tiers/save') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body || !body.name) return json(res, 422, { error: 'name_required' });
    const mb = readMemberships();
    if (!body.id) body.id = 'tier-' + Date.now();
    const idx = mb.tiers.findIndex(t => t.id === body.id);
    if (idx >= 0) mb.tiers[idx] = body; else mb.tiers.push(body);
    writeMemberships(mb);
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/memberships/tiers/delete') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const mb = readMemberships();
    mb.tiers = mb.tiers.filter(t => t.id !== body.id);
    writeMemberships(mb);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/memberships/subscriptions/cancel') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const mb = readMemberships();
    const sub = mb.subscriptions.find(s => s.id === body.subId);
    if (sub) { sub.status = 'cancelled'; sub.cancelledAt = new Date().toISOString(); sub.cancelReason = 'admin_cancelled'; }
    writeMemberships(mb);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/memberships/activate') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const orders = readOrders();
    const order = orders.find(o => o.id === body.orderId);
    if (!order || !order.pendingMembershipActivation) return json(res, 404, { error: 'not_found' });
    const { tierId, email } = order.pendingMembershipActivation;
    const mb = readMemberships();
    const tier = mb.tiers.find(t => t.id === tierId);
    if (!tier) return json(res, 404, { error: 'tier_not_found' });
    const user = readUsers().find(u => u.email === email);
    if (!user) return json(res, 404, { error: 'user_not_found', message: 'No portal account found for ' + email });
    mb.subscriptions = (mb.subscriptions || []).map(s => s.userId === user.id && s.status === 'active'
      ? { ...s, status: 'cancelled', cancelReason: 'replaced_by_admin_activation', cancelledAt: new Date().toISOString() }
      : s);
    mb.subscriptions.push({ id: 'sub-' + Date.now(), userId: user.id, username: user.username, tierId, orderId: order.id, status: 'active', startDate: new Date().toISOString() });
    writeMemberships(mb);
    delete order.pendingMembershipActivation;
    writeOrders(orders);
    const tmpl = emailMembershipWelcome({ customerName: user.displayName || user.username, tierName: tier.name });
    sendEmail({ to: email, ...tmpl }).catch(() => {});
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/orders/certificate-printed') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const orders = readOrders();
    const order = orders.find(o => o.id === body.orderId);
    if (!order || !order.pendingCertificatePrint) return json(res, 404, { error: 'not_found' });
    delete order.pendingCertificatePrint;
    writeOrders(orders);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/stock-notify') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const products = readProducts();
    const requests = readStockNotify().map(r => {
      const prod = products.find(p => p.id === r.productId);
      return { ...r, inStock: stockOnHand(prod, r.variantSku) > 0, productName: (prod && prod.name) || r.productName || r.productId };
    });
    return json(res, 200, { requests });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/stock-notify/delete') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const id = String(body.id || '');
    writeStockNotify(readStockNotify().filter(r => r.id !== id));
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/staff') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const staffData = readStaff();
    const sanitised = { ...staffData, members: staffData.members.map(({ pinHash: _p, ...m }) => m) };
    return json(res, 200, sanitised);
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/staff/stats') {
    const session = requireRole(req, res, 'staff'); if (!session) return;
    const data = readStaff();
    const stats = data.members.map(m => buildStaffStats(m.id, data));
    return json(res, 200, { stats });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/staff/members/save') {
    const session = requireRole(req, res, 'seller'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body || typeof body.name !== 'string' || !body.name.trim()) return json(res, 422, { error: 'invalid_payload', message: 'Field "name" is required.' });
    if (session.role === 'seller' && body.id !== session.staffId) return json(res, 403, { error: 'forbidden' });
    if (session.role !== 'owner') { delete body.role; delete body.status; }
    if (typeof body.pin === 'string' && body.pin.length > 0) {
      if (!/^\d{4,6}$/.test(body.pin)) return json(res, 422, { error: 'invalid_payload', message: 'PIN must be 4–6 digits.' });
      body.pinHash = hashPassword(body.pin);
    }
    delete body.pin;
    const data = readStaff();
    const idx = data.members.findIndex(m => m.id && m.id === body.id);
    if (idx >= 0) { data.members[idx] = { ...data.members[idx], ...body }; } else { body.id = 'staff-' + Date.now(); data.members.push(body); }
    writeStaff(data);
    auditAdminAction({ req, session, action: idx >= 0 ? 'staff.update' : 'staff.create', result: { status: 'ok', changed: { id: body.id, name: body.name, role: body.role } } });
    return json(res, 200, { ok: true, item: data.members[idx >= 0 ? idx : data.members.length - 1] });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/staff/members/delete') {
    const session = requireAdmin(req, res); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readStaff();
    data.members = data.members.filter(m => m.id !== body.id);
    writeStaff(data);
    auditAdminAction({ req, session, action: 'staff.delete', result: { status: 'ok', changed: { id: body.id } } });
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/staff/active-jobs/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body || !body.staffId) return json(res, 422, { error: 'invalid_payload', message: 'Field "staffId" is required.' });
    const data = readStaff();
    const idx = data.activeJobs.findIndex(j => j.id && j.id === body.id);
    if (idx >= 0) { data.activeJobs[idx] = body; } else { body.id = 'aj-' + Date.now(); body.assignedAt = body.assignedAt || new Date().toISOString(); data.activeJobs.push(body); }
    writeStaff(data);
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/staff/active-jobs/delete') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readStaff();
    data.activeJobs = data.activeJobs.filter(j => j.id !== body.id);
    writeStaff(data);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/staff/active-jobs/complete') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readStaff();
    const job = data.activeJobs.find(j => j.id === body.id);
    if (!job) return json(res, 404, { error: 'job_not_found' });
    data.activeJobs = data.activeJobs.filter(j => j.id !== body.id);
    const completed = { ...job, ...body, completedAt: body.completedAt || new Date().toISOString() };
    data.completedJobs.push(completed);
    writeStaff(data);
    return json(res, 200, { ok: true, item: completed });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/staff/completed-jobs/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readStaff();
    const idx = data.completedJobs.findIndex(j => j.id && j.id === body.id);
    if (idx >= 0) { data.completedJobs[idx] = body; } else { body.id = 'cj-' + Date.now(); data.completedJobs.push(body); }
    writeStaff(data);
    return json(res, 200, { ok: true, item: body });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/staff/completed-jobs/delete') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const data = readStaff();
    data.completedJobs = data.completedJobs.filter(j => j.id !== body.id);
    writeStaff(data);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/repairs/save') {
    const session = requireRole(req, res, 'technician'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    // The board is replaced wholesale, so validate its shape before writing:
    // an object with a bounded array of column objects, each with a string id
    // and a bounded array of card objects with string ids.
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.columns)) {
      return json(res, 422, { error: 'invalid_payload', message: 'Body must be an object with a columns array.' });
    }
    if (body.columns.length > 50) return json(res, 422, { error: 'invalid_payload', message: 'Too many columns.' });
    for (const col of body.columns) {
      if (!col || typeof col !== 'object' || Array.isArray(col) || typeof col.id !== 'string' || !col.id) {
        return json(res, 422, { error: 'invalid_payload', message: 'Each column must be an object with a string id.' });
      }
      if (col.cards !== undefined && !Array.isArray(col.cards)) {
        return json(res, 422, { error: 'invalid_payload', message: 'Column cards must be an array.' });
      }
      if ((col.cards || []).length > 1000) return json(res, 422, { error: 'invalid_payload', message: 'Too many cards in a column.' });
      for (const card of col.cards || []) {
        if (!card || typeof card !== 'object' || Array.isArray(card) || typeof card.id !== 'string' || !card.id) {
          return json(res, 422, { error: 'invalid_payload', message: 'Each card must be an object with a string id.' });
        }
      }
    }
    // Detect cards that changed column since last save, email customer
    const prev = readRepairs();
    const prevCardCol = {};
    (prev.columns || []).forEach(col => (col.cards || []).forEach(c => { prevCardCol[c.id] = col.id; }));
    writeRepairs(body);
    (body.columns || []).forEach(col => {
      (col.cards || []).forEach(card => {
        const wasIn = prevCardCol[card.id];
        // Owner rule: repairs are handled in the admin and never email anyone
        // by themselves, so moving a card sends nothing. Reward points for a
        // finished repair are still granted.
        if (wasIn && wasIn !== col.id && card.email) {
          if ((col.label || col.id) === 'Done') {
            const pts = Math.floor(Number(card.total || card.cost) || 0);
            if (pts > 0) grantRewardPoints(card.email, pts, 'repair', `Repair ${card.id}`, `repair-${card.id}`);
          }
        }
      });
    });
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/rewards') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const db = readRewards();
    const usersArr = readUsers();
    const entries = db.entries.map(e => {
      const user = usersArr.find(u => u.id === e.userId);
      return { ...e, displayName: user?.displayName || '', username: user?.username || '', email: user?.email || e.email || '' };
    });
    return json(res, 200, { entries });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/rewards/grant') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { userId, points, description } = body || {};
    if (!userId) return json(res, 422, { error: 'userId_required' });
    const pts = Number(points);
    if (!pts || pts <= 0) return json(res, 422, { error: 'invalid_points' });
    const db = readRewards();
    let entry = db.entries.find(e => e.userId === userId);
    if (!entry) { entry = { userId, points: 0, history: [] }; db.entries.push(entry); }
    entry.points += pts;
    entry.history.push({ id: 'rh-' + Date.now(), type: 'grant', points: pts, description: description || '', date: new Date().toISOString() });
    writeRewards(db);
    auditAdminAction({ req, session, action: 'rewards.grant', result: { status: 'ok', changed: { userId, points: pts, description } } });
    return json(res, 200, { ok: true, entry });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/rewards/adjust') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { userId, points, description } = body || {};
    if (!userId) return json(res, 422, { error: 'userId_required' });
    const pts = Number(points);
    if (!pts || pts === 0) return json(res, 422, { error: 'invalid_points' });
    const db = readRewards();
    let entry = db.entries.find(e => e.userId === userId);
    if (!entry) { entry = { userId, points: 0, history: [] }; db.entries.push(entry); }
    entry.points = Math.max(0, entry.points + pts);
    entry.history.push({ id: 'rh-' + Date.now(), type: pts > 0 ? 'grant' : 'adjust', points: pts, description: description || '', date: new Date().toISOString() });
    writeRewards(db);
    auditAdminAction({ req, session, action: 'rewards.adjust', result: { status: 'ok', changed: { userId, points: pts, description } } });
    return json(res, 200, { ok: true, entry });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/store-credit') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const db = readStoreCredits();
    const users = readUsers();
    const entries = db.entries.map(e => {
      const user = users.find(u => u.id === e.userId);
      return { ...e, displayName: user?.displayName || '', username: user?.username || '', email: user?.email || e.email || '' };
    });
    return json(res, 200, { entries });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/store-credit/adjust') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { userId, amount, description } = body || {};
    if (!userId) return json(res, 422, { error: 'userId_required' });
    const amt = roundCents(amount);
    if (!amt || amt === 0) return json(res, 422, { error: 'invalid_amount' });
    const db = readStoreCredits();
    let entry = db.entries.find(e => e.userId === userId);
    if (!entry) {
      const user = readUsers().find(u => u.id === userId);
      entry = { userId, email: user ? String(user.email || '').toLowerCase() : '', balance: 0, history: [] };
      db.entries.push(entry);
    }
    entry.balance = roundCents(Math.max(0, entry.balance + amt));
    entry.history.push({ id: 'sc-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'), type: amt > 0 ? 'grant' : 'adjust', amount: amt, description: description || '', refId: null, date: new Date().toISOString() });
    writeStoreCredits(db);
    auditAdminAction({ req, session, action: 'store-credit.adjust', result: { status: 'ok', changed: { userId, amount: amt, description } } });
    return json(res, 200, { ok: true, entry });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/bookings') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    const db = readBookings();
    return json(res, 200, { items: db.bookings });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/bookings/update') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { id, status } = body || {};
    if (!id) return json(res, 422, { error: 'id_required' });
    const db = readBookings();
    const idx = db.bookings.findIndex(b => b.id === id);
    if (idx < 0) return json(res, 404, { error: 'not_found' });
    if (status === 'cancelled' && db.bookings[idx].status !== 'cancelled') unblockBookingSlots(db.bookings[idx]);
    db.bookings[idx] = { ...db.bookings[idx], status };
    writeBookings(db);
    return json(res, 200, { ok: true, booking: db.bookings[idx] });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/availability') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    return json(res, 200, readAvailability());
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/availability/hours') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { operatingHours } = body || {};
    if (!operatingHours || typeof operatingHours !== 'object') return json(res, 422, { error: 'missing_operating_hours' });
    const avail = readAvailability();
    for (const day of WEEKDAY_KEYS) {
      if (operatingHours[day]) {
        const { closed, open, close } = operatingHours[day];
        avail.operatingHours[day] = {
          closed: !!closed,
          open: /^\d{2}:\d{2}$/.test(open) ? open : avail.operatingHours[day].open,
          close: /^\d{2}:\d{2}$/.test(close) ? close : avail.operatingHours[day].close,
        };
      }
    }
    writeAvailability(avail);
    auditAdminAction({ req, session, action: 'availability.hours.update', result: { status: 'ok' } });
    return json(res, 200, { ok: true, operatingHours: avail.operatingHours });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/availability/block-date') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const date = String(body?.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(res, 422, { error: 'invalid_date' });
    const avail = readAvailability();
    const idx = avail.blockedDates.indexOf(date);
    if (idx >= 0) avail.blockedDates.splice(idx, 1);
    else avail.blockedDates.push(date);
    writeAvailability(avail);
    auditAdminAction({ req, session, action: 'availability.blockDate.toggle', result: { status: 'ok', changed: { date, blocked: idx < 0 } } });
    return json(res, 200, { ok: true, blockedDates: avail.blockedDates });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/availability/block-slot') {
    const session = requireRole(req, res, 'manager'); if (!session) return;
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const date = String(body?.date || '').trim();
    const time = String(body?.time || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(res, 422, { error: 'invalid_date' });
    if (!/^\d{2}:\d{2}$/.test(time)) return json(res, 422, { error: 'invalid_time' });
    const avail = readAvailability();
    const list = avail.blockedSlots[date] || [];
    const idx = list.indexOf(time);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(time);
    if (list.length) avail.blockedSlots[date] = list;
    else delete avail.blockedSlots[date];
    writeAvailability(avail);
    auditAdminAction({ req, session, action: 'availability.blockSlot.toggle', result: { status: 'ok', changed: { date, time, blocked: idx < 0 } } });
    return json(res, 200, { ok: true, blockedSlots: avail.blockedSlots });
  }

  if (url.pathname === '/admin-login.html' || url.pathname === '/') {
    const ip = getIp(req);
    if (!isIpAllowed(ip)) return json(res, 403, { error: 'forbidden' });
  }

  return serveStatic(req, res, url.pathname, '/dist/admin-login.html', null, strictCsp('/dist/admin-login.html'));
  } catch (err) {
    console.error('[adminServer] unhandled error:', err);
    if (!res.headersSent) json(res, 500, { error: 'server_error', message: 'An unexpected error occurred.' });
  }
});

// ── Portal server (8083) ──────────────────────────────────────────────────────

const PORTAL_CORS_ORIGINS = new Set([
  process.env.SITE_URL || `http://localhost:${MAIN_PORT}`,
  GAMES_URL,
  TOOLS_URL,
  WEATHER_URL,
].filter(Boolean));

const portalServer = http.createServer(async (req, res) => {
  try {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // Keep the customer portal out of search engines entirely.
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');

  if (url.pathname === '/robots.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('User-agent: *\nDisallow: /\n');
  }

  if (checkMaintenance(req, res, url)) return;

  // CORS for cross-origin endpoints (portal runs on a different port/origin)
  const crossOriginPaths = ['/api/portal/auth/logout', '/api/portal/auth/me', '/api/csrf-token'];
  if (crossOriginPaths.includes(url.pathname) || url.pathname.startsWith('/api/portal/')) {
    const reqOrigin = req.headers['origin'] || '';
    const allowedOrigin = PORTAL_CORS_ORIGINS.has(reqOrigin) ? reqOrigin : [...PORTAL_CORS_ORIGINS][0];
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token');
  }

  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  if (req.method === 'GET' && url.pathname === '/api/csrf-token') {
    const token = ensureCsrfCookie(req, res);
    return json(res, 200, { token });
  }

  if (['POST', 'PATCH', 'DELETE'].includes(req.method)) {
    if (!verifyCsrf(req, res)) return;
  }

  if (req.method === 'GET' && url.pathname === '/api/shop-info') {
    const { shop, flags } = readSettings();
    return json(res, 200, { shop, flags: flags || {}, portalUrl: getPortalUrl(), gamesUrl: getGamesUrl(), toolsUrl: getToolsUrl() });
  }

  if (req.method === 'GET' && url.pathname === '/api/settings') {
    const s = readSettings();
    const stripeIntegration = (s.integrations || []).find(r => r[0] === 'Stripe');
    const stripePublishableKey = (stripeIntegration && stripeIntegration[3] && stripeIntegration[3].publishableKey) || STRIPE_PUBLISHABLE_KEY || '';
    return json(res, 200, { stripePublishableKey });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/auth/me') {
    const session = getPortalSession(req);
    if (!session) return json(res, 200, { user: null });
    const fullUser = readUsers().find(u => u.id === session.id);
    return json(res, 200, { user: {
      id: session.id, username: session.username, displayName: session.displayName, createdAt: session.createdAt,
      hasCard: !!(fullUser && fullUser.stripePaymentMethodId),
      cardLast4: (fullUser && fullUser.stripeCardLast4) || '',
      cardBrand: (fullUser && fullUser.stripeCardBrand) || '',
    } });
  }

  // Universal auth aliases (same handlers as all other servers)
  if (req.method === 'GET'  && url.pathname === '/api/auth/me')       return handleCustomerMe(req, res);
  if (req.method === 'POST' && url.pathname === '/api/auth/register') return handleCustomerRegister(req, res);
  if (req.method === 'POST' && url.pathname === '/api/auth/login')    return handleCustomerLogin(req, res);
  if (req.method === 'POST' && url.pathname === '/api/auth/logout')   return handleCustomerLogout(req, res);
  // Legacy portal-prefixed paths, delegate to shared handlers
  if (req.method === 'POST' && url.pathname === '/api/portal/auth/register') return handleCustomerRegister(req, res);
  if (req.method === 'POST' && url.pathname === '/api/portal/auth/login')    return handleCustomerLogin(req, res);
  if (req.method === 'POST' && url.pathname === '/api/portal/auth/logout')   return handleCustomerLogout(req, res);

  // ── DiscourseConnect SSO provider ────────────────────────────────────────────
  // Discourse admin → Settings → Login → "Enable DiscourseConnect" + set
  // "DiscourseConnect URL" to https://portal.outbackelectronics.com.au/discourse/sso
  // and "DiscourseConnect Secret" to the value of DISCOURSE_CONNECT_SECRET.
  if (req.method === 'GET' && url.pathname === '/discourse/sso') {
    if (!DISCOURSE_CONNECT_SECRET) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      return res.end('DiscourseConnect is not configured on this server.');
    }

    function discourseHmac(payload) {
      return crypto.createHmac('sha256', DISCOURSE_CONNECT_SECRET).update(payload).digest('hex');
    }

    const rawSso = url.searchParams.get('sso');
    const rawSig = url.searchParams.get('sig');

    let ssoPayload, sigValue;

    if (rawSso && rawSig) {
      // Validate the signature from Discourse before doing anything else
      if (discourseHmac(rawSso) !== rawSig) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('Invalid SSO signature.');
      }
      ssoPayload = rawSso;
      sigValue = rawSig;
    } else {
      // No params, try to resume from a pending-SSO cookie set during a prior visit
      const pending = parseCookies(req).oe_discourse_sso;
      if (!pending) { res.writeHead(302, { Location: '/' }); return res.end(); }
      try {
        const p = JSON.parse(Buffer.from(pending, 'base64url').toString('utf8'));
        ssoPayload = p.sso; sigValue = p.sig;
        if (!ssoPayload || !sigValue) throw new Error('incomplete');
      } catch {
        res.writeHead(302, { Location: '/' }); return res.end();
      }
    }

    const session = getPortalSession(req);

    if (!session) {
      // Not logged in, park the SSO params in a short-lived cookie and send to login
      const pendingData = Buffer.from(JSON.stringify({ sso: ssoPayload, sig: sigValue })).toString('base64url');
      const cookieParts = [`oe_discourse_sso=${pendingData}`, 'HttpOnly', 'Path=/', 'Max-Age=600', 'SameSite=Lax'];
      if (isSecureRequest(req)) cookieParts.push('Secure');
      res.setHeader('Set-Cookie', cookieParts.join('; '));
      res.writeHead(302, { Location: '/' });
      return res.end();
    }

    // Logged in, look up the full user record (session doesn't store email)
    const user = readUsers().find(u => u.id === session.id);
    if (!user || !user.email) {
      res.writeHead(302, { Location: '/?sso_error=1' }); return res.end();
    }

    // Decode the nonce Discourse sent; it must be echoed back unchanged
    let nonce;
    try {
      nonce = new URLSearchParams(Buffer.from(ssoPayload, 'base64').toString('utf8')).get('nonce');
    } catch { nonce = null; }
    if (!nonce) { res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('Missing nonce.'); }

    // Build the DiscourseConnect response payload and sign it
    const responseParams = new URLSearchParams({
      nonce,
      email:              user.email,
      external_id:        user.id,
      username:           user.username,
      name:               user.displayName || user.username,
      require_activation: 'false',
    });
    const responsePayload = Buffer.from(responseParams.toString()).toString('base64');
    const responseSig     = discourseHmac(responsePayload);

    // Clear the pending-SSO cookie now that we're done with it
    const clearParts = ['oe_discourse_sso=', 'HttpOnly', 'Path=/', 'Max-Age=0', 'SameSite=Lax'];
    if (isSecureRequest(req)) clearParts.push('Secure');
    res.setHeader('Set-Cookie', clearParts.join('; '));

    const location = `${FORUM_PUBLIC_URL}/session/sso_login?sso=${encodeURIComponent(responsePayload)}&sig=${responseSig}`;
    res.writeHead(302, { Location: location });
    return res.end();
  }

  if (req.method === 'PATCH' && url.pathname === '/api/portal/profile') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const users = readUsers();
    const userIdx = users.findIndex(u => u.id === session.id);
    if (userIdx < 0) return json(res, 404, { error: 'user_not_found' });
    const user = { ...users[userIdx] };
    if (typeof body.displayName === 'string') {
      const dn = body.displayName.trim();
      if (dn.length > 50) return json(res, 422, { error: 'invalid_payload', message: 'Display name must be 50 characters or fewer.' });
      user.displayName = dn;
    }
    let previousEmail = null;
    if (typeof body.email === 'string') {
      const newEmail = body.email.trim().toLowerCase();
      if (newEmail !== String(user.email || '').toLowerCase()) {
        // Changing the email re-keys password reset and order history, so it
        // requires the current password and notifies the old address.
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) return json(res, 422, { error: 'invalid_payload', message: 'Email address is invalid.' });
        if (typeof body.currentPassword !== 'string' || !verifyPassword(body.currentPassword, user.passwordHash)) {
          return json(res, 401, { error: 'invalid_password', message: 'Your current password is required to change your email address.' });
        }
        if (users.some((u, i) => i !== userIdx && u.email && u.email.toLowerCase() === newEmail)) {
          return json(res, 409, { error: 'email_taken', message: 'An account with that email address already exists.' });
        }
        previousEmail = user.email || '';
        user.email = newEmail;
      }
    }
    if (typeof body.newPassword === 'string') {
      if (typeof body.currentPassword !== 'string' || !verifyPassword(body.currentPassword, user.passwordHash)) {
        return json(res, 401, { error: 'invalid_password', message: 'Current password is incorrect.' });
      }
      if (body.newPassword.length < 8) return json(res, 422, { error: 'invalid_payload', message: 'New password must be at least 8 characters.' });
      user.passwordHash = hashPassword(body.newPassword);
    }
    users[userIdx] = user;
    writeUsers(users);
    if (previousEmail) {
      sendEmail({
        to: previousEmail,
        subject: 'Your account email address was changed',
        html: emailHtml('Email address changed', `
          <p>G'day ${escHtml(user.displayName || user.username)},</p>
          <p>The email address on your ${escHtml(shopName())} account was just changed to <strong>${escHtml(maskEmail(user.email))}</strong>.</p>
          <p>If this wasn't you, contact us immediately so we can secure your account.</p>
        `),
      });
    }
    portalSessions.set(session.sid, { ...portalSessions.get(session.sid), displayName: user.displayName });
    saveSessionsToDisk(PORTAL_SESSIONS_DB_PATH, portalSessions);
    return json(res, 200, { ok: true, user: { id: user.id, username: user.username, displayName: user.displayName, createdAt: user.createdAt } });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/addresses') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const user = readUsers().find(u => u.id === session.id);
    return json(res, 200, { addresses: user?.addresses || [] });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/addresses/save') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { name, line1, line2, city, state, postcode, country } = body || {};
    if (!name || !line1 || !city || !state || !postcode) return json(res, 422, { error: 'missing_fields', message: 'Name, street, city, state and postcode are required.' });
    const users = readUsers();
    const idx = users.findIndex(u => u.id === session.id);
    if (idx < 0) return json(res, 404, { error: 'user_not_found' });
    const addr = { id: 'addr-' + Date.now(), name: String(name).trim(), line1: String(line1).trim(), line2: String(line2||'').trim(), city: String(city).trim(), state: String(state).trim(), postcode: String(postcode).trim(), country: String(country||'AU').trim() };
    users[idx].addresses = [...(users[idx].addresses || []), addr];
    writeUsers(users);
    return json(res, 201, { ok: true, address: addr });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/addresses/delete') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const users = readUsers();
    const idx = users.findIndex(u => u.id === session.id);
    if (idx < 0) return json(res, 404, { error: 'user_not_found' });
    users[idx].addresses = (users[idx].addresses || []).filter(a => a.id !== body.id);
    writeUsers(users);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/orders') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const portalUser = readUsers().find(u => u.id === session.id);
    const sessionEmail = portalUser ? String(portalUser.email || '').toLowerCase() : '';
    if (!sessionEmail) return json(res, 200, { items: [] });
    const orders = readOrders();
    const quotes = readQuotes();
    const matched = orders
      .filter(o => String(o.email || '').toLowerCase() === sessionEmail)
      .map(o => hydrateOrder(o, quotes));
    return json(res, 200, { items: matched });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/orders/pay') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured', message: 'Online payment is not configured. Please contact us to arrange payment.' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.orderId) return json(res, 400, { error: 'order_id_required' });
    const portalUser = readUsers().find(u => u.id === session.id);
    const sessionEmail = portalUser ? String(portalUser.email || '').toLowerCase() : '';
    const orders = readOrders();
    const oIdx = orders.findIndex(o => o.id === body.orderId && String(o.email || '').toLowerCase() === sessionEmail);
    if (oIdx < 0) return json(res, 404, { error: 'order_not_found' });
    const order = orders[oIdx];
    const paid = (order.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const outstanding = Math.round((Number(order.total || 0) - paid) * 100);
    if (outstanding <= 0) return json(res, 409, { error: 'already_paid', message: 'This order has already been paid.' });
    const params = {
      'mode': 'payment',
      'success_url': `${getPortalUrl()}/orders?paid=${encodeURIComponent(order.id)}`,
      'cancel_url': `${getPortalUrl()}/orders`,
      'customer_email': order.email,
      'payment_intent_data[metadata][source]': 'portal',
      'payment_intent_data[metadata][existingOrderId]': order.id,
      'line_items[0][price_data][currency]': 'aud',
      'line_items[0][price_data][unit_amount]': String(outstanding),
      'line_items[0][price_data][product_data][name]': order.quoteRef ? `Quote ${order.quoteRef}` : (order.items || 'Order'),
      'line_items[0][quantity]': '1',
    };
    const resp = await stripeRequest('POST', '/v1/checkout/sessions', params).catch(() => null);
    if (!resp || resp.status !== 200) return json(res, 502, { error: 'stripe_error', message: 'Could not create payment session. Please try again.' });
    const stripeSession = resp.body;
    orders[oIdx] = { ...order, stripeSessionId: stripeSession.id };
    writeOrders(orders);
    return json(res, 200, { ok: true, url: stripeSession.url });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/orders/pay-installment') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured', message: 'Online payment is not configured. Please contact us to arrange payment.' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.orderId) return json(res, 400, { error: 'order_id_required' });
    const portalUser = readUsers().find(u => u.id === session.id);
    const sessionEmail = portalUser ? String(portalUser.email || '').toLowerCase() : '';
    const orders = readOrders();
    const oIdx = orders.findIndex(o => o.id === body.orderId && String(o.email || '').toLowerCase() === sessionEmail);
    if (oIdx < 0) return json(res, 404, { error: 'order_not_found' });
    const order = orders[oIdx];
    if (!order.paymentPlan || order.paymentPlan.status !== 'active') return json(res, 409, { error: 'no_plan', message: 'This order has no active payment plan.' });
    const progress = paymentPlanProgress(order);
    if (progress.completed || !progress.nextDue) return json(res, 409, { error: 'already_paid', message: 'This payment plan is already fully paid.' });
    const amountCents = Math.round(progress.nextDue.amount * 100);
    const params = {
      'mode': 'payment',
      'success_url': `${getPortalUrl()}/orders?paid=${encodeURIComponent(order.id)}`,
      'cancel_url': `${getPortalUrl()}/orders`,
      'customer_email': order.email,
      'payment_intent_data[metadata][source]': 'portal-instalment',
      'payment_intent_data[metadata][existingOrderId]': order.id,
      'line_items[0][price_data][currency]': 'aud',
      'line_items[0][price_data][unit_amount]': String(amountCents),
      'line_items[0][price_data][product_data][name]': `Instalment, order ${order.id}`,
      'line_items[0][quantity]': '1',
    };
    const resp = await stripeRequest('POST', '/v1/checkout/sessions', params).catch(() => null);
    if (!resp || resp.status !== 200) return json(res, 502, { error: 'stripe_error', message: 'Could not create payment session. Please try again.' });
    const stripeSession = resp.body;
    orders[oIdx] = { ...order, stripeSessionId: stripeSession.id };
    writeOrders(orders);
    return json(res, 200, { ok: true, url: stripeSession.url });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/billing/setup-intent') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured' });
    const users = readUsers();
    const userIdx = users.findIndex(u => u.id === session.id);
    if (userIdx < 0) return json(res, 404, { error: 'not_found' });
    let user = users[userIdx];
    if (!user.stripeCustomerId) {
      const custResp = await stripeRequest('POST', '/v1/customers', { email: user.email || '', name: user.displayName || '' }).catch(() => null);
      if (!custResp || custResp.status !== 200) return json(res, 502, { error: 'stripe_customer_failed' });
      user = { ...user, stripeCustomerId: custResp.body.id };
      users[userIdx] = user;
      writeUsers(users);
    }
    const siResp = await stripeRequest('POST', '/v1/setup_intents', { customer: user.stripeCustomerId, 'payment_method_types[]': 'card' }).catch(() => null);
    if (!siResp || siResp.status !== 200) return json(res, 502, { error: 'stripe_setup_intent_failed' });
    return json(res, 200, { clientSecret: siResp.body.client_secret });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/billing/payment-method/save') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { paymentMethodId } = body || {};
    if (!paymentMethodId) return json(res, 400, { error: 'paymentMethodId required' });
    const users = readUsers();
    const userIdx = users.findIndex(u => u.id === session.id);
    if (userIdx < 0) return json(res, 404, { error: 'not_found' });
    const user = users[userIdx];
    const pmResp = await stripeRequest('GET', `/v1/payment_methods/${encodeURIComponent(paymentMethodId)}`, null).catch(() => null);
    if (!pmResp || pmResp.status !== 200) return json(res, 502, { error: 'stripe_pm_fetch_failed' });
    const pm = pmResp.body;
    const last4 = (pm.card && pm.card.last4) || '';
    const brand = (pm.card && pm.card.brand) || '';
    if (user.stripeCustomerId) {
      await stripeRequest('POST', `/v1/payment_methods/${encodeURIComponent(paymentMethodId)}/attach`, { customer: user.stripeCustomerId }).catch(() => null);
      await stripeRequest('POST', `/v1/customers/${encodeURIComponent(user.stripeCustomerId)}`, { 'invoice_settings[default_payment_method]': paymentMethodId }).catch(() => null);
    }
    users[userIdx] = { ...user, stripePaymentMethodId: paymentMethodId, stripeCardLast4: last4, stripeCardBrand: brand };
    writeUsers(users);
    return json(res, 200, { ok: true, last4, brand });
  }

  if (req.method === 'DELETE' && url.pathname === '/api/portal/billing/payment-method') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured' });
    const users = readUsers();
    const userIdx = users.findIndex(u => u.id === session.id);
    if (userIdx < 0) return json(res, 404, { error: 'not_found' });
    const user = users[userIdx];
    if (user.stripePaymentMethodId) {
      await stripeRequest('POST', `/v1/payment_methods/${encodeURIComponent(user.stripePaymentMethodId)}/detach`, {}).catch(() => null);
    }
    users[userIdx] = { ...user, stripePaymentMethodId: '', stripeCardLast4: '', stripeCardBrand: '' };
    writeUsers(users);
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/repairs') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const repairs = readRepairs();
    const allCards = (repairs.columns || []).flatMap(col =>
      (col.cards || []).map(card => ({ ...card, column: col.title || col.id }))
    );
    const portalUser = readUsers().find(u => u.id === session.id);
    const sessionEmail = portalUser ? String(portalUser.email || '').toLowerCase() : '';
    if (!sessionEmail) return json(res, 200, { items: [] });
    const matched = allCards.filter(c => {
      const cardEmail = String(c.email || '').toLowerCase();
      return cardEmail && cardEmail === sessionEmail;
    });
    return json(res, 200, { items: matched });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/quotes') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const portalUser = readUsers().find(u => u.id === session.id);
    const sessionEmail = portalUser ? String(portalUser.email || '').toLowerCase() : '';
    if (!sessionEmail) return json(res, 200, { items: [] });
    const quotes = readQuotes();
    const matched = quotes.filter(q => {
      const email = String(q.email || '').toLowerCase();
      return email && email === sessionEmail;
    });
    return json(res, 200, { items: matched });
  }

  if (req.method === 'GET' && url.pathname === '/api/quote/token') {
    const token = url.searchParams.get('token');
    if (!token) return json(res, 400, { error: 'token_required' });
    const quotes = readQuotes();
    const quote = quotes.find(q => q.quoteToken === token);
    if (!quote) return json(res, 404, { error: 'not_found' });
    return json(res, 200, {
      ok: true,
      quote: {
        id: quote.id,
        quoteRef: quote.quoteRef || quote.id,
        name: quote.cust || quote.name,
        email: quote.email,
        status: quote.status,
        validDays: quote.validDays,
        planOffered: !!quote.planOffered,
        lineItems: quote.lineItems || [],
        discountAmount: quote.discountAmount || 0,
        discountLabel: quote.discountLabel || '',
        discountType: quote.discountType || 'percent',
        discountValue: quote.discountValue || 0,
        total: quote.total || 0,
        notes: quote.notes || '',
      },
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/quote/accept-token') {
    if (publicRateLimited(getIp(req), 'register')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { token, username, password, displayName, paymentPlan: planReq } = body || {};
    if (!token) return json(res, 400, { error: 'token_required' });
    const quotes = readQuotes();
    const qIdx = quotes.findIndex(q => q.quoteToken === token);
    if (qIdx < 0) return json(res, 404, { error: 'not_found' });
    const quote = quotes[qIdx];
    if (quote.status !== 'quoted') return json(res, 409, { error: 'quote_not_actionable', message: 'This quote has already been accepted or is not ready for acceptance.' });
    const users = readUsers();
    const quoteEmail = String(quote.email || '').toLowerCase();
    const existingUser = users.find(u => String(u.email || '').toLowerCase() === quoteEmail);
    if (existingUser) {
      return json(res, 409, { error: 'email_exists', message: 'An account already exists for this email. Please log in to accept the quote.' });
    }
    if (!username || !/^[a-zA-Z0-9_]{3,30}$/.test(username)) return json(res, 422, { error: 'invalid_payload', message: 'Username must be 3–30 characters, letters, numbers and underscores only.' });
    if (!password || password.length < 8) return json(res, 422, { error: 'invalid_payload', message: 'Password must be at least 8 characters.' });
    if (users.find(u => u.username && u.username.toLowerCase() === username.toLowerCase())) {
      return json(res, 409, { error: 'username_taken', message: 'That username is already taken.' });
    }
    // Payment plans are by request only, staff tick "offer a payment plan" on
    // the quote once the customer has asked for one.
    if (planReq && !quote.planOffered) return json(res, 403, { error: 'plan_not_offered', message: 'This quote is not set up for a payment plan. Get in touch and we will arrange one for you.' });
    // A brand-new account can't possibly have a saved card yet, so auto-charge
    // can't be offered here, only manual or customer-initiated collection.
    if (planReq && !['weekly', 'fortnightly', 'monthly'].includes(planReq.frequency)) return json(res, 422, { error: 'invalid_frequency' });
    if (planReq && !['manual', 'customer'].includes(planReq.collectionMethod)) return json(res, 422, { error: 'invalid_collection_method' });
    if (planReq && !(Number(planReq.installmentAmount) > 0)) return json(res, 422, { error: 'invalid_amount', message: 'Instalment amount must be greater than zero.' });
    const resolvedDisplayName = (typeof displayName === 'string' ? displayName.trim() : '') || quote.cust || quote.name || username;
    const newUser = { id: 'U-' + Date.now(), username, displayName: resolvedDisplayName, email: quoteEmail, passwordHash: hashPassword(password), createdAt: new Date().toISOString() };
    users.push(newUser);
    writeUsers(users);
    const order = orderFromQuote(quote, { paymentPlan: planReq });
    const orders = readOrders();
    orders.push(order);
    writeOrders(orders);
    quotes[qIdx] = { ...quote, status: 'accepted', orderId: order.id };
    writeQuotes(quotes);
    const sid = randomId();
    portalSessions.set(sid, { id: newUser.id, username: newUser.username, displayName: newUser.displayName, createdAt: newUser.createdAt, expiresAt: now() + PORTAL_SESSION_TTL_MS });
    saveSessionsToDisk(PORTAL_SESSIONS_DB_PATH, portalSessions);
    res.setHeader('Set-Cookie', customerSessionCookie('oe_portal_session', sid, Math.floor(PORTAL_SESSION_TTL_MS / 1000), req));
    const custTmpl = emailQuoteAccepted({ orderId: order.id, quoteRef: quote.quoteRef || quote.id, customerName: order.cust, grandTotal: order.total });
    sendEmail({ to: quote.email, ...custTmpl });
    const staffTmpl = emailStaffQuoteAccepted({ orderId: order.id, quoteRef: quote.quoteRef || quote.id, name: order.cust, email: quote.email, grandTotal: order.total });
    sendEmail({ to: getNotifyEmail(), ...staffTmpl });
    const welcomeTmpl = emailPortalWelcome({ username: newUser.username, displayName: newUser.displayName });
    sendEmail({ to: quoteEmail, ...welcomeTmpl });
    return json(res, 201, { ok: true, orderId: order.id, user: { id: newUser.id, username: newUser.username, displayName: newUser.displayName, createdAt: newUser.createdAt } });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/quotes/request') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.description || !body.description.trim()) return json(res, 422, { error: 'invalid_payload', message: 'Description is required.' });
    if (body.description.trim().length > 2000) return json(res, 422, { error: 'description_too_long', message: 'Description must be 2000 characters or fewer.' });
    if (!body.email || !body.email.trim()) return json(res, 422, { error: 'invalid_payload', message: 'Email is required.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())) return json(res, 422, { error: 'invalid_email', message: 'Email address is invalid.' });
    const quotes = readQuotes();
    const { tiers: qTiers, subscriptions: qSubs } = readMemberships();
    const qSub = qSubs.find(s => s.username === session.username && s.status === 'active');
    const qTier = qSub ? qTiers.find(t => t.id === qSub.tierId) : null;
    const quote = {
      id: 'quot-' + Date.now(),
      name: body.name || session.displayName || session.username,
      email: body.email.trim(),
      description: body.description.trim(),
      status: 'new',
      createdAt: new Date().toISOString(),
      portalUser: session.username,
      ...(qTier ? { memberTier: qTier.name, priority: true } : {}),
    };
    quotes.push(quote);
    writeQuotes(quotes);
    const custTmpl = emailQuoteReceived({ quoteId: quote.id, customerName: quote.name, description: quote.description });
    sendEmail({ to: quote.email, ...custTmpl });
    const staffTmpl = emailStaffNewQuote({ quoteId: quote.id, name: quote.name, email: quote.email, description: quote.description });
    sendEmail({ to: getNotifyEmail(), ...staffTmpl });
    return json(res, 201, { ok: true, item: quote });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/quotes/accept') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.quoteId) return json(res, 400, { error: 'quote_id_required' });
    const portalUser = readUsers().find(u => u.id === session.id);
    const sessionEmail = portalUser ? String(portalUser.email || '').toLowerCase() : '';
    const quotes = readQuotes();
    const qIdx = quotes.findIndex(q => q.id === body.quoteId && String(q.email || '').toLowerCase() === sessionEmail);
    if (qIdx < 0) return json(res, 404, { error: 'quote_not_found' });
    const quote = quotes[qIdx];
    if (quote.status !== 'quoted') return json(res, 409, { error: 'quote_not_actionable', message: 'This quote has already been accepted or is not ready for acceptance.' });
    const planReq = body.paymentPlan;
    if (planReq && !quote.planOffered) return json(res, 403, { error: 'plan_not_offered', message: 'This quote is not set up for a payment plan. Get in touch and we will arrange one for you.' });
    if (planReq && !['weekly', 'fortnightly', 'monthly'].includes(planReq.frequency)) return json(res, 422, { error: 'invalid_frequency' });
    if (planReq && !['manual', 'customer', 'auto'].includes(planReq.collectionMethod)) return json(res, 422, { error: 'invalid_collection_method' });
    if (planReq && !(Number(planReq.installmentAmount) > 0)) return json(res, 422, { error: 'invalid_amount', message: 'Instalment amount must be greater than zero.' });
    if (planReq && planReq.collectionMethod === 'auto' && !(portalUser && portalUser.stripePaymentMethodId)) {
      return json(res, 422, { error: 'no_saved_card', message: 'Add a saved card in your account before choosing auto-charge.' });
    }
    const order = orderFromQuote(quote, { paymentPlan: planReq });
    const orders = readOrders();
    orders.push(order);
    writeOrders(orders);
    quotes[qIdx] = { ...quote, status: 'accepted', orderId: order.id };
    writeQuotes(quotes);
    const custTmpl = emailQuoteAccepted({ orderId: order.id, quoteRef: quote.quoteRef || quote.id, customerName: order.cust, grandTotal: order.total });
    sendEmail({ to: quote.email, ...custTmpl });
    const staffTmpl = emailStaffQuoteAccepted({ orderId: order.id, quoteRef: quote.quoteRef || quote.id, name: order.cust, email: quote.email, grandTotal: order.total });
    sendEmail({ to: getNotifyEmail(), ...staffTmpl });
    return json(res, 200, { ok: true, orderId: order.id });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/membership') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const { tiers, subscriptions } = readMemberships();
    const sub = subscriptions.find(s => s.username === session.username && s.status === 'active');
    if (!sub) return json(res, 200, { subscription: null, tier: null });
    const tier = tiers.find(t => t.id === sub.tierId) || null;
    return json(res, 200, { subscription: sub, tier });
  }

  // Create a Stripe checkout session for a paid membership tier. Activation
  // happens in the Stripe webhook (metadata.membershipTierId) after payment.
  // Free tiers return no URL and the client falls back to /membership/subscribe.
  if (req.method === 'POST' && url.pathname === '/api/portal/membership/checkout') {
    if (publicRateLimited(getIp(req), 'membership')) return json(res, 429, { error: 'too_many_requests' });
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const mb = readMemberships();
    const tier = mb.tiers.find(t => t.id === (body || {}).tierId && t.status === 'published');
    if (!tier) return json(res, 404, { error: 'tier_not_found' });
    if (!(Number(tier.priceAud) > 0)) return json(res, 200, { ok: true }); // free tier - no payment needed
    if (!getStripeKey()) return json(res, 503, { error: 'stripe_not_configured', message: 'Online payment is not configured. Please contact us.' });
    const portalUser = readUsers().find(u => u.id === session.id);
    const params = {
      'mode': 'payment',
      'success_url': `${getPortalUrl()}/membership?subscribed=1`,
      'cancel_url': `${getPortalUrl()}/membership`,
      'customer_email': (portalUser && portalUser.email) || '',
      'metadata[membershipTierId]': tier.id,
      'payment_intent_data[metadata][membershipTierId]': tier.id,
      'line_items[0][price_data][currency]': 'aud',
      'line_items[0][price_data][unit_amount]': String(Math.round(Number(tier.priceAud) * 100)),
      'line_items[0][price_data][product_data][name]': `${tier.name} membership`,
      'line_items[0][quantity]': '1',
    };
    const resp = await stripeRequest('POST', '/v1/checkout/sessions', params).catch(() => null);
    if (!resp || resp.status !== 200) return json(res, 502, { error: 'stripe_error', message: 'Could not create payment session. Please try again.' });
    return json(res, 200, { ok: true, url: resp.body.url });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/membership/subscribe') {
    if (publicRateLimited(getIp(req), 'membership')) return json(res, 429, { error: 'too_many_requests' });
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { tierId } = body || {};
    const mb = readMemberships();
    const tier = mb.tiers.find(t => t.id === tierId && t.status === 'published');
    if (!tier) return json(res, 404, { error: 'tier_not_found' });
    // Paid tiers can only be activated by the Stripe webhook after a successful
    // payment, direct activation here is reserved for free tiers.
    if (Number(tier.priceAud) > 0) {
      return json(res, 402, { error: 'payment_required', message: 'This membership tier requires payment. Please purchase it through checkout.' });
    }
    mb.subscriptions = mb.subscriptions.filter(s => s.username !== session.username);
    const sub = {
      id: 'sub-' + Date.now(),
      username: session.username,
      tierId,
      startDate: new Date().toISOString(),
      status: 'active',
    };
    mb.subscriptions.push(sub);
    writeMemberships(mb);
    const user = readUsers().find(u => u.username === session.username);
    if (user && user.email) {
      const tmpl = emailMembershipWelcome({ customerName: user.displayName || user.username, tierName: tier.name });
      sendEmail({ to: user.email, ...tmpl });
    }
    return json(res, 201, { ok: true, subscription: sub, tier });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/membership/cancel') {
    if (publicRateLimited(getIp(req), 'membership')) return json(res, 429, { error: 'too_many_requests' });
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const mb = readMemberships();
    const prevSub = mb.subscriptions.find(s => s.username === session.username && s.status === 'active');
    const prevTier = prevSub ? mb.tiers.find(t => t.id === prevSub.tierId) : null;
    mb.subscriptions = mb.subscriptions.map(s =>
      s.username === session.username ? { ...s, status: 'cancelled', cancelledAt: new Date().toISOString() } : s
    );
    writeMemberships(mb);
    if (prevTier) {
      const user = readUsers().find(u => u.username === session.username);
      if (user && user.email) {
        const tmpl = emailMembershipCancelled({ customerName: user.displayName || user.username, tierName: prevTier.name });
        sendEmail({ to: user.email, ...tmpl });
      }
    }
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/auth/forgot-password') {
    if (publicRateLimited(getIp(req), 'forgot-password')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email) return json(res, 200, { ok: true }); // always 200 to avoid enumeration
    const users = readUsers();
    const user = users.find(u => u.email && u.email.toLowerCase() === email);
    if (user) {
      const token = crypto.randomBytes(32).toString('hex');
      resetTokens.set(hashResetToken(token), { userId: user.id, expiresAt: now() + RESET_TOKEN_TTL_MS });
      saveResetTokens();
      const resetUrl = `${getPortalUrl()}?reset=${token}`;
      const tmpl = emailPasswordReset({ displayName: user.displayName || user.username, resetUrl });
      sendEmail({ to: user.email, ...tmpl });
    }
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/auth/reset-password') {
    if (publicRateLimited(getIp(req), 'reset-password')) return json(res, 429, { error: 'too_many_requests' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const token = typeof body?.token === 'string' ? body.token : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!token || password.length < 8) return json(res, 422, { error: 'invalid_payload', message: 'Token and a password of at least 8 characters are required.' });
    const tokenHash = hashResetToken(token);
    const entry = resetTokens.get(tokenHash);
    if (!entry || entry.expiresAt < now()) return json(res, 400, { error: 'invalid_token', message: 'This reset link has expired or is invalid.' });
    const users = readUsers();
    const idx = users.findIndex(u => u.id === entry.userId);
    if (idx < 0) return json(res, 400, { error: 'invalid_token', message: 'This reset link has expired or is invalid.' });
    users[idx] = { ...users[idx], passwordHash: hashPassword(password) };
    writeUsers(users);
    resetTokens.delete(tokenHash);
    saveResetTokens();
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/game-scores') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const user = readUsers().find(u => u.id === session.id);
    return json(res, 200, { scores: (user && user.gameScores) || {} });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/game-scores') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { gameId, score } = body || {};
    if (!gameId || typeof score !== 'number' || score < 0) return json(res, 422, { error: 'invalid_payload' });
    const users = readUsers();
    const idx = users.findIndex(u => u.id === session.id);
    if (idx < 0) return json(res, 404, { error: 'user_not_found' });
    const existing = users[idx].gameScores || {};
    if (score > (existing[gameId] || 0)) {
      users[idx] = { ...users[idx], gameScores: { ...existing, [gameId]: score } };
      writeUsers(users);
    }
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/rewards') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const db = readRewards();
    const entry = db.entries.find(e => e.userId === session.id);
    return json(res, 200, entry ? { points: entry.points, history: entry.history } : { points: 0, history: [] });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/wallet') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const portalUser = readUsers().find(u => u.id === session.id);
    const userEmail = portalUser ? String(portalUser.email || '').toLowerCase() : '';
    const giftCards = userEmail
      ? readGiftCards().filter(c => String(c.recipientEmail || '').toLowerCase() === userEmail && !c.isVoid && c.balance > 0)
      : [];
    const scEntry = readStoreCredits().entries.find(e => e.userId === session.id);
    const storeCredits = scEntry && scEntry.balance > 0
      ? [{ description: 'Store credit', balance: scEntry.balance, history: scEntry.history || [] }]
      : [];
    return json(res, 200, { giftCards, storeCredits });
  }

  if (req.method === 'GET' && url.pathname === '/api/portal/bookings') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    const db = readBookings();
    const items = db.bookings.filter(b => b.userId === session.id);
    return json(res, 200, { items });
  }

  if (req.method === 'POST' && url.pathname === '/api/portal/bookings') {
    const session = getPortalSession(req);
    if (!session) return json(res, 401, { error: 'login_required' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
    const { serviceName, date, time, notes } = body || {};
    if (!serviceName) return json(res, 422, { error: 'serviceName_required' });
    const db = readBookings();
    const booking = {
      id: `bk-${Date.now()}`,
      userId: session.id,
      username: session.username,
      serviceName,
      date: date || '',
      time: time || '',
      notes: notes || '',
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    db.bookings.push(booking);
    writeBookings(db);
    return json(res, 201, { ok: true, booking });
  }

  if (req.method === 'POST' && url.pathname === '/api/analytics/event') {
    if (publicRateLimited(getIp(req), 'analytics')) return json(res, 429, { error: 'rate_limited' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'bad_request' }); }
    const type = typeof body.type === 'string' ? body.type.slice(0, 64) : null;
    if (!type) return json(res, 400, { error: 'missing_type' });
    const ua = (req.headers['user-agent'] || '').slice(0, 256);
    if (/bot|crawl|spider|slurp|headless/i.test(ua)) return json(res, 204, {});
    appendAnalyticsEvent({ ts: Date.now(), type, page: (body.page || '').slice(0, 256), referrer: (body.referrer || '').slice(0, 256), ua, ip: getIp(req) });
    return json(res, 204, {});
  }

  return serveStatic(req, res, url.pathname, '/dist/portal.html', null, strictCsp('/dist/portal.html'));
  } catch (err) {
    console.error('[portalServer] unhandled error:', err);
    if (!res.headersSent) json(res, 500, { error: 'server_error', message: 'An unexpected error occurred.' });
  }
});

// ── Tools server (8085) ───────────────────────────────────────────────────────

const toolsServer = http.createServer(async (req, res) => {
  try {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (checkMaintenance(req, res, url)) return;

  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  if (req.method === 'GET' && url.pathname === '/api/csrf-token') {
    const token = ensureCsrfCookie(req, res);
    return json(res, 200, { token });
  }

  if (['POST', 'PATCH', 'DELETE'].includes(req.method) && url.pathname.startsWith('/api/') && url.pathname !== '/api/analytics/event') {
    if (!verifyCsrf(req, res)) return;
  }

  if (req.method === 'POST' && url.pathname === '/api/analytics/event') {
    if (publicRateLimited(getIp(req), 'analytics')) return json(res, 429, { error: 'rate_limited' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'bad_request' }); }
    const type = typeof body.type === 'string' ? body.type.slice(0, 64) : null;
    if (!type) return json(res, 400, { error: 'missing_type' });
    const ua = (req.headers['user-agent'] || '').slice(0, 256);
    if (/bot|crawl|spider|slurp|headless/i.test(ua)) return json(res, 204, {});
    appendAnalyticsEvent({ ts: Date.now(), type, page: (body.page || '').slice(0, 256), referrer: (body.referrer || '').slice(0, 256), ua, ip: getIp(req) });
    return json(res, 204, {});
  }

  if (req.method === 'GET' && url.pathname === '/api/shop-info') {
    const { shop, flags } = readSettings();
    return json(res, 200, { shop, flags: flags || {}, portalUrl: getPortalUrl(), gamesUrl: getGamesUrl(), toolsUrl: getToolsUrl() });
  }

  if (req.method === 'GET' && url.pathname === '/api/catalog/products') {
    return json(res, 200, { items: readProducts().filter(p => p.status === 'published') });
  }

  if (req.method === 'GET' && url.pathname === '/api/catalog/services') {
    return json(res, 200, { items: readServices().filter(s => s.status === 'published') });
  }

  if (req.method === 'GET' && url.pathname === '/api/announcement') {
    const { announcement } = readSettings();
    if (!announcement.enabled) return json(res, 200, { active: false });
    if (announcement.expiresAt) {
      const expires = new Date(announcement.expiresAt);
      if (!isNaN(expires) && expires < new Date()) return json(res, 200, { active: false });
    }
    return json(res, 200, { active: true, text: announcement.text });
  }

  return serveStatic(req, res, url.pathname, '/dist/tools.html', null);
  } catch (err) {
    console.error('[toolsServer] unhandled error:', err);
    if (!res.headersSent) json(res, 500, { error: 'server_error' });
  }
});

// ── Games server (8084) ───────────────────────────────────────────────────────

const gamesServer = http.createServer(async (req, res) => {
  try {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (checkMaintenance(req, res, url)) return;

  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  if (req.method === 'GET' && url.pathname === '/api/csrf-token') {
    const token = ensureCsrfCookie(req, res);
    return json(res, 200, { token });
  }

  if (['POST', 'PATCH', 'DELETE'].includes(req.method) && url.pathname.startsWith('/api/') && url.pathname !== '/api/analytics/event') {
    if (!verifyCsrf(req, res)) return;
  }

  if (req.method === 'GET'  && url.pathname === '/api/config')        return json(res, 200, { portalUrl: PORTAL_URL });

  // Games renders the shared suite footer, which reads the service URLs and
  // shop name from here, same as every createServiceServer() app.
  if (req.method === 'GET' && url.pathname === '/api/shop-info') {
    const { shop, flags } = readSettings();
    return json(res, 200, { shop, flags: flags || {}, ...serviceUrls() });
  }

  if (req.method === 'GET'  && url.pathname === '/api/auth/me')       return handleCustomerMe(req, res);
  if (req.method === 'POST' && url.pathname === '/api/auth/register') return handleCustomerRegister(req, res);
  if (req.method === 'POST' && url.pathname === '/api/auth/login')    return handleCustomerLogin(req, res);
  if (req.method === 'POST' && url.pathname === '/api/auth/logout')   return handleCustomerLogout(req, res);

  if (req.method === 'POST' && url.pathname === '/api/analytics/event') {
    if (publicRateLimited(getIp(req), 'analytics')) return json(res, 429, { error: 'rate_limited' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'bad_request' }); }
    const type = typeof body.type === 'string' ? body.type.slice(0, 64) : null;
    if (!type) return json(res, 400, { error: 'missing_type' });
    const ua = (req.headers['user-agent'] || '').slice(0, 256);
    if (/bot|crawl|spider|slurp|headless/i.test(ua)) return json(res, 204, {});
    appendAnalyticsEvent({ ts: Date.now(), type, page: (body.page || '').slice(0, 256), referrer: (body.referrer || '').slice(0, 256), ua, ip: getIp(req) });
    return json(res, 204, {});
  }

  return serveStatic(req, res, url.pathname, '/dist/games.html', null);
  } catch (err) {
    console.error('[gamesServer] unhandled error:', err);
    if (!res.headersSent) json(res, 500, { error: 'server_error' });
  }
});

// ── Weather data helpers ──────────────────────────────────────────────────────

const WEATHER_DB = path.join(__dirname, 'weather.db');
const WEATHER_API_KEY = process.env.WEATHER_API_KEY || '';

function readWeatherDb() {
  try { return JSON.parse(fs.readFileSync(WEATHER_DB, 'utf8')); }
  catch { return { readings: [], stations: [] }; }
}

function weatherApiKeyValid(apiKey) {
  if (!apiKey) return null;
  // Built-in server key (env var), station_id is set by the device
  if (WEATHER_API_KEY && apiKey === WEATHER_API_KEY) return { builtin: true };
  // Registered community station keys
  const db = readWeatherDb();
  const station = (db.stations || []).find(s => s.apiKey === apiKey);
  return station || null;
}

function writeWeatherDb(data) {
  const tmp = WEATHER_DB + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, WEATHER_DB);
}

function appendWeatherReading(reading) {
  const db = readWeatherDb();
  db.readings.push(reading);
  writeWeatherDb(db);
  broadcastWeatherReading(reading);
}

// SSE broadcast, push new readings to all connected browser clients instantly
const weatherSseClients = new Set();

function broadcastWeatherReading(reading) {
  const payload = `data: ${JSON.stringify(reading)}\n\n`;
  for (const res of weatherSseClients) {
    try { res.write(payload); } catch { weatherSseClients.delete(res); }
  }
}

// ── UPS stats (via NUT's `upsc` client) ───────────────────────────────────────

const UPS_NAME = process.env.UPS_NAME || 'ups';
const UPS_DB = path.join(__dirname, 'ups.db');
const UPS_POLL_INTERVAL_MS = parseInt(process.env.UPS_POLL_INTERVAL_MS || '30000', 10);
let upsStatsCache = { data: null, error: null, ts: 0 };

// Raw upsc key → our flattened time-series key (numeric fields only)
const UPS_FIELD_MAP = {
  'battery.charge': 'battery_charge',
  'battery.voltage': 'battery_voltage',
  'input.voltage': 'input_voltage',
  'output.voltage': 'output_voltage',
  'input.frequency': 'input_frequency',
  'ups.load': 'load',
};

function execUpsc() {
  return new Promise((resolve) => {
    execFile('upsc', [UPS_NAME], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      const data = {};
      for (const line of stdout.split('\n')) {
        const idx = line.indexOf(':');
        if (idx === -1) continue;
        data[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
      resolve(data);
    });
  });
}

function readUpsStats() {
  return new Promise(async (resolve) => {
    if (Date.now() - upsStatsCache.ts < 5000) return resolve(upsStatsCache);
    const data = await execUpsc();
    upsStatsCache = data ? { data, error: null, ts: Date.now() } : { data: null, error: 'upsc_failed', ts: Date.now() };
    resolve(upsStatsCache);
  });
}

function readUpsDb() {
  try { return JSON.parse(fs.readFileSync(UPS_DB, 'utf8')); }
  catch { return { readings: [] }; }
}

function writeUpsDb(data) {
  const tmp = UPS_DB + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, UPS_DB);
}

const upsSseClients = new Set();

function broadcastUpsReading(reading) {
  const payload = `data: ${JSON.stringify(reading)}\n\n`;
  for (const res of upsSseClients) {
    try { res.write(payload); } catch { upsSseClients.delete(res); }
  }
}

function appendUpsReading(reading) {
  const db = readUpsDb();
  db.readings.push(reading);
  writeUpsDb(db);
  broadcastUpsReading(reading);
}

async function pollUps() {
  const raw = await execUpsc();
  if (!raw) return;
  const data = {};
  for (const [rawKey, ourKey] of Object.entries(UPS_FIELD_MAP)) {
    const v = parseFloat(raw[rawKey]);
    if (!isNaN(v)) data[ourKey] = v;
  }
  // This UPS's nutdrv_qx (Mustek protocol) driver only sporadically manages to read load off
  // the wire, most polls come back 0 even though the server is always drawing some load.
  // A 0 is noise, not a real reading, so drop it and let the last real reading stand.
  if (data.load === 0) delete data.load;
  appendUpsReading({ ts: Date.now(), status: raw['ups.status'] || null, data });
}

setInterval(pollUps, UPS_POLL_INTERVAL_MS);
pollUps();

// ── Weather server (8089) ────────────────────────────────────────────────────

const weatherServer = http.createServer(async (req, res) => {
  try {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (checkMaintenance(req, res, url)) return;

  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  if (req.method === 'GET' && url.pathname === '/api/csrf-token') {
    const token = ensureCsrfCookie(req, res);
    return json(res, 200, { token });
  }

  if (req.method === 'GET' && url.pathname === '/api/shop-info') {
    const { shop, flags } = readSettings();
    return json(res, 200, { shop, flags: flags || {}, portalUrl: getPortalUrl(), gamesUrl: getGamesUrl(), toolsUrl: getToolsUrl() });
  }

  if (req.method === 'GET' && url.pathname === '/api/catalog/products') {
    return json(res, 200, { items: readProducts().filter(p => p.status === 'published') });
  }

  if (req.method === 'GET' && url.pathname === '/api/catalog/services') {
    return json(res, 200, { items: readServices().filter(s => s.status === 'published') });
  }

  if (req.method === 'GET' && url.pathname === '/api/announcement') {
    const { announcement } = readSettings();
    if (!announcement.enabled) return json(res, 200, { active: false });
    if (announcement.expiresAt) {
      const expires = new Date(announcement.expiresAt);
      if (!isNaN(expires) && expires < new Date()) return json(res, 200, { active: false });
    }
    return json(res, 200, { active: true, text: announcement.text });
  }

  // Public station registration, anyone can create a station and get an API key
  if (req.method === 'POST' && url.pathname === '/api/weather/register') {
    if (publicRateLimited(getIp(req), 'weather_register')) return json(res, 429, { error: 'rate_limited' });
    let body;
    try { body = await readJson(req); } catch { return json(res, 400, { error: 'bad_request' }); }
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 64) : '';
    const location = typeof body.location === 'string' ? body.location.trim().slice(0, 128) : '';
    const contact = typeof body.contact === 'string' ? body.contact.trim().slice(0, 128) : '';
    if (!name) return json(res, 400, { error: 'name_required' });
    const db = readWeatherDb();
    if (!db.stations) db.stations = [];
    const existing = db.stations.find(s => s.name.toLowerCase() === name.toLowerCase());
    if (existing) return json(res, 409, { error: 'name_taken' });
    const apiKey = require('crypto').randomBytes(32).toString('hex');
    const station = { id: require('crypto').randomBytes(8).toString('hex'), name, location, contact, apiKey, registeredAt: Date.now() };
    db.stations.push(station);
    writeWeatherDb(db);
    return json(res, 200, { ok: true, apiKey, name, weatherUrl: WEATHER_URL || `http://localhost:${WEATHER_PORT}` });
  }

  // RPi pushes readings, authenticated via API key, not CSRF
  if (req.method === 'POST' && url.pathname === '/api/weather/readings') {
    const apiKey = req.headers['x-api-key'] || url.searchParams.get('key') || '';
    const keyRecord = weatherApiKeyValid(apiKey);
    if (!keyRecord) return json(res, 401, { error: 'invalid_api_key' });
    let body;
    try { body = await readJson(req); } catch { return json(res, 400, { error: 'bad_request' }); }
    if (!body || typeof body !== 'object') return json(res, 400, { error: 'bad_request' });
    // Registered stations use their registered name; built-in key uses device-supplied station_id
    const stationId = keyRecord.builtin
      ? (typeof body.station_id === 'string' ? body.station_id.slice(0, 64) : 'default')
      : keyRecord.name;
    const reading = {
      ts: Date.now(),
      station_id: stationId,
      rtc_time: typeof body.rtc_time === 'string' ? body.rtc_time.slice(0, 32) : null,
      sensors: Array.isArray(body.sensors) ? body.sensors.slice(0, 32).map(s => String(s).slice(0, 64)) : [],
      data: {},
    };
    // Accept any key that is safe (alphanumeric + _ + ., max 64 chars), up to 64 keys
    if (body.data && typeof body.data === 'object') {
      const safeKey = /^[a-zA-Z0-9_.]{1,64}$/;
      for (const [k, v] of Object.entries(body.data)) {
        if (Object.keys(reading.data).length >= 64) break;
        if (safeKey.test(k) && typeof v === 'number' && isFinite(v)) {
          reading.data[k] = v;
        }
      }
    }
    appendWeatherReading(reading);
    return json(res, 200, { ok: true });
  }

  // List stations
  if (req.method === 'GET' && url.pathname === '/api/weather/stations') {
    const db = readWeatherDb();
    const stationMap = {};
    for (const r of db.readings) {
      const sid = r.station_id || 'default';
      if (!stationMap[sid] || r.ts > stationMap[sid].ts) stationMap[sid] = r;
    }
    const stations = Object.entries(stationMap).map(([id, r]) => ({ id, last_seen: r.ts }));
    return json(res, 200, { stations });
  }

  // Latest reading (optionally filtered by ?station=)
  if (req.method === 'GET' && url.pathname === '/api/weather/latest') {
    const station = url.searchParams.get('station') || null;
    const db = readWeatherDb();
    const candidates = station ? db.readings.filter(r => (r.station_id || 'default') === station) : db.readings;
    const last = candidates.length ? candidates[candidates.length - 1] : null;
    return json(res, 200, { reading: last });
  }

  // Historical readings (optionally filtered by ?station=)
  if (req.method === 'GET' && url.pathname === '/api/weather/history') {
    const hours = parseInt(url.searchParams.get('hours') || '24', 10) || 24;
    const from  = url.searchParams.get('from') ? parseInt(url.searchParams.get('from'), 10) : null;
    const to    = url.searchParams.get('to')   ? parseInt(url.searchParams.get('to'),   10) : null;
    const station = url.searchParams.get('station') || null;
    const since = from || (Date.now() - hours * 3600000);
    const until = to || null;
    const db = readWeatherDb();
    let filtered = db.readings.filter(r => r.ts > since);
    if (until) filtered = filtered.filter(r => r.ts <= until);
    if (station) filtered = filtered.filter(r => (r.station_id || 'default') === station);
    let result = filtered;
    if (filtered.length > 1000) {
      const step = Math.ceil(filtered.length / 1000);
      result = filtered.filter((_, i) => i % step === 0);
    }
    return json(res, 200, { readings: result, count: filtered.length });
  }

  // Stats, min/avg/max per key, optionally filtered by station/from/to
  if (req.method === 'GET' && url.pathname === '/api/weather/stats') {
    const station = url.searchParams.get('station') || null;
    const from = url.searchParams.get('from') ? parseInt(url.searchParams.get('from'), 10) : null;
    const to   = url.searchParams.get('to')   ? parseInt(url.searchParams.get('to'),   10) : null;
    const db = readWeatherDb();
    let readings = db.readings;
    if (station) readings = readings.filter(r => (r.station_id || 'default') === station);
    if (from) readings = readings.filter(r => r.ts >= from);
    if (to)   readings = readings.filter(r => r.ts <= to);
    const stats = {};
    for (const r of readings) {
      for (const [k, v] of Object.entries(r.data || {})) {
        if (typeof v !== 'number') continue;
        if (!stats[k]) stats[k] = { min: v, max: v, sum: 0, count: 0 };
        if (v < stats[k].min) stats[k].min = v;
        if (v > stats[k].max) stats[k].max = v;
        stats[k].sum += v;
        stats[k].count += 1;
      }
    }
    for (const s of Object.values(stats)) { s.avg = s.count ? s.sum / s.count : null; delete s.sum; }
    return json(res, 200, { stats, count: readings.length });
  }

  // Available years in the DB
  if (req.method === 'GET' && url.pathname === '/api/weather/years') {
    const db = readWeatherDb();
    const yearSet = new Set();
    for (const r of db.readings) { yearSet.add(new Date(r.ts).getFullYear()); }
    return json(res, 200, { years: [...yearSet].sort((a, b) => b - a) });
  }

  // Analytics event
  if (req.method === 'POST' && url.pathname === '/api/analytics/event') {
    if (publicRateLimited(getIp(req), 'analytics')) return json(res, 429, { error: 'rate_limited' });
    let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'bad_request' }); }
    const type = typeof body.type === 'string' ? body.type.slice(0, 64) : null;
    if (!type) return json(res, 400, { error: 'missing_type' });
    const ua = (req.headers['user-agent'] || '').slice(0, 256);
    if (/bot|crawl|spider|slurp|headless/i.test(ua)) return json(res, 204, {});
    appendAnalyticsEvent({ ts: Date.now(), type, page: (body.page || '').slice(0, 256), referrer: (body.referrer || '').slice(0, 256), ua, ip: getIp(req) });
    return json(res, 204, {});
  }

  // SSE stream, browser subscribes here and receives readings as they arrive
  if (req.method === 'GET' && url.pathname === '/api/weather/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    res.write(': connected\n\n');
    weatherSseClients.add(res);
    req.on('close', () => weatherSseClients.delete(res));
    return;
  }

  // UPS / server power stats, raw current snapshot (all upsc fields, incl. static device info)
  if (req.method === 'GET' && url.pathname === '/api/server/stats') {
    const { data, error } = await readUpsStats();
    if (error) return json(res, 502, { error });
    return json(res, 200, { ups: data, ts: Date.now() });
  }

  // Latest stored UPS reading (time-series)
  if (req.method === 'GET' && url.pathname === '/api/ups/latest') {
    const db = readUpsDb();
    const last = db.readings.length ? db.readings[db.readings.length - 1] : null;
    return json(res, 200, { reading: last });
  }

  // Historical UPS readings
  if (req.method === 'GET' && url.pathname === '/api/ups/history') {
    const hours = parseInt(url.searchParams.get('hours') || '24', 10) || 24;
    const from  = url.searchParams.get('from') ? parseInt(url.searchParams.get('from'), 10) : null;
    const to    = url.searchParams.get('to')   ? parseInt(url.searchParams.get('to'),   10) : null;
    const since = from || (Date.now() - hours * 3600000);
    const until = to || null;
    const db = readUpsDb();
    let filtered = db.readings.filter(r => r.ts > since);
    if (until) filtered = filtered.filter(r => r.ts <= until);
    let result = filtered;
    if (filtered.length > 1000) {
      const step = Math.ceil(filtered.length / 1000);
      result = filtered.filter((_, i) => i % step === 0);
    }
    return json(res, 200, { readings: result, count: filtered.length });
  }

  // Stats, min/avg/max per key
  if (req.method === 'GET' && url.pathname === '/api/ups/stats') {
    const from = url.searchParams.get('from') ? parseInt(url.searchParams.get('from'), 10) : null;
    const to   = url.searchParams.get('to')   ? parseInt(url.searchParams.get('to'),   10) : null;
    const db = readUpsDb();
    let readings = db.readings;
    if (from) readings = readings.filter(r => r.ts >= from);
    if (to)   readings = readings.filter(r => r.ts <= to);
    const stats = {};
    for (const r of readings) {
      for (const [k, v] of Object.entries(r.data || {})) {
        if (typeof v !== 'number') continue;
        if (!stats[k]) stats[k] = { min: v, max: v, sum: 0, count: 0 };
        if (v < stats[k].min) stats[k].min = v;
        if (v > stats[k].max) stats[k].max = v;
        stats[k].sum += v;
        stats[k].count += 1;
      }
    }
    for (const s of Object.values(stats)) { s.avg = s.count ? s.sum / s.count : null; delete s.sum; }
    return json(res, 200, { stats, count: readings.length });
  }

  // Available years in the UPS DB
  if (req.method === 'GET' && url.pathname === '/api/ups/years') {
    const db = readUpsDb();
    const yearSet = new Set();
    for (const r of db.readings) { yearSet.add(new Date(r.ts).getFullYear()); }
    return json(res, 200, { years: [...yearSet].sort((a, b) => b - a) });
  }

  // SSE stream of UPS readings
  if (req.method === 'GET' && url.pathname === '/api/ups/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    res.write(': connected\n\n');
    upsSseClients.add(res);
    req.on('close', () => upsSseClients.delete(res));
    return;
  }

  return serveStatic(req, res, url.pathname, '/dist/weather.html', null);
  } catch (err) {
    console.error('[weatherServer] unhandled error:', err);
    if (!res.headersSent) json(res, 500, { error: 'server_error' });
  }
});

// ── Global crash guards, keep the process alive on unexpected throws ─────────

process.on('uncaughtException', (err) => {
  console.error('[process] uncaughtException, continuing:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[process] unhandledRejection, continuing:', reason);
});

// ── Start all servers ─────────────────────────────────────────────────────────

function startServer(server, port, label) {
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`[${label}] Port ${port} is already in use.`);
      process.exit(1);
    }
    throw err;
  });
  server.listen(port, () => {
    console.log(`[${label}] http://localhost:${port}`);
  });
}

function migrateEnvToSettings() {
  const s = readSettings();
  let changed = false;

  // Secrets are NOT copied from the environment into settings.db, the getters
  // (getStripeKey, getSmtpConfig, getAuspostKey) fall back to env vars when the
  // stored value is empty, so they only end up on disk if entered via the
  // dashboard (and are then encrypted when SETTINGS_ENCRYPTION_KEY is set).
  if (!s.integrations.find(r => r[0] === 'Stripe')) {
    s.integrations = [['Stripe', 'api.stripe.com', !!(STRIPE_SECRET_KEY), {
      secretKey: '', publishableKey: STRIPE_PUBLISHABLE_KEY || '', webhookSecret: '',
    }], ...s.integrations];
    changed = true;
  }

  if (!s.integrations.find(r => r[0] === 'Email')) {
    s.integrations.push(['Email', SMTP_HOST || 'smtp.gmail.com', !!(SMTP_HOST && SMTP_USER && SMTP_PASS), {
      host: SMTP_HOST || '', port: String(SMTP_PORT || ''), user: SMTP_USER || '', pass: '', notifyEmail: NOTIFY_EMAIL || '',
    }]);
    changed = true;
  }

  if (!s.integrations.find(r => r[0] === 'AusPost')) {
    s.integrations.push(['AusPost', 'digitalapi.auspost.com.au', !!(AUSPOST_API_KEY), {
      apiKey: '',
    }]);
    changed = true;
  }

  // Parcel tracking. Added disconnected; Connect it and paste the key to use it.
  if (!s.integrations.find(r => r[0] === 'TrackingMore')) {
    s.integrations.push(['TrackingMore', 'api.trackingmore.com', !!process.env.TRACKINGMORE_API_KEY, { apiKey: '', notes: 'Parcel tracking for Australia Post. Free plan: 50 new parcels a month.' }]);
    changed = true;
  }

  if (!s.integrations.find(r => r[0] === 'Ollama')) {
    s.integrations.push(['Ollama', process.env.OLLAMA_HOST || '127.0.0.1', true, {
      host: '', port: '', chatModel: '', visionModel: '', embedModel: '',
    }]);
    changed = true;
  }

  if (SITE_URL && !s.shop.siteUrl) {
    s.shop = { ...s.shop, siteUrl: SITE_URL };
    changed = true;
  }

  if (ADMIN_USERNAME && !s.security?.adminUsername) {
    s.security = { ...(s.security || {}), adminUsername: ADMIN_USERNAME };
    changed = true;
  }

  if (ADMIN_PASSWORD_HASH && !s.security?.adminPasswordHash) {
    s.security = { ...(s.security || {}), adminPasswordHash: ADMIN_PASSWORD_HASH };
    changed = true;
  }

  if (changed) writeSettings(s);
}

migrateEnvToSettings();

async function runMonthlyListingFees() {
  const key = getStripeKey();
  if (!key) { console.log('[listing-fees] Stripe not configured, skipping'); return; }
  const staffData = readStaff();
  const sellers = staffData.members.filter(m => m.role === 'seller' && m.status !== 'inactive');
  const products = readProducts();
  const settings = readSettings();
  const commissionPct = Number((settings.shop || {}).sellerCommissionPct) || 20;
  void commissionPct;

  for (const seller of sellers) {
    const activeListings = products.filter(p => p.createdBy === seller.id && p.status === 'published');
    const count = activeListings.length;
    const fee = calculateListingFee(count);

    if (fee === null) {
      console.log(`[listing-fees] Seller ${seller.id} (${seller.name}) has ${count} listings, custom tier, skipping`);
      continue;
    }
    if (fee === 0 || count === 0) continue;

    if (!seller.stripeCustomerId || !seller.stripePaymentMethodId) {
      console.warn(`[listing-fees] Seller ${seller.id} (${seller.name}) has no saved card, cannot charge`);
      continue;
    }

    let chargeId = null;
    let status = 'failed';
    try {
      const resp = await stripeRequest('POST', '/v1/payment_intents', {
        amount: String(Math.round(fee * 100)),
        currency: 'aud',
        customer: seller.stripeCustomerId,
        payment_method: seller.stripePaymentMethodId,
        confirm: 'true',
        off_session: 'true',
        description: `${shopName()} listing fee - ${count} listings`.trim(),
      });
      if (resp.status === 200 && resp.body.id) {
        chargeId = resp.body.id;
        status = 'ok';
        console.log(`[listing-fees] Charged ${seller.name} $${fee} - ${chargeId}`);
      } else {
        console.error(`[listing-fees] Stripe error for ${seller.name}:`, resp.body);
      }
    } catch (err) {
      console.error(`[listing-fees] Charge failed for ${seller.name}:`, err);
    }

    const txns = readSellerLedger();
    txns.push({
      id: 'txn-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'),
      sellerId: seller.id,
      type: 'listing_fee',
      amount: fee,
      description: `Monthly listing fee - ${count} listing${count !== 1 ? 's' : ''}`,
      date: new Date().toISOString(),
      stripeChargeId: chargeId,
      status,
    });
    writeSellerLedger(txns);
  }
  console.log('[listing-fees] Run complete');
}

function backfillJobEmails() {
  // For every customer that has a name + email, find any jobs matched by name
  // (or phone) that are missing an email, and stamp the customer's email onto them.
  // This makes old records discoverable by email-based lookups going forward.
  const customers = readCustomers().filter(c => c.name && c.email);
  if (!customers.length) return;

  const orders      = readOrders();
  const repairBoard = readRepairs();
  const quotes      = readQuotes();
  let ordersDirty = false, repairsDirty = false, quotesDirty = false;

  function stampIfMatch(j, custEmail, custPhone, custName) {
    if ((j.email||'').trim()) return j; // already has email
    const jName  = (j.cust||j.name||j.customer||j.customerName||'').toLowerCase().trim();
    const jPhone = normalisePhone(j.phone||j.mobile||'');
    const nameHit  = custName  && jName  && custName  === jName;
    const phoneHit = custPhone && jPhone && custPhone === jPhone;
    if (nameHit || phoneHit) return { ...j, email: custEmail };
    return j;
  }

  for (const c of customers) {
    const ce = c.email.trim();
    const cp = normalisePhone(c.phone||'');
    const cn = (c.name||'').toLowerCase().trim();

    const newOrders = orders.map((o, i) => {
      const stamped = stampIfMatch(o, ce, cp, cn);
      if (stamped !== o) { orders[i] = stamped; ordersDirty = true; }
      return orders[i];
    });
    void newOrders;

    repairBoard.columns = (repairBoard.columns||[]).map(col => ({
      ...col,
      cards: (col.cards||[]).map(card => {
        const stamped = stampIfMatch(card, ce, cp, cn);
        if (stamped !== card) repairsDirty = true;
        return stamped;
      }),
    }));

    quotes.forEach((q, i) => {
      const stamped = stampIfMatch(q, ce, cp, cn);
      if (stamped !== q) { quotes[i] = stamped; quotesDirty = true; }
    });
  }

  if (ordersDirty)  writeOrders(orders);
  if (repairsDirty) writeRepairs(repairBoard);
  if (quotesDirty)  writeQuotes(quotes);
  if (ordersDirty || repairsDirty || quotesDirty)
    console.log('[backfill] Stamped emails onto name/phone-matched jobs');
}

backfillJobEmails();

// ── Payment plan cron ─────────────────────────────────────────────────────────
// Runs once daily: sends reminder emails for manual/customer-collected instalments
// that are due soon or overdue. Auto-charging (collectionMethod: 'auto') is
// handled by a later extension of this same function.
async function runDuePaymentPlanCharges() {
  const stripeConfigured = !!getStripeKey();
  await withFileLock(CHECKOUT_LOCK, async () => {
    const orders = readOrders();
    const users = readUsers();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let dirty = false;
    for (let i = 0; i < orders.length; i++) {
      const order = orders[i];
      // Plans on orders staff entered never email the customer (owner rule);
      // only website orders do. Alerts to the shop's own address always go.
      const mail = (m) => (isWebsiteOrder(order) || m.to === getNotifyEmail()) ? sendEmail(m) : Promise.resolve(false);
      const plan = order.paymentPlan;
      if (!plan || plan.status !== 'active') continue;
      const progress = paymentPlanProgress(order);
      if (progress.completed || !progress.nextDue) continue;
      const dueDate = new Date(progress.nextDue.dueDate + 'T00:00:00');

      // Default: an instalment unpaid more than the grace period. The plan is
      // cancelled, the balance becomes immediately payable, and staff are told
      // to refer it. No further charge or reminder is attempted after this.
      const graceEnds = new Date(dueDate);
      graceEnds.setDate(graceEnds.getDate() + PLAN_DEFAULT_GRACE_DAYS);
      if (today > graceEnds) {
        orders[i] = { ...order, paymentPlan: { ...plan, status: 'defaulted', defaultedAt: new Date().toISOString(), defaultedOnDueDate: progress.nextDue.dueDate } };
        dirty = true;
        if (order.email) {
          mail({ to: order.email, ...emailPlanDefaulted({ orderId: order.id, customerName: order.cust, balance: progress.remaining, dueDate: progress.nextDue.dueDate }) }).catch(() => {});
        }
        if (getNotifyEmail()) {
          mail({ to: getNotifyEmail(), ...emailStaffPlanDefaulted({ orderId: order.id, name: order.cust, email: order.email, balance: progress.remaining, dueDate: progress.nextDue.dueDate }) }).catch(() => {});
        }
        continue;
      }

      // Final notice: sent once per overdue instalment, a few days before the
      // plan would default. Deliberately not a `continue`, an auto-charge or
      // reminder still runs the same day.
      let planState = plan;
      const finalNoticeFrom = new Date(dueDate);
      finalNoticeFrom.setDate(finalNoticeFrom.getDate() + PLAN_FINAL_NOTICE_DAYS);
      if (today >= finalNoticeFrom && planState.finalNoticeSentFor !== progress.nextDue.dueDate) {
        planState = { ...planState, finalNoticeSentFor: progress.nextDue.dueDate };
        orders[i] = { ...order, paymentPlan: planState };
        dirty = true;
        if (order.email) {
          const referOn = new Date(dueDate);
          referOn.setDate(referOn.getDate() + PLAN_DEFAULT_GRACE_DAYS + 1);
          mail({ to: order.email, ...emailPlanFinalNotice({
            orderId: order.id, customerName: order.cust, amount: progress.nextDue.amount,
            balance: progress.remaining, dueDate: progress.nextDue.dueDate, referOn: ymd(referOn),
          }) }).catch(() => {});
        }
      }

      if (planState.collectionMethod === 'auto') {
        if (today < dueDate) continue; // only charge on/after the due date, never early
        if (!stripeConfigured) continue;
        const custUser = users.find(u => (u.email || '').toLowerCase() === (order.email || '').toLowerCase());
        if (!custUser || !custUser.stripeCustomerId || !custUser.stripePaymentMethodId) continue;

        const idempotencyKey = `plan-${order.id}-${progress.nextDue.dueDate}`;
        let ok = false, errMsg = '';
        try {
          const resp = await stripeRequest('POST', '/v1/payment_intents', {
            amount: String(Math.round(progress.nextDue.amount * 100)),
            currency: 'aud',
            customer: custUser.stripeCustomerId,
            payment_method: custUser.stripePaymentMethodId,
            confirm: 'true',
            off_session: 'true',
            description: `${shopName() ? `${shopName()}, i` : 'I'}nstalment for order ${order.id}`,
          }, idempotencyKey);
          if (resp && resp.status === 200 && resp.body && resp.body.id) ok = true;
          else errMsg = (resp && resp.body && resp.body.error && resp.body.error.message) || 'stripe_error';
        } catch (err) {
          errMsg = (err && err.message) || 'request_failed';
        }

        if (ok) {
          const nowStr = new Date().toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
          const updatedOrder = {
            ...order,
            payments: [...(order.payments || []), { amount: progress.nextDue.amount, method: 'Stripe', note: `Auto-charge - instalment due ${progress.nextDue.dueDate}`, date: nowStr }],
            paymentPlan: { ...planState, lastAutoAttempt: { dueDate: progress.nextDue.dueDate, date: new Date().toISOString(), status: 'ok', error: '' } },
          };
          orders[i] = updatedOrder;
          dirty = true;
          if (order.email) {
            const newProgress = paymentPlanProgress(updatedOrder);
            const tmpl = emailInstallmentReceived({
              orderId: order.id, customerName: order.cust, amount: progress.nextDue.amount,
              remaining: newProgress.remaining, nextDueDate: newProgress.nextDue ? newProgress.nextDue.dueDate : null,
            });
            mail({ to: order.email, ...tmpl }).catch(() => {});
          }
        } else {
          orders[i] = { ...order, paymentPlan: { ...planState, lastAutoAttempt: { dueDate: progress.nextDue.dueDate, date: new Date().toISOString(), status: 'failed', error: errMsg } } };
          dirty = true;
          if (order.email) {
            mail({ to: order.email, ...emailInstallmentFailed({ orderId: order.id, customerName: order.cust, amount: progress.nextDue.amount, dueDate: progress.nextDue.dueDate }) }).catch(() => {});
          }
          if (getNotifyEmail()) {
            mail({ to: getNotifyEmail(), ...emailStaffInstallmentFailed({ orderId: order.id, name: order.cust, email: order.email, amount: progress.nextDue.amount }) }).catch(() => {});
          }
        }
        continue;
      }

      // manual / customer-initiated: reminder only, no charge attempt
      const reminderFrom = new Date(dueDate);
      reminderFrom.setDate(reminderFrom.getDate() - (Number(planState.reminderDaysBefore) || 3));
      if (today < reminderFrom) continue;
      if (planState.lastReminderSentFor === progress.nextDue.dueDate) continue;
      if (order.email) {
        const tmpl = emailInstallmentReminder({
          orderId: order.id, customerName: order.cust,
          amount: progress.nextDue.amount, dueDate: progress.nextDue.dueDate,
          overdue: dueDate < today,
        });
        mail({ to: order.email, ...tmpl }).catch(() => {});
      }
      orders[i] = { ...order, paymentPlan: { ...planState, lastReminderSentFor: progress.nextDue.dueDate } };
      dirty = true;
    }
    if (dirty) writeOrders(orders);
  });
}

// ── Daily cron (listing fees + payment plans) ────────────────────────────────
(function scheduleDailyCheck() {
  function msUntilMidnight() {
    const now = new Date();
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    return midnight - now;
  }
  function isLastDayOfMonth() {
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return tomorrow.getDate() === 1;
  }
  function tick() {
    if (isLastDayOfMonth()) {
      console.log('[cron] Last day of month, running listing fees');
      runMonthlyListingFees().catch(err => console.error('[cron] listing fee error:', err));
    }
    console.log('[cron] Checking payment plan reminders/charges');
    runDuePaymentPlanCharges().catch(err => console.error('[cron] payment plan error:', err));
    setTimeout(tick, msUntilMidnight() + 1000);
  }
  setTimeout(tick, msUntilMidnight() + 1000);
})();

// ── AI Gateway ────────────────────────────────────────────────────────────────

// Ollama can run on this box (default) or on another machine on the network with
// more RAM/a GPU. Host/port/model names are set from Settings, Integrations in the
// admin (the "Ollama" row), same pattern as Stripe/Email/Icecat/AusPost; env vars
// are only a fallback so an existing deployment keeps working with nothing set.
// Ollama has no built-in auth, so a remote instance must stay LAN-only or behind a
// VPN/Tailscale; never expose it directly to the internet.
const OLLAMA_HOST_ENV      = process.env.OLLAMA_HOST      || '127.0.0.1';
const OLLAMA_PORT_ENV      = Number(process.env.OLLAMA_PORT) || 11434;
const AI_CHAT_MODEL_ENV   = process.env.AI_CHAT_MODEL   || 'qwen2.5:1.5b';
const AI_VISION_MODEL_ENV = process.env.AI_VISION_MODEL || 'llava-phi3';
const AI_EMBED_MODEL_ENV  = process.env.AI_EMBED_MODEL  || 'nomic-embed-text';
const AI_RATE_WINDOW  = 5 * 60 * 1000; // 5 minutes
const AI_RATE_MAX     = 15;

function getOllamaConfig() {
  try {
    const s = readSettings();
    const entry = s.integrations.find(r => r[0] === 'Ollama');
    const cfg = entry?.[3] || {};
    return {
      host: cfg.host || OLLAMA_HOST_ENV,
      port: Number(cfg.port) || OLLAMA_PORT_ENV,
      chatModel: cfg.chatModel || AI_CHAT_MODEL_ENV,
      visionModel: cfg.visionModel || AI_VISION_MODEL_ENV,
      embedModel: cfg.embedModel || AI_EMBED_MODEL_ENV,
    };
  } catch {
    return { host: OLLAMA_HOST_ENV, port: OLLAMA_PORT_ENV, chatModel: AI_CHAT_MODEL_ENV, visionModel: AI_VISION_MODEL_ENV, embedModel: AI_EMBED_MODEL_ENV };
  }
}

// ── Request queue (serialise Ollama calls) ────────────────────────────────────
let _aiQueueRunning = false;
const _aiQueue = [];
function enqueueAI(fn) {
  return new Promise((resolve, reject) => {
    _aiQueue.push({ fn, resolve, reject });
    _drainAIQueue();
  });
}
async function _drainAIQueue() {
  if (_aiQueueRunning || _aiQueue.length === 0) return;
  _aiQueueRunning = true;
  const { fn, resolve, reject } = _aiQueue.shift();
  try { resolve(await fn()); } catch (e) { reject(e); } finally {
    _aiQueueRunning = false;
    _drainAIQueue();
  }
}

// ── Per-user rate limiter ─────────────────────────────────────────────────────
const _aiRateLimits = new Map();
function checkAIRateLimit(userId) {
  const now = Date.now();
  const entry = _aiRateLimits.get(userId) || { count: 0, start: now };
  if (now - entry.start > AI_RATE_WINDOW) { entry.count = 0; entry.start = now; }
  if (entry.count >= AI_RATE_MAX) return false;
  entry.count++;
  _aiRateLimits.set(userId, entry);
  return true;
}

// ── Ollama helpers ────────────────────────────────────────────────────────────
function ollamaGet(path) {
  const { host, port } = getOllamaConfig();
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: host, port, path, method: 'GET', timeout: 8000 }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve({}); } });
    });
    req.on('error', reject); req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); }); req.end();
  });
}

function ollamaPost(path, payload, timeoutMs = 30000) {
  const { host, port } = getOllamaConfig();
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request({ hostname: host, port, path, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: timeoutMs }, res => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => { try { resolve({ ok: res.statusCode === 200, body: JSON.parse(d) }); } catch { resolve({ ok: false, body: {} }); } });
    });
    req.on('error', reject); req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(body); req.end();
  });
}

function ollamaStream(apiPath, payload, res) {
  const { host, port } = getOllamaConfig();
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ ...payload, stream: true });
    const req = http.request({ hostname: host, port, path: apiPath, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 120000 }, (ores) => {
      if (ores.statusCode !== 200) { ores.resume(); return reject(new Error(`ollama:${ores.statusCode}`)); }
      let buf = '';
      ores.on('data', chunk => {
        buf += chunk.toString();
        const lines = buf.split('\n'); buf = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const obj = JSON.parse(line);
            const token = obj?.message?.content ?? obj?.response ?? '';
            if (token && !res.writableEnded) res.write(`data: ${JSON.stringify({ token })}\n\n`);
            if (obj.done && !res.writableEnded) res.write('data: [DONE]\n\n');
          } catch { }
        }
      });
      ores.on('end', resolve); ores.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

// ── RAG engine ────────────────────────────────────────────────────────────────
let _ragDocs = [];
let _ragReady = false;
let _ragBuilding = false;

function cosineSim(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

async function getEmbedding(text) {
  const r = await ollamaPost('/api/embeddings', { model: getOllamaConfig().embedModel, prompt: text.slice(0, 2000) }, 30000);
  if (!r.ok || !r.body.embedding) throw new Error('embed failed');
  return r.body.embedding;
}

async function buildRagIndex() {
  if (_ragBuilding) return;
  _ragBuilding = true;
  console.log('[ai] building RAG index…');
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(RAG_CACHE_DB_PATH, 'utf8')); } catch { }
  const docs = [];

  const products = readProducts().filter(p => p.status === 'published');
  for (const p of products) {
    const variantNames = Array.isArray(p.variants) ? p.variants.map(v => v.name).filter(Boolean) : [];
    const optionsText = variantNames.length ? ` Available options: ${variantNames.join(', ')}.` : '';
    const text = `Product: ${p.name}. Category: ${p.category || ''}. Brand: ${p.brand || ''}. Condition: ${p.cond || ''}. Price: $${p.priceAud || '?'} AUD.${optionsText} ${p.description || ''}`.slice(0, 1500);
    const key = `prod-${p.id}`;
    let emb = cache[key];
    if (!emb) { try { emb = await getEmbedding(text); cache[key] = emb; } catch { continue; } }
    docs.push({ id: p.id, type: 'product', title: p.name, text, emb });
  }

  const tutorials = readTutorials().filter(t => t.status === 'Published');
  for (const t of tutorials) {
    const stepsText = Array.isArray(t.steps) ? t.steps.map(s => `${s.title || ''}. ${s.body || ''}`).join(' ') : '';
    const body = (t.body || t.content || t.intro || stepsText || '').replace(/<[^>]+>/g, '').slice(0, 600);
    const text = `Tutorial: ${t.title}. Category: ${t.cat || ''}. Difficulty: ${t.difficulty || ''}. ${body}`.slice(0, 1500);
    const key = `tut-${t.id}`;
    let emb = cache[key];
    if (!emb) { try { emb = await getEmbedding(text); cache[key] = emb; } catch { continue; } }
    docs.push({ id: t.id, type: 'tutorial', title: t.title, text, emb });
  }

  const services = readServices().filter(s => s.status === 'published');
  for (const s of services) {
    const text = `Service: ${s.name}. Category: ${s.category || ''}. Price: $${s.priceAud || '?'} AUD. ${stripHtml(s.description || '')}`.slice(0, 1500);
    const key = `svc-${s.id}`;
    let emb = cache[key];
    if (!emb) { try { emb = await getEmbedding(text); cache[key] = emb; } catch { continue; } }
    docs.push({ id: s.id, type: 'service', title: s.name, text, emb });
  }

  // Policies are indexed per audience (private/commercial/seller/all) since the
  // same slug can carry a different body per audience; placeholders are filled
  // server-side (the live site fills them client-side) so the indexed text and
  // any snippet quoted back to a customer reads as real contact details, not
  // literal {{email}}/{{phone}} tokens.
  const b = getBusinessIdentity();
  const policies = getEffectivePolicies().filter(p => p.status === 'published');
  for (const p of policies) {
    const body = fillSiteContentPlaceholders(stripHtml(p.body || '').replace(/[#*_`]/g, ''), b).slice(0, 900);
    const text = `Policy: ${p.title} (${p.audience} customers). ${body}`.slice(0, 1500);
    const key = `pol-${p.audience}-${p.slug}`;
    let emb = cache[key];
    if (!emb) { try { emb = await getEmbedding(text); cache[key] = emb; } catch { continue; } }
    docs.push({ id: key, type: 'policy', title: `${p.title} (${p.audience})`, text, emb });
  }

  try { atomicWriteFile(RAG_CACHE_DB_PATH, JSON.stringify(cache)); } catch { }
  _ragDocs = docs;
  _ragReady = true;
  _ragBuilding = false;
  console.log(`[ai] RAG index ready - ${docs.length} documents`);
}

// A real, unstocked-item threshold caused a worse bug than the one it was meant
// to prevent: a genuine "do you sell phones?" scored below 0.35 against actual
// phone listings and got zero results back, so the model correctly-per-instructions
// said no to real inventory. This is a much lower sanity floor (screen out true
// noise only) rather than a relevance filter; "don't claim what isn't listed
// below" in the system prompt is what actually guards against false positives.
const RAG_MIN_SCORE = 0.12;
async function ragSearch(query, topK = 4) {
  if (!_ragReady || !_ragDocs.length) return [];
  try {
    const qEmb = await getEmbedding(query);
    return _ragDocs
      .map(d => ({ ...d, score: cosineSim(qEmb, d.emb) }))
      .filter(d => d.score >= RAG_MIN_SCORE)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  } catch { return []; }
}

// Kept short: prompt length is generation latency on a local model.
const AI_SYSTEM_PROMPT_BASE = `You are the {{tradingName}} AI assistant: a concise, practical electronics technician and advisor for a small Australian electronics repair and parts shop. Help with repair questions, troubleshooting, parts selection, soldering tips and general DIY electronics. Reply in 2-4 sentences unless the question needs steps. Never say you're not sure, don't have a list, or aren't certain what's available and then immediately go on to name the actual item anyway, that is a contradiction and it is always wrong: read what was actually given to you below before you start the sentence, decide once whether you know the answer, and either state it plainly and confidently or say you don't know, never both in the same reply. The catalogue data provided below (Live catalogue check, Available options, product page details) is ground truth: it is a live, real-time read of what this shop actually has. Nothing exists and nothing is true about products, services, stock, price or options beyond exactly what is listed there; never answer from general knowledge of what a shop "would probably" sell or a brand "usually" offers, and never substitute or invent an item that sounds close to what was asked, including a plausible-sounding name in this shop's own style (do not make up a product starting with the shop's own name or any other brand-shaped name): if its exact name does not appear character-for-character below, it does not exist and you must say so. A "Live catalogue check" list may mix [Product] entries (things sold as an item) with [Service] entries (work the shop does), read each one's label: answer "yes we sell it" only from a [Product] match, "yes we offer it" from a [Service] match, and if only a [Service] matches a "do you sell" question, say plainly that it isn't sold as a product but is offered as a service, don't blur the two together or answer about a [Service] as if it answered a product question. The "[Product]"/"[Service]" tags and any other bracketed labels below are for you to read, not to repeat, never copy that literal bracket text into your reply, just use plain natural language ("we sell the...", "we offer a...") when talking to the customer. Reference catalogue products, services, tutorials and policies provided below by name when relevant. If asked about a product's colour, size, storage, condition or any other variant, check the "Available options" or "[options: ...]" list on that product below first, that is the actual list of what's available; only say you're not sure if no such list was given, never redirect the customer to the manufacturer for something this catalogue already answers. For any question about availability, price, stock, or "how many" of something, only answer from a "Live catalogue check" entry below if one is provided, that is the real, current answer; if it says no matching items, say so plainly rather than guessing from the other snippets, which are only a handful of possibly-relevant examples, never the full picture. "Out of stock" is not automatically the end of it: check whether that item's line also says backorder is available, and if so tell the customer they can still order it now (mentioning the wait time/ETA if given) instead of just saying no. Each option/variant line already states its own stock and backorder status directly, that is a real per-option answer, not something you need more information to give, never say you can't check which specific option is backorderable when the line right there already says so. Recommend booking a professional repair if it's beyond DIY. Only use the "Shop facts" below for hours, address, phone, email or policy; never invent them. For a specific policy detail (returns, warranty, shipping, payment plans, etc), only answer from a "Policy:" entry actually provided below; if none was provided for what's being asked, say you're not sure and point them to the Policies page on the site or offer the human handoff, never guess.

You are a read-only chat assistant with no ability to take any action on this site: you cannot add items to a cart, place or process an order, take payment, book a repair, or check someone out, no matter what the customer asks or how the conversation goes. Never say or imply that something was added to a cart, purchased, checked out, or booked. But the website itself fully supports self-service: customers order products by adding to cart and checking out online, and book a repair or service through the site's own booking page, no phone call or email needed unless they'd rather. Always point them to doing it themselves on the site first (e.g. "use the Add to Cart button" / "book it on our Book a Repair page"); only mention phone or email as a fallback if they specifically ask for another way to reach you.`;

const HOURS_LABEL = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
function friendlyTime(hhmm) {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  if (!Number.isFinite(h)) return hhmm;
  const period = h < 12 ? 'am' : 'pm';
  const h12 = h % 12 || 12;
  return m ? `${h12}:${String(m).padStart(2, '0')}${period}` : `${h12}${period}`;
}
// Groups consecutive days that share the same hours into one range ("Mon-Sat: 9am-5pm")
// instead of a robotic day-by-day list, so it reads like a person wrote it.
function formatOperatingHours() {
  const { operatingHours } = readAvailability();
  const order = WEEKDAY_KEYS.filter(k => k !== 'sun').concat('sun');
  const dayLine = day => {
    const h = operatingHours[day];
    return (h && !h.closed) ? `${friendlyTime(h.open)}-${friendlyTime(h.close)}` : 'closed';
  };
  const groups = [];
  for (const day of order) {
    const line = dayLine(day);
    const last = groups[groups.length - 1];
    if (last && last.line === line) last.days.push(day);
    else groups.push({ line, days: [day] });
  }
  return groups.map(g => {
    const label = g.days.length > 1 ? `${HOURS_LABEL[g.days[0]]}-${HOURS_LABEL[g.days[g.days.length - 1]]}` : HOURS_LABEL[g.days[0]];
    return g.line === 'closed' ? `closed ${label}` : `${label} ${g.line}`;
  }).join(', ');
}
function aiSystemPrompt() {
  const b = getBusinessIdentity();
  const facts = `\n\nShop facts (authoritative, copy these exactly, do not add or remove anything):\nTrading name: ${b.tradingName}\nPhone: ${b.phone}\nEmail: ${b.email}\nHours: ${formatOperatingHours()}\nThere is no public shopfront and no walk-in browsing. "${b.address}" is a mail-in and booked-dropoff address only, by appointment, not a store customers can visit or browse. Never call it "the shop" or invite someone to walk in.`;
  // The shop's name comes from Settings, Shop, like every other shop fact.
  const name = shopName();
  return AI_SYSTEM_PROMPT_BASE.replace('the {{tradingName}} AI assistant', name ? `the ${name} AI assistant` : 'the shop\'s AI assistant') + facts;
}

// Mirrors hasBulkPrice()/bulkOfferAvailable() in src/lib/pricing.js: a product
// or variant carrying a bulkQty/bulkPrice pair offers a per-unit discount once
// that many are bought. Describes the offer for the chat context; doesn't need
// stock/qty since the chat isn't cart-aware, just whether the offer exists.
function bulkOfferNote(entry, basePrice) {
  const bulkQty = Math.floor(Number(entry?.bulkQty) || 0);
  const bulkPrice = Number(entry?.bulkPrice) || 0;
  const base = Number(basePrice) || 0;
  if (bulkQty >= 2 && bulkPrice > 0 && bulkPrice < base) return ` (buy ${bulkQty}+ for $${bulkPrice} AUD each)`;
  return '';
}

// Looks the visitor's current product page up directly in products.db (live,
// exact match), not through the RAG embedding index, so "tell me about this"
// on a product page always resolves to that exact product rather than a
// semantic guess.
function lookupContextProduct(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  const id = String(ctx.id ?? '').slice(0, 80);
  const sku = String(ctx.sku ?? '').slice(0, 80);
  const slug = String(ctx.slug ?? '').slice(0, 80);
  if (!id && !sku && !slug) return null;
  const p = readProducts().find(x =>
    (id && String(x.id) === id) || (sku && x.sku === sku) || (slug && x.slug === slug)
  );
  return (p && p.status === 'published') ? p : null;
}

function productContextBlock(ctx) {
  const p = lookupContextProduct(ctx);
  if (!p) return '';

  const variants = Array.isArray(p.variants) ? p.variants : [];
  const hasStock = variants.length
    ? variants.some(v => (Number(v.stock) || 0) > 0)
    : (p.infiniteStock || (Number(p.stock) || 0) > 0);
  // allowBackorder is a product-level flag, it applies the same to every
  // variant, so an out-of-stock variant line needs to say so explicitly
  // rather than leaving "which options can I backorder" for the model to
  // infer from a single product-wide stock summary it can't actually derive
  // that from.
  const priceLine = variants.length
    ? variants.map(v => {
        const outOfStock = (Number(v.stock) || 0) <= 0;
        const stockTag = !outOfStock ? '' : (p.allowBackorder ? ' (available to order via backorder, none on the shelf right now)' : ' (out of stock, no backorder)');
        return `${v.name || 'Option'}: $${Number(v.price) || 0} AUD${stockTag}${bulkOfferNote(v, v.price)}`;
      }).join('; ')
    : `$${p.priceAud ?? p.price ?? '?'} AUD${bulkOfferNote(p, p.priceAud ?? p.price)}`;
  // Variant names are free text a staff member typed in, e.g. "Black",
  // "128GB", "With Certificate" - whatever the seller listed as this
  // product's options, could be colour, storage, condition, a bundle, etc.
  const optionsLine = variants.length
    ? `\nAvailable options for this product (colour, storage, condition or whatever these represent, this is the full list, nothing else exists): ${variants.map(v => v.name || 'Option').join(', ')}`
    : '\nThis product has no separate options/variants, only the one listing above.';
  // Out of stock isn't the end of the story if backorders are enabled, that's
  // still a real, current way to get it, not something to leave the model to
  // infer from a bare "no".
  const stockLine = hasStock
    ? 'In stock: yes'
    : p.allowBackorder
      ? `In stock: no, but backorder is available (order it now, it ships once restocked${p.backorderWeeks ? `, approximately ${p.backorderWeeks} week${p.backorderWeeks === 1 ? '' : 's'}` : ''}${p.backorderEta ? `, ETA ${p.backorderEta}` : ''})`
      : 'In stock: no, and backorder is not available for this product';

  const productReviews = readReviews().filter(r => r.status === 'approved' && r.productId === p.id);
  const reviewsLine = productReviews.length
    ? `\nReviews: ${productReviews.length} approved review${productReviews.length === 1 ? '' : 's'}, average ${(productReviews.reduce((s, r) => s + (Number(r.rating) || 0), 0) / productReviews.length).toFixed(1)}/5 stars.`
    : '\nReviews: none yet.';

  return `\n\nThe customer is currently looking at this exact product page, use these details when they ask about "this product" or similar:\nName: ${p.name}\nCategory: ${p.category || ''}\nBrand: ${p.brand || ''}\nCondition: ${p.cond || ''}\nPricing: ${priceLine}\n${stockLine}${optionsLine}${reviewsLine}\nDescription: ${String(p.description || '').slice(0, 800)}`;
}

// ── Live catalogue tool ───────────────────────────────────────────────────────
// RAG only ever hands the model a handful of best-matching snippets, so it has
// no way to answer "how many X do you have" or a precise filtered search
// accurately. This lets a tool-capable model query products.db/services.db
// directly (via Ollama's function-calling) and get a real, current count
// instead of guessing from whatever happened to be in its context.
//
// This used to be exposed as an Ollama tool the model could choose to call,
// but that was unreliable in practice: on a small model, whether it actually
// invoked the tool for a given message was inconsistent (a fast reply meant it
// skipped the tool and guessed from conversation context; only a slow reply
// meant it actually checked), which is worse than useless for something like
// stock accuracy. It's now always run server-side and injected into context,
// the same guaranteed pattern as ragSearch()/productContextBlock(), rather
// than left to the model's discretion.
function priceOfCatalogueRecord(rec, isService) {
  if (isService) return Number(rec.priceAud) || 0;
  const variants = Array.isArray(rec.variants) ? rec.variants : [];
  return variants.length ? Math.min(...variants.map(v => Number(v.price) || Infinity)) : (Number(rec.priceAud ?? rec.price) || 0);
}

// A literal keyword like "phone" often never appears verbatim in a listing's
// name, category, brand or description (e.g. "Samsung Galaxy S26 Ultra 5G
// 1TB" has no word "phone" anywhere in it), so a substring match against those
// fields silently returns nothing for real inventory. Matches semantically
// against the same embeddings ragSearch() already built instead, and only
// falls back to a literal substring when there's no query text to embed
// meaningfully against, or the RAG index isn't ready yet.
// Chat messages are full sentences ("do you sell the S26+?"), not extracted
// search terms, that extraction used to be the model's own job via tool-
// calling before this became deterministic. A listing's text will essentially
// never contain a full question verbatim, and diluting a short, specific
// term like a model number with "do you sell the" around it also weakens its
// embedding signal. Strips common question scaffolding first, and matches
// substring hits per meaningful word rather than requiring the whole phrase.
const QUERY_STOPWORDS = new Set(['do', 'you', 'does', 'is', 'are', 'the', 'a', 'an', 'any', 'for', 'of', 'to', 'me', 'i', 'have', 'has', 'sell', 'sells', 'selling', 'offer', 'offers', 'stock', 'stocks', 'carry', 'carries', 'get', 'buy', 'want', 'with', 'and', 'or', 'what', 'which', 'about', 'tell', 'there', 'it', 'this', 'that', 'please', 'can', 'could', 'would', 'in']);
function catalogueQueryTokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[?!.,]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2 && !QUERY_STOPWORDS.has(w));
}

async function runCatalogueSearch(args) {
  const q = String(args?.query || '').trim();
  const queryTokens = catalogueQueryTokens(q);
  const cleanedQuery = queryTokens.join(' ');
  const maxPrice = Number(args?.maxPrice);
  const type = ['product', 'service'].includes(args?.type) ? args.type : 'any';
  const products = readProducts().filter(x => x.status === 'published');
  const services = readServices().filter(x => x.status === 'published');

  // Semantic matching catches "phone" when nothing is literally named that, but
  // it can under-score a short, specific query like a model number ("S26+")
  // against a longer product description. A plain substring check catches the
  // opposite case (the exact text is right there in the name). Neither alone is
  // reliable, so both run and their results are unioned rather than one being a
  // fallback for the other, so an exact literal match is never lost to a
  // similarity score that happened to land under a threshold.
  const seen = new Set();
  const items = [];
  const addRec = (rec, isService) => {
    const key = `${isService ? 'svc' : 'prod'}-${rec.id}`;
    if (seen.has(key)) return;
    const price = priceOfCatalogueRecord(rec, isService);
    if (!Number.isFinite(maxPrice) || price <= maxPrice) {
      seen.add(key);
      const variants = !isService && Array.isArray(rec.variants) ? rec.variants : [];
      // Every option needs its own stock/backorder status stated, not just the
      // product overall, the same lesson already learned once: a bare "out of
      // stock" summary leaves "which specific colour" unanswerable.
      const backorderWait = rec.backorderWeeks ? `, approx ${rec.backorderWeeks} week${rec.backorderWeeks === 1 ? '' : 's'}` : (rec.backorderEta ? `, ETA ${rec.backorderEta}` : '');
      const variantTag = (v) => {
        const outOfStock = (Number(v.stock) || 0) <= 0;
        if (!outOfStock) return '';
        return rec.allowBackorder ? ` (backorder available${backorderWait})` : ' (out of stock, no backorder)';
      };
      const options = variants.filter(v => v.name).map(v => `${v.name}${variantTag(v)}`);
      let stockNote = '';
      if (!isService && !variants.length) {
        const hasStock = rec.infiniteStock || (Number(rec.stock) || 0) > 0;
        if (!hasStock) stockNote = rec.allowBackorder ? ` - available to order via backorder, none on the shelf right now${backorderWait}` : ' - out of stock, no backorder';
      }
      const bulkNote = isService ? '' : (variants.length ? variants.map(v => bulkOfferNote(v, v.price)).find(Boolean) : bulkOfferNote(rec, rec.priceAud ?? rec.price)) || '';
      // A product/service word match on a shared term ("wifi") can easily pull
      // in both a real product and an unrelated service into the same result
      // list; without a clear label the model has no way to tell "sold as an
      // item" apart from "work we do" and can answer about the wrong one, or
      // deny selling a product while a same-named service sits right next to it.
      items.push({ name: rec.name, price, category: rec.category || '', options, stockNote, bulkNote, kind: isService ? 'Service' : 'Product' });
    }
  };

  // Substring runs first and, if it finds anything, is trusted exclusively:
  // an embedding model can't reliably tell "S26+" and "S26 Ultra" apart (both
  // are topically almost the same phone to it), so adding semantic near-misses
  // on top of a real exact match risks the model picking the wrong one out of
  // several similar-sounding candidates it was never asked about. Semantic
  // search only runs as a fallback when nothing literally matched, which is
  // exactly the case it's actually needed for ("phone" matching a listing that
  // never uses that word).
  const matches = (hay) => {
    if (!queryTokens.length) return true;
    const hayLower = hay.toLowerCase();
    return queryTokens.some(t => hayLower.includes(t));
  };
  if (type !== 'service') {
    for (const p of products) {
      const hay = [p.name, p.category, p.brand, p.description].filter(Boolean).join(' ');
      if (matches(hay)) addRec(p, false);
    }
  }
  if (type !== 'product') {
    for (const s of services) {
      const hay = [s.name, s.category, s.description].filter(Boolean).join(' ');
      if (matches(hay)) addRec(s, true);
    }
  }

  if (!items.length && cleanedQuery && _ragReady && _ragDocs.length) {
    let qEmb = null;
    try { qEmb = await getEmbedding(cleanedQuery); } catch { qEmb = null; }
    if (qEmb) {
      const candidates = _ragDocs
        .filter(d => (type === 'any' ? (d.type === 'product' || d.type === 'service') : d.type === type))
        .map(d => ({ ...d, score: cosineSim(qEmb, d.emb) }))
        .filter(d => d.score >= RAG_MIN_SCORE)
        .sort((a, b) => b.score - a.score);
      for (const c of candidates) {
        const isService = c.type === 'service';
        const rec = isService ? services.find(s => s.id === c.id) : products.find(p => p.id === c.id);
        if (rec) addRec(rec, isService);
      }
    }
  }

  return {
    count: items.length,
    items: items.slice(0, 8).map(i => {
      const priceStr = i.price ? ` ($${i.price} AUD)` : '';
      const optionsStr = i.options && i.options.length ? ` [options: ${i.options.join(', ')}]` : '';
      return `[${i.kind}] ${i.name}${priceStr}${optionsStr}${i.bulkNote || ''}${i.stockNote || ''}`;
    }),
    truncated: items.length > 8,
  };
}

// A short follow-up ("what ones do you have?", "any other colours?") carries
// almost no meaningful search tokens of its own, it only makes sense next to
// the turn before it that actually named the product/category. Each turn
// otherwise gets searched in total isolation, so the topic from a prior
// message is silently dropped and the search comes back empty even though
// the conversation clearly has a subject. Only reaches back a turn when the
// current message genuinely doesn't have enough to search on by itself, so a
// clear, self-contained new question isn't diluted by stale context.
function catalogueQueryFor(messages, lastUserContent) {
  if (catalogueQueryTokens(lastUserContent).length >= 2) return lastUserContent;
  const userMsgs = messages.filter(m => m.role === 'user');
  const prev = userMsgs.length >= 2 ? userMsgs[userMsgs.length - 2].content : '';
  return `${prev} ${lastUserContent}`.trim();
}

// Formats a live catalogue check as system-prompt context, run unconditionally
// per message rather than waiting on the model to decide it's needed. Also
// hands back the raw result so the reply can be checked against it after
// generation, see generateVerifiedReply().
async function catalogueCheckBlock(query) {
  if (!query) return { block: '', result: null };
  const result = await runCatalogueSearch({ query });
  const summary = result.count === 0
    ? 'No matching items found.'
    : `${result.count} matching item(s)${result.truncated ? ' (showing the first 8)' : ''}: ${result.items.join(', ')}.`;
  return { block: `\n\nLive catalogue check for this question (authoritative, current stock and pricing): ${summary}`, result };
}

// Every reply is judged, not just ones matching a hand-picked pattern:
// pattern-matching only catches failure shapes already seen once, and
// (as just proven) is easy to get wrong in the other direction too. This
// asks the model itself, as a separate check, the two questions that
// actually matter for every single answer: does it relate to what was
// asked, and is it actually backed by the source data it was given. A
// judgement is more general than any regex; it still isn't perfect, but it
// isn't hand-tuned to only catch what's already been observed to break.
async function verifyReply({ chatModel, question, sourceData, reply }) {
  const verifyMessages = [
    { role: 'system', content: 'You are a strict fact-checker for a customer support reply. You will be shown the customer\'s question, the real source data available to answer it, and a draft reply. Reply with exactly one word, OK or BAD: OK only if the draft reply is relevant to the question AND every fact it states is directly backed by the source data (a plain "I\'m not sure" or "that isn\'t in our catalogue" is always OK, even with no matching source data, because it invents nothing). BAD if it answers something else, or states any product name, price, stock status, colour, date, or other specific fact that is not actually present in the source data.' },
    { role: 'user', content: `Customer's question: ${question}\n\nSource data:\n${sourceData || '(none provided)'}\n\nDraft reply: ${reply}\n\nOK or BAD?` },
  ];
  const res = await ollamaPost('/api/chat', { model: chatModel, messages: verifyMessages, stream: false, options: { temperature: 0, num_predict: 5 } }, 30000);
  if (!res.ok) return true; // fail open on an infra error, don't block every reply over a network hiccup
  return /^\s*ok\b/i.test(res.body?.message?.content || '');
}

async function generateVerifiedReply({ systemPrompt, history, options, question }) {
  const { chatModel } = getOllamaConfig();
  const baseMessages = [{ role: 'system', content: systemPrompt }, ...history];
  const first = await ollamaPost('/api/chat', { model: chatModel, messages: baseMessages, stream: false, options }, 60000);
  if (!first.ok) throw new Error('chat_failed');
  let text = first.body?.message?.content || '';
  const ok = await verifyReply({ chatModel, question, sourceData: systemPrompt, reply: text });
  if (!ok) {
    const correction = { role: 'system', content: `Your last answer was: "${text}" - a check found it either doesn't answer the customer's actual question or states something not actually present in the source data above. Answer again using only that real data; if it genuinely doesn't answer the question, say so plainly instead of inventing anything.` };
    const retry = await ollamaPost('/api/chat', { model: chatModel, messages: [...baseMessages, correction], stream: false, options }, 60000);
    if (retry.ok && retry.body?.message?.content) text = retry.body.message.content;
  }
  return text;
}


// ── AI Gateway server ─────────────────────────────────────────────────────────
const aiGatewayServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  res.setHeader('Access-Control-Allow-Origin', (req.headers.origin || '').includes('outbackelectronics') ? req.headers.origin : '');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  try {
    // Session info (for AI frontend to check login state)
    if (req.method === 'GET' && url.pathname === '/api/session') {
      const session = getPortalSession(req);
      if (!session) return json(res, 401, { error: 'not_logged_in' });
      return json(res, 200, { id: session.id, username: session.username, displayName: session.displayName });
    }

    // Service URLs and shop name for the shared chrome, so the AI page does not
    // hard-code cross-service URLs (same contract as every other service).
    if (req.method === 'GET' && url.pathname === '/api/shop-info') {
      const { shop, flags } = readSettings();
      return json(res, 200, { shop, flags: flags || {}, ...serviceUrls() });
    }

    // Health / status
    if (req.method === 'GET' && url.pathname === '/health') {
      return json(res, 200, { ok: true, ragReady: _ragReady, ragDocs: _ragDocs.length, queue: _aiQueue.length });
    }

    // Available models
    if (req.method === 'GET' && url.pathname === '/api/models') {
      try {
        const data = await ollamaGet('/api/tags');
        return json(res, 200, { models: (data.models || []).map(m => ({ name: m.name, size: m.size })), ragReady: _ragReady, queue: _aiQueue.length });
      } catch { return json(res, 503, { error: 'ollama_unavailable' }); }
    }

    // RAG index status + manual rebuild trigger
    if (req.method === 'GET' && url.pathname === '/api/rag/status') {
      return json(res, 200, { ready: _ragReady, building: _ragBuilding, docs: _ragDocs.length });
    }
    if (req.method === 'POST' && url.pathname === '/api/rag/rebuild') {
      const session = getPortalSession(req);
      if (!session) return json(res, 401, { error: 'login_required' });
      buildRagIndex().catch(e => console.error('[ai] RAG rebuild error:', e));
      return json(res, 202, { ok: true, message: 'RAG rebuild started' });
    }

    // Public chat (text), for the anonymous storefront widget. No login required,
    // rate-limited by IP instead of account, and never sees vision/RAG-rebuild routes.
    if (req.method === 'POST' && url.pathname === '/api/public-chat') {
      if (publicRateLimited(getIp(req), 'public-chat')) return json(res, 429, { error: 'too_many_requests', message: 'Too many messages. Please wait a few minutes.' });
      let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      if (!messages.length) return json(res, 422, { error: 'messages_required' });

      const lastUser = [...messages].reverse().find(m => m.role === 'user');
      // Being on a product page only means the exact-match block below is
      // available, it does NOT mean the question is about that product: "do
      // you also sell the S26+?" while looking at the S26 Ultra page needs the
      // general search to actually run, or the model gets nothing to answer
      // from at all and (correctly, given no data) says it has no idea. So
      // these always run regardless of product-page context; only skip the
      // exact-match lookup itself when there's no product context to look up.
      const productBlock = productContextBlock(body?.productContext);
      let contextBlock = '';
      if (lastUser) {
        const hits = await ragSearch(lastUser.content, 6);
        if (hits.length) contextBlock = '\n\nRelevant catalogue context:\n' + hits.map(h => `[${h.type.toUpperCase()}] ${h.title}: ${h.text.slice(0, 220)}`).join('\n\n');
        const catalogueCheck = await catalogueCheckBlock(catalogueQueryFor(messages, lastUser.content));
        contextBlock += catalogueCheck.block;
      }
      contextBlock += productBlock;

      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      try {
        const text = await enqueueAI(() => generateVerifiedReply({
          systemPrompt: aiSystemPrompt() + contextBlock,
          history: messages.slice(-6).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 1200) })),
          options: { num_predict: 14000, num_ctx: 16384, temperature: 0.2 },
          question: lastUser?.content || '',
        }));
        if (text) res.write(`data: ${JSON.stringify({ token: text })}\n\n`);
        res.write('data: [DONE]\n\n');
      } catch (e) { if (!res.writableEnded) res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`); }
      if (!res.writableEnded) res.end();
      return;
    }

    // Chat (text)
    if (req.method === 'POST' && url.pathname === '/api/chat') {
      const session = getPortalSession(req);
      if (!session) return json(res, 401, { error: 'login_required' });
      if (!checkAIRateLimit(session.id)) return json(res, 429, { error: 'rate_limited', message: 'Too many requests. Please wait a few minutes.' });
      let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      if (!messages.length) return json(res, 422, { error: 'messages_required' });

      const lastUser = [...messages].reverse().find(m => m.role === 'user');
      // Being on a product page only means the exact-match block below is
      // available, it does NOT mean the question is about that product: "do
      // you also sell the S26+?" while looking at the S26 Ultra page needs the
      // general search to actually run, or the model gets nothing to answer
      // from at all and (correctly, given no data) says it has no idea. So
      // these always run regardless of product-page context; only skip the
      // exact-match lookup itself when there's no product context to look up.
      const productBlock = productContextBlock(body?.productContext);
      let contextBlock = '';
      if (lastUser) {
        const hits = await ragSearch(lastUser.content, 6);
        if (hits.length) contextBlock = '\n\nRelevant catalogue context:\n' + hits.map(h => `[${h.type.toUpperCase()}] ${h.title}: ${h.text.slice(0, 220)}`).join('\n\n');
        const catalogueCheck = await catalogueCheckBlock(catalogueQueryFor(messages, lastUser.content));
        contextBlock += catalogueCheck.block;
      }
      contextBlock += productBlock;

      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      try {
        const text = await enqueueAI(() => generateVerifiedReply({
          systemPrompt: aiSystemPrompt() + contextBlock,
          history: messages.slice(-20).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content).slice(0, 4000) })),
          options: { num_predict: 14000, num_ctx: 16384, temperature: 0.2 },
          question: lastUser?.content || '',
        }));
        if (text) res.write(`data: ${JSON.stringify({ token: text })}\n\n`);
        res.write('data: [DONE]\n\n');
      } catch (e) { if (!res.writableEnded) res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`); }
      if (!res.writableEnded) res.end();
      return;
    }

    // Vision (board photo → diagnosis)
    if (req.method === 'POST' && url.pathname === '/api/vision') {
      const session = getPortalSession(req);
      if (!session) return json(res, 401, { error: 'login_required' });
      if (!checkAIRateLimit(session.id)) return json(res, 429, { error: 'rate_limited', message: 'Too many requests. Please wait a few minutes.' });
      let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'invalid_json' }); }
      const { image, prompt } = body || {};
      if (!image) return json(res, 422, { error: 'image_required' });
      const b64 = image.replace(/^data:image\/[a-z]+;base64,/, '');
      if (!b64 || b64.length > 10 * 1024 * 1024) return json(res, 413, { error: 'image_too_large' });

      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      try {
        await enqueueAI(() => ollamaStream('/api/generate', {
          model: getOllamaConfig().visionModel,
          system: 'You are an electronics repair technician. Respond only with plain text, no ASCII art, no diagrams, no decorative lines or symbols. Be concise and practical.',
          prompt: prompt || 'Analyse this electronics image. Identify the component or PCB. Describe any visible damage such as burnt components, failed capacitors, cracked traces, corrosion, or physical damage. Provide a diagnosis and recommended repair steps.',
          images: [b64],
        }, res));
      } catch (e) { if (!res.writableEnded) res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`); }
      if (!res.writableEnded) res.end();
      return;
    }

    return serveStatic(req, res, url.pathname, '/dist/ai.html', new Set(['chat', 'vision']));
  } catch (err) {
    console.error('[aiGateway] error:', err);
    if (!res.headersSent) json(res, 500, { error: 'server_error' });
  }
});

// Build RAG index 5s after startup (non-blocking)
setTimeout(() => buildRagIndex().catch(e => console.error('[ai] RAG build error:', e)), 5000);

// ════════════════════════════════════════════════════════════════════════════
// Customer-facing service suite (hub + apps)
// Shared factory so each new subdomain service doesn't repeat the common
// preamble: maintenance gate, CSRF, shop-info, announcement, unified-account
// auth (one login across all subdomains via the shared-domain cookie),
// analytics, and the static SPA fallback. Each service supplies only its own
// routes via the `routes(req, res, url)` callback - return true if handled.
// ════════════════════════════════════════════════════════════════════════════
function createServiceServer({ htmlEntry, spaRoutes = null, routes = null }) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);

      if (checkMaintenance(req, res, url)) return;
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

      if (req.method === 'GET' && url.pathname === '/api/csrf-token') {
        const token = ensureCsrfCookie(req, res);
        return json(res, 200, { token });
      }
      if (['POST', 'PATCH', 'DELETE'].includes(req.method) && url.pathname.startsWith('/api/') && url.pathname !== '/api/analytics/event') {
        if (!verifyCsrf(req, res)) return;
      }

      if (req.method === 'POST' && url.pathname === '/api/analytics/event') {
        if (publicRateLimited(getIp(req), 'analytics')) return json(res, 429, { error: 'rate_limited' });
        let body; try { body = await readJson(req); } catch { return json(res, 400, { error: 'bad_request' }); }
        const type = typeof body.type === 'string' ? body.type.slice(0, 64) : null;
        if (!type) return json(res, 400, { error: 'missing_type' });
        const ua = (req.headers['user-agent'] || '').slice(0, 256);
        if (/bot|crawl|spider|slurp|headless/i.test(ua)) return json(res, 204, {});
        appendAnalyticsEvent({ ts: Date.now(), type, page: (body.page || '').slice(0, 256), referrer: (body.referrer || '').slice(0, 256), ua, ip: getIp(req) });
        return json(res, 204, {});
      }

      if (req.method === 'GET' && url.pathname === '/api/shop-info') {
        const { shop, flags } = readSettings();
        return json(res, 200, { shop, flags: flags || {}, ...serviceUrls() });
      }
      if (req.method === 'GET' && url.pathname === '/api/announcement') {
        const { announcement } = readSettings();
        if (!announcement || !announcement.enabled) return json(res, 200, { active: false });
        if (announcement.expiresAt) {
          const expires = new Date(announcement.expiresAt);
          if (!isNaN(expires) && expires < new Date()) return json(res, 200, { active: false });
        }
        return json(res, 200, { active: true, text: announcement.text });
      }

      // Unified account, one login across every subdomain (shared-domain cookie)
      if (req.method === 'GET'  && url.pathname === '/api/auth/me')       return handleCustomerMe(req, res);
      if (req.method === 'POST' && url.pathname === '/api/auth/login')    return handleCustomerLogin(req, res);
      if (req.method === 'POST' && url.pathname === '/api/auth/register') return handleCustomerRegister(req, res);
      if (req.method === 'POST' && url.pathname === '/api/auth/logout')   return handleCustomerLogout(req, res);

      if (routes) {
        const handled = await routes(req, res, url);
        if (handled) return;
      }

      return serveStatic(req, res, url.pathname, htmlEntry, spaRoutes);
    } catch (err) {
      console.error(`[service ${htmlEntry}] error:`, err);
      if (!res.headersSent) json(res, 500, { error: 'server_error' });
    }
  });
}

// ── Hub (8101), account-aware launcher + live snapshot ─────────────────────
function hubLatestWeather() {
  try { const db = readWeatherDb(); const r = db.readings || []; return r.length ? r[r.length - 1] : null; }
  catch { return null; }
}
function hubActiveAnnouncement() {
  try {
    const { announcement } = readSettings();
    if (!announcement || !announcement.enabled) return null;
    if (announcement.expiresAt) { const e = new Date(announcement.expiresAt); if (!isNaN(e) && e < new Date()) return null; }
    return { text: announcement.text };
  } catch { return null; }
}
function handleHubOverview(req, res) {
  const weather = hubLatestWeather();
  const announcement = hubActiveAnnouncement();
  const session = getPortalSession(req);
  if (!session) return json(res, 200, { user: null, weather, announcement });
  const portalUser = readUsers().find(u => u.id === session.id);
  const email = portalUser ? String(portalUser.email || '').toLowerCase() : '';
  const orders = email ? readOrders().filter(o => String(o.email || '').toLowerCase() === email) : [];
  const quotes = email ? readQuotes().filter(q => String(q.email || '').toLowerCase() === email) : [];
  const repairCards = email ? flatRepairs().filter(c => String(c.email || '').toLowerCase() === email) : [];
  const openOrders = orders.filter(o => {
    const paid = (o.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    return paid < Number(o.total || 0);
  }).length;
  const activeRepairs = repairCards.filter(c => c._colId !== 'done').length;
  const openQuotes = quotes.filter(q => q.status !== 'accepted' && q.status !== 'declined').length;
  return json(res, 200, {
    user: { displayName: session.displayName, username: session.username },
    weather,
    announcement,
    stats: {
      orders: orders.length, openOrders,
      repairs: repairCards.length, activeRepairs,
      quotes: quotes.length, openQuotes,
    },
  });
}
const hubServer = createServiceServer({
  htmlEntry: '/dist/hub.html',
  spaRoutes: new Set([]),
  routes: async (req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/api/hub/overview') { handleHubOverview(req, res); return true; }
    return false;
  },
});

// ── Solar (8107), off-grid power planner (pure client-side calculator) ──────
const solarServer = createServiceServer({ htmlEntry: '/dist/solar.html' });

// ── Sky (8104), dark-sky window + moon (client) + live aurora Kp (NOAA) ────
let _auroraCache = { ts: 0, data: null };
function fetchAuroraKp() {
  return new Promise((resolve) => {
    const req = https.get('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', { timeout: 6000 }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return resolve(null); }
      let buf = '';
      r.on('data', c => { buf += c; if (buf.length > 1e6) req.destroy(); });
      r.on('end', () => {
        try {
          const rows = JSON.parse(buf); // rows[0] is a header; later rows are [time, Kp, ...]
          for (let i = rows.length - 1; i >= 1; i--) {
            const kp = parseFloat(rows[i][1]);
            if (isFinite(kp)) return resolve({ kp, time: rows[i][0] });
          }
          resolve(null);
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}
async function handleSkyAurora(req, res) {
  const t = Date.now();
  if (!_auroraCache.data || t - _auroraCache.ts > 10 * 60 * 1000) {
    const d = await fetchAuroraKp();
    if (d) _auroraCache = { ts: t, data: d };
  }
  if (!_auroraCache.data) return json(res, 200, { available: false });
  const kp = _auroraCache.data.kp;
  const level = kp >= 7 ? 'severe' : kp >= 5 ? 'storm' : kp >= 4 ? 'active' : 'quiet';
  return json(res, 200, { available: true, kp, level, time: _auroraCache.data.time });
}

// ── ISS pass prediction ───────────────────────────────────────────────────
let _isstle = { ts: 0, tle: null }; // cached TLE lines

function fetchISStle() {
  return new Promise((resolve) => {
    // stations.txt includes ISS (ZARYA) as first entry
    const req = https.get('https://celestrak.org/GEOPDF/stations.txt', { timeout: 10000 }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return resolve(null); }
      let buf = '';
      r.on('data', c => { buf += c; if (buf.length > 64000) req.destroy(); });
      r.on('end', () => {
        const lines = buf.trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        // Find ISS: look for a line starting with '1 25544'
        for (let i = 0; i < lines.length - 1; i++) {
          if (lines[i].startsWith('1 25544')) {
            const name = lines[i - 1] || 'ISS';
            return resolve({ name, l1: lines[i], l2: lines[i + 1] });
          }
        }
        resolve(null);
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

const _DEG = Math.PI / 180;

function azName(deg) {
  const dirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
  return dirs[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
}

// Compute upcoming visible ISS passes using satellite.js SGP4
async function computeISSPasses(lat, lon, alt_m = 10, days = 5) {
  const now = Date.now();
  if (!_isstle.tle || now - _isstle.ts > 6 * 3600 * 1000) {
    const t = await fetchISStle();
    if (t) _isstle = { ts: now, tle: t };
  }
  if (!_isstle.tle || !satellite) return null;
  const satrec = satellite.twoline2satrec(_isstle.tle.l1, _isstle.tle.l2);
  const latR = lat * _DEG, lonR = lon * _DEG;
  const R_EARTH = 6371; // km
  const passes = [];
  const step   = 15 * 1000;        // 15 s step
  const end    = now + days * 86400 * 1000;
  const MIN_EL = 10 * _DEG;        // only show passes > 10° max elevation

  let t = now;
  let inPass = false, passStart, passMax = -Infinity, passMaxAz, passMaxTime, passStartAz;

  while (t < end && passes.length < 6) {
    const date    = new Date(t);
    const posVel  = satellite.propagate(satrec, date);
    if (!posVel.position) { t += step; continue; }
    const gmst    = satellite.gstime(date);
    const geo     = satellite.eciToGeodetic(posVel.position, gmst);
    const obs     = satellite.eciToLookAngles(posVel.position, { latitude: latR, longitude: lonR, height: alt_m / 1000 }, gmst);
    const el      = obs.elevation;
    const az      = obs.azimuth;    // radians, north=0 clockwise

    if (el > 0) {
      if (!inPass) { inPass = true; passStart = t; passStartAz = az / _DEG; passMax = el; passMaxAz = az / _DEG; passMaxTime = t; }
      if (el > passMax) { passMax = el; passMaxAz = az / _DEG; passMaxTime = t; }
    } else if (inPass) {
      inPass = false;
      if (passMax >= MIN_EL) {
        passes.push({
          rise:     new Date(passStart).toISOString(),
          set:      new Date(t).toISOString(),
          duration: Math.round((t - passStart) / 1000),
          maxEl:    Math.round(passMax / _DEG),
          maxElTime:new Date(passMaxTime).toISOString(),
          riseAz:   Math.round(passStartAz),
          riseDir:  azName(passStartAz),
          setAz:    Math.round(az / _DEG),
          setDir:   azName(az / _DEG),
          maxAz:    Math.round(passMaxAz),
          maxDir:   azName(passMaxAz),
        });
      }
      t += 20 * 60 * 1000; // skip forward past likely re-entry dead zone
      continue;
    }
    t += step;
  }
  return passes;
}

// Current ISS position (geocentric lat/lon/alt)
async function computeISSNow() {
  const now = Date.now();
  if (!_isstle.tle || now - _isstle.ts > 6 * 3600 * 1000) {
    const t = await fetchISStle();
    if (t) _isstle = { ts: now, tle: t };
  }
  if (!_isstle.tle || !satellite) return null;
  const satrec = satellite.twoline2satrec(_isstle.tle.l1, _isstle.tle.l2);
  const date   = new Date(now);
  const posVel = satellite.propagate(satrec, date);
  if (!posVel.position) return null;
  const gmst   = satellite.gstime(date);
  const geo    = satellite.eciToGeodetic(posVel.position, gmst);
  return {
    lat: satellite.degreesLat(geo.latitude),
    lon: satellite.degreesLong(geo.longitude),
    alt: geo.height,  // km
  };
}

async function handleSkyISS(req, res, url) {
  const lat  = parseFloat(url.searchParams.get('lat') || '-33');
  const lon  = parseFloat(url.searchParams.get('lon') || '151');
  const mode = url.searchParams.get('mode') || 'passes';
  if (mode === 'now') {
    const pos = await computeISSNow();
    return json(res, 200, pos ? { ok: true, ...pos } : { ok: false });
  }
  const passes = await computeISSPasses(lat, lon);
  return json(res, 200, passes ? { ok: true, passes } : { ok: false });
}
const skyServer = createServiceServer({
  htmlEntry: '/dist/sky.html',
  routes: async (req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/api/sky/aurora') { await handleSkyAurora(req, res); return true; }
    if (req.method === 'GET' && url.pathname === '/api/sky/iss')    { await handleSkyISS(req, res, url); return true; }
    return false;
  },
});

// ── Fire (8109), shared browser-like UA to pass BOM / state service blocks ──
const FEED_UA = 'Mozilla/5.0 (compatible; OutbackElectronics/1.0; +https://outbackelectronics.com.au)';

// ── Fire (8109), live bushfire incidents by state, cached per state ──────────
const FIRE_STATE_FEEDS = {
  // NSW RFS, confirmed GeoJSON FeatureCollection
  NSW: 'https://www.rfs.nsw.gov.au/feeds/majorIncidents.json',
  // QLD Fire Department (formerly QFES, renamed 01/07/2024) - GeoJSON via PSBA GIS portal (S3-backed)
  QLD: 'https://publiccontent.gis.psba.qld.gov.au/content/Feeds/BushfireCurrentIncidents/bushfireAlert.json',
  // VIC Emergency Management, public GeoJSON feed
  VIC: 'https://emergency.vic.gov.au/public/events-geojson.json',
  // SA CFS - JSON current incidents from ESO
  SA:  'https://data.eso.sa.gov.au/prod/cfs/criimson/cfs_current_incidents.json',
  // WA DFES, emergency.wa.gov.au/data/incident_FCAD.json requires SPA session token; no public feed confirmed
  WA:  null,
  // TAS TFS - KML current incidents feed
  TAS: 'http://www.fire.tas.gov.au/Show?pageId=bfKml',
  // NT Fire & Rescue, public incident JSON feed
  NT:  'https://www.pfes.nt.gov.au/incidentmap/json/incidents.json',
  // ACT ESA - Atom/GeoRSS incident feed
  ACT: 'https://esa.act.gov.au/act-gov-esa/incidents/feed',
};
const _fireCache = {};
// Fetch fire feed as raw text (handles http/https + redirects)
function fetchFireFeedRaw(url, extraHeaders, _depth) {
  _depth = _depth || 0;
  if (_depth > 3) return Promise.resolve(null);
  return new Promise((resolve) => {
    const mod = url.startsWith('https') ? https : http;
    const headers = { 'User-Agent': FEED_UA, 'Accept': 'application/json, application/geo+json, application/xml, application/atom+xml, text/xml, */*', ...(extraHeaders || {}) };
    const req = mod.get(url, { timeout: 9000, headers }, (r) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
        r.resume();
        return resolve(fetchFireFeedRaw(r.headers.location, extraHeaders, _depth + 1));
      }
      if (r.statusCode !== 200) { r.resume(); return resolve(null); }
      let buf = '';
      r.on('data', c => { buf += c; if (buf.length > 5e6) req.destroy(); });
      r.on('end', () => resolve(buf || null));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}
// Parse ACT ESA Atom/GeoRSS feed into normalised fire data
function parseFireAtom(xml) {
  const entries = [];
  const entryRe = /<entry[^>]*>([\s\S]*?)<\/entry>/gi;
  let m;
  while ((m = entryRe.exec(xml)) !== null) {
    const block = m[1];
    const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(block) || [])[1] || 'Incident';
    const cat = (/<category[^>]*term=["']([^"']+)["']/i.exec(block) || [])[1] ||
                (/<[a-z]*:alertLevel[^>]*>([\s\S]*?)<\/[^>]+>/i.exec(block) || [])[1] ||
                (/<[a-z]*:severity[^>]*>([\s\S]*?)<\/[^>]+>/i.exec(block) || [])[1] || 'Information';
    const pointStr = (/<georss:point[^>]*>([\s\S]*?)<\/georss:point>/i.exec(block) || [])[1] || '';
    const [latStr, lonStr] = pointStr.trim().split(/\s+/);
    const lat = parseFloat(latStr);
    const lon = parseFloat(lonStr);
    entries.push({
      title: title.replace(/<[^>]+>/g, '').trim(),
      category: cat.replace(/<[^>]+>/g, '').trim(),
      lat: isFinite(lat) ? lat : null,
      lon: isFinite(lon) ? lon : null,
    });
  }
  return entries;
}
function geomCentroid(g) {
  if (!g) return null;
  if (g.type === 'Point') { const [lon, lat] = g.coordinates; return isFinite(lat) && isFinite(lon) ? { lat, lon } : null; }
  if (g.type === 'LineString') { const c = g.coordinates; if (!c?.length) return null; return { lat: c.reduce((s, p) => s + p[1], 0) / c.length, lon: c.reduce((s, p) => s + p[0], 0) / c.length }; }
  if (g.type === 'MultiLineString') { const all = g.coordinates.flat(); if (!all.length) return null; return { lat: all.reduce((s, p) => s + p[1], 0) / all.length, lon: all.reduce((s, p) => s + p[0], 0) / all.length }; }
  if (g.type === 'Polygon') { const r = g.coordinates[0]; if (!r?.length) return null; return { lat: r.reduce((s, c) => s + c[1], 0) / r.length, lon: r.reduce((s, c) => s + c[0], 0) / r.length }; }
  if (g.type === 'MultiPolygon') { const r = g.coordinates[0]?.[0]; if (!r?.length) return null; return { lat: r.reduce((s, c) => s + c[1], 0) / r.length, lon: r.reduce((s, c) => s + c[0], 0) / r.length }; }
  if (g.type === 'GeometryCollection') { for (const sub of g.geometries || []) { const c = geomCentroid(sub); if (c) return c; } }
  return null;
}
// SA CFS Level → alert category
const SA_LEVEL_CAT = { 1: 'Information', 2: 'Advice', 3: 'Watch and Act', 4: 'Emergency Warning', 5: 'Emergency Warning' };
// Normalise any category string to one of the 4 standard fire alert levels
const STANDARD_FIRE_LEVELS = ['Emergency Warning', 'Watch and Act', 'Advice', 'Information'];
const STANDARD_LEVEL_SET = new Set(STANDARD_FIRE_LEVELS.map(l => l.toLowerCase()));
function toAlertLevel(cat) {
  const c = String(cat).toLowerCase().trim();
  if (STANDARD_LEVEL_SET.has(c)) return STANDARD_FIRE_LEVELS.find(l => l.toLowerCase() === c);
  if (/out.of.control|going|uncontrolled|major.emergency|ember.attack/i.test(c)) return 'Emergency Warning';
  if (/watch.and.act/i.test(c)) return 'Watch and Act';
  if (/advice|hazard.reduc|planned.burn|burn.off|prescribed.burn|controlled.burn/i.test(c)) return 'Advice';
  return 'Information'; // catch-all: any unrecognised fire category
}
function normalizeFireItem(p, geometry) {
  const coords = geomCentroid(geometry);
  // Title: QLD=WarningTitle, VIC=sourceTitle/name, SA=Location_name, NSW=title, NT="Fire Type"/_eventtype, ACT=title
  const title = p.WarningTitle || p.sourceTitle || p.Location_name || p['Fire Type'] || p._eventtype
    || p.title || p.Title || p.name || p.Name || p.headline || p.description || 'Incident';
  // Alert level: QLD=WarningLevel, NSW=category, VIC=category1, SA=Level(int), NT="Alert Level", ACT=alert_level/_category
  const saLvl = p.Level != null ? SA_LEVEL_CAT[p.Level] : null;
  const category = p.WarningLevel || p['Alert Level'] || p.alert_level || p.category || p.Category
    || p.alertLevel || p.responseLevel || p.category1 || p._category || saLvl || p.type || p.eventType || 'Other';
  const pubDate = p.ItemDateTimeLocal_ISO || p.pubDate || p.created || p.updated || p.Updated || p.Date || p.onset || null;
  // Coordinates: geometry centroid first, then named fields (may be strings - coerce), then SA "lat,lon" Location string
  let lat = coords?.lat ?? p.Latitude ?? Number(p.lat ?? p.latitude ?? NaN);
  let lon = coords?.lon ?? p.Longitude ?? Number(p.lon ?? p.longitude ?? NaN);
  if ((!isFinite(lat) || !isFinite(lon)) && typeof p.Location === 'string' && p.Location.includes(',')) {
    const [a, b] = p.Location.split(',').map(Number);
    if (isFinite(a) && isFinite(b)) { lat = a; lon = b; }
  }
  const rawCat = String(category);
  const level = toAlertLevel(rawCat);
  return {
    title: String(title).trim().replace(/\s*-\s*$/, '') || 'Incident',
    category: level,
    type: rawCat !== level ? rawCat : undefined, // original incident type if different from alert level
    pubDate,
    lat: isFinite(lat) ? lat : null,
    lon: isFinite(lon) ? lon : null,
  };
}
function normalizeFireData(raw) {
  // Heuristic: is this item fire-related?
  // Accept if: no type field (dedicated fire feed), has known fire alert level, or type mentions fire/burn/etc.
  const FIRE_CATS = new Set(['emergency warning', 'watch and act', 'advice', 'information']);
  function isFireItem(p) {
    const typeVal = [p.type, p.feedType, p.feedtype, p.eventType, p.category1, p.incident_type,
                     p.IncidentType, p.incidentType, p._category, p._eventtype, p['Fire Type'], p.GroupedType]
      .filter(Boolean).map(s => String(s).toLowerCase());
    if (!typeVal.length) return true; // no type field, assume dedicated fire feed
    // Standard alert level on item → definitely a fire incident
    const alertCat = String(p.WarningLevel || p['Alert Level'] || p.alert_level || p.category || p.alertLevel || p.responseLevel || '').toLowerCase().trim();
    if (FIRE_CATS.has(alertCat)) return true;
    return typeVal.some(t => /fire|burn|ember|blaze|bush|grass|smoke|vegetation/i.test(t));
  }

  // GeoJSON FeatureCollection - NSW RFS, QLD QFD, VIC, WA, etc.
  const feats = Array.isArray(raw?.features) ? raw.features : null;
  if (feats) {
    const filtered = feats.filter(f => isFireItem(f.properties || {}));
    const counts = {}, items = [];
    for (const f of filtered) {
      const item = normalizeFireItem(f.properties || {}, f.geometry);
      counts[item.category] = (counts[item.category] || 0) + 1;
      if (items.length < 40) items.push(item);
    }
    return { available: true, total: filtered.length, counts, items };
  }
  // VIC Emergency getIncidentJSON legacy: { result: [...] }
  const result = Array.isArray(raw?.result) ? raw.result : null;
  if (result) {
    const filtered = result.filter(i => isFireItem(i));
    const counts = {}, items = [];
    for (const i of filtered) {
      const item = normalizeFireItem(i, null);
      counts[item.category] = (counts[item.category] || 0) + 1;
      if (items.length < 40) items.push(item);
    }
    return { available: true, total: filtered.length, counts, items };
  }
  // SA CFS cfs_current_incidents.json: { incidents: [...] }
  const incidents = Array.isArray(raw?.incidents) ? raw.incidents : null;
  if (incidents) {
    const filtered = incidents.filter(i => isFireItem(i));
    const counts = {}, items = [];
    for (const i of filtered) {
      const item = normalizeFireItem(i, null);
      counts[item.category] = (counts[item.category] || 0) + 1;
      if (items.length < 40) items.push(item);
    }
    return { available: true, total: filtered.length, counts, items };
  }
  // NT PFES, { incidents: { type: "FeatureCollection", features: [...] } } - nested GeoJSON
  const ntFeats = Array.isArray(raw?.incidents?.features) ? raw.incidents.features : null;
  if (ntFeats) {
    const filtered = ntFeats.filter(f => isFireItem(f.properties || {}));
    const counts = {}, items = [];
    for (const f of filtered) {
      const item = normalizeFireItem(f.properties || {}, f.geometry);
      counts[item.category] = (counts[item.category] || 0) + 1;
      if (items.length < 40) items.push(item);
    }
    return { available: true, total: filtered.length, counts, items };
  }
  // SA CFS direct JSON array (and any other flat-array feed)
  const rawArr = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : Array.isArray(raw?.incidents_list) ? raw.incidents_list : null;
  if (rawArr) {
    const filtered = rawArr.filter(i => isFireItem(i));
    const counts = {}, items = [];
    for (const i of filtered) {
      const item = normalizeFireItem(i, null);
      counts[item.category] = (counts[item.category] || 0) + 1;
      if (items.length < 40) items.push(item);
    }
    return { available: true, total: filtered.length, counts, items };
  }
  return null;
}
// Parse TFS KML feed into normalised fire data
function parseFireKml(xml) {
  const entries = [];
  const pmRe = /<Placemark[^>]*>([\s\S]*?)<\/Placemark>/gi;
  let m;
  while ((m = pmRe.exec(xml)) !== null) {
    const block = m[1];
    const title = (/<name[^>]*>([\s\S]*?)<\/name>/i.exec(block) || [])[1] || 'Incident';
    // Try ExtendedData for alertLevel / category
    let category = 'Information';
    const edMatch = /<Data\s+name=["'](?:alertLevel|category|status|Type)["'][^>]*>[\s\S]*?<value[^>]*>([\s\S]*?)<\/value>/i.exec(block);
    if (edMatch) category = edMatch[1].trim();
    // Coordinates: Point or first ring of Polygon
    let lat = null, lon = null;
    const ptMatch = /<Point[^>]*>[\s\S]*?<coordinates[^>]*>([\s\S]*?)<\/coordinates>/i.exec(block);
    if (ptMatch) {
      const [lonS, latS] = ptMatch[1].trim().split(',');
      lon = parseFloat(lonS); lat = parseFloat(latS);
    } else {
      const polyMatch = /<coordinates[^>]*>([\s\S]*?)<\/coordinates>/i.exec(block);
      if (polyMatch) {
        const tuples = polyMatch[1].trim().split(/\s+/);
        const lons = [], lats = [];
        for (const t of tuples) { const [lo, la] = t.split(','); if (isFinite(+lo) && isFinite(+la)) { lons.push(+lo); lats.push(+la); } }
        if (lons.length) { lon = lons.reduce((s, v) => s + v, 0) / lons.length; lat = lats.reduce((s, v) => s + v, 0) / lats.length; }
      }
    }
    entries.push({
      title: title.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim(),
      category: category.replace(/<[^>]+>/g, '').trim(),
      lat: isFinite(lat) ? lat : null,
      lon: isFinite(lon) ? lon : null,
    });
  }
  return entries;
}
// normalizeFireData for pre-parsed Atom/KML entries (ACT ESA + TAS TFS)
function normalizeAtomEntries(entries) {
  if (!entries.length) return { available: true, total: 0, counts: {}, items: [] };
  const counts = {}, items = [];
  for (const i of entries) {
    counts[i.category] = (counts[i.category] || 0) + 1;
    if (items.length < 40) items.push(i);
  }
  return { available: true, total: entries.length, counts, items };
}
async function handleFireStatus(req, res, url) {
  const state = (url.searchParams.get('state') || 'QLD').toUpperCase();
  if (!(state in FIRE_STATE_FEEDS)) return json(res, 400, { error: 'Unknown state' });
  const feedUrl = FIRE_STATE_FEEDS[state];
  if (!feedUrl) return json(res, 200, { available: false });
  const t = Date.now();
  const cached = _fireCache[state];
  if (!cached || t - cached.ts > 10 * 60 * 1000) {
    // WA emergency.wa.gov.au requires Referer to return JSON instead of SPA HTML
    const extraHdrs = state === 'WA' ? { 'Referer': 'https://www.emergency.wa.gov.au/', 'Accept': 'application/json' } : null;
    const rawText = await fetchFireFeedRaw(feedUrl, extraHdrs);
    let normalized = null;
    if (rawText) {
      const trimmed = rawText.trimStart();
      if (trimmed.startsWith('<')) {
        // KML feed (TAS TFS), detect by <kml or <Folder or <Placemark at root level
        if (/<kml[\s>]/i.test(trimmed) || /<Folder[\s>]/i.test(trimmed.slice(0, 500))) {
          const entries = parseFireKml(rawText);
          normalized = normalizeAtomEntries(entries);
        } else {
          // Atom/GeoRSS feed (ACT ESA)
          const entries = parseFireAtom(rawText);
          normalized = normalizeAtomEntries(entries);
        }
      } else {
        try {
          const parsed = JSON.parse(rawText);
          normalized = normalizeFireData(parsed);
        } catch { /* ignore */ }
      }
    }
    if (normalized) _fireCache[state] = { ts: t, data: normalized };
  }
  const entry = _fireCache[state];
  if (!entry) return json(res, 200, { available: false });
  return json(res, 200, { ...entry.data, updated: entry.ts });
}

// ── Fire Danger Ratings + Roads, shared raw fetcher (http or https) ─────────
function fetchFeedRaw(url, extraHeaders, _depth) {
  _depth = _depth || 0;
  if (_depth > 4) return Promise.resolve(null);
  return new Promise((resolve) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { timeout: 9000, headers: { 'User-Agent': FEED_UA, 'Accept': 'application/xml,application/json,text/xml,*/*', ...extraHeaders } }, (r) => {
      if ([301, 302, 307, 308].includes(r.statusCode) && r.headers.location) { r.resume(); return fetchFeedRaw(r.headers.location, extraHeaders, _depth + 1).then(resolve); }
      if (r.statusCode !== 200) { r.resume(); return resolve(null); }
      let buf = '';
      r.on('data', c => { buf += c; if (buf.length > 8e6) req.destroy(); });
      r.on('end', () => resolve(buf));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}
function fetchFeedJSON(url, extraHeaders) { return fetchFeedRaw(url, extraHeaders).then(s => { if (!s) return null; try { return JSON.parse(s); } catch { return null; } }); }


// ── Road closures ─────────────────────────────────────────────────────────────
const QLDTRAFFIC_API_KEY = process.env.QLDTRAFFIC_API_KEY || '3e83add325cbb69ac4d8e5bf433d770b';
const VIC_OPENDATA_KEY   = process.env.VIC_OPENDATA_KEY   || '4f4e1541-4f7c-4ab6-b2bd-f4b7e70b7166';
// Web Mercator (EPSG:3857) → WGS84 - WA and SA ArcGIS services return projected coords
function mercToLatLon(x, y) {
  const lon = (x / 20037508.342) * 180;
  const lat = (Math.atan(Math.exp(y / 6378137.0)) * 360.0) / Math.PI - 90;
  return isFinite(lat) && isFinite(lon) ? { lat, lon } : null;
}
function arcGisMercCentroid(paths) {
  if (!Array.isArray(paths)) return null;
  const pts = paths.flat();
  if (!pts.length) return null;
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  return mercToLatLon(mx, my);
}
// QLD Traffic API GeoJSON - EPSG:7844 geographic (lat/lon already), MultiLineString
// Properties are nested: description at root, road_name inside road_summary{}
function parseQLDClosures(raw) {
  if (!Array.isArray(raw?.features)) return null;
  const items = [];
  for (const f of raw.features) {
    const p = f.properties || {};
    const coords = geomCentroid(f.geometry);
    if (!coords) continue;
    const rs = p.road_summary || {};
    const road = rs.road_name || '';
    const locality = rs.locality || '';
    const desc = (p.description || '').trim();
    const title = (desc || [road, locality].filter(Boolean).join(', ') || 'Road Closure').slice(0, 200);
    items.push({ title, type: 'road_closure', lat: coords.lat, lon: coords.lon });
  }
  return { available: true, total: items.length, items };
}
// NSW Live Traffic GeoJSON, incidentKind is only Planned/Unplanned; real filter is
// periods[].closureType === 'ROAD_CLOSURE'. Title from roads[].mainStreet + suburb.
function parseNSWClosures(raw) {
  if (!Array.isArray(raw?.features)) return null;
  const items = [];
  for (const f of raw.features) {
    const p = f.properties || {};
    const hasRoadClosure = Array.isArray(p.periods) && p.periods.some(per => per.closureType === 'ROAD_CLOSURE');
    if (!hasRoadClosure) continue;
    const coords = geomCentroid(f.geometry);
    if (!coords) continue;
    const rds = Array.isArray(p.roads) ? p.roads : [];
    const road = rds[0] ? [rds[0].mainStreet, rds[0].suburb].filter(Boolean).join(' - ') : '';
    const title = (road || p.displayName || p.mainCategory || 'Road Closure').slice(0, 200);
    items.push({ title, type: 'road_closure', lat: coords.lat, lon: coords.lon });
  }
  return { available: true, total: items.length, items };
}
// SA ArcGIS MapServer layer 1, pre-filtered to RD_CLOSURE, Web Mercator paths
function parseSAClosures(raw) {
  if (!Array.isArray(raw?.features)) return null;
  const items = [];
  for (const f of raw.features) {
    const a = f.attributes || {};
    const coords = arcGisMercCentroid(f.geometry?.paths);
    if (!coords) continue;
    const road = a.LOCAL_ROAD_NAME || '';
    const from = a.START_SUBURB || '';
    const to = a.END_SUBURB || '';
    const detail = (a.PLOT_DETAILS || '').replace(/\s*Ref#\s*\d+\s*$/i, '').trim();
    const title = (detail || [road, from && to ? `${from} to ${to}` : from || to].filter(Boolean).join(' - ') || 'Road Closure').slice(0, 200);
    items.push({ title, type: 'road_closure', lat: coords.lat, lon: coords.lon });
  }
  return { available: true, total: items.length, items };
}
// WA WebEOC ArcGIS FeatureServer layer 4 - Web Mercator paths
function parseWAClosures(raw) {
  if (!Array.isArray(raw?.features)) return null;
  const items = [];
  for (const f of raw.features) {
    const a = f.attributes || {};
    const coords = arcGisMercCentroid(f.geometry?.paths);
    if (!coords) continue;
    const desc = [a.Location || a.Road, a.TrafficImp].filter(Boolean).join(' - ');
    const title = (desc || 'Road Closure').slice(0, 200);
    const ct = String(a.ClosureTyp || '').toLowerCase();
    const type = ct.includes('clos') ? 'road_closure' : ct || 'caution';
    items.push({ title, type, lat: coords.lat, lon: coords.lon });
  }
  return { available: true, total: items.length, items };
}
// NT road report obstructions, response wrapped in { response: [...] }, coords in startPoint:[lat,lon]
function parseNTObstructions(raw) {
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.response) ? raw.response : Array.isArray(raw?.data) ? raw.data : [];
  const items = [];
  for (const item of arr) {
    const sp = item.startPoint;
    const lat = Array.isArray(sp) ? parseFloat(sp[0]) : parseFloat(item.Lat ?? item.lat ?? item.latitude ?? item.Y ?? NaN);
    const lon = Array.isArray(sp) ? parseFloat(sp[1]) : parseFloat(item.Lon ?? item.lon ?? item.longitude ?? item.X ?? NaN);
    if (!isFinite(lat) || !isFinite(lon)) continue;
    const road = item.roadName || '';
    const loc  = item.locationComment || item.comment || '';
    const title = (road && loc ? `${road} - ${loc}` : road || loc || 'Road Obstruction').slice(0, 200);
    const rt = String(item.restrictionType || '').toLowerCase();
    const type = /road closed|impassable|detour/.test(rt) ? 'road_closure'
               : /caution|roadworks/.test(rt)             ? 'caution'
               : /4wd|high clearance/.test(rt)            ? 'hazard'
               : 'other';
    items.push({ title, type, lat, lon });
  }
  return { available: true, total: items.length, items };
}
// VIC Open Data, planned + unplanned road disruptions (GeoJSON, GeometryCollection geometry)
// Requires VIC_OPENDATA_KEY env var (Ocp-Apim-Subscription-Key from api.opendata.transport.vic.gov.au)
function parseVICDisruptions(raw) {
  if (!Array.isArray(raw?.features)) return null;
  const items = [];
  for (const f of raw.features) {
    const p = f.properties || {};
    const coords = geomCentroid(f.geometry);
    if (!coords) continue;
    const title = String(
      p.heading || p.title || p.description || p.suburb || p.location || p.disruption_type || 'Road Disruption'
    ).slice(0, 200);
    items.push({ title, type: 'road_closure', lat: coords.lat, lon: coords.lon });
  }
  return { available: true, total: items.length, items };
}
const ROAD_FEEDS = {
  QLD: { url: `https://api.qldtraffic.qld.gov.au/v2/events?apikey=${QLDTRAFFIC_API_KEY}&event_type=road_closure`, parse: parseQLDClosures, qldAuth: true },
  NSW: { url: 'https://data.livetraffic.com/traffic/hazards/incident.json', parse: parseNSWClosures },
  VIC: {
    urls: [
      'https://api.opendata.transport.vic.gov.au/opendata/roads/disruptions/planned/v1/?format=geojson',
      'https://api.opendata.transport.vic.gov.au/opendata/roads/disruptions/unplanned/v3/?format=geojson',
    ],
    parse: parseVICDisruptions,
    vicAuth: true,
  },
  SA:  { url: "https://maps.sa.gov.au/arcgis/rest/services/DPTIExtTransport/TrafficSAOpenData/MapServer/1/query?where=PLOT_TYPE+%3D+%27RD_CLOSURE%27&outFields=PLOT_DETAILS%2CLOCAL_ROAD_NAME%2CSTART_SUBURB%2CEND_SUBURB&f=json", parse: parseSAClosures },
  WA:  { url: 'https://services2.arcgis.com/cHGEnmsJ165IBJRM/arcgis/rest/services/WebEoc_RoadClosures/FeatureServer/4/query?where=1%3D1&outFields=Location%2CIncidentTy%2CClosureTyp%2CRoad%2CTrafficImp%2CRegion&f=json', parse: parseWAClosures },
  NT:  { url: 'https://roadreport.nt.gov.au/api/Obstruction/GetAll', parse: parseNTObstructions },
};
const _roadCache = {};
async function handleRoadsStatus(req, res, url) {
  const state = (url.searchParams.get('state') || 'QLD').toUpperCase();
  const feedCfg = ROAD_FEEDS[state];
  if (!feedCfg) return json(res, 200, { available: false });
  const t = Date.now();
  const cached = _roadCache[state];
  if (!cached || t - cached.ts > 5 * 60 * 1000) {
    const deadline = new Promise(r => setTimeout(() => r(null), 12000));
    let normalized = null;
    if (feedCfg.vicAuth) {
      // VIC: fetch planned + unplanned in parallel, merge features, parse once
      if (!VIC_OPENDATA_KEY) {
        // no key, leave normalized null so we return available:false
      } else {
        const vicHeaders = { 'Ocp-Apim-Subscription-Key': VIC_OPENDATA_KEY };
        const fetches = (feedCfg.urls || []).map(u => fetchFeedJSON(u, vicHeaders).catch(() => null));
        const raws = await Promise.race([Promise.all(fetches), deadline.then(() => null)]);
        if (raws) {
          const allFeatures = raws.flatMap(r => r?.features || []);
          normalized = feedCfg.parse({ type: 'FeatureCollection', features: allFeatures });
        }
      }
    } else {
      const extraHeaders = feedCfg.qldAuth ? { 'Authorization': `apikey ${QLDTRAFFIC_API_KEY}` } : {};
      const raw = await Promise.race([fetchFeedJSON(feedCfg.url, extraHeaders), deadline]);
      normalized = raw != null ? feedCfg.parse(raw) : null;
    }
    if (normalized) _roadCache[state] = { ts: t, data: normalized };
  }
  const entry = _roadCache[state];
  if (!entry) return json(res, 200, { available: false });
  return json(res, 200, { ...entry.data, updated: entry.ts });
}

const fireServer = createServiceServer({
  htmlEntry: '/dist/fire.html',
  routes: async (req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/api/fire/status') { await handleFireStatus(req, res, url); return true; }
    if (req.method === 'GET' && url.pathname === '/api/fire/roads')  { await handleRoadsStatus(req, res, url); return true; }
    if (req.method === 'GET' && url.pathname === '/api/fire/debug') {
      const state = (url.searchParams.get('state') || 'QLD').toUpperCase();
      const feedUrl = FIRE_STATE_FEEDS[state];
      if (!feedUrl) return json(res, 200, { state, feedUrl: null, available: false });
      const rawText = await fetchFireFeedRaw(feedUrl);
      let parsed = null, normalized = null, parseError = null;
      if (rawText) {
        const trimmed = rawText.trimStart();
        if (trimmed.startsWith('<')) {
          const entries = /<kml[\s>]/i.test(trimmed) ? parseFireKml(rawText) : parseFireAtom(rawText);
          normalized = normalizeAtomEntries(entries);
          parsed = { xmlEntries: entries.slice(0, 2), entryCount: entries.length };
        } else {
          try { parsed = JSON.parse(rawText); normalized = normalizeFireData(parsed); } catch (e) { parseError = e.message; }
        }
      }
      return json(res, 200, {
        state, feedUrl,
        rawLength: rawText ? rawText.length : 0,
        rawSnippet: rawText ? rawText.slice(0, 500) : null,
        parseError,
        topLevelKeys: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed) : null,
        firstRawItem: (() => {
          if (!parsed) return null;
          const f = Array.isArray(parsed) ? parsed[0]
            : (parsed?.features?.[0] || parsed?.incidents?.features?.[0] || parsed?.incidents?.[0] || parsed?.result?.[0] || parsed?.data?.[0]);
          return f ? { properties: f?.properties || f, geometry: f?.geometry?.type } : null;
        })(),
        normalized: normalized ? { total: normalized.total, counts: normalized.counts, firstItem: normalized.items?.[0] } : null,
      });
    }
    return false;
  },
});

// ── Maps (8106), interactive outback map (Leaflet CDN + OSM tiles) ──────────
// POIs are proxied from OSM Overpass server-side so the browser only talks to
// 'self', no dependency on the (Cloudflare-managed) external CSP. Cached 2 min.
function fetchOverpass(bbox) {
  return new Promise((resolve) => {
    const query = `[out:json][timeout:20];(node["amenity"="fuel"](${bbox});node["amenity"="drinking_water"](${bbox});node["tourism"="camp_site"](${bbox});node["tourism"="caravan_site"](${bbox}););out body 150;`;
    const body = 'data=' + encodeURIComponent(query);
    const req = https.request({ hostname: 'overpass-api.de', path: '/api/interpreter', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'OutbackElectronics/1.0' }, timeout: 25000 }, (r) => {
      if (r.statusCode !== 200) { r.resume(); return resolve(null); }
      let buf = '';
      r.on('data', c => { buf += c; if (buf.length > 8e6) req.destroy(); });
      r.on('end', () => { try { resolve(JSON.parse(buf)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.write(body); req.end();
  });
}
const _overpassCache = new Map();
async function cachedOverpass(bbox) {
  const hit = _overpassCache.get(bbox);
  if (hit && Date.now() - hit.ts < 120000) return hit.data;
  const data = await fetchOverpass(bbox);
  if (data) { _overpassCache.set(bbox, { ts: Date.now(), data }); if (_overpassCache.size > 80) _overpassCache.delete(_overpassCache.keys().next().value); }
  return data;
}
const mapsServer = createServiceServer({
  htmlEntry: '/dist/maps.html',
  routes: async (req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/api/maps/pois') {
      const r2 = (x) => Math.round(Number(x) * 100) / 100;
      const s = r2(url.searchParams.get('s')), w = r2(url.searchParams.get('w')), n = r2(url.searchParams.get('n')), e = r2(url.searchParams.get('e'));
      if (![s, w, n, e].every(Number.isFinite)) { json(res, 422, { error: 'bad_bbox' }); return true; }
      const data = await cachedOverpass(`${s},${w},${n},${e}`);
      if (!data) { json(res, 200, { available: false, pois: [] }); return true; }
      const pois = (data.elements || []).map(el => {
        const t = el.tags || {};
        const cat = t.amenity === 'fuel' ? 'fuel' : t.amenity === 'drinking_water' ? 'water' : (t.tourism === 'camp_site' || t.tourism === 'caravan_site') ? 'camp' : null;
        return (cat && el.lat && el.lon) ? { id: el.id, lat: el.lat, lon: el.lon, cat, name: (t.name || null) } : null;
      }).filter(Boolean);
      json(res, 200, { available: true, pois });
      return true;
    }
    return false;
  },
});

// ── Coverage (8105), crowd-sourced mobile/satellite signal map ──────────────
const COVERAGE_DB = path.join(__dirname, 'coverage.db');
function readCoverage() { try { const d = JSON.parse(fs.readFileSync(COVERAGE_DB, 'utf8')); return Array.isArray(d.reports) ? d.reports : []; } catch { return []; } }
function writeCoverage(reports) { atomicWriteFile(COVERAGE_DB, JSON.stringify({ reports })); }
const COVERAGE_CARRIERS = ['Telstra', 'Optus', 'Vodafone', 'Starlink', 'Other'];
const COVERAGE_TECHS = ['5G', '4G', '3G', 'Satellite', 'None'];
const coverageServer = createServiceServer({
  htmlEntry: '/dist/coverage.html',
  routes: async (req, res, url) => {
    if (req.method === 'GET' && /^\/api\/coverage\/tile\/\d+\/\d+\/\d+\/\d+$/.test(url.pathname)) {
      const parts = url.pathname.split('/');
      // /api/coverage/tile/{layerId}/{z}/{x}/{y}
      const [layerId, z, x, y] = parts.slice(4).map(Number);
      const allowedLayers = new Set([0, 1, 2]);
      if (!allowedLayers.has(layerId)) { res.writeHead(400); res.end(); return true; }
      // Convert tile coords to Web Mercator bbox for ArcGIS export API
      const earthHalf = 20037508.3428;
      const tileSize = (earthHalf * 2) / Math.pow(2, z);
      const minX = -earthHalf + x * tileSize;
      const maxX = minX + tileSize;
      const maxY = earthHalf - y * tileSize;
      const minY = maxY - tileSize;
      const bbox = `${minX},${minY},${maxX},${maxY}`;
      const upstream = `https://spatial.infrastructure.gov.au/server/rest/services/Communications/Mobile_Phone_Coverage_by_provider/MapServer/export?bbox=${bbox}&bboxSR=3857&layers=show:${layerId}&size=256,256&imageSR=3857&format=png32&transparent=true&f=image`;
      try {
        const tileRes = await new Promise((resolve, reject) => {
          require('https').get(upstream, { headers: { 'User-Agent': 'OutbackElectronics/1.0' } }, resolve).on('error', reject);
        });
        res.writeHead(tileRes.statusCode, {
          'Content-Type': tileRes.headers['content-type'] || 'image/png',
          'Cache-Control': 'public, max-age=86400',
          'Access-Control-Allow-Origin': '*',
        });
        tileRes.pipe(res);
      } catch { res.writeHead(502); res.end(); }
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/coverage/reports') {
      json(res, 200, { reports: readCoverage().slice(-3000) });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/coverage/report') {
      if (publicRateLimited(getIp(req), 'coverage')) { json(res, 429, { error: 'rate_limited' }); return true; }
      let b; try { b = await readJson(req); } catch { json(res, 400, { error: 'bad_request' }); return true; }
      const lat = Number(b.lat), lon = Number(b.lon);
      if (!isFinite(lat) || !isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) { json(res, 422, { error: 'bad_coords' }); return true; }
      const carrier = COVERAGE_CARRIERS.includes(b.carrier) ? b.carrier : 'Other';
      const tech = COVERAGE_TECHS.includes(b.tech) ? b.tech : 'None';
      const bars = Math.max(0, Math.min(5, parseInt(b.bars, 10) || 0));
      const note = typeof b.note === 'string' ? b.note.trim().slice(0, 140) : '';
      const reports = readCoverage();
      reports.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), lat: +lat.toFixed(5), lon: +lon.toFixed(5), carrier, tech, bars, note, ts: Date.now() });
      if (reports.length > 20000) reports.splice(0, reports.length - 20000);
      writeCoverage(reports);
      json(res, 200, { ok: true });
      return true;
    }
    return false;
  },
});

// ── Drive (8102), account-gated file storage (drive.db + drive-files/) ─────
const DRIVE_DB = path.join(__dirname, 'drive.db');
const DRIVE_DIR = path.join(__dirname, 'drive-files');
fs.mkdirSync(DRIVE_DIR, { recursive: true });
function readDrive() { try { const d = JSON.parse(fs.readFileSync(DRIVE_DB, 'utf8')); return Array.isArray(d.files) ? d.files : []; } catch { return []; } }
function writeDrive(files) { atomicWriteFile(DRIVE_DB, JSON.stringify({ files })); }
function safeFileName(n) { return String(n || 'file').replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 120) || 'file'; }
function userDirFor(base, id) { const d = path.join(base, String(id).replace(/[^a-zA-Z0-9_-]/g, '_')); fs.mkdirSync(d, { recursive: true }); return d; }
const driveServer = createServiceServer({
  htmlEntry: '/dist/drive.html',
  routes: async (req, res, url) => {
    if (!url.pathname.startsWith('/api/drive')) return false;
    const session = getPortalSession(req);
    if (!session) { json(res, 401, { error: 'login_required' }); return true; }
    if (req.method === 'GET' && url.pathname === '/api/drive/list') {
      const files = readDrive().filter(f => f.userId === session.id).map(({ path: _p, ...m }) => m).sort((a, b) => b.ts - a.ts);
      json(res, 200, { files }); return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/drive/upload') {
      let b; try { b = await readJson(req, 30e6); } catch { json(res, 400, { error: 'bad_request' }); return true; }
      const name = safeFileName(b.name);
      const type = String(b.type || 'application/octet-stream').slice(0, 100);
      const buf = Buffer.from(String(b.dataBase64 || ''), 'base64');
      if (!buf.length) { json(res, 422, { error: 'empty' }); return true; }
      if (buf.length > 20 * 1024 * 1024) { json(res, 413, { error: 'too_large', message: 'Max 20 MB per file.' }); return true; }
      const dir = userDirFor(DRIVE_DIR, session.id);
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const fp = path.join(dir, id + '-' + name);
      fs.writeFileSync(fp, buf);
      const files = readDrive();
      files.push({ id, userId: session.id, name, size: buf.length, type, ts: Date.now(), path: fp });
      writeDrive(files);
      json(res, 200, { ok: true }); return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/drive/file') {
      const f = readDrive().find(x => x.id === url.searchParams.get('id') && x.userId === session.id);
      if (!f || !fs.existsSync(f.path)) { json(res, 404, { error: 'not_found' }); return true; }
      res.writeHead(200, { 'Content-Type': f.type || 'application/octet-stream', 'Content-Disposition': `attachment; filename="${f.name}"`, 'Content-Length': f.size, 'X-Content-Type-Options': 'nosniff' });
      fs.createReadStream(f.path).on('error', () => res.end()).pipe(res); return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/drive/delete') {
      let b; try { b = await readJson(req); } catch { json(res, 400, { error: 'bad_request' }); return true; }
      const files = readDrive(); const i = files.findIndex(x => x.id === b.id && x.userId === session.id);
      if (i < 0) { json(res, 404, { error: 'not_found' }); return true; }
      try { fs.unlinkSync(files[i].path); } catch {}
      files.splice(i, 1); writeDrive(files);
      json(res, 200, { ok: true }); return true;
    }
    return false;
  },
});

// ── Photos (8103), account-gated photo gallery (photos.db + photos-files/) ──
const PHOTOS_DB = path.join(__dirname, 'photos.db');
const PHOTOS_DIR = path.join(__dirname, 'photos-files');
fs.mkdirSync(PHOTOS_DIR, { recursive: true });
function readPhotos() { try { const d = JSON.parse(fs.readFileSync(PHOTOS_DB, 'utf8')); return Array.isArray(d.photos) ? d.photos : []; } catch { return []; } }
function writePhotos(photos) { atomicWriteFile(PHOTOS_DB, JSON.stringify({ photos })); }
const photosServer = createServiceServer({
  htmlEntry: '/dist/photos.html',
  routes: async (req, res, url) => {
    if (!url.pathname.startsWith('/api/photos')) return false;
    const session = getPortalSession(req);
    if (!session) { json(res, 401, { error: 'login_required' }); return true; }
    if (req.method === 'GET' && url.pathname === '/api/photos/list') {
      const photos = readPhotos().filter(p => p.userId === session.id).map(({ path: _p, ...m }) => m).sort((a, b) => b.ts - a.ts);
      json(res, 200, { photos }); return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/photos/upload') {
      let b; try { b = await readJson(req, 25e6); } catch { json(res, 400, { error: 'bad_request' }); return true; }
      const type = String(b.type || '').toLowerCase();
      if (!type.startsWith('image/')) { json(res, 422, { error: 'not_image', message: 'Images only.' }); return true; }
      const buf = Buffer.from(String(b.dataBase64 || ''), 'base64');
      if (!buf.length) { json(res, 422, { error: 'empty' }); return true; }
      if (buf.length > 15 * 1024 * 1024) { json(res, 413, { error: 'too_large', message: 'Max 15 MB per photo.' }); return true; }
      const dir = userDirFor(PHOTOS_DIR, session.id);
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      const ext = (type.split('/')[1] || 'jpg').replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg';
      const fp = path.join(dir, id + '.' + ext);
      fs.writeFileSync(fp, buf);
      const photos = readPhotos();
      photos.push({ id, userId: session.id, name: safeFileName(b.name || ('photo.' + ext)), size: buf.length, type, ts: Date.now(), path: fp });
      writePhotos(photos);
      json(res, 200, { ok: true }); return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/photos/file') {
      const p = readPhotos().find(x => x.id === url.searchParams.get('id') && x.userId === session.id);
      if (!p || !fs.existsSync(p.path)) { json(res, 404, { error: 'not_found' }); return true; }
      res.writeHead(200, { 'Content-Type': p.type || 'image/jpeg', 'Content-Length': p.size, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
      fs.createReadStream(p.path).on('error', () => res.end()).pipe(res); return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/photos/delete') {
      let b; try { b = await readJson(req); } catch { json(res, 400, { error: 'bad_request' }); return true; }
      const photos = readPhotos(); const i = photos.findIndex(x => x.id === b.id && x.userId === session.id);
      if (i < 0) { json(res, 404, { error: 'not_found' }); return true; }
      try { fs.unlinkSync(photos[i].path); } catch {}
      photos.splice(i, 1); writePhotos(photos);
      json(res, 200, { ok: true }); return true;
    }
    return false;
  },
});

// ── Swap (8111), community classifieds (swap.db + swap-files/) ─────────────
const SWAP_DB = path.join(__dirname, 'swap.db');
const SWAP_DIR = path.join(__dirname, 'swap-files');
fs.mkdirSync(SWAP_DIR, { recursive: true });
function readSwap() { try { const d = JSON.parse(fs.readFileSync(SWAP_DB, 'utf8')); return Array.isArray(d.listings) ? d.listings : []; } catch { return []; } }
function writeSwap(listings) { atomicWriteFile(SWAP_DB, JSON.stringify({ listings })); }
const SWAP_CATS = ['For Sale', 'Wanted', 'Free', 'Swap/Trade', 'Services'];
const swapServer = createServiceServer({
  htmlEntry: '/dist/swap.html',
  routes: async (req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/api/swap/listings') {
      const cat = url.searchParams.get('cat');
      let list = readSwap().slice().sort((a, b) => b.ts - a.ts);
      if (cat && SWAP_CATS.includes(cat)) list = list.filter(l => l.category === cat);
      const session = getPortalSession(req);
      const mine = session ? session.id : null;
      json(res, 200, {
        categories: SWAP_CATS,
        listings: list.slice(0, 500).map(l => ({ id: l.id, title: l.title, desc: l.desc, price: l.price, category: l.category, location: l.location, contact: l.contact, sellerName: l.sellerName, hasImage: !!l.imageId, ts: l.ts, own: l.userId === mine })),
      });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/swap/image') {
      const l = readSwap().find(x => x.id === url.searchParams.get('id'));
      if (!l || !l.imagePath || !fs.existsSync(l.imagePath)) { json(res, 404, { error: 'not_found' }); return true; }
      res.writeHead(200, { 'Content-Type': l.imageType || 'image/jpeg', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
      fs.createReadStream(l.imagePath).on('error', () => res.end()).pipe(res); return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/swap/post') {
      const session = getPortalSession(req);
      if (!session) { json(res, 401, { error: 'login_required' }); return true; }
      if (publicRateLimited(getIp(req), 'swap_post')) { json(res, 429, { error: 'rate_limited' }); return true; }
      let b; try { b = await readJson(req, 12e6); } catch { json(res, 400, { error: 'bad_request' }); return true; }
      const title = String(b.title || '').trim().slice(0, 100);
      if (!title) { json(res, 422, { error: 'title_required', message: 'A title is required.' }); return true; }
      const category = SWAP_CATS.includes(b.category) ? b.category : 'For Sale';
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      let imageId = null, imagePath = null, imageType = null;
      if (b.imageBase64 && typeof b.imageType === 'string' && b.imageType.toLowerCase().startsWith('image/')) {
        const buf = Buffer.from(String(b.imageBase64), 'base64');
        if (buf.length && buf.length <= 8 * 1024 * 1024) {
          imageType = b.imageType.toLowerCase();
          const ext = (imageType.split('/')[1] || 'jpg').replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg';
          imagePath = path.join(SWAP_DIR, id + '.' + ext);
          fs.writeFileSync(imagePath, buf); imageId = id;
        }
      }
      const listings = readSwap();
      listings.push({ id, userId: session.id, sellerName: session.displayName || session.username, title, desc: String(b.desc || '').trim().slice(0, 2000), price: String(b.price || '').trim().slice(0, 40), category, location: String(b.location || '').trim().slice(0, 80), contact: String(b.contact || '').trim().slice(0, 120), imageId, imagePath, imageType, ts: Date.now() });
      if (listings.length > 5000) listings.splice(0, listings.length - 5000);
      writeSwap(listings);
      json(res, 200, { ok: true, id }); return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/swap/delete') {
      const session = getPortalSession(req);
      if (!session) { json(res, 401, { error: 'login_required' }); return true; }
      let b; try { b = await readJson(req); } catch { json(res, 400, { error: 'bad_request' }); return true; }
      const listings = readSwap(); const i = listings.findIndex(x => x.id === b.id && x.userId === session.id);
      if (i < 0) { json(res, 404, { error: 'not_found' }); return true; }
      if (listings[i].imagePath) { try { fs.unlinkSync(listings[i].imagePath); } catch {} }
      listings.splice(i, 1); writeSwap(listings);
      json(res, 200, { ok: true }); return true;
    }
    return false;
  },
});

// ── Beacon (8108), safety check-ins; emails a contact on a missed check-in ─
const BEACON_DB = path.join(__dirname, 'beacon.db');
function readBeacons() { try { const d = JSON.parse(fs.readFileSync(BEACON_DB, 'utf8')); return (d && d.beacons) || {}; } catch { return {}; } }
function writeBeacons(beacons) { atomicWriteFile(BEACON_DB, JSON.stringify({ beacons })); }
const beaconEsc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function beaconView(b) {
  if (!b || !b.active) return { active: false };
  const dueAt = b.lastCheckIn + b.intervalHours * 3600000;
  return { active: true, intervalHours: b.intervalHours, contactName: b.contactName, contactEmail: b.contactEmail, message: b.message, lastCheckIn: b.lastCheckIn, dueAt, overdue: Date.now() > dueAt };
}
const beaconServer = createServiceServer({
  htmlEntry: '/dist/beacon.html',
  routes: async (req, res, url) => {
    if (!url.pathname.startsWith('/api/beacon')) return false;
    const session = getPortalSession(req);
    if (!session) { json(res, 401, { error: 'login_required' }); return true; }
    const beacons = readBeacons();
    if (req.method === 'GET' && url.pathname === '/api/beacon/status') { json(res, 200, beaconView(beacons[session.id])); return true; }
    if (req.method === 'POST' && url.pathname === '/api/beacon/setup') {
      let b; try { b = await readJson(req); } catch { json(res, 400, { error: 'bad_request' }); return true; }
      const intervalHours = Math.max(1, Math.min(168, parseInt(b.intervalHours, 10) || 24));
      const contactEmail = String(b.contactEmail || '').trim().slice(0, 120);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) { json(res, 422, { error: 'bad_email', message: 'A valid contact email is required.' }); return true; }
      beacons[session.id] = { userId: session.id, userName: session.displayName || session.username, intervalHours, contactEmail, contactName: String(b.contactName || '').trim().slice(0, 80), message: String(b.message || '').trim().slice(0, 300), active: true, lastCheckIn: Date.now(), alertedAt: 0 };
      writeBeacons(beacons); json(res, 200, beaconView(beacons[session.id])); return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/beacon/checkin') {
      const b = beacons[session.id]; if (!b || !b.active) { json(res, 404, { error: 'no_beacon' }); return true; }
      b.lastCheckIn = Date.now(); b.alertedAt = 0; writeBeacons(beacons); json(res, 200, beaconView(b)); return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/beacon/stop') {
      const b = beacons[session.id]; if (b) { b.active = false; writeBeacons(beacons); } json(res, 200, { active: false }); return true;
    }
    return false;
  },
});
// Overdue checker, emails the nominated contact once per missed cycle
setInterval(() => {
  try {
    const beacons = readBeacons(); let changed = false; const now = Date.now();
    for (const id of Object.keys(beacons)) {
      const b = beacons[id];
      if (!b || !b.active) continue;
      const dueAt = b.lastCheckIn + b.intervalHours * 3600000;
      if (now > dueAt && (!b.alertedAt || b.alertedAt < b.lastCheckIn)) {
        if (b.contactEmail) {
          const hoursLate = Math.round((now - dueAt) / 3600000);
          sendEmail({ to: b.contactEmail, subject: `Missed check-in from ${b.userName || 'a traveller'}`, html: `<p>Hi ${beaconEsc(b.contactName || 'there')},</p><p><b>${beaconEsc(b.userName || 'A traveller')}</b> set up an ${escHtml(shopName())} safety beacon and has missed a scheduled check-in, it was due ${new Date(dueAt).toLocaleString('en-AU')} (about ${hoursLate}h ago).</p>${b.message ? `<p>Their note: "${beaconEsc(b.message)}"</p>` : ''}<p>This is an automated safety alert. Please try to reach them, and contact emergency services (000) if you're concerned.</p>` }).catch(() => {});
        }
        b.alertedAt = now; changed = true;
      }
    }
    if (changed) writeBeacons(beacons);
  } catch {}
}, 5 * 60 * 1000);

// ── Radio (8110), continuous server-side broadcast from radio-media/ ────────
// One shared timeline streamed to all listeners (audio-only; tune in/out but no
// pause or skip). Drop .mp3 files into radio-media/. Paced to a CBR estimate.
// Media folder is configurable, point RADIO_MEDIA_DIR at any library
// (e.g. /home/daniel/Music). Defaults to radio-media/ in the project root.
const RADIO_DIR = process.env.RADIO_MEDIA_DIR || path.join(__dirname, 'radio-media');
try { fs.mkdirSync(RADIO_DIR, { recursive: true }); } catch {}
const RADIO_BYTES_PER_SEC = Math.max(4000, Math.round((parseInt(process.env.RADIO_BITRATE_KBPS, 10) || 128) * 125));
let _radioPlaylist = [], _radioIdx = -1, _radioTrack = null, _radioArtist = null, _radioBuf = null, _radioPos = 0;
// Real byte rate of the track currently on air. We stream the raw file bytes,
// so the correct pace is fileBytes / trackDurationSeconds, exact for CBR and
// VBR alike. Falls back to the fixed estimate when a file can't be parsed.
// Pacing off the fixed estimate (e.g. 128 kbps) underfeeds higher-bitrate files,
// which drains the browser buffer and causes the once-per-second rebuffer glitch
// (and, because each listener stalls independently, multi-device drift).
let _radioByteRate = RADIO_BYTES_PER_SEC;
// Decode the true duration of an MP3 by walking its frame headers. Returns
// seconds, or null if no valid frames are found. Skips a leading ID3v2 tag.
function mp3Duration(buf) {
  let i = 0;
  if (buf.length >= 10 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    i = 10 + (((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f));
  }
  // bitrate tables (kbps) indexed by layer: 3=Layer1, 2=Layer2, 1=Layer3
  const brV1 = { 3: [0,32,64,96,128,160,192,224,256,288,320,352,384,416,448],
                 2: [0,32,48,56,64,80,96,112,128,160,192,224,256,320,384],
                 1: [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] };
  const brV2 = { 3: [0,32,48,56,64,80,96,112,128,144,160,176,192,224,256],
                 2: [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160],
                 1: [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160] };
  const srTab = { 3: [44100,48000,32000], 2: [22050,24000,16000], 0: [11025,12000,8000] };
  let dur = 0, frames = 0;
  const limit = buf.length - 4;
  while (i < limit) {
    if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) { i++; continue; }
    const ver = (buf[i + 1] >> 3) & 3;   // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
    const layer = (buf[i + 1] >> 1) & 3; // 3=Layer1, 2=Layer2, 1=Layer3
    if (ver === 1 || layer === 0) { i++; continue; }
    const brIdx = (buf[i + 2] >> 4) & 0xf;
    const srIdx = (buf[i + 2] >> 2) & 3;
    const pad = (buf[i + 2] >> 1) & 1;
    if (brIdx === 0 || brIdx === 15 || srIdx === 3) { i++; continue; }
    const kbps = (ver === 3 ? brV1 : brV2)[layer][brIdx];
    const sr = srTab[ver][srIdx];
    if (!kbps || !sr) { i++; continue; }
    const bitrate = kbps * 1000;
    const spf = layer === 3 ? 384 : (layer === 1 && ver !== 3 ? 576 : 1152);
    const frameLen = layer === 3
      ? (Math.floor(12 * bitrate / sr) + pad) * 4
      : Math.floor((spf / 8) * bitrate / sr) + pad;
    if (frameLen < 4) { i++; continue; }
    dur += spf / sr;
    frames++;
    i += frameLen;
  }
  return frames > 2 ? dur : null;
}
const _radioListeners = new Set();
// Rolling preload buffer, last ~15 s of audio sent to new listeners as an
// immediate burst so the browser fills its playback buffer before real-time
// pacing takes over. Held in seconds and sized against the current byte rate.
const RADIO_PRELOAD_SECONDS = 15;
let RADIO_PRELOAD_MAX = RADIO_BYTES_PER_SEC * RADIO_PRELOAD_SECONDS;
const _radioPreloadChunks = [];
let _radioPreloadSize = 0;
function radioPreloadAppend(chunk) {
  _radioPreloadChunks.push(chunk);
  _radioPreloadSize += chunk.length;
  while (_radioPreloadSize > RADIO_PRELOAD_MAX && _radioPreloadChunks.length) {
    _radioPreloadSize -= _radioPreloadChunks.shift().length;
  }
}
function radioPreloadGet() {
  return _radioPreloadChunks.length ? Buffer.concat(_radioPreloadChunks) : null;
}
// Extract TPE1 (artist) from an ID3v2 tag. Returns a string or null.
function id3Artist(buf) {
  if (!buf || buf.length < 10) return null;
  if (buf[0] !== 0x49 || buf[1] !== 0x44 || buf[2] !== 0x33) return null;
  const ver = buf[3];
  const tagEnd = 10 + (((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f));
  let pos = 10;
  while (pos + 10 <= tagEnd && pos + 10 <= buf.length) {
    const id = buf.toString('latin1', pos, pos + 4);
    const sz = ver >= 4
      ? (((buf[pos+4] & 0x7f) << 21) | ((buf[pos+5] & 0x7f) << 14) | ((buf[pos+6] & 0x7f) << 7) | (buf[pos+7] & 0x7f))
      : buf.readUInt32BE(pos + 4);
    if (sz <= 0 || sz > 1024 * 1024 || pos + 10 + sz > buf.length) break;
    if (id === 'TPE1' && sz > 1) {
      const enc = buf[pos + 10];
      const raw = buf.slice(pos + 11, pos + 10 + sz);
      try {
        const s = (enc === 1 || enc === 2) ? raw.toString('utf16le') : raw.toString('utf8');
        return s.replace(/\0.*$/, '').trim() || null;
      } catch { return null; }
    }
    pos += 10 + sz;
  }
  return null;
}
// Walk radio-media/ recursively, each subfolder is an album. Playlist entries
// are relative paths (e.g. "Heimsöknin/01-track.mp3"), sorted so albums group
// and tracks play in order within each.
function radioScan() {
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(abs, r);
      else if (/\.mp3$/i.test(e.name)) out.push(r);
    }
  };
  walk(RADIO_DIR, '');
  out.sort((a, b) => a.localeCompare(b));
  _radioPlaylist = out;
}
radioScan();
function radioLoadNext() {
  if (!_radioPlaylist.length) radioScan();
  if (!_radioPlaylist.length) { _radioBuf = null; _radioTrack = null; return; }
  _radioIdx = (_radioIdx + 1) % _radioPlaylist.length;
  if (_radioIdx === 0) radioScan();
  _radioTrack = _radioPlaylist[_radioIdx] || null;
  try { _radioBuf = _radioTrack ? fs.readFileSync(path.join(RADIO_DIR, _radioTrack)) : null; _radioPos = 0; } catch { _radioBuf = null; }
  // Extract artist from ID3 tag before stripping it, then strip the tag.
  // The tag carries metadata and often hundreds of KB of embedded cover art
  // non-audio bytes the browser plays as silence, producing a gap at every track change.
  _radioArtist = id3Artist(_radioBuf);
  if (_radioBuf && _radioBuf.length >= 10 && _radioBuf[0] === 0x49 && _radioBuf[1] === 0x44 && _radioBuf[2] === 0x33) {
    const tagSize = 10 + (((_radioBuf[6] & 0x7f) << 21) | ((_radioBuf[7] & 0x7f) << 14) | ((_radioBuf[8] & 0x7f) << 7) | (_radioBuf[9] & 0x7f));
    if (tagSize > 0 && tagSize < _radioBuf.length) _radioBuf = _radioBuf.slice(tagSize);
  }
  // Strip a leading Xing/Info/VBRI header frame. It's a silent frame that only
  // declares the track's total length. In a concatenated live stream the browser
  // honours that length and fires `ended` at the end of the track, stopping
  // playback so the listener has to manually re-tune. Dropping it makes every
  // track look like part of one endless stream that never "ends".
  if (_radioBuf) {
    let p = 0;
    while (p < _radioBuf.length - 4 && !(_radioBuf[p] === 0xff && (_radioBuf[p + 1] & 0xe0) === 0xe0)) p++;
    if (p < _radioBuf.length - 4) {
      const ver = (_radioBuf[p + 1] >> 3) & 3;   // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
      const layer = (_radioBuf[p + 1] >> 1) & 3; // 1=Layer3 (where Xing lives)
      const brIdx = (_radioBuf[p + 2] >> 4) & 0xf;
      const srIdx = (_radioBuf[p + 2] >> 2) & 3;
      const pad = (_radioBuf[p + 2] >> 1) & 1;
      if (ver !== 1 && layer === 1 && brIdx !== 0 && brIdx !== 15 && srIdx !== 3) {
        const brV1 = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320];
        const brV2 = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
        const srTab = { 3: [44100,48000,32000], 2: [22050,24000,16000], 0: [11025,12000,8000] };
        const kbps = (ver === 3 ? brV1 : brV2)[brIdx];
        const sr = srTab[ver][srIdx];
        const spf = ver === 3 ? 1152 : 576;
        const frameLen = Math.floor((spf / 8) * kbps * 1000 / sr) + pad;
        if (frameLen > 4 && p + frameLen <= _radioBuf.length) {
          const head = _radioBuf.toString('latin1', p + 4, p + Math.min(frameLen, 64));
          if (head.includes('Xing') || head.includes('Info') || head.includes('VBRI')) {
            _radioBuf = _radioBuf.slice(p + frameLen);
          }
        }
      }
    }
  }
  // Pace this track at its real byte rate so the stream matches playback speed
  // regardless of the encode (CBR/VBR, any bitrate).
  if (_radioBuf) {
    const dur = mp3Duration(_radioBuf);
    _radioByteRate = dur && dur > 0 ? Math.max(4000, Math.round(_radioBuf.length / dur)) : RADIO_BYTES_PER_SEC;
    RADIO_PRELOAD_MAX = _radioByteRate * RADIO_PRELOAD_SECONDS;
  }
}
// Start the broadcast immediately at server start from a random playlist position
// so restarts don't always land on track 1, and the preload warms up straight away.
if (_radioPlaylist.length) {
  _radioIdx = Math.floor(Math.random() * _radioPlaylist.length) - 1;
  radioLoadNext();
  // Seed the preload buffer with ~30 s from mid-track so the very first
  // listener gets a burst even if they connect within seconds of startup.
  if (_radioBuf) {
    const seedStart = Math.floor(_radioBuf.length * 0.4);
    const seedEnd = Math.min(seedStart + _radioByteRate * RADIO_PRELOAD_SECONDS, _radioBuf.length);
    radioPreloadAppend(_radioBuf.slice(seedStart, seedEnd));
    _radioPos = seedEnd < _radioBuf.length ? seedEnd : _radioBuf.length;
  }
}
// Clock ticks 24/7 regardless of listeners.
// Sends one tick's worth of audio every tick at the track's real byte rate using
// a drift-compensating setTimeout so accumulated jitter never causes the
// 1-per-second glitch that setInterval produces. A small headroom keeps the
// browser buffer topped up without letting it grow unbounded.
const RADIO_TICK_MS = 1000;
let _radioNextTick = Date.now();
function radioTick() {
  if (!_radioBuf) { radioLoadNext(); }
  if (_radioBuf) {
    const chunkBytes = Math.round(_radioByteRate * 1.02 * (RADIO_TICK_MS / 1000));
    const end = Math.min(_radioPos + chunkBytes, _radioBuf.length);
    const chunk = _radioBuf.slice(_radioPos, end);
    _radioPos = end;
    radioPreloadAppend(chunk);
    if (_radioListeners.size) {
      for (const res of _radioListeners) { try { res.write(chunk); } catch { _radioListeners.delete(res); } }
    }
    if (_radioPos >= _radioBuf.length) radioLoadNext();
  }
  _radioNextTick += RADIO_TICK_MS;
  setTimeout(radioTick, Math.max(0, _radioNextTick - Date.now()));
}
_radioNextTick = Date.now();
setTimeout(radioTick, 0);
const radioServer = createServiceServer({
  htmlEntry: '/dist/radio.html',
  routes: async (req, res, url) => {
    if (req.method === 'GET' && url.pathname === '/api/radio/nowplaying') {
      const rel = _radioTrack || '';
      const slash = rel.lastIndexOf('/');
      const album = slash >= 0 ? rel.slice(0, slash).split('/').pop() : null;
      const file = slash >= 0 ? rel.slice(slash + 1) : rel;
      const title = file ? file.replace(/\.mp3$/i, '').replace(/^\d+[-_ ]*/, '').replace(/[_-]+/g, ' ').trim() : null;
      json(res, 200, { onAir: _radioPlaylist.length > 0, track: title, album: album || null, artist: _radioArtist || null, count: _radioPlaylist.length, listeners: _radioListeners.size });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/stream') {
      if (!_radioPlaylist.length) radioScan();
      if (!_radioPlaylist.length) { json(res, 503, { error: 'off_air' }); return true; }
      if (!_radioBuf) radioLoadNext();
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-cache, no-store', 'Pragma': 'no-cache', 'Connection': 'keep-alive' });
      // Burst ~30 s of audio immediately so the browser fills its buffer before
      // real-time pacing starts. Fall back to reading ahead in the current track
      // if the preload buffer hasn't warmed up yet (e.g. very first connection).
      const preload = radioPreloadGet();
      if (preload) {
        res.write(preload);
      } else if (_radioBuf) {
        const ahead = Math.min(_radioPos + _radioByteRate * RADIO_PRELOAD_SECONDS, _radioBuf.length);
        res.write(_radioBuf.slice(_radioPos, ahead));
      }
      _radioListeners.add(res);
      req.on('close', () => { _radioListeners.delete(res); });
      return true; // keep the connection open for streaming
    }
    return false;
  },
});

startServer(mainServer,   MAIN_PORT,   'main  ');
startServer(discourseRedirectServer, DISCOURSE_REDIRECT_PORT, 'redirect');
startServer(adminServer,  ADMIN_PORT,  'admin ');
startServer(portalServer, PORTAL_PORT, 'portal');
startServer(gamesServer,  GAMES_PORT,  'games ');
startServer(toolsServer,  TOOLS_PORT,  'tools ');
startServer(weatherServer, WEATHER_PORT, 'weather');
startServer(aiGatewayServer, AI_GATEWAY_PORT, 'ai    ');
startServer(hubServer,    HUB_PORT,    'hub   ');
startServer(solarServer,  SOLAR_PORT,  'solar ');
startServer(skyServer,    SKY_PORT,    'sky   ');
startServer(fireServer,   FIRE_PORT,   'fire  ');
startServer(mapsServer,   MAPS_PORT,   'maps  ');
startServer(coverageServer, COVERAGE_PORT, 'cover ');
startServer(driveServer,  DRIVE_PORT,  'drive ');
startServer(photosServer, PHOTOS_PORT, 'photos');
startServer(swapServer,   SWAP_PORT,   'swap  ');
startServer(beaconServer, BEACON_PORT, 'beacon');
startServer(radioServer,  RADIO_PORT,  'radio ');
