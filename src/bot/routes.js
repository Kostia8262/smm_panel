/**
 * Маршруты бота-консультанта. Отдельным модулем: server.js и так на две
 * тысячи строк, а у бота впереди вебхуки, диалоги и «Входящие»
 * (docs/бот.md, §6).
 *
 * Права — две области из `ACCESS` (src/staff.js):
 *   bot          — база знаний: смотреть и наполнять. СММщик это делает
 *                  каждый день, он лучше владельца знает, как спрашивают;
 *   bot_settings — включение бота, автоответ и стоп-темы: это решение о том,
 *                  что уйдёт клиенту без человека, и оно за владельцем.
 */

import express from 'express';
import { db, log } from '../db.js';
import { CHANNELS, CHANNEL_LIST, DECISION, LANGS, LIMITS, SCORE, STOP_TOPICS, TOPIC_HINTS } from './specs.js';
import * as knowledge from './knowledge.js';
import * as materials from './materials.js';
import { ImportError } from './site-import.js';
import { getProject } from '../projects.js';
import * as dialogs from './dialogs.js';
import * as replies from './replies.js';
import * as subscribe from './subscribe.js';

const { BotError } = knowledge;

/**
 * @param {import('express').Express} app
 * @param {{requireAccess: (area: string) => Function, currentProjectId: (req: object) => number|null,
 *   can: (role: string, area: string) => boolean}} deps
 */
/**
 * Запрос, меняющий данные, — только со страницы самой панели.
 *
 * Cookie сессии `SameSite=Lax` не спасает от соседей по сайту: python.,
 * roblox., child.mycomputer.education — тот же «сайт», и POST без тела
 * (`/lead`, `/return`, `/send-draft`) с них проходил (security-audit 17.11,
 * Г1). Браузер к любому POST/PUT/DELETE из fetch прикладывает `Origin` и
 * `Sec-Fetch-Site` — по ним и сверяем. Запрос без обоих заголовков — не
 * браузер (curl, тесты): CSRF через него невозможен, cookie у него нет.
 *
 * Пока только маршруты бота; общий механизм для всей панели — отдельная задача.
 */
export function sameOriginOnly(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const site = req.get('sec-fetch-site');
  if (site && site !== 'same-origin') return res.status(403).json({ error: 'Запрос не со страницы панели' });
  const origin = req.get('origin');
  if (origin) {
    let host = '';
    try {
      host = new URL(origin).host;
    } catch {
      host = '';
    }
    // За OpenLiteSpeed Host может прийти адресом приложения — сверяем и с
    // X-Forwarded-Host, и с публичным адресом панели из .env.
    const own = new Set([req.get('host'), ...(String(req.get('x-forwarded-host') || '').split(',').map((h) => h.trim()))]);
    try {
      if (process.env.PUBLIC_BASE_URL) own.add(new URL(process.env.PUBLIC_BASE_URL).host);
    } catch {
      /* адрес в .env кривой — сверяем по заголовкам */
    }
    if (!host || !own.has(host)) return res.status(403).json({ error: 'Запрос не со страницы панели' });
  }
  next();
}

export function mountBotRoutes(app, { requireAccess, currentProjectId, can }) {
  const router = express.Router();
  router.use(sameOriginOnly);

  /** Verify Token вебхука — ключ, им подтверждается адрес: только владельцу. */
  const visibleSettings = (projectId, req) => {
    const cfg = knowledge.settings(projectId);
    if (!can(req.user.role, 'bot_settings')) delete cfg.verifyToken;
    return cfg;
  };
  const view = requireAccess('bot');
  const manage = requireAccess('bot_settings');

  /** Предметная ошибка — объяснение клиенту; остальное — в журнал. */
  const handle = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      // Сбой сбора с сайта объясняем словами: «сайт не ответил» — это не
      // поломка панели, и владелец должен понять, что чинить.
      if (err instanceof BotError || err instanceof ImportError || err instanceof dialogs.DialogError || err instanceof subscribe.SubscribeError) {
        return res.status(err.status).json({ error: err.message });
      }
      log('error', `бот: сбой на ${req.method} ${req.path}: ${err.message}`);
      res.status(500).json({ error: 'Что-то пошло не так — подробности в журнале' });
    }
  };

  /* Справочник для интерфейса: каналы, языки, пределы, пороги, стоп-темы. */
  router.get('/specs', view, handle(async (_req, res) => {
    res.json({
      channels: CHANNELS,
      channelList: CHANNEL_LIST,
      langs: LANGS,
      limits: LIMITS,
      score: SCORE,
      decisions: DECISION,
      topicHints: TOPIC_HINTS,
      sections: materials.SECTIONS,
      sectionList: materials.SECTION_LIST,
      stopTopics: STOP_TOPICS.map((t) => ({ id: t.id, title: t.title, triggers: t.triggers })),
    });
  }));

  /* Список записей с рубриками и настройками — один запрос на открытие экрана. */
  router.get('/knowledge', view, handle(async (req, res) => {
    const projectId = currentProjectId(req);
    res.json({
      entries: knowledge.list(projectId, {
        archived: req.query.archived === '1',
        // `__none__` — записи без рубрики; пустая строка значит «все».
        topic: req.query.topic || '',
        search: req.query.search || '',
      }),
      topics: knowledge.topics(projectId),
      settings: visibleSettings(projectId, req),
      canManage: can(req.user.role, 'bot_settings'),
    });
  }));

  router.post('/knowledge', view, handle(async (req, res) => {
    const projectId = currentProjectId(req);
    const entry = knowledge.create(projectId, req.body || {});
    res.json({ entry, weak: knowledge.weakTriggers(entry) });
  }));

  router.put('/knowledge/:id', view, handle(async (req, res) => {
    // Проект обязателен: без него правка по id из открытой «Школы дизайну»
    // подменяла ответ академии (проверка 19.10).
    const entry = knowledge.update(Number(req.params.id), req.body || {}, currentProjectId(req));
    res.json({ entry, weak: knowledge.weakTriggers(entry) });
  }));

  // «Удалить» здесь — в архив: настоящего DELETE у базы знаний нет.
  router.post('/knowledge/:id/archive', view, handle(async (req, res) => {
    res.json({ entry: knowledge.setArchived(Number(req.params.id), req.body?.archived !== false, currentProjectId(req)) });
  }));

  /**
   * Проверка вопроса: что бот ответит, с каким счётом и почему.
   *
   * Главный инструмент наполнения базы. Без него «ответ записан» и «бот его
   * находит» — разные вещи, и расходятся они молча.
   */
  router.post('/try', view, handle(async (req, res) => {
    const projectId = currentProjectId(req);
    const text = String(req.body?.text || '').trim();
    if (!text) throw new BotError('Напишите вопрос так, как его пишет клиент');
    const channel = String(req.body?.channel || 'direct');
    if (!CHANNELS[channel]) throw new BotError('Неизвестный канал');
    const result = knowledge.tryQuestion(projectId, text, { channel });
    // Ответа нет или он неуверенный — показываем, в каких материалах искать:
    // из них делается ответ одной кнопкой.
    result.materials = result.decision === 'answer' ? [] : materials.relevant(projectId, text);
    // Настоящий ответ бота — по воронке, как в переписке; показывается и
    // при выключенном боте, с пометкой, что ничего не ушло.
    result.botReply = dialogs.previewReply(projectId, text, channel);
    res.json(result);
  }));

  /* ------------------------------ материалы ------------------------------ */

  router.get('/materials', view, handle(async (req, res) => {
    const projectId = currentProjectId(req);
    const cfg = knowledge.settings(projectId);
    res.json({
      materials: materials.list(projectId, {
        archived: req.query.archived === '1',
        section: req.query.section || '',
        search: req.query.search || '',
      }),
      sections: materials.sections(projectId),
      siteUrl: materials.siteUrlFor(getProject(projectId), cfg),
      canManage: can(req.user.role, 'bot_settings'),
    });
  }));

  router.post('/materials', view, handle(async (req, res) => {
    res.json({ material: materials.create(currentProjectId(req), req.body || {}) });
  }));

  router.put('/materials/:id', view, handle(async (req, res) => {
    res.json({ material: materials.update(Number(req.params.id), req.body || {}, currentProjectId(req)) });
  }));

  router.post('/materials/:id/archive', view, handle(async (req, res) => {
    res.json({ material: materials.setArchived(Number(req.params.id), req.body?.archived !== false, currentProjectId(req)) });
  }));

  /** Заготовка ответа из блока: поля подставлены, решение — за человеком. */
  router.get('/materials/:id/answer', view, handle(async (req, res) => {
    res.json({ draft: materials.toAnswer(Number(req.params.id), currentProjectId(req)) });
  }));

  /**
   * Сбор с сайта школы. Ходит в сеть, поэтому отдельной кнопкой и только
   * владельцу: это он отвечает за то, что школа говорит клиентам.
   */
  router.post('/materials/collect', manage, handle(async (req, res) => {
    const projectId = currentProjectId(req);
    const project = getProject(projectId);
    const cfg = knowledge.settings(projectId);
    const result = await materials.collect(project, cfg);
    log('info', `бот: материалы собраны с ${result.site} (+${result.stats.added}, обновлено ${result.stats.updated})`);
    res.json(result);
  }));

  /** Завести ответы из вопросов, собранных с сайта. */
  /**
   * Завести ответы из вопросов, собранных с сайта.
   *
   * Две вещи, которых не хватало (проверка 19.10): повторный запрос заводил
   * те же вопросы второй раз, а пачка с одной негодной записью записывалась
   * наполовину и отдавала отказ — владелец видел 422 и не знал, что часть
   * уже в базе. Теперь дубли отсеиваются, а запись идёт целиком или никак.
   */
  router.post('/materials/answers', view, handle(async (req, res) => {
    const projectId = currentProjectId(req);
    const wanted = Array.isArray(req.body?.answers) ? req.body.answers : [];
    const fresh = materials.pendingAnswers(projectId, wanted);
    const skipped = wanted.length - fresh.length;
    if (!fresh.length) return res.json({ created: 0, skipped });

    // Встроенный node:sqlite не даёт обёртки транзакций — пишем явно, как
    // это сделано в миграциях.
    db.exec('BEGIN IMMEDIATE');
    let created = 0;
    try {
      for (const a of fresh) {
        knowledge.create(projectId, { ...a, topic: a.topic || 'часті питання' });
        created += 1;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    res.json({ created, skipped });
  }));

  router.get('/settings', view, handle(async (req, res) => {
    res.json({ settings: visibleSettings(currentProjectId(req), req), canManage: can(req.user.role, 'bot_settings') });
  }));

  router.put('/settings', manage, handle(async (req, res) => {
    const projectId = currentProjectId(req);
    const before = knowledge.settings(projectId);
    const after = knowledge.saveSettings(projectId, req.body || {});
    if (before.enabled !== after.enabled) {
      log('info', `бот: ${after.enabled ? 'включён' : 'выключен'} в проекте #${projectId}`);
    }
    if (before.autoReply !== after.autoReply) {
      log('info', `бот: режим — ${after.autoReply ? 'отвечает сам' : 'только черновики'} в проекте #${projectId}`);
    }
    res.json({ settings: after });
  }));

  /* Подписка страницы на приложение: без неё Meta не шлёт вебхук. Владелец. */
  router.get('/subscription', manage, handle(async (req, res) => {
    const projectId = currentProjectId(req);
    // Когда Meta в последний раз прислала сообщение клиента — главный признак,
    // что подключение живое. Считаем до запроса в Meta: он может упасть.
    const last = db
      .prepare(
        `SELECT MAX(m.created_at) AS at FROM bot_messages m JOIN bot_dialogs d ON d.id = m.dialog_id
          WHERE d.project_id = ? AND m.direction = 'in'`
      )
      .get(projectId).at;
    try {
      res.json({ ...(await subscribe.pageSubscription(projectId)), lastEventAt: last || null });
    } catch (err) {
      if (!(err instanceof subscribe.SubscribeError)) throw err;
      res.json({ error: err.message, lastEventAt: last || null });
    }
  }));

  router.post('/subscription', manage, handle(async (req, res) => {
    res.json(await subscribe.subscribePage(currentProjectId(req)));
  }));

  /* ------------------------------ входящие ------------------------------ */
  /*
   * Переписку видят и ведут владелец и СММщик (область `bot`): отвечать
   * клиентам в Direct — ежедневная работа СММщика. «Вернуть боту» — тоже:
   * это решение по одному диалогу, а не о том, что бот говорит всем.
   */

  router.get('/dialogs', view, handle(async (req, res) => {
    const projectId = currentProjectId(req);
    const cfg = knowledge.settings(projectId);
    res.json({
      dialogs: dialogs.listDialogs(projectId),
      counts: dialogs.inboxCounts(projectId),
      settings: { enabled: cfg.enabled, autoReply: cfg.autoReply, replyDelaySec: cfg.replyDelaySec },
    });
  }));

  router.get('/dialogs/:id', view, handle(async (req, res) => {
    const data = dialogs.openDialog(Number(req.params.id), currentProjectId(req));
    if (!data) return res.status(404).json({ error: 'Диалог не найден' });
    res.json(data);
  }));

  router.post('/dialogs/:id/reply', view, handle(async (req, res) => {
    const staffId = req.user?.id ?? null;
    res.json(await dialogs.humanReply(Number(req.params.id), currentProjectId(req), staffId, req.body?.text));
  }));

  router.post('/dialogs/:id/send-draft', view, handle(async (req, res) => {
    res.json(await dialogs.sendDraft(Number(req.params.id), currentProjectId(req), req.user?.id ?? null));
  }));

  router.post('/dialogs/:id/return', view, handle(async (req, res) => {
    res.json(dialogs.returnToBot(Number(req.params.id), currentProjectId(req)));
  }));

  router.post('/dialogs/:id/lead', view, handle(async (req, res) => {
    res.json(await dialogs.retryLead(Number(req.params.id), currentProjectId(req)));
  }));

  /* ------------------------------ реплики ------------------------------ */

  router.get('/replies', view, handle(async (req, res) => {
    res.json({ replies: replies.list(currentProjectId(req)) });
  }));

  router.put('/replies/:id', view, handle(async (req, res) => {
    res.json({ reply: replies.update(Number(req.params.id), currentProjectId(req), req.body || {}) });
  }));

  app.use('/api/bot', router);
}
