// Lazarus — Живой дашборд (старый). Все доступы хранятся только здесь, на сервере.
// Браузер получает от сервера только данные и только после ввода пароля.
// Репозиторий на GitHub должен быть Private.
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const app = express();
app.use(express.json());

// ---------- ДОСТУПЫ ----------
const BASE          = 'https://lazarus.4logist.com';
const CLIENT_ID     = process.env.LOGIST_CLIENT_ID     || '87E1e516c718ab505aDcb4918Dc1CFdf3890aF2D9afE2026a2Db0Ca4972F52cB1C398C5Bf047Dd1E';
const CLIENT_SECRET = process.env.LOGIST_CLIENT_SECRET || '5bEcDbfB99E43dd7E98fa2cBa58eDD813e9aC780075f726b040239905B949E6a6064CE581667B8CF';
const USERNAME      = process.env.LOGIST_USERNAME      || 'Artjom_H';
const PASSWORD      = process.env.LOGIST_PASSWORD      || 'gakgev-cusVof-6matgu';
const DASH_PASSWORD = process.env.DASHBOARD_PASSWORD   || '5858';   // пароль на сайт

// Google Таблицы (CSV). Видны только серверу.
const SHEET_CSV_URLS = {
  all:     'https://docs.google.com/spreadsheets/d/e/2PACX-1vRGaJ9psIimNc-Zc6_hPIcm2JHaAomf3sfHM2Z6NPqRKr-1N4yV8KY0-vVsNXFmsaZZxn0Cfw96uw2r/pub?gid=688805559&single=true&output=csv',
  nogrohe: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRGaJ9psIimNc-Zc6_hPIcm2JHaAomf3sfHM2Z6NPqRKr-1N4yV8KY0-vVsNXFmsaZZxn0Cfw96uw2r/pub?gid=1446776803&single=true&output=csv',
  grohe:   'https://docs.google.com/spreadsheets/d/e/2PACX-1vRGaJ9psIimNc-Zc6_hPIcm2JHaAomf3sfHM2Z6NPqRKr-1N4yV8KY0-vVsNXFmsaZZxn0Cfw96uw2r/pub?gid=2001779062&single=true&output=csv',
  plan:    'https://docs.google.com/spreadsheets/d/e/2PACX-1vRO65na9Yg8lkkUfMMm4pJKG4jhg-_CgMsFVOXoQVQ9X-OrZtPI2ml5vZkdvGfnE6xICyrsa1UgdSg7/pub?gid=1774379741&single=true&output=csv'
};

// ---------- ПАРОЛЬ НА САЙТ (проверка на сервере, вход запоминается на 30 дней) ----------
const AUTH_TOKEN = crypto.createHash('sha256').update('lazarus-live:' + DASH_PASSWORD).digest('hex');
function isAuthed(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)lz_live=([a-f0-9]+)/);
  return !!m && m[1] === AUTH_TOKEN;
}
app.post('/login', (req, res) => {
  if (String((req.body && req.body.password) || '') !== DASH_PASSWORD) return res.status(401).json({ error: 'Неверный пароль' });
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `lz_live=${AUTH_TOKEN}; Path=/; Max-Age=${30 * 24 * 3600}; HttpOnly; SameSite=Lax${secure}`);
  res.json({ ok: true });
});
app.get('/auth-check', (req, res) => res.json({ ok: isAuthed(req) }));
const needAuth = (req, res, next) => isAuthed(req) ? next() : res.status(401).json({ error: 'auth' });

// ---------- 4LOGIST: токен получает сервер сам ----------
let token = null;
async function getToken() {
  const r = await fetch(`${BASE}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=password&client_id=${encodeURIComponent(CLIENT_ID)}&client_secret=${encodeURIComponent(CLIENT_SECRET)}&username=${encodeURIComponent(USERNAME)}&password=${encodeURIComponent(PASSWORD)}`
  });
  const text = await r.text();
  let d = {}; try { d = JSON.parse(text); } catch (e) {}
  if (!d.access_token) {
    // показываем точную причину от 4logist (неверный ключ, логин или пароль)
    const why = [d.error, d.error_description, d.message].filter(Boolean).join(' — ') || ('ответ ' + r.status + ': ' + text.slice(0, 200));
    console.error('4logist auth failed:', r.status, text.slice(0, 500));
    throw new Error('4logist: не удалось авторизоваться (' + why + ')');
  }
  token = d.access_token;
  return token;
}
// Разрешены только запросы чтения списков: api/orders/list, api/users/list, api/clients/list
app.post('/proxy/api/:entity/list', needAuth, async (req, res) => {
  if (!['orders', 'users', 'clients'].includes(req.params.entity)) return res.status(403).json({ error: 'forbidden' });
  const url = `${BASE}/api/${req.params.entity}/list`;
  try {
    const call = async () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || await getToken()) }, body: JSON.stringify(req.body || {}) });
    let r = await call();
    if (r.status === 401) { token = null; r = await call(); }
    res.status(r.status).type('application/json').send(await r.text());
  } catch (e) { console.error(e.message); res.status(500).json({ error: e.message }); }
});

// ---------- Google Таблицы ----------
app.get('/proxy-sheet/:sheet', needAuth, async (req, res) => {
  const url = SHEET_CSV_URLS[req.params.sheet];
  if (!url) return res.status(404).json({ error: 'Нет такой таблицы' });
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('Sheet fetch failed: ' + r.status);
    res.type('text/csv; charset=utf-8').send(await r.text());
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Отдаём только страницу. Остальные файлы (server.js и т.д.) наружу не отдаются.
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
