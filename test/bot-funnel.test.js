/**
 * Шаги воронки: распознавание возраста, языка, контактов и выбор реплики.
 * Чистые функции — без базы и сети. Реплики подставляются ключом, чтобы
 * проверять решение, а не текст (текст на вычитке у владельца).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAges, dialogLang, parsePhone, parseName, parsePreferredTime, isFiller, chooseReply, STEP } from '../src/bot/funnel.js';

const say = (key, vars = {}) => `[${key}${vars.age ? ':' + vars.age : ''}|${vars.lang}]`;
const dlg = (over = {}) => ({ step: STEP.start, lang: null, tags: '', reprompted: 0, reminders_sent: 0, child_age: null, ...over });
const run = (text, dialog = dlg(), extra = {}) => chooseReply({ dialog, text, say, entries: [], settings: {}, ...extra });

test('возраст в любом написании', () => {
  assert.deepEqual(parseAges('8'), [8]);
  assert.deepEqual(parseAges('8 років'), [8]);
  assert.deepEqual(parseAges('сину 9'), [9]);
  assert.deepEqual(parseAges('дитині 8.'), [8]);
  assert.deepEqual(parseAges('восемь лет'), [8]);
  assert.deepEqual(parseAges('Доньці 12 років, любить малювати'), [12]);
});

test('время, деньги и телефон — не возраст', () => {
  assert.deepEqual(parseAges('о 18:00'), []);
  assert.deepEqual(parseAges('в 17 можна?'), []);
  assert.deepEqual(parseAges('1900 грн'), []);
  assert.deepEqual(parseAges('0671234567'), []);
  assert.deepEqual(parseAges('2 рази на тиждень'), []);
});

test('язык: русский — ru, суржик и украинский — uk, «8» язык не меняет', () => {
  assert.equal(dialogLang('Здравствуйте, сколько стоит?'), 'ru');
  assert.equal(dialogLang('8 лет'), 'ru');
  assert.equal(dialogLang('Здравствуйте, скільки коштує'), 'uk');
  assert.equal(dialogLang('8', 'ru'), 'ru');
  assert.equal(dialogLang('ок'), 'uk');
});

test('контакты: телефон в разных записях, имя, удобные дни', () => {
  assert.equal(parsePhone('067 123 45 67'), '+380671234567');
  assert.equal(parsePhone('+38 (050) 111-22-33'), '+380501112233');
  assert.equal(parsePhone('дитині 8'), null);
  assert.equal(parseName('Марк, 067 123 45 67, вівторок після 17'), 'Марк');
  assert.equal(parseName('Добрий день! звати Софія +380501112233'), 'Софія');
  assert.equal(parseName('0671234567'), null);
  assert.equal(parsePreferredTime('Марк, 067 123 45 67, вівторок після 17'), 'Марк, вівторок після 17');
  assert.equal(parsePreferredTime('Марк 0671234567'), null);
});

test('пустое: точки, эмодзи, «ок»', () => {
  for (const t of ['...', '👍', 'ок', 'Ок, дякую', '']) assert.equal(isFiller(t), true, t);
  assert.equal(isFiller('ок, а ціна?'), false);
});

test('первое сообщение → шаг 1, вопрос о возрасте', () => {
  const r = run('Вітаю');
  assert.equal(r.replyKey, 'ask_age');
  assert.equal(r.patch.step, STEP.askAge);
  assert.equal(r.handoff, null);
});

test('очередь «Вітаю / скільки коштує / дитині 8» — один ответ по возрасту', () => {
  const r = run('Вітаю\nскільки коштує\nдитині 8');
  assert.equal(r.replyKey, 'age_6_9');
  assert.match(r.text, /\[age_6_9:8\|uk\]\n\n\[step2_common\|uk\]/);
  assert.equal(r.patch.child_age, 8);
  assert.equal(r.patch.step, STEP.trial);
});

test('возрастные ветки', () => {
  assert.equal(run('12', dlg({ step: STEP.askAge })).replyKey, 'age_10_13');
  assert.equal(run('сину 15', dlg({ step: STEP.askAge })).replyKey, 'age_14_18');
  const small = run('їй 4 роки', dlg({ step: STEP.askAge }));
  assert.equal(small.replyKey, 'age_under6');
  assert.equal(small.patch.step, STEP.birthday);
});

test('цену до возраста — отвечаем ценой и спрашиваем возраст', () => {
  const r = run('скільки коштує?', dlg({ step: STEP.askAge }));
  assert.equal(r.replyKey, 'price_then_age');
});

test('согласие на пробное → шаг 3, контакты → заявка и передача человеку', () => {
  const yes = run('так, давайте', dlg({ step: STEP.trial, child_age: 8 }));
  assert.equal(yes.replyKey, 'ask_contacts');
  assert.equal(yes.patch.step, STEP.contacts);
  const c = run('Марк, 0671234567, вівторок після 17', dlg({ step: STEP.contacts, child_age: 8 }));
  assert.equal(c.replyKey, 'contacts_thanks');
  assert.equal(c.lead, true);
  assert.ok(c.handoff);
  assert.equal(c.patch.phone, '+380671234567');
  assert.equal(c.patch.contact_name, 'Марк');
  assert.equal(c.patch.preferred_time, 'вівторок після 17');
});

test('шаг 3 без телефона — человеку, без выдумывания', () => {
  const r = run('а можна в суботу?', dlg({ step: STEP.contacts }));
  assert.equal(r.text, null);
  assert.ok(r.handoff);
});

test('стоп-тема — молчим и передаём, даже посреди воронки', () => {
  const r = run('куди переказати оплату?', dlg({ step: STEP.trial, child_age: 8 }));
  assert.equal(r.text, null);
  assert.match(r.handoff, /стоп-тема/);
});

test('одно мягкое перепитывание, второе — молчание', () => {
  const first = run('ок', dlg({ step: STEP.askAge }));
  assert.equal(first.replyKey, 'soft_reprompt');
  assert.equal(first.patch.reprompted, 1);
  const second = run('👍', dlg({ step: STEP.askAge, reprompted: 1 }));
  assert.equal(second.text, null);
  assert.equal(second.handoff, null);
});

test('повторное «здравствуйте» — без второго «Вітаємо»', () => {
  assert.equal(run('Здравствуйте', dlg({ step: STEP.askAge })).replyKey, 'second_hello');
});

test('наш клиент: пропуск → короткое подтверждение и человек', () => {
  const r = run('Добрий день, ми сьогодні не зможемо на заняття, син захворів', dlg({ step: STEP.start }));
  assert.equal(r.replyKey, 'client_ack');
  assert.ok(r.handoff);
});

test('пишет сам ребёнок — только зовём родителей', () => {
  const r = run('здрасте а ви вчите робити ігри в роблоксі? мені 11');
  assert.equal(r.replyKey, 'child_trial');
  assert.ok(r.handoff);
  assert.equal(run('а скільки коштує', dlg({ tags: 'child' })).replyKey, 'child_price');
});

test('взрослый «для себе» — передача', () => {
  const r = run('А для дорослих є курси? Хочу сам навчитись');
  assert.equal(r.replyKey, 'adult');
  assert.ok(r.handoff);
});

test('двое детей: скидка 10% — отвечает бот, вопрос о скидке не глушит (решение 23.12)', () => {
  const a = run('У мене двоє, 7 і 12 років. Є знижка?');
  assert.equal(a.replyKey, 'two_kids_trial');
  assert.equal(a.handoff, null);
  assert.equal(a.patch.step, STEP.trial);
  const b = run('у мене двоє дітей, є знижка?');
  assert.equal(b.replyKey, 'two_kids');
  assert.equal(b.patch.step, STEP.askAge);
  const c = run('7 і 12', dlg({ step: STEP.askAge, tags: 'two_kids' }));
  assert.equal(c.replyKey, 'two_kids_trial');
  const d = run('сину 12', dlg({ step: STEP.askAge, tags: 'two_kids' }));
  assert.equal(d.replyKey, 'two_kids_trial');
});

test('скидка без второго ребёнка — по-прежнему стоп-тема', () => {
  const r = run('А знижка є?');
  assert.equal(r.text, null);
  assert.match(r.handoff, /стоп-тема/);
  const m = run('У мене двоє, як оплатити?');
  assert.equal(m.text, null);
  assert.match(m.handoff, /Оплата/);
});

test('русский клиент — реплики русские', () => {
  const r = run('Здравствуйте! 8 лет');
  assert.match(r.text, /\|ru\]/);
  assert.equal(r.patch.lang, 'ru');
});

test('за границей и офлайн — свои реплики', () => {
  assert.equal(run('Ми живемо в Німеччині, можна до вас?').replyKey, 'abroad');
  const off = run('А у вас є заняття не онлайн? Ми з Дніпра');
  assert.equal(off.replyKey, 'offline');
  const after = run('10 років', dlg({ step: STEP.askAge, tags: 'offline' }));
  assert.equal(after.replyKey, 'age_10_13'); // в офлайн не набираем с 23.12 — обычная ветка
});

test('вопрос из базы знаний — ответ и строка про возраст', () => {
  const entries = [{ id: 1, question: 'Чи потрібен компʼютер', answer: 'Потрібен звичайний компʼютер.', triggers: 'потрібен компʼютер', lang: 'uk', channel: 'any', topic: '' }];
  const r = run('а чи потрібен компʼютер?', dlg({ step: STEP.askAge }), { entries });
  assert.equal(r.knowledgeId, 1);
  assert.match(r.text, /^Потрібен звичайний компʼютер\.\n\n\[age_line\|uk\]$/);
});

test('непонятное после шага 1 — человеку, ничего не выдумываем', () => {
  const r = run('у вас є знайомий сантехнік', dlg({ step: STEP.trial, child_age: 9 }));
  assert.equal(r.text, null);
  assert.ok(r.handoff);
});

test('напоминания: первое, второе, третьего нет', () => {
  assert.equal(chooseReply({ dialog: dlg({ step: STEP.trial }), kind: 'remind', say }).replyKey, 'remind_2h');
  assert.equal(chooseReply({ dialog: dlg({ step: STEP.trial, reminders_sent: 1 }), kind: 'remind', say }).replyKey, 'remind_24h');
  assert.equal(chooseReply({ dialog: dlg({ step: STEP.trial, reminders_sent: 2 }), kind: 'remind', say }).text, null);
  assert.equal(chooseReply({ dialog: dlg({ step: STEP.done }), kind: 'remind', say }).text, null);
});

/* ---------------------- новые флоу 23.12 (Figma 46:2) ---------------------- */

test('«дорого»: раз в неделю и пробное; второе «дорого» — прощаемся', () => {
  const a = run('3800 на місяць? Дорого для нас', dlg({ step: STEP.trial, child_age: 9 }));
  assert.equal(a.replyKey, 'objection_price');
  assert.match(a.text, /\[trial_line\|uk\]$/);
  assert.equal(a.patch.step, STEP.trial);
  const b = run('все одно дорого', dlg({ step: STEP.trial, child_age: 9, tags: 'price_obj' }));
  assert.equal(b.replyKey, 'goodbye');
  assert.equal(b.patch.step, STEP.done);
  const c = run('дорого', dlg({ step: STEP.askAge }));
  assert.match(c.text, /\[age_line\|uk\]$/);
});

test('«подумаем»: одно предложение, потом прощание; напоминание только последнее', () => {
  const a = run('Дякую, ми подумаємо', dlg({ step: STEP.trial, child_age: 8 }));
  assert.equal(a.replyKey, 'objection_think');
  assert.equal(a.patch.reminders_sent, 1);
  const b = run('ні, поки подумаємо', dlg({ step: STEP.trial, child_age: 8, tags: 'think' }));
  assert.equal(b.replyKey, 'objection_think_bye');
  assert.equal(b.patch.step, STEP.done);
});

test('«не уверены», «вживую или записи», «чем лучше других школ»', () => {
  assert.equal(run('Боюсь, що йому швидко набридне', dlg({ step: STEP.trial, child_age: 10 })).replyKey, 'objection_unsure');
  const live = run('Це просто відеоуроки чи з викладачем?');
  assert.equal(live.replyKey, 'live_format');
  assert.match(live.text, /\[age_line\|uk\]$/);
  assert.equal(run('А чем вы отличаетесь от других школ?').replyKey, 'compare_schools');
  // С возрастом — обычная ветка по возрасту, а не возражение.
  assert.equal(run('Це відеоуроки? Дитині 9').replyKey, 'age_6_9');
});

test('«позвоните»: с номером — заявка и человек, днём и ночью разные слова; без номера — просим номер', () => {
  const day = run('Можете мені подзвонити? 067 123 45 67', dlg(), { now: new Date('2026-12-23T10:00:00Z') });
  assert.equal(day.replyKey, 'call_me');
  assert.equal(day.lead, true);
  assert.equal(day.patch.phone, '+380671234567');
  assert.ok(day.handoff);
  assert.match(day.text, /call_me_details/);
  const night = run('перезвоните, пожалуйста 0671234567', dlg({ child_age: 9 }), { now: new Date('2026-12-23T22:30:00Z') });
  assert.equal(night.replyKey, 'call_me_night');
  assert.doesNotMatch(night.text, /call_me_details/);
  const ask = run('Краще напишіть у телеграм');
  assert.equal(ask.replyKey, 'call_me_ask_phone');
  assert.equal(ask.patch.step, STEP.contacts);
});

test('вложения без текста: голосовое и видео — человеку с ответом, картинка — молча человеку', () => {
  const v = run('', dlg({ step: STEP.askAge }), { media: ['audio'] });
  assert.equal(v.replyKey, 'media_voice');
  assert.ok(v.handoff);
  assert.equal(run('', dlg(), { media: ['video'] }).replyKey, 'media_other');
  const img = run('', dlg(), { media: ['image'] });
  assert.equal(img.text, null);
  assert.ok(img.handoff);
});

test('английский: один ответ, дальше человеку; кириллица — обычная воронка', () => {
  const a = run('Hi! Do you have coding classes for kids?');
  assert.equal(a.replyKey, 'english');
  assert.equal(a.patch.step, STEP.askAge);
  const b = run('8', dlg({ step: STEP.askAge, tags: 'en' }));
  assert.equal(b.text, null);
  assert.ok(b.handoff);
  assert.equal(run('8 років', dlg({ step: STEP.askAge, tags: 'en' })).replyKey, 'age_6_9');
  assert.notEqual(run('Hi').replyKey, 'english');
});

test('вопрос о формате с «викладач» — отвечает бот; о самом преподавателе — по-прежнему человеку', () => {
  assert.equal(run('Це просто відеоуроки чи з викладачем?').replyKey, 'live_format');
  const who = run('А хто у вас викладач?');
  assert.equal(who.text, null);
  assert.match(who.handoff, /сотрудник/);
});

/* ---------------------- находки feature-qa 23.12 ---------------------- */

test('6–7 лет: своя общая часть (60 минут, 1 200 / 2 400), с 8 — обычная', () => {
  assert.match(run('дитині 7').text, /step2_common_67/);
  assert.match(run('6 років').text, /step2_common_67/);
  assert.doesNotMatch(run('дитині 8').text, /step2_common_67/);
});

test('распознавание: язык занятий, «чим краще займатися», канал в телеграм, «хто викладач»', () => {
  assert.notEqual(run('Якою мовою проходять заняття?').replyKey, 'live_format');
  assert.notEqual(run('Чим краще займатися, Python чи Roblox?').replyKey, 'compare_schools');
  assert.notEqual(run('А у вас є канал в телеграм?').replyKey, 'call_me_ask_phone');
  const who = run('Хто викладач на відеоуроках?');
  assert.equal(who.text, null);
  assert.match(who.handoff, /сотрудник/);
});

test('«якщо пропустимо» — вопрос, не наш клиент; «захворів» — клиент', () => {
  assert.notEqual(run('Чи є записи занять, якщо пропустимо?').replyKey, 'client_ack');
  assert.equal(run('Добрий день, ми сьогодні не зможемо, Марк захворів').replyKey, 'client_ack');
});

test('«сертифікат після курсу» — не подарочный; «подарувати сертифікат» — подарочный', () => {
  assert.notEqual(run('Чи видаєте сертифікат після курсу?').replyKey, 'certificate');
  assert.equal(run('Хочу подарувати племіннику навчання, є сертифікати?').replyKey, 'certificate');
});

test('сторис и пересланный пост без текста — молча человеку', () => {
  const r = run('', dlg(), { media: ['story_mention'] });
  assert.equal(r.text, null);
  assert.ok(r.handoff);
});

test('телефон: «8 067 1234567» → +380…, 13 цифр без плюса — не телефон; «у меня двое детей» — русский', () => {
  assert.equal(parsePhone('8 067 1234567'), '+380671234567');
  assert.equal(parsePhone('1234567890123'), null);
  assert.equal(parsePhone('+48 123 456 789 0'), '+481234567890');
  assert.equal(dialogLang('у меня двое детей'), 'ru');
});
