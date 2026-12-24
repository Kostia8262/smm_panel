/**
 * Подписка страницы на приложение (24.12.2026): адрес вебхука подтверждён, а
 * событий нет, пока страница не подписана `POST /{page}/subscribed_apps`.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'smm-sub-'));
process.env.DB_PATH = join(dir, 'test.db');
process.env.SECRET_KEY_PATH = join(dir, 'test.key');
process.env.NODE_ENV = 'test';

const { db } = await import('../src/db.js');
const projects = await import('../src/projects.js');
const sub = await import('../src/bot/subscribe.js');
const fb = await import('../src/oauth/facebook.js');

const PAGE = '1234567890';
let projectId;
let otherId;

before(() => {
  projectId = projects.getProjectBySlug('education').id;
  otherId = projects.getProjectBySlug('school').id;
  projects.saveAccount(projectId, 'facebook', { pageId: PAGE, pageToken: 'tok-secret-fb' }, { quiet: true });
});

function fakeMeta(handler) {
  const calls = [];
  sub.setFetch(async (url, opts) => {
    calls.push({ url, opts });
    const { status = 200, json } = handler(url, opts);
    return { ok: status < 400, status, json: async () => json };
  });
  return calls;
}

test('права входа через Facebook включают подписку страницы, без Messenger', () => {
  assert.ok(fb.FACEBOOK_SCOPES.includes('pages_manage_metadata'));
  assert.ok(!fb.FACEBOOK_SCOPES.includes('pages_messaging'));
});

test('статус: страница без подписок — все поля в missing, токен не в адресе', async () => {
  const calls = fakeMeta(() => ({ json: { data: [] } }));
  const s = await sub.pageSubscription(projectId);
  assert.equal(s.pageId, PAGE);
  assert.deepEqual(s.apps, []);
  assert.deepEqual(s.missing, sub.PAGE_FIELDS);
  assert.ok(calls[0].url.endsWith(`/${PAGE}/subscribed_apps`));
  assert.ok(!calls[0].url.includes('tok-secret-fb'));
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer tok-secret-fb');
});

test('подписка: POST с полями, после — статус без недостающих, в журнале без токена', async () => {
  let subscribed = false;
  const calls = fakeMeta((url, opts) => {
    if (opts.method === 'POST') {
      subscribed = true;
      return { json: { success: true } };
    }
    return { json: { data: subscribed ? [{ id: '9', name: 'MyComputer SMM', subscribed_fields: sub.PAGE_FIELDS }] : [] } };
  });
  const s = await sub.subscribePage(projectId);
  const post = calls.find((c) => c.opts.method === 'POST');
  assert.equal(new URLSearchParams(post.opts.body).get('subscribed_fields'), sub.PAGE_FIELDS.join(','));
  assert.ok(!post.url.includes('tok-secret-fb'));
  assert.deepEqual(s.missing, []);
  assert.equal(s.apps[0].name, 'MyComputer SMM');
  const logs = db.prepare('SELECT message FROM publish_log').all().map((r) => r.message).join('\n');
  assert.match(logs, /подписана на события/);
  assert.ok(!logs.includes('tok-secret-fb'));
});

test('нет права pages_manage_metadata — просим переподключить Facebook', async () => {
  fakeMeta(() => ({ status: 403, json: { error: { code: 200, message: 'Requires pages_manage_metadata' } } }));
  await assert.rejects(sub.subscribePage(projectId), (e) => e instanceof sub.SubscribeError && e.status === 409 && /Переподключите Facebook/.test(e.message));
});

test('поля Messenger без pages_messaging — подписка полем feed, Direct считается подписанным', async () => {
  let fieldsOnPage = [];
  const calls = fakeMeta((url, opts) => {
    if (opts.method === 'POST') {
      const f = new URLSearchParams(opts.body).get('subscribed_fields');
      if (f.includes('messages')) return { status: 403, json: { error: { code: 200, message: 'needs pages_messaging' } } };
      fieldsOnPage = f.split(',');
      return { json: { success: true } };
    }
    return { json: { data: fieldsOnPage.length ? [{ id: '9', name: 'MyComputer SMM', subscribed_fields: fieldsOnPage }] : [] } };
  });
  const s = await sub.subscribePage(projectId);
  assert.equal(calls.filter((c) => c.opts.method === 'POST').length, 2);
  assert.deepEqual(fieldsOnPage, sub.FALLBACK_FIELDS);
  assert.equal(s.subscribed, true);
  const logs = db.prepare('SELECT message FROM publish_log').all().map((r) => r.message).join('\n');
  assert.match(logs, /needs pages_messaging/);
  assert.match(logs, /подписана на события \(feed\)/);
});

test('Meta не ответила — понятная ошибка, а не падение', async () => {
  sub.setFetch(async () => {
    throw new Error('network down');
  });
  await assert.rejects(sub.pageSubscription(projectId), (e) => e instanceof sub.SubscribeError && e.status === 502);
});

test('проект без страницы Facebook — подсказка подключить, запроса в Meta нет', async () => {
  const calls = fakeMeta(() => ({ json: {} }));
  await assert.rejects(sub.subscribePage(otherId), /Подключить через Facebook/);
  assert.equal(calls.length, 0);
  sub.setFetch(null);
});

test('проверка «Спросите как клиент»: ответ воронки виден и при выключенном боте', async () => {
  const dialogs = await import('../src/bot/dialogs.js');
  const r = dialogs.previewReply(projectId, 'Добрый день, сколько стоят курсы? сыну 8 лет', 'direct');
  assert.equal(typeof r, 'object');
  // Реплики воронки на чистой базе есть — ответ про возраст 8, и ничего не записано.
  assert.ok(r.text || r.handoff, 'бот либо отвечает, либо передаёт человеку');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bot_dialogs').get().n, 0);
  const stop = dialogs.previewReply(projectId, 'хочу вернуть деньги', 'direct');
  assert.equal(stop.text, null);
  assert.match(stop.handoff, /стоп-тема/);
});
