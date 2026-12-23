/**
 * Метки рекламы в переписке (23.12.2026): `referral` из вебхука Meta → диалог →
 * utm заявки в CRM, и серверное событие Lead в Meta (business_messaging).
 *
 * Meta и админки школы здесь нет: `fetch` подменён. Id и тексты выдуманные.
 */

import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const dir = mkdtempSync(join(tmpdir(), 'smm-adlabels-'));
process.env.DB_PATH = join(dir, 'test.db');
process.env.SECRET_KEY_PATH = join(dir, 'test.key');
process.env.NODE_ENV = 'test';
delete process.env.META_CAPI_TOKEN;
delete process.env.META_PIXEL_ID;

const { db } = await import('../src/db.js');
const projects = await import('../src/projects.js');
const knowledge = await import('../src/bot/knowledge.js');
const dialogs = await import('../src/bot/dialogs.js');
const send = await import('../src/bot/send.js');
const crm = await import('../src/bot/crm-lead.js');
const capi = await import('../src/bot/meta-capi.js');
const { parseReferral, leadLabels } = await import('../src/bot/referral.js');
const staff = await import('../src/staff.js');
const { encrypt } = await import('../src/secrets.js');

const IG = '17840000000000077';
const PAGE = '100000000000077';
let projectId;
let n = 0;

before(() => {
  projectId = projects.getProjectBySlug('education').id;
  projects.saveAccount(projectId, 'instagram', { userId: IG, pageToken: 'tok-ig' }, { quiet: true });
  projects.saveAccount(projectId, 'facebook', { pageId: PAGE, pageToken: 'tok-fb', appSecret: 's' }, { quiet: true });
  knowledge.saveSettings(projectId, { enabled: true, autoReply: true });
  send.setSender(async () => ({ mid: `m_bot_${++n}` }));
  staff.setSetting('leads_api_url', 'https://crm.test');
  staff.setSetting('crm_leads_write_token', encrypt('tok-manager'));
});

beforeEach(() => {
  db.prepare("UPDATE bot_reply_plans SET status = 'cancelled' WHERE status = 'pending'").run();
  crm.setFetch(null);
  capi.setFetch(null);
  delete process.env.META_CAPI_TOKEN;
  delete process.env.META_PIXEL_ID;
});

let seq = 0;
const T0 = Date.parse('2026-12-23T10:00:00Z');
const at = (sec) => new Date(T0 + sec * 1000);
const AD = { source: 'ADS', type: 'OPEN_THREAD', ad_id: '120211111111110001', ref: 'winter_py', ads_context_data: { ad_title: 'Python для дітей', post_id: '1000_2000' } };

function msg(peer, text, sec, { object = 'instagram', referral = null } = {}) {
  seq += 1;
  const acc = object === 'instagram' ? IG : PAGE;
  const message = { mid: `m_ad_${seq}`, text };
  if (referral) message.referral = referral;
  return { object, entry: [{ id: acc, time: T0 + sec * 1000, messaging: [{ sender: { id: peer }, recipient: { id: acc }, timestamp: T0 + sec * 1000, message }] }] };
}
const dialogOf = (peer) => db.prepare('SELECT * FROM bot_dialogs WHERE peer_id = ?').get(peer);

async function funnel(peer, first, { object = 'instagram', referral = AD, phone = '067 123 45 67' } = {}) {
  dialogs.ingest(msg(peer, first, 0, { object, referral }), { now: at(0) });
  await dialogs.runDue({ now: at(10) });
  dialogs.ingest(msg(peer, 'так', 30, { object }), { now: at(30) });
  await dialogs.runDue({ now: at(40) });
  dialogs.ingest(msg(peer, `Софія, ${phone}`, 60, { object }), { now: at(60) });
  await dialogs.runDue({ now: at(70) });
  await dialogs.settleLeadEvents();
}

test('parseReferral: объявление, ссылка с ref, мусор', () => {
  const r = parseReferral({ message: { referral: AD } });
  assert.deepEqual(r, { source: 'ADS', type: 'OPEN_THREAD', adId: '120211111111110001', ref: 'winter_py', title: 'Python для дітей', postId: '1000_2000' });
  assert.equal(parseReferral({ referral: { source: 'SHORTLINK', ref: 'qr_flyer' } }).ref, 'qr_flyer');
  assert.equal(parseReferral({ postback: { referral: { ref: 'bio' } } }).ref, 'bio');
  // Ссылку с ref собирает кто угодно: кавычки, скобки и переносы — не метка.
  assert.equal(parseReferral({ referral: { ref: 'a"><script>' } }), null);
  assert.equal(parseReferral({ referral: { source: 'SHORTLINK', ad_id: '12; DROP' } }), null);
  const long = parseReferral({ message: { referral: { source: 'ADS', ads_context_data: { ad_title: `x\n\u0000${'я'.repeat(300)}` } } } });
  assert.equal(long.title.length, 150);
  assert.doesNotMatch(long.title, /[\n\u0000]/);
  assert.equal(parseReferral({ message: { text: 'привіт' } }), null);
});

test('из рекламы: метки в диалоге, utm paid в CRM, первое касание не перетирается', async () => {
  const calls = [];
  crm.setFetch(async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    return new Response('{"lead":{"id":9}}', { status: 201 });
  });
  await funnel('ad1', 'Вітаю, доньці 10');
  // Второе объявление позже — источник остаётся первым.
  dialogs.ingest(msg('ad1', 'ще питання', 90, { referral: { ...AD, ad_id: '999' } }), { now: at(90) });
  const d = dialogOf('ad1');
  assert.equal(d.ad_id, '120211111111110001');
  assert.equal(d.ad_title, 'Python для дітей');
  assert.equal(calls.length, 1);
  const b = calls[0];
  assert.equal(b.utm_source, 'instagram');
  assert.equal(b.utm_medium, 'paid');
  assert.equal(b.utm_campaign, 'Python для дітей');
  assert.equal(b.utm_content, '120211111111110001');
  assert.equal(b.utm_term, 'winter_py');
  assert.match(b.notes, /Прийшов з реклами: «Python для дітей», id 120211111111110001/);
  assert.equal(dialogs.openDialog(d.id, projectId).dialog.ad.fromAd, true);
});

test('без рекламы метки прежние; ссылка с ref — кампанией', () => {
  assert.deepEqual(leadLabels({ channel: 'direct' }), { utm_source: 'instagram', utm_medium: 'direct' });
  assert.deepEqual(leadLabels({ channel: 'messenger', ad_ref: 'qr_flyer' }), { utm_source: 'facebook', utm_medium: 'messenger', utm_campaign: 'qr_flyer' });
});

test('отдельное событие referral из Messenger создаёт диалог с меткой, без ответа', async () => {
  const ev = { object: 'page', entry: [{ id: PAGE, time: T0, messaging: [{ sender: { id: 'ref1' }, recipient: { id: PAGE }, timestamp: T0, referral: AD }] }] };
  const stats = dialogs.ingest(ev, { now: at(0) });
  assert.equal(stats.referrals, 1);
  const d = dialogOf('ref1');
  assert.equal(d.channel, 'messenger');
  assert.equal(d.ad_id, '120211111111110001');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM bot_reply_plans WHERE dialog_id = ? AND status = 'pending'").get(d.id).c, 0);
  // Чужой аккаунт — пропуск, диалог не создаётся.
  const foreign = { object: 'page', entry: [{ id: '555', messaging: [{ sender: { id: 'ref2' }, recipient: { id: '555' }, referral: AD }] }] };
  assert.equal(dialogs.ingest(foreign, { now: at(0) }).skipped, 1);
  assert.equal(dialogOf('ref2'), undefined);
});

test('Lead в Meta: без токена выключен, заявка всё равно уходит', async () => {
  crm.setFetch(async () => new Response('{"lead":{"id":10}}', { status: 201 }));
  let meta = 0;
  capi.setFetch(async () => {
    meta += 1;
    return new Response('{}', { status: 200 });
  });
  await funnel('off1', 'Вітаю, сину 9', { phone: '063 000 11 22' });
  assert.equal(dialogOf('off1').lead_status, 'sent');
  assert.equal(meta, 0);
  assert.equal(dialogOf('off1').capi_status, null);
});

test('Lead в Meta: тело business_messaging, телефона нет, токен в теле и не в журнале', async () => {
  process.env.META_PIXEL_ID = '1234567890';
  process.env.META_CAPI_TOKEN = 'secret-capi-token';
  process.env.META_TEST_EVENT_CODE = 'TEST1';
  crm.setFetch(async () => new Response('{"lead":{"id":11}}', { status: 201 }));
  const seen = [];
  capi.setFetch(async (url, opts) => {
    seen.push({ url, body: JSON.parse(opts.body) });
    return new Response('{"events_received":1}', { status: 200 });
  });
  await funnel('capi1', 'Вітаю, доньці 11');
  delete process.env.META_TEST_EVENT_CODE;
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://graph.facebook.com/v23.0/1234567890/events');
  assert.equal(seen[0].body.access_token, 'secret-capi-token');
  const e = seen[0].body.data[0];
  assert.equal(seen[0].body.test_event_code, 'TEST1');
  assert.equal(e.event_name, 'Lead');
  assert.equal(e.action_source, 'business_messaging');
  assert.equal(e.messaging_channel, 'instagram');
  assert.equal(e.user_data.ig_account_id, IG);
  assert.equal(e.user_data.ig_sid, 'capi1');
  assert.equal(e.user_data.ph, undefined);
  const hash = createHash('sha256').update('380671234567').digest('hex');
  assert.doesNotMatch(JSON.stringify(seen[0].body), new RegExp(`0671234567|Софія|${hash}`));
  assert.equal(dialogOf('capi1').capi_status, 'sent');
  const logs = db.prepare("SELECT message FROM publish_log WHERE message LIKE '%Lead%'").all().map((r) => r.message).join('\n');
  assert.doesNotMatch(logs, /secret-capi-token/);
});

test('Lead в Meta: Messenger — page_id/PSID; тот же номер за 30 дней не шлётся; повтор заявки — тоже', async () => {
  process.env.META_PIXEL_ID = '1234567890';
  process.env.META_CAPI_TOKEN = 'tok';
  crm.setFetch(async () => new Response('{"lead":{"id":12}}', { status: 201 }));
  const seen = [];
  capi.setFetch(async (url, opts) => {
    seen.push(JSON.parse(opts.body).data[0]);
    return new Response('{}', { status: 200 });
  });
  await funnel('fb1', 'Вітаю, сину 12', { object: 'page', referral: null, phone: '093 555 44 33' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].messaging_channel, 'messenger');
  assert.equal(seen[0].user_data.page_id, PAGE);
  assert.equal(seen[0].user_data.page_scoped_user_id, 'fb1');
  // Тот же телефон из другого диалога — дубль (номер уже ушёл в capi1/fb1).
  await funnel('fb2', 'Вітаю, сину 12', { object: 'page', referral: null, phone: '+38 093 555 44 33' });
  assert.equal(seen.length, 1);
  assert.equal(dialogOf('fb2').capi_status, 'duplicate');
  // Повторная отправка по тому же диалогу — захват не достаётся.
  assert.equal(await capi.sendLeadEvent(dialogOf('fb1')), 'taken');
});

test('Lead в Meta: ошибка и таймаут не ломают заявку', async () => {
  process.env.META_PIXEL_ID = '1234567890';
  process.env.META_CAPI_TOKEN = 'tok';
  crm.setFetch(async () => new Response('{"lead":{"id":13}}', { status: 201 }));
  capi.setFetch(async () => {
    throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  });
  dialogs.ingest(msg('err1', 'Вітаю, доньці 8', 0), { now: at(0) });
  await dialogs.runDue({ now: at(10) });
  dialogs.ingest(msg('err1', 'так', 30), { now: at(30) });
  await dialogs.runDue({ now: at(40) });
  dialogs.ingest(msg('err1', 'Олег, 050 765 43 21', 60), { now: at(60) });
  await dialogs.runDue({ now: at(70) });
  await dialogs.settleLeadEvents();
  assert.equal(dialogOf('err1').lead_status, 'sent');
  assert.equal(dialogOf('err1').capi_status, 'failed');
});

test('Lead в Meta: FluentFox и мусорный пиксель — не шлём', async () => {
  process.env.META_CAPI_TOKEN = 'tok';
  process.env.META_PIXEL_ID = 'abc';
  assert.equal(await capi.sendLeadEvent({ id: 1, project_id: projectId, phone: '+380501112233' }), 'off');
  process.env.META_PIXEL_ID = '1234567890';
  const ff = projects.getProjectBySlug('fluentfox').id;
  assert.equal(await capi.sendLeadEvent({ id: 1, project_id: ff, phone: '+380501112233' }), 'skipped');
});

test('Lead в Meta: два диалога с одним номером разом — уходит один (аудит Г1)', async () => {
  process.env.META_PIXEL_ID = '1234567890';
  process.env.META_CAPI_TOKEN = 'tok';
  let sent = 0;
  capi.setFetch(async () => {
    sent += 1;
    await new Promise((r) => setTimeout(r, 30));
    return new Response('{}', { status: 200 });
  });
  const mk = (peer) => {
    db.prepare("INSERT INTO bot_dialogs (project_id, channel, account_id, peer_id, phone) VALUES (?, 'direct', ?, ?, '+380991234500')").run(projectId, IG, peer);
    return dialogOf(peer);
  };
  const r = await Promise.all([capi.sendLeadEvent(mk('race1')), capi.sendLeadEvent(mk('race2'))]);
  assert.equal(sent, 1);
  assert.deepEqual(r.sort(), ['duplicate', 'sent']);
});

test('стоп-тема рядом с исключением всё равно отдаёт человеку (аудит С1)', async () => {
  const { chooseReply } = await import('../src/bot/funnel.js');
  const say = (key) => `[${key}]`;
  const dialog = { step: 'start', lang: null, tags: '', reprompted: 0, reminders_sent: 0, child_age: null };
  const ask = (text) => chooseReply({ dialog, text, say, entries: [], settings: { stopExtra: 'страховка' } });
  const r1 = ask('У мене двоє дітей, 8 і 10 років. Є знижка? Бо в минулій школі був обман, я дуже незадоволена');
  assert.match(String(r1.handoff || ''), /стоп-тема/);
  assert.equal(r1.text ?? null, null);
  const r2 = ask('Це відеоуроки чи з живим викладачем? І чи є страховка');
  assert.match(String(r2.handoff || ''), /стоп-тема/);
  const ok = ask('У мене двоє дітей, 8 і 10 років. Є знижка?');
  assert.ok(ok.text);
});

test('Lead в Meta: заявка не записалась в CRM — события нет, после повтора — есть', async () => {
  process.env.META_PIXEL_ID = '1234567890';
  process.env.META_CAPI_TOKEN = 'tok';
  let meta = 0;
  capi.setFetch(async () => {
    meta += 1;
    return new Response('{}', { status: 200 });
  });
  crm.setFetch(async () => new Response('{"error":"boom"}', { status: 500 }));
  await funnel('crmfail', 'Вітаю, доньці 9', { phone: '068 222 33 44' });
  const d = dialogOf('crmfail');
  assert.equal(d.lead_status, 'failed');
  assert.equal(meta, 0);
  assert.equal(d.capi_status, null);
  crm.setFetch(async () => new Response('{"lead":{"id":21}}', { status: 201 }));
  await dialogs.retryLead(d.id, projectId);
  await dialogs.settleLeadEvents();
  assert.equal(dialogOf('crmfail').lead_status, 'sent');
  assert.equal(meta, 1);
  assert.equal(dialogOf('crmfail').capi_status, 'sent');
});
