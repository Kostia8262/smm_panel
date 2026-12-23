/**
 * Серверное событие `Lead` в Meta для заявок, собранных ботом в Direct и
 * Messenger (Conversions API для переписки, `action_source: business_messaging`).
 *
 * Зачем: реклама «Написать в Direct» учится на заявках. Сайт школы шлёт `Lead`
 * только по своим формам (и только при согласии на cookie), а заявка из
 * переписки уходит в админку токеном менеджера — Meta о ней не узнаёт.
 *
 * Контракт сети — ~/claude-memory/toolkit/rules/meta-tracking.md:
 *   - пиксель и токен — только из окружения: `META_PIXEL_ID`, `META_CAPI_TOKEN`,
 *     `META_TEST_EVENT_CODE`. Нет токена или пикселя — модуль молча выключен
 *     (одна строка в журнал при первом вызове);
 *   - телефон в Meta не уходит вовсе (security-audit 23.12, С2: политика
 *     описывает CAPI только для форм сайта после согласия на cookie). Событие
 *     склеивается по id собеседника, который Meta сама прислала в вебхуке;
 *     номер нужен только здесь — чтобы не слать дубль;
 *   - одна попытка на диалог (захват условным UPDATE), повтор того же
 *     телефона за 30 дней — не шлём (решение владельца 21.11: дубли не слать);
 *   - заявку никогда не валит: вызывающий не ждёт, таймаут 5 с, ошибка — в журнал.
 *
 * Для каких проектов — `META_CAPI_PROJECTS` (слаги через запятую), по умолчанию
 * сеть школы: education, school, child. У FluentFox свой пиксель.
 */

import { db, log } from '../db.js';
import { getProject } from '../projects.js';

const GRAPH_VERSION = 'v23.0';
const TIMEOUT_MS = 5000;
const DUP_MS = 30 * 24 * 3600 * 1000;
const PIXEL_RE = /^\d{5,30}$/;

let fetchImpl = (...a) => fetch(...a);
export function setFetch(fn) {
  fetchImpl = fn || ((...a) => fetch(...a));
}

export function config(env = process.env) {
  return {
    pixelId: String(env.META_PIXEL_ID || '').trim(),
    token: String(env.META_CAPI_TOKEN || '').trim(),
    testCode: String(env.META_TEST_EVENT_CODE || '').trim(),
    projects: String(env.META_CAPI_PROJECTS || 'education,school,child')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

/** Цифры E.164 без «+»; украинские 0XXXXXXXXX → 380XXXXXXXXX. Мусор — ''. */
export function normalizePhone(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10 && d.startsWith('0')) return `38${d}`;
  if (d.length === 9) return `380${d}`;
  if (d.length < 8 || d.length > 15) return '';
  return d;
}

/**
 * Тело события или null. Id собеседника — то, что Meta сама прислала в вебхуке
 * (IGSID / PSID), по ним она и склеивает событие с перепиской из рекламы.
 */
export function buildEvent(dialog, { now = Date.now(), testCode = '' } = {}) {
  if (!dialog || !dialog.peer_id || !dialog.account_id) return null;
  const ig = dialog.channel === 'direct';
  const userData = ig
    ? { ig_account_id: String(dialog.account_id), ig_sid: String(dialog.peer_id) }
    : { page_id: String(dialog.account_id), page_scoped_user_id: String(dialog.peer_id) };
  const event = {
    event_name: 'Lead',
    event_time: Math.floor(now / 1000),
    event_id: `smm-bot-lead-${dialog.id}`,
    action_source: 'business_messaging',
    messaging_channel: ig ? 'instagram' : 'messenger',
    user_data: userData,
    custom_data: { lead_source: ig ? 'ig_dm' : 'fb_dm' },
  };
  const body = { data: [event] };
  if (testCode) body.test_event_code = testCode;
  return body;
}

/** Тот же номер уже уходил в Meta за 30 дней — из другого диалога. */
function duplicate(dialog, now) {
  const phone = normalizePhone(dialog.phone);
  if (!phone) return false;
  const since = new Date(now - DUP_MS).toISOString();
  const rows = db
    // «sending» тоже: два диалога с одним номером разом слали два Lead (аудит 23.12, Г1).
    .prepare("SELECT phone FROM bot_dialogs WHERE id != ? AND capi_status IN ('sent', 'sending') AND capi_at >= ? AND phone IS NOT NULL")
    .all(dialog.id, since);
  return rows.some((r) => normalizePhone(r.phone) === phone);
}

let warned = false;

/**
 * Отправить `Lead` по диалогу. Вызывать без `await` (fire-and-forget): метод сам
 * ловит все ошибки.
 * @returns {Promise<'sent'|'failed'|'off'|'duplicate'|'skipped'|'taken'>}
 */
export async function sendLeadEvent(dialog, { now = Date.now(), env = process.env } = {}) {
  try {
    const cfg = config(env);
    if (!cfg.token || !PIXEL_RE.test(cfg.pixelId)) {
      if (!warned) {
        warned = true;
        log('info', 'бот: серверное событие Lead в Meta выключено — нет META_PIXEL_ID / META_CAPI_TOKEN');
      }
      return 'off';
    }
    const slug = getProject(dialog.project_id)?.slug;
    if (!cfg.projects.includes(slug)) return 'skipped';
    if (!dialog.phone) return 'skipped';

    // Одна попытка на диалог: условный UPDATE, а не проверка в коде.
    const claimed = db
      .prepare("UPDATE bot_dialogs SET capi_status = 'sending', capi_at = ? WHERE id = ? AND capi_status IS NULL")
      .run(new Date(now).toISOString(), dialog.id);
    if (!claimed.changes) return 'taken';
    const finish = (status) => {
      db.prepare('UPDATE bot_dialogs SET capi_status = ?, capi_at = ? WHERE id = ?').run(status, new Date(now).toISOString(), dialog.id);
      return status;
    };
    if (duplicate(dialog, now)) return finish('duplicate');

    const body = buildEvent(dialog, { now, testCode: cfg.testCode });
    if (!body) return finish('skipped');
    // Токен — в теле, не в адресе: адрес попадает в тексты ошибок и прокси (аудит 23.12, Г2).
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${cfg.pixelId}/events`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, access_token: cfg.token }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // В журнал — код и сообщение Meta, без тела запроса: в нём токен.
      const data = await res.json().catch(() => ({}));
      log('warn', `бот: Meta не приняла Lead по диалогу #${dialog.id} — ${res.status} ${String(data?.error?.message || '').slice(0, 160)}`);
      return finish('failed');
    }
    log('info', `бот: Lead по диалогу #${dialog.id} отправлен в Meta`);
    return finish('sent');
  } catch (err) {
    log('warn', `бот: Lead в Meta не ушёл по диалогу #${dialog?.id} — ${String(err?.name || 'ошибка')}`);
    try {
      db.prepare("UPDATE bot_dialogs SET capi_status = 'failed' WHERE id = ? AND capi_status = 'sending'").run(dialog?.id);
    } catch {
      /* журнал уже есть */
    }
    return 'failed';
  }
}

/** Для тестов: снова предупредить о выключенном модуле. */
export function _resetWarned() {
  warned = false;
}
