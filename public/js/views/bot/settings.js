/**
 * Настройки бота: включение, режим, каналы, ответ «не знаю», свои стоп-темы.
 *
 * Эти переключатели решают, что уйдёт клиенту без человека, поэтому они за
 * владельцем (право `bot_settings`), а СММщик видит их только на чтение.
 */

import { api } from '../../api.js';
import { el, button, panel, note, toast, projectTabs } from '../../ui.js';
import { icon } from '../../icons.js';

export function botSettingsView(ctx) {
  const box = el('div', 'view');
  let settings = null;
  let specs = null;
  let canManage = false;

  ctx.setTopbar({
    title: 'Настройки бота',
    subtitle: 'Что уходит клиенту без человека',
    actions: [button('К базе знаний', { iconName: 'chat', onClick: () => (location.hash = '#/bot') })],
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
  }

  async function save(patch, word) {
    try {
      settings = (await api.saveBotSettings(patch)).settings;
      toast(word, 'ok');
      render();
    } catch (err) {
      toast(err.message, 'danger');
      render();
    }
  }

  function render() {
    host.textContent = '';
    if (!canManage) {
      host.append(
        note(
          'warn',
          'Настройки меняет владелец',
          'Вам видно, как бот настроен сейчас. База знаний открыта на правку — именно она решает, что бот отвечает.'
        )
      );
    }
    host.append(mainPanel(), dialogsPanel(), textsPanel(), stopPanel());
  }

  /* ------------------------------ включение ------------------------------ */

  function mainPanel() {
    const p = panel('Работа бота');
    const body = el('div', 'stack');
    p.append(body);

    body.append(
      toggle({
        on: settings.enabled,
        title: 'Бот включён',
        hint: settings.enabled
          ? 'Бот разбирает сообщения клиентов и отвечает по базе знаний.'
          : 'Пока выключен, панель только собирает переписку — клиенту ничего не уходит. Так и надо, пока база знаний не наполнена.',
        onChange: (v) => save({ enabled: v }, v ? 'Бот включён' : 'Бот выключен'),
      })
    );

    body.append(
      toggle({
        on: settings.autoReply,
        title: 'Отвечать сразу, без подтверждения',
        hint: settings.autoReply
          ? 'Так клиент получает ответ за секунды — это и есть смысл бота. Стоп-темы и незнакомые вопросы всё равно уходят человеку.'
          : 'Режим черновиков: бот готовит ответ, человек жмёт «отправить». Безопаснее, но мгновенным ответ уже не будет.',
        onChange: (v) => save({ autoReply: v }, v ? 'Бот отвечает сам' : 'Только черновики'),
      })
    );

    const chans = el('div', 'field');
    chans.append(el('label', 'field__label', 'Где бот работает'));
    const chips = el('div', 'chips chips--wrap');
    for (const id of specs.channelList) {
      const on = settings.channels.includes(id);
      const chip = el('button', 'chip', specs.channels[id].title);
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
    chans.append(
      el(
        'div',
        'field__hint',
        'В личных сообщениях Meta разрешает автоответ только сутки с последнего сообщения клиента — дальше отвечает человек. Под постами такого окна нет.'
      )
    );
    body.append(chans);

    const site = el('div', 'field');
    site.append(el('label', 'field__label', 'Сайт школы — откуда собирать материалы'));
    const siteInput = el('input', 'input');
    siteInput.value = settings.siteUrl || '';
    siteInput.placeholder = 'https://mycomputer.education';
    siteInput.disabled = !canManage;
    site.append(siteInput);
    site.append(
      el(
        'div',
        'field__hint',
        'Пусто — панель возьмёт адрес сети по названию проекта. Сбор идёт на вкладке «Материалы».'
      )
    );
    if (canManage) {
      const actions = el('div', 'bot-actions');
      actions.append(
        button('Сохранить адрес', {
          iconName: 'check',
          onClick: () => save({ siteUrl: siteInput.value }, 'Адрес сохранён'),
        })
      );
      site.append(actions);
    }
    body.append(site);

    return p;
  }

  /* ------------------------------- переписка ------------------------------- */

  /** Подписка страницы на приложение — без неё Meta не шлёт событий вовсе. */
  function subscriptionField() {
    const f = el('div', 'field');
    f.append(el('label', 'field__label', 'Подписка страницы на события'));
    const status = el('div', 'field__hint', 'Проверяю…');
    const btn = button('Подписать страницу на события', {
      iconName: 'check',
      onClick: async () => {
        btn.disabled = true;
        try {
          show(await api.botSubscribe());
          toast('Страница подписана — Meta начнёт присылать сообщения');
        } catch (e) {
          status.textContent = e.message;
        } finally {
          btn.disabled = false;
        }
      },
    });
    const show = (s) => {
      if (!s.subscribed) status.textContent = 'Страница не подписана на приложение — сообщения из Direct и Messenger не приходят.';
      else if (s.missing.length) status.textContent = `Подписана: ${s.apps.map((a) => a.name).join(', ')} — Direct Instagram идёт. Для Messenger не хватает полей ${s.missing.join(', ')} (нужен сценарий Messenger в кабинете).`;
      else status.textContent = `Подписана: ${s.apps.map((a) => a.name).join(', ')} — события идут.`;
    };
    api.botSubscription().then(show, (e) => (status.textContent = e.message));
    f.append(btn, status);
    return f;
  }

  function dialogsPanel() {
    const p = panel('Переписка: вебхук Meta и пауза');
    const body = el('div', 'stack');
    p.append(body);

    if (canManage && settings.verifyToken) {
      const hook = el('div', 'field');
      hook.append(el('label', 'field__label', 'Адрес вебхука и Verify Token'));
      const url = el('input', 'input');
      url.readOnly = true;
      url.value = `${location.origin}/webhooks/meta`;
      const tok = el('input', 'input');
      tok.readOnly = true;
      tok.value = settings.verifyToken;
      hook.append(url, tok);
      hook.append(
        el('div', 'field__hint', 'Кабинет Meta → приложение → Webhooks: Callback URL и Verify Token отсюда, поля messages, messaging_postbacks, messaging_referrals (Messenger — метки рекламы) и comments (Instagram). Подпись событий проверяется секретом приложения из карточки Facebook.')
      );
      body.append(hook);
      body.append(subscriptionField());
    }

    const delay = el('div', 'field');
    delay.append(el('label', 'field__label', 'Пауза перед ответом, секунд'));
    const delayInput = el('input', 'input');
    delayInput.type = 'number';
    delayInput.min = '3';
    delayInput.max = '60';
    delayInput.value = String(settings.replyDelaySec ?? 10);
    delayInput.disabled = !canManage;
    delay.append(delayInput);
    delay.append(el('div', 'field__hint', 'За эти секунды человек успевает вступить, а очередь сообщений клиента склеивается в один ответ. Решение владельца — 10.'));
    body.append(delay);

    const closed = el('div', 'field');
    closed.append(el('label', 'field__label', 'Возвращать диалог боту после тишины, дней'));
    const closedInput = el('input', 'input');
    closedInput.type = 'number';
    closedInput.min = '0';
    closedInput.max = '365';
    closedInput.value = String(settings.dialogClosedDays ?? 0);
    closedInput.disabled = !canManage;
    closed.append(closedInput);
    closed.append(el('div', 'field__hint', '0 — никогда: ответил человек, и диалог его до кнопки «Вернуть боту» во «Входящих».'));
    body.append(closed);

    if (canManage) {
      const actions = el('div', 'bot-actions');
      actions.append(
        button('Сохранить', {
          variant: 'primary',
          iconName: 'check',
          onClick: () => save({ replyDelaySec: Number(delayInput.value), dialogClosedDays: Number(closedInput.value) }, 'Сохранено'),
        })
      );
      body.append(actions);
    }
    return p;
  }

  /* -------------------------------- тексты -------------------------------- */

  function textsPanel() {
    const p = panel('Когда ответа нет в базе');
    const body = el('div', 'stack');
    p.append(body);

    const area = el('textarea', 'textarea');
    area.rows = 3;
    area.value = settings.fallbackText;
    area.placeholder = 'Дякую за запитання! Передаю його адміністратору — відповість найближчим часом.';
    area.disabled = !canManage;

    body.append(
      el(
        'p',
        'field__hint',
        'Короткая фраза на случай, когда подходящей записи нет. Пустое поле — бот молчит, и вопрос просто уходит человеку. Договорённость была такая: факта нет — «уточню и вернусь», но не выдумывать.'
      ),
      area
    );

    if (canManage) {
      const actions = el('div', 'bot-actions');
      actions.append(
        button('Сохранить', {
          variant: 'primary',
          iconName: 'check',
          onClick: () => save({ fallbackText: area.value }, 'Сохранено'),
        })
      );
      body.append(actions);
    }
    return p;
  }

  /* ------------------------------ стоп-темы ------------------------------ */

  function stopPanel() {
    const p = panel('Стоп-темы — всегда человеку');
    const body = el('div', 'stack');
    p.append(body);

    body.append(
      el(
        'p',
        'field__hint',
        'На этих темах бот молчит и зовёт человека, каким бы точным ни был подбор. Основу снять нельзя — это договорённость, а не настройка.'
      )
    );

    body.append(
      el(
        'p',
        'field__hint',
        'Слово ловится с начала слова: «оплат» поймает «оплатити» и «оплачено». Короткое слово (меньше пяти букв) — только целиком, чтобы «чек» не срабатывал на «чекаю». Фраза из нескольких слов ловится и тогда, когда слова стоят врозь: «хто у вас викладач».'
      )
    );

    for (const t of specs.stopTopics) {
      body.append(stopTopicBlock(t));
    }

    const area = el('textarea', 'textarea');
    area.rows = 3;
    area.value = settings.stopExtra;
    area.placeholder = 'конкурент\nперенести оплату\nдоговір';
    area.disabled = !canManage;

    body.append(el('label', 'field__label', 'Свои стоп-слова — по одному в строке'), area);

    if (canManage) {
      const actions = el('div', 'bot-actions');
      actions.append(
        button('Сохранить', {
          variant: 'primary',
          iconName: 'check',
          onClick: () => save({ stopExtra: area.value }, 'Стоп-слова сохранены'),
        })
      );
      body.append(actions);
    }
    return p;
  }

  /**
   * Тема со списком слов. Раскрывается, потому что цифра «30» ничего не
   * говорит: владельцу нужно видеть, на чём именно бот замолчит.
   */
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

function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}
