/**
 * «Воронка» (бывшие «Реплики»): что бот пишет на каждом шаге воронки (docs/бот.md, §5b).
 *
 * Первое наполнение — черновики из Figma-файла сценариев; бот берёт текст
 * только отсюда. Пометка «черновик» снимается кнопкой «Согласовано», а не
 * сама при правке: правка и согласование — разные решения.
 */

import { api } from '../../api.js';
import { el, button, panel, note, toast, projectTabs } from '../../ui.js';

const ORIGIN = { figma: 'из Figma', translation: 'перевод, в Figma нет', own: 'своя правка' };

export function repliesView(ctx, { tabs } = {}) {
  const box = el('div', 'view');
  let rows = [];
  let editing = null;
  // Вкладка открывается со свёрнутыми шагами; раскрытые помним до ухода.
  let onlyDrafts = false;
  const open = new Set();

  ctx.setTopbar({
    title: 'Бот-консультант',
    subtitle: 'Реплики воронки: возраст → цена и пробное → контакты → человек',
    actions: [button('Настройки бота', { iconName: 'settings', onClick: () => (location.hash = '#/bot/settings') })],
  });
  box.append(projectTabs({ projects: ctx.state.projects, current: ctx.state.projectId, onPick: (id) => ctx.switchProject(id) }));
  if (tabs) box.append(tabs);
  const host = el('div', 'stack');
  box.append(host);
  load();
  return box;

  async function load() {
    try {
      rows = (await api.botReplies()).replies;
    } catch (err) {
      host.textContent = '';
      host.append(note('danger', 'Реплики не прочитались', err.message));
      return;
    }
    render();
  }

  function render() {
    host.textContent = '';
    const drafts = rows.filter((r) => r.draft).length;

    // Фильтр: на вычитке нужны только черновики, а не все 78 карточек.
    const bar = el('div', 'chips bot-fit');
    for (const [id, title] of [
      [false, 'Все'],
      [true, `Только черновики · ${drafts}`],
    ]) {
      const chip = el('button', 'chip', title);
      chip.type = 'button';
      if (onlyDrafts === id) chip.setAttribute('aria-pressed', 'true');
      chip.addEventListener('click', () => {
        onlyDrafts = id;
        render();
      });
      bar.append(chip);
    }
    host.append(bar);
    if (drafts) {
      host.append(el('p', 'field__hint', 'Черновики бот уже может отправлять — включает бота владелец в настройках. Где в Figma «уточнити у власника», бот не отвечает, а передаёт диалог человеку.'));
    }

    // Реплика = одна строка на каждый язык с общим ключом: показываем парой.
    const steps = new Map();
    for (const r of rows) {
      const step = r.step || 'Прочее';
      if (!steps.has(step)) steps.set(step, new Map());
      const pairs = steps.get(step);
      if (!pairs.has(r.key)) pairs.set(r.key, {});
      pairs.get(r.key)[r.lang === 'ru' ? 'ru' : 'uk'] = r;
    }

    let shown = 0;
    for (const [step, pairs] of steps) {
      const list = [...pairs.values()].filter((p) => !onlyDrafts || p.uk?.draft || p.ru?.draft);
      if (!list.length) continue;
      shown += list.length;
      const stepDrafts = list.reduce((n, p) => n + (p.uk?.draft ? 1 : 0) + (p.ru?.draft ? 1 : 0), 0);

      const sec = el('details', 'bot-stop');
      if (onlyDrafts || open.has(step)) sec.open = true;
      sec.addEventListener('toggle', () => (sec.open ? open.add(step) : open.delete(step)));
      const head = el('summary', 'bot-stop__head');
      head.append(el('span', 'bot-stop__title', step));
      head.append(
        el(
          'span',
          'bot-stop__count',
          `${list.length} ${plural(list.length, 'реплика', 'реплики', 'реплик')}${stepDrafts ? ` · черновиков ${stepDrafts}` : ''}`
        )
      );
      sec.append(head);
      const inner = el('div', 'stack bot-stop__words');
      for (const pair of list) inner.append(pairCard(pair));
      sec.append(inner);
      host.append(sec);
    }
    if (!shown) host.append(note('ok', 'Черновиков нет', 'Все реплики согласованы.'));
  }

  function pairCard(pair) {
    const first = pair.uk || pair.ru;
    const c = el('div', 'bot-card');
    const head = el('div', 'bot-card__head');
    head.append(el('span', 'bot-card__title', first.title));
    c.append(head);
    const cols = el('div', 'bot-pair');
    for (const r of [pair.uk, pair.ru]) cols.append(r ? langCol(r) : el('div', 'field__hint', 'Перевода нет — бот ответит по-украински.'));
    c.append(cols);
    return c;
  }

  function langCol(r) {
    const col = el('div', 'stack bot-pair__col');
    const head = el('div', 'bot-card__head');
    head.append(el('span', 'tag', r.lang === 'ru' ? 'Рус' : 'Укр'));
    head.append(el('span', `tag ${r.draft ? 'tag--warn' : 'tag--ok'}`, r.draft ? 'черновик' : 'согласовано'));
    head.append(el('span', 'bot-card__src', ORIGIN[r.origin] || r.origin));
    col.append(head);

    if (editing === r.id) {
      const area = el('textarea', 'textarea');
      area.rows = Math.min(10, Math.max(3, r.text.split('\n').length + 1));
      area.value = r.text;
      col.append(area);
      if (r.text.includes('{age}')) col.append(el('div', 'field__hint', '{age} — сюда бот подставит возраст, который назвал клиент'));
      const row = el('div', 'bot-actions');
      row.append(button('Сохранить', { variant: 'primary', onClick: () => save(r, { text: area.value }) }));
      row.append(button('Отмена', { variant: 'quiet', onClick: () => { editing = null; render(); } }));
      col.append(row);
    } else {
      col.append(el('div', 'bot-card__body', r.text));
      const row = el('div', 'bot-actions');
      row.append(button('Править', { variant: 'quiet', iconName: 'settings', onClick: () => { editing = r.id; render(); } }));
      row.append(r.draft
        ? button('Согласовано', { variant: 'quiet', iconName: 'check', onClick: () => save(r, { draft: false }) })
        : button('В черновики', { variant: 'quiet', onClick: () => save(r, { draft: true }) }));
      col.append(row);
    }
    return col;
  }

  async function save(r, body) {
    try {
      const { reply } = await api.updateBotReply(r.id, body);
      rows = rows.map((x) => (x.id === reply.id ? reply : x));
      editing = null;
      toast('Сохранено', 'ok');
      render();
    } catch (err) {
      toast(err.message, 'danger');
    }
  }
}

function plural(n, one, few, many) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}
