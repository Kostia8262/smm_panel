/**
 * Настройки бота: включение, режим, каналы, подключение к Meta, стоп-темы.
 *
 * Эти переключатели решают, что уйдёт клиенту без человека, поэтому они за
 * владельцем (право `bot_settings`), а СММщик видит их только на чтение.
 *
 * 24.12.2026 страница упрощена: каждое поле сохраняется само (было пять кнопок
 * «Сохранить»), техника вебхука свёрнута в строку состояния, мёртвая настройка
 * «Когда ответа нет в базе» убрана (в переписке этот текст не используется),
 * адрес сайта переехал на вкладку «Материалы».
 */

import { api } from '../../api.js';
import { el, button, panel, note, toast, projectTabs } from '../../ui.js';
import { icon } from '../../icons.js';

export function botSettingsView(ctx) {
  const box = el('div', 'view');
  let settings = null;
  let specs = null;
  let canManage = false;
  // Состояние подключения к Meta: подписка страницы и последнее сообщение.
  let link = null;

  ctx.setTopbar({
    title: 'Настройки бота',
    subtitle: 'Что уходит клиенту без человека',
    actions: [button('К базе ответов', { iconName: 'chat', onClick: () => (location.hash = '#/bot') })],
  });

  box.append(
    projectTabs({
      projects: ctx.state.projects,
      current: ctx.state.projectId,
      onPick: (id) => ctx.switchProject(id),
    })
  );

  const host = el('div', 'stack');
  box.append(host);
  load();
  return box;

  async function load() {
    host.textContent = '';
    host.append(el('p', 'field__hint', 'Читаю настройки…'));
    try {
      const [cfg, sp] = await Promise.all([api.botSettings(), specs ? Promise.resolve(specs) : api.botSpecs()]);
      settings = cfg.settings;
      canManage = cfg.canManage;
      specs = sp;
    } catch (err) {
      host.textContent = '';
      host.append(note('danger', 'Настройки не прочитались', err.message));
      return;
    }
    render();
    if (canManage) {
      api.botSubscription().then(
        (s) => {
          link = s;
          render();
        },
        (e) => {
          link = { error: e.message };
          render();
        }
      );
    }
  }

  async function save(patch, word) {
    try {
      settings = (await api.saveBotSettings(patch)).settings;
      toast(word, 'ok');
    } catch (err) {
      toast(err.message, 'danger');
    }
    render();
  }

  function render() {
    host.textContent = '';
    if (!canManage) {
      host.append(
        note('warn', 'Настройки меняет владелец', 'Вам видно, как бот настроен сейчас. База ответов открыта на правку — именно она решает, что бот отвечает.')
      );
    }
    host.append(mainPanel());
    if (canManage) host.append(metaPanel());
    host.append(stopPanel());
  }

  /* ------------------------------ работа бота ------------------------------ */

  function mainPanel() {
    const p = panel('Работа бота');
    const body = el('div', 'stack');
    p.append(body);

    body.append(
      toggle({
        on: settings.enabled,
        title: 'Бот включён',
        hint: settings.enabled
          ? 'Бот разбирает сообщения клиентов и отвечает по воронке и базе ответов.'
          : 'Выключен: переписка собирается, клиенту ничего не уходит.',
        onChange: (v) => save({ enabled: v }, v ? 'Бот включён' : 'Бот выключен'),
      })
    );

    const mode = el('div', 'field');
    mode.append(el('label', 'field__label', 'Режим'));
    const modes = el('div', 'chips bot-fit');
    for (const [auto, title] of [
      [false, 'Черновики'],
      [true, 'Отвечает сам'],
    ]) {
      const chip = el('button', 'chip', title);
      chip.type = 'button';
      if (settings.autoReply === auto) chip.setAttribute('aria-pressed', 'true');
      chip.disabled = !canManage;
      chip.addEventListener('click', () => {
        if (settings.autoReply !== auto) save({ autoReply: auto }, auto ? 'Бот отвечает сам' : 'Только черновики');
      });
      modes.append(chip);
    }
    mode.append(modes);
    mode.append(
      el(
        'div',
        'field__hint',
        settings.autoReply
          ? 'Ответ уходит клиенту за секунды. Стоп-темы и незнакомые вопросы всё равно уходят человеку.'
          : 'Бот готовит ответ, человек проверяет и отправляет одной кнопкой во «Входящих».'
      )
    );
    body.append(mode);

    const chans = el('div', 'field');
    chans.append(el('label', 'field__label', 'Где бот работает'));
    const chips = el('div', 'chips chips--wrap bot-fit');
    // Messenger без подписки полей страницы событий не получает: так и пишем.
    const messengerOff = link && !link.error && link.missing?.length > 0;
    for (const id of specs.channelList) {
      const on = settings.channels.includes(id);
      const off = id === 'messenger' && messengerOff;
      const chip = el('button', 'chip', off ? `${specs.channels[id].title} · не подключён` : specs.channels[id].title);
      chip.type = 'button';
      if (on) chip.setAttribute('aria-pressed', 'true');
      chip.disabled = !canManage;
      chip.addEventListener('click', () => {
        const next = on ? settings.channels.filter((c) => c !== id) : [...settings.channels, id];
        save({ channels: next }, 'Каналы сохранены');
      });
      chips.append(chip);
    }
    chans.append(chips);
    chans.append(el('div', 'field__hint', 'В Direct и Messenger Meta разрешает боту писать только сутки после сообщения клиента.'));
    body.append(chans);

    body.append(
      numberField({
        label: 'Пауза перед ответом, секунд',
        value: settings.replyDelaySec ?? 10,
        min: 3,
        max: 60,
        hint: 'Чтобы человек успел вступить, а несколько сообщений клиента склеились в один ответ.',
        onSave: (v) => save({ replyDelaySec: v }, 'Пауза сохранена'),
      }),
      numberField({
        label: 'Возвращать диалог боту после тишины, дней',
        value: settings.dialogClosedDays ?? 0,
        min: 0,
        max: 365,
        hint: '0 — никогда: диалог остаётся у человека до кнопки «Вернуть боту».',
        onSave: (v) => save({ dialogClosedDays: v }, 'Сохранено'),
      })
    );
    return p;
  }

  /* ---------------------------- подключение к Meta ---------------------------- */

  function metaPanel() {
    const p = panel('Подключение к Meta');
    const body = el('div', 'stack');
    p.append(body);

    const status = el('div', 'bot-link');
    if (!link) {
      status.append(el('span', 'field__hint', 'Проверяю подключение…'));
    } else {
      const ok = !link.error && link.subscribed;
      const dot = el('span', `dot ${ok ? 'dot--ok' : 'dot--danger'}`);
      const text = el('div');
      text.append(
        el(
          'div',
          'bot-link__title',
          link.error ? 'Не удалось проверить подключение' : ok ? 'Meta присылает сообщения' : 'Страница не подписана — сообщения не приходят'
        )
      );
      const sub = [];
      if (link.lastEventAt) sub.push(`последнее сообщение клиента — ${humanTime(link.lastEventAt)}`);
      else sub.push('сообщений от клиентов ещё не было');
      if (link.error) sub.push(link.error);
      text.append(el('div', 'field__hint', sub.join(' · ')));
      status.append(dot, text);
    }
    body.append(status);

    // Техника — для настройки и починки, в обычные дни не нужна.
    const more = el('details', 'bot-stop');
    const head = el('summary', 'bot-stop__head');
    head.append(el('span', 'bot-stop__title', 'Подробнее: вебхук и подписка страницы'));
    more.append(head);
    const inner = el('div', 'stack bot-stop__words');

    const hook = el('div', 'field');
    hook.append(el('label', 'field__label', 'Адрес вебхука и Verify Token — для кабинета Meta'));
    const url = el('input', 'input');
    url.readOnly = true;
    url.value = `${location.origin}/webhooks/meta`;
    const tok = el('input', 'input');
    tok.readOnly = true;
    tok.value = settings.verifyToken || '';
    hook.append(url, tok);
    inner.append(hook);

    const subField = el('div', 'field');
    subField.append(el('label', 'field__label', 'Подписка страницы на приложение'));
    if (link && !link.error) {
      subField.append(
        el(
          'div',
          'field__hint',
          link.subscribed
            ? `Подписана: ${link.apps.map((a) => a.name).join(', ')}.${link.missing.length ? ' Messenger не подключён — нужен сценарий Messenger в кабинете Meta.' : ''}`
            : 'Не подписана. Без подписки Meta не присылает сообщения, даже если адрес подтверждён.'
        )
      );
    }
    const actions = el('div', 'bot-actions');
    const btn = button(link?.subscribed ? 'Подписать заново' : 'Подписать страницу на события', {
      iconName: 'check',
      onClick: async () => {
        btn.disabled = true;
        try {
          link = { ...(await api.botSubscribe()), lastEventAt: link?.lastEventAt || null };
          toast('Страница подписана — Meta будет присылать сообщения', 'ok');
        } catch (e) {
          toast(e.message, 'danger');
        }
        render();
      },
    });
    actions.append(btn);
    subField.append(actions);
    inner.append(subField);

    more.append(inner);
    body.append(more);
    return p;
  }

  /* ------------------------------ стоп-темы ------------------------------ */

  function stopPanel() {
    const p = panel('Стоп-темы — всегда человеку');
    const body = el('div', 'stack');
    p.append(body);

    body.append(el('p', 'field__hint', 'На этих темах бот молчит и передаёт диалог человеку. Основные темы не отключаются.'));

    for (const t of specs.stopTopics) body.append(stopTopicBlock(t));

    const field = el('div', 'field');
    field.append(el('label', 'field__label', 'Свои стоп-слова — по одному в строке'));
    const area = el('textarea', 'textarea');
    area.rows = 3;
    area.value = settings.stopExtra;
    area.placeholder = 'конкурент\nперенести оплату\nдоговір';
    area.disabled = !canManage;
    // Сохраняется, когда поле теряет фокус, — как остальные поля страницы.
    area.addEventListener('change', () => save({ stopExtra: area.value }, 'Стоп-слова сохранены'));
    field.append(area);
    field.append(el('div', 'field__hint', 'Слово ловится с начала: «оплат» поймает «оплатити». Сохраняется само.'));
    body.append(field);
    return p;
  }

  /** Тема со списком слов: владельцу нужно видеть, на чём именно бот замолчит. */
  function stopTopicBlock(topic) {
    const box = el('details', 'bot-stop');
    const head = el('summary', 'bot-stop__head');
    head.append(el('span', 'bot-stop__title', topic.title));
    head.append(el('span', 'bot-stop__count', `${topic.triggers.length} ${plural(topic.triggers.length, 'слово', 'слова', 'слов')}`));
    box.append(head);

    const words = el('div', 'chips chips--wrap bot-stop__words');
    for (const w of topic.triggers) words.append(el('span', 'chip', w));
    box.append(words);
    return box;
  }

  /* --------------------------------- мелочи --------------------------------- */

  /** Число, которое сохраняется само, когда поле теряет фокус. */
  function numberField({ label, value, min, max, hint, onSave }) {
    const f = el('div', 'field');
    f.append(el('label', 'field__label', label));
    const input = el('input', 'input bot-number');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.disabled = !canManage;
    input.addEventListener('change', () => {
      const v = Number(input.value);
      if (!Number.isFinite(v) || v < min || v > max) {
        toast(`Нужно число от ${min} до ${max}`, 'danger');
        input.value = String(value);
        return;
      }
      onSave(v);
    });
    f.append(input, el('div', 'field__hint', hint));
    return f;
  }

  function toggle({ on, title, hint, onChange }) {
    const row = el('div', `target ${on ? 'target--on' : 'target--off'}`);
    row.style.gridTemplateColumns = '22px 1fr';

    const sw = el('label', 'switch');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = on;
    input.disabled = !canManage;
    input.setAttribute('aria-label', title);
    const face = el('span', 'switch__box');
    face.append(icon('check', { size: 12 }));
    sw.append(input, face);
    input.addEventListener('change', () => onChange(input.checked));

    const text = el('div');
    text.append(el('div', 'target__name', title), el('div', 'field__hint', hint));

    row.append(sw, text);
    return row;
  }
}

function humanTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}
