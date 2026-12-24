/**
 * Подписка страницы проекта на приложение — без неё Meta не шлёт вебхук.
 *
 * Подтверждённый адрес и поля в кабинете приложения — половина дела: события
 * Direct и Messenger приходят, только если сама страница (через неё подключён
 * Instagram) подписана на приложение `POST /{page-id}/subscribed_apps`.
 * 24.12.2026 адрес прошёл проверку, а событий не было ни одного — как раз это.
 *
 * Запрос идёт токеном страницы из карточки Facebook проекта; токен уходит в
 * заголовке, не в адресе, и в журнал не пишется. Нужны права
 * `pages_manage_metadata` (подписка) — без него Meta отвечает ошибкой прав,
 * и панель просит переподключить Facebook.
 */

import { GRAPH_API } from '../platforms/graph.js';
import { credentialsFor } from '../projects.js';
import { log } from '../db.js';

export const PAGE_FIELDS = ['messages', 'messaging_postbacks', 'messaging_referrals'];
const TIMEOUT_MS = 10000;

let fetchImpl = (...a) => fetch(...a);
export function setFetch(fn) {
  fetchImpl = fn || ((...a) => fetch(...a));
}

export class SubscribeError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function pageCreds(projectId) {
  const fb = credentialsFor(projectId, 'facebook');
  const pageId = String(fb.pageId || '').trim();
  if (!/^\d{1,30}$/.test(pageId) || !fb.pageToken) {
    throw new SubscribeError('У проекта не подключена страница Facebook — сначала «Подключить через Facebook» в карточке проекта');
  }
  return { pageId, token: fb.pageToken };
}

async function call(url, { method = 'GET', token, body } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body,
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      const err = data.error || {};
      // 200 — нет права (pages_manage_metadata), 190 — токен недействителен.
      if (err.code === 200 || err.code === 10 || err.code === 190) {
        throw new SubscribeError('Токену страницы не хватает прав. Переподключите Facebook в карточке проекта («Подключить через Facebook») и повторите', 409);
      }
      throw new SubscribeError(`Meta ответила ошибкой: ${String(err.message || res.status).slice(0, 200)}`, 502);
    }
    return data;
  } catch (e) {
    if (e instanceof SubscribeError) throw e;
    throw new SubscribeError('Meta не ответила — попробуйте позже', 502);
  } finally {
    clearTimeout(timer);
  }
}

/** Какие приложения и поля подписаны на страницу проекта. */
export async function pageSubscription(projectId) {
  const { pageId, token } = pageCreds(projectId);
  const data = await call(`${GRAPH_API}/${pageId}/subscribed_apps`, { token });
  const apps = (Array.isArray(data.data) ? data.data : []).map((a) => ({
    id: String(a.id || ''),
    name: String(a.name || '').slice(0, 100),
    fields: Array.isArray(a.subscribed_fields) ? a.subscribed_fields.map(String) : [],
  }));
  const fields = new Set(apps.flatMap((a) => a.fields));
  return { pageId, apps, missing: PAGE_FIELDS.filter((f) => !fields.has(f)) };
}

/** Подписать страницу на приложение токеном страницы. */
export async function subscribePage(projectId) {
  const { pageId, token } = pageCreds(projectId);
  const body = new URLSearchParams({ subscribed_fields: PAGE_FIELDS.join(',') }).toString();
  const data = await call(`${GRAPH_API}/${pageId}/subscribed_apps`, { method: 'POST', token, body });
  if (data.success !== true) throw new SubscribeError('Meta не подтвердила подписку', 502);
  log('info', `бот: страница проекта #${projectId} подписана на события (${PAGE_FIELDS.join(', ')})`);
  return pageSubscription(projectId);
}
