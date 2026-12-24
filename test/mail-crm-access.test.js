/**
 * Доступ админки школы к панели: ключи и ответы только на чтение.
 *
 *   — без ключа и с чужим ключом 401, с отозванным 403, в базе нет открытого ключа;
 *   — сводка считает состояния, базы, происхождение и подписки по сайтам;
 *   — список контактов фильтрует по адресу, состоянию, происхождению и базе,
 *     отдаёт сайт и письма рассылок, но не имена;
 *   — статусы пачкой: неизвестный адрес — null, больше 200 — 400;
 *   — ключи выпускает и отзывает только владелец;
 *   — ключ с областью видит только свои проекты, чужой — 403.
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'smm-crmaccess-'));
process.env.DB_PATH = join(dir, 'test.db');
process.env.SECRET_KEY_PATH = join(dir, 'test.key');
process.env.MAIL_MEDIA_DIR = join(dir, 'mail-media');
process.env.UPLOAD_DIR = join(dir, 'uploads');

const express = (await import('express')).default;
const { db } = await import('../src/db.js');
const staff = await import('../src/staff.js');
const { setSetting } = staff;
const store = await import('../src/mail/store.js');
const feed = await import('../src/mail/crm-feed.js');
const access = await import('../src/mail/crm-access.js');
const { resetAll } = await import('../src/ratelimit.js');

let server;
let base;
let role = 'owner';
let pid;
let ownerId;

async function call(path, { key, method = 'GET', body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(key ? { 'x-integration-key': key } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  pid = db.prepare("SELECT id FROM projects WHERE slug = 'education'").get().id;
  ownerId = staff.create({ name: 'Владелец', role: 'owner' }).id;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: ownerId, role };
    next();
  });
  const requireAccess = () => (_req, _res, next) => next();
  access.mountCrmAccess(app, { requireAccess });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;

  // Форма сайта: база «Подписка с сайта» и запись подписки.
  const form = store.createList(pid, { name: 'Подписка с сайта', consentBasis: 'form' });
  setSetting(`mail_signup_list_${pid}`, String(form.id));
  const ivan = store.upsertContact(pid, 'ivan@example.com', 'Іван').id;
  store.addMembership(form.id, ivan);
  db.prepare(
    "INSERT INTO mail_signups (project_id, email, token_hash, status, site, contact_id, created_at) VALUES (?, 'ivan@example.com', 't1', 'subscribed', 'python.mycomputer.education', ?, ?)"
  ).run(pid, ivan, new Date().toISOString());

  // Лента CRM.
  db.exec('BEGIN');
  feed.applyItem({
    seq: 1,
    email: 'olena@example.com',
    consent: { at: '2026-09-14T10:00:00Z', version: 'thankyou-2026-09-uk', source: 'thank_you' },
    person: { kind: 'lead', id: 7, childName: 'Оля', status: 'new', course: 'python', site: 'roblox.mycomputer.education', lang: 'uk' },
  });
  db.exec('COMMIT');

  // Загрузка файлом и отписавшийся.
  const imported = store.createList(pid, { name: 'Выпускники', consentBasis: 'client' });
  const importId = Number(
    db.prepare("INSERT INTO mail_imports (project_id, list_id, source_name, format, status) VALUES (?, ?, 'a.csv', 'csv', 'done')").run(pid, imported.id).lastInsertRowid
  );
  const petro = store.upsertContact(pid, 'petro@example.com', 'Петро').id;
  store.addMembership(imported.id, petro, { importId });
  store.selfUnsubscribe(petro, pid, { source: 'page' });

  // Письмо рассылки Ивану.
  const sender = Number(db.prepare("INSERT INTO mail_senders (email, kind) VALUES ('box@gmail.com', 'gmail')").run().lastInsertRowid);
  const campaign = Number(db.prepare("INSERT INTO mail_campaigns (project_id, title) VALUES (?, 'Осінь')").run(pid).lastInsertRowid);
  db.prepare("INSERT INTO mail_sends (campaign_id, sender_id, contact_id, email, status, sent_at) VALUES (?, ?, ?, 'ivan@example.com', 'sent', '2026-09-14T11:00:00Z')").run(campaign, sender, ivan);
});

after(() => {
  server?.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Временный каталог подчистит система.
  }
});

test('ключ: без него и чужой — 401, выпущенный работает, в базе только хеш, отозванный — 403', async () => {
  resetAll();
  assert.equal((await call('/api/integration/crm/projects')).status, 401);
  assert.equal((await call('/api/integration/crm/projects', { key: 'smmk_wrong' })).status, 401);

  const issued = await call('/api/settings/crm-access', { method: 'POST', body: { name: 'Админка школы' } });
  assert.equal(issued.status, 200);
  const key = issued.body.key;
  assert.match(key, /^smmk_/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM crm_access_keys WHERE key_hash = ?').get(key).n, 0, 'открытого ключа в базе нет');

  const projects = await call('/api/integration/crm/projects', { key });
  assert.equal(projects.status, 200);
  assert.ok(projects.body.projects.some((p) => p.slug === 'education' && p.title));
  assert.ok(access.listKeys()[0].lastUsedAt, 'видно последнее использование');

  await call(`/api/settings/crm-access/${issued.body.item.id}/revoke`, { method: 'POST' });
  assert.equal((await call('/api/integration/crm/projects', { key })).status, 403);
});

test('ключи выпускает только владелец', async () => {
  role = 'smm';
  assert.equal((await call('/api/settings/crm-access', { method: 'POST', body: {} })).status, 403);
  assert.equal((await call('/api/settings/crm-access')).status, 403);
  role = 'owner';
});

test('сводка, список контактов и статусы', async () => {
  resetAll();
  const { key } = access.issueKey('Админка');
  assert.equal((await call('/api/integration/crm/summary?project=nope', { key })).status, 400);

  const s = (await call('/api/integration/crm/summary?project=education', { key })).body;
  assert.equal(s.project, 'education');
  assert.deepEqual(
    { contacts: s.totals.contacts, active: s.totals.active, unsubscribed: s.totals.unsubscribed },
    { contacts: 3, active: 2, unsubscribed: 1 }
  );
  assert.deepEqual(s.sources.form, { active: 1, total: 1 });
  assert.deepEqual(s.sources.crm_feed, { active: 1, total: 1 });
  assert.deepEqual(s.sources.import, { active: 0, total: 1 });
  assert.deepEqual(s.signupsBySite, [{ site: 'python.mycomputer.education', total: 1, last30: 1 }]);
  assert.ok(s.lists.find((l) => l.name === 'CRM школы — заявки' && l.consentBasis === 'lead' && l.total === 1));

  const all = (await call('/api/integration/crm/contacts?project=education', { key })).body;
  assert.equal(all.total, 3);
  assert.equal(all.pages, 1);
  const ivan = all.contacts.find((c) => c.email === 'ivan@example.com');
  assert.equal(ivan.site, 'python.mycomputer.education');
  assert.equal(ivan.sentCount, 1);
  assert.equal(ivan.lastSentAt, '2026-09-14T11:00:00Z');
  assert.equal(ivan.lists[0].source, 'form');
  assert.equal('name' in ivan, false, 'имён админка не получает');
  const olena = all.contacts.find((c) => c.email === 'olena@example.com');
  assert.equal(olena.site, 'roblox.mycomputer.education');
  assert.equal(olena.lists[0].source, 'crm_feed');
  assert.equal(JSON.stringify(all).includes('Оля'), false, 'колонки баз наружу не уходят');

  const q = async (qs) => (await call(`/api/integration/crm/contacts?project=education&${qs}`, { key })).body;
  assert.deepEqual((await q('q=OLENA')).contacts.map((c) => c.email), ['olena@example.com']);
  assert.deepEqual((await q('status=unsubscribed')).contacts.map((c) => c.email), ['petro@example.com']);
  assert.deepEqual((await q('source=import')).contacts.map((c) => c.email), ['petro@example.com']);
  assert.equal((await q('q=%25')).total, 0, 'знак % в поиске — буква, а не шаблон');
  const paged = await q('perPage=1&page=2');
  assert.equal(paged.pages, 3);
  assert.equal(paged.contacts.length, 1);

  const st = await call('/api/integration/crm/contacts/status', { key, method: 'POST', body: { project: 'education', emails: ['IVAN@example.com', 'nobody@example.com'] } });
  assert.equal(st.status, 200);
  assert.deepEqual(st.body.statuses['nobody@example.com'], null);
  assert.equal(st.body.statuses['ivan@example.com'].status, 'active');
  assert.deepEqual(st.body.statuses['ivan@example.com'].lists, ['Подписка с сайта']);
  const tooMany = Array.from({ length: 201 }, (_, i) => `a${i}@example.com`);
  assert.equal((await call('/api/integration/crm/contacts/status', { key, method: 'POST', body: { project: 'education', emails: tooMany } })).status, 400);
});

test('рассылки для админки: без черновиков, метка, цифры и переходы без адресов', async () => {
  resetAll();
  const { key } = access.issueKey('Админка рассылок');
  const campaign = db.prepare("SELECT id FROM mail_campaigns WHERE title = 'Осінь'").get().id;
  const draft = Number(db.prepare("INSERT INTO mail_campaigns (project_id, title) VALUES (?, 'Черновик')").run(pid).lastInsertRowid);

  let list = (await call('/api/integration/crm/campaigns?project=education', { key })).body;
  assert.equal(list.total, 0, 'черновики не отдаются');

  const blocks = JSON.stringify([{ id: 'b1', type: 'button', text: 'Записатися', href: 'https://mycomputer.education/python' }]);
  db.prepare("UPDATE mail_campaigns SET status = 'done', subject = 'Осінній набір', blocks = ?, started_at = '2026-09-14T09:00:00Z', finished_at = '2026-09-14T09:30:00Z', link_map = ? WHERE id = ?").run(
    blocks,
    JSON.stringify({ 'https://mycomputer.education/python': 'https://smm.example/r/abc123' }),
    campaign
  );
  const link = Number(
    db.prepare("INSERT INTO links (code, project_id, target_url, campaign, mail_campaign_id) VALUES ('abc123', ?, 'https://mycomputer.education/python?utm_source=email&utm_campaign=mail-20260914-c1', 'mail-20260914-c1', ?)").run(pid, campaign).lastInsertRowid
  );
  db.prepare('INSERT INTO link_clicks (link_id) VALUES (?), (?)').run(link, link);
  const ivan = db.prepare("SELECT id FROM mail_contacts WHERE email = 'ivan@example.com'").get().id;
  db.prepare("INSERT INTO mail_events (project_id, campaign_id, contact_id, type, source) VALUES (?, ?, ?, 'unsubscribed', 'page')").run(pid, campaign, ivan);

  list = (await call('/api/integration/crm/campaigns?project=education', { key })).body;
  assert.equal(list.total, 1);
  const item = list.campaigns[0];
  assert.deepEqual(
    { id: item.id, status: item.status, utmCampaign: item.utmCampaign, audience: item.audience, sent: item.sent, unsubscribed: item.unsubscribed, clicks: item.clicks, subject: item.subject },
    { id: campaign, status: 'done', utmCampaign: 'mail-20260914-c1', audience: 1, sent: 1, unsubscribed: 1, clicks: 2, subject: 'Осінній набір' }
  );
  assert.equal('links' in item, false);

  const detail = (await call(`/api/integration/crm/campaigns/${campaign}?project=education`, { key })).body;
  assert.deepEqual(detail.links, [{ label: 'Кнопка «Записатися»', clicks: 2 }]);
  assert.equal(JSON.stringify(detail).includes('utm_source'), false, 'адресов с utm нет');
  assert.equal(JSON.stringify(detail).includes('blocks'), false);

  assert.equal((await call(`/api/integration/crm/campaigns/${draft}?project=education`, { key })).status, 404);
  assert.equal((await call(`/api/integration/crm/campaigns/${campaign}?project=school`, { key })).status, 404, 'чужая школа');
});

test('ключ с областью: видит только свой проект, чужой — 403, список проектов урезан; ключ без области — как раньше', async () => {
  resetAll();
  const scoped = await call('/api/settings/crm-access', { method: 'POST', body: { name: 'Админка магазина', projects: ['school'] } });
  assert.equal(scoped.status, 200);
  assert.deepEqual(scoped.body.item.projects, ['school']);
  const key = scoped.body.key;

  const projects = await call('/api/integration/crm/projects', { key });
  assert.deepEqual(projects.body.projects.map((p) => p.slug), ['school']);

  assert.equal((await call('/api/integration/crm/summary?project=school', { key })).status, 200);
  assert.equal((await call('/api/integration/crm/contacts?project=school', { key })).status, 200);
  assert.equal((await call('/api/integration/crm/campaigns?project=school', { key })).status, 200);
  for (const path of ['summary', 'contacts', 'campaigns', 'campaigns/1']) {
    assert.equal((await call(`/api/integration/crm/${path}?project=education`, { key })).status, 403, path);
  }
  assert.equal((await call('/api/integration/crm/summary?project=nope', { key })).status, 403, 'несуществующий slug — тоже 403, без подсказки');
  const st = await call('/api/integration/crm/contacts/status', { key, method: 'POST', body: { project: 'education', emails: ['ivan@example.com'] } });
  assert.equal(st.status, 403);
  assert.equal(JSON.stringify(st.body).includes('ivan'), false);

  // Ключ без области видит всё, как до 24.12.2026.
  const open = access.issueKey('Админка академии');
  assert.equal(open.item.projects, null);
  assert.ok((await call('/api/integration/crm/projects', { key: open.key })).body.projects.length > 1);
  assert.equal((await call('/api/integration/crm/summary?project=education', { key: open.key })).status, 200);
  assert.equal(access.issueKey('Пустой выбор', null, { projects: [] }).item.projects, null, 'пустой список — все проекты');

  assert.equal((await call('/api/settings/crm-access', { method: 'POST', body: { projects: ['nope'] } })).status, 400, 'неизвестный проект не выпускается');
  const listed = access.listKeys().find((k) => k.name === 'Админка магазина');
  assert.deepEqual(listed.projects, ['school']);
});
