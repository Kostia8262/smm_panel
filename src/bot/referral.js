/**
 * Метки рекламы для переписки (23.12.2026, правило владельца 21.11: у каждого
 * источника трафика — метки).
 *
 * Когда человек пишет из объявления «Написать в Direct / Messenger» или по
 * ссылке `m.me/…?ref=…` / `ig.me/m/…?ref=…`, Meta кладёт в событие поле
 * `referral`:
 *   - в само сообщение — `message.referral` (Instagram и Messenger);
 *   - отдельным событием `messaging_referrals` — `ev.referral` (Messenger,
 *     человек открыл переписку, но ещё ничего не написал);
 *   - в нажатие кнопки «Начать» — `postback.referral`.
 *
 * Поля: `source` (ADS, SHORTLINK, …), `type` (OPEN_THREAD), `ad_id`, `ref`,
 * `ads_context_data` { ad_title, post_id, … }. Подпись вебхука проверена, но
 * `ref` и заголовок объявления — текст, который мог набрать кто угодно
 * (ссылку с `ref` может собрать любой), поэтому всё режется по строгим
 * правилам, а странное отбрасывается целиком.
 */

const ID_RE = /^\d{1,30}$/;
const POST_RE = /^[\d_]{1,64}$/;
const SOURCE_RE = /^[A-Z_]{1,40}$/;

/** Убрать управляющие символы и обрезать. */
function clean(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** `ref` из ссылки: только безопасные символы, иначе — нет метки. */
function cleanRef(v) {
  const s = clean(typeof v === 'number' ? String(v) : v, 120);
  return /^[\p{L}\p{N}_.:=+\-]{1,120}$/u.test(s) ? s : '';
}

/**
 * @param {object} ev событие из `entry[].messaging[]`
 * @returns {null | {source: string|null, type: string|null, adId: string|null,
 *   ref: string|null, title: string|null, postId: string|null}}
 */
export function parseReferral(ev) {
  const r = ev?.message?.referral || ev?.referral || ev?.postback?.referral;
  if (!r || typeof r !== 'object') return null;
  const source = String(r.source || '').toUpperCase();
  const type = String(r.type || '').toUpperCase();
  const adId = r.ad_id == null ? '' : String(r.ad_id);
  const ctx = r.ads_context_data && typeof r.ads_context_data === 'object' ? r.ads_context_data : {};
  const postId = ctx.post_id == null ? '' : String(ctx.post_id);
  const out = {
    source: SOURCE_RE.test(source) ? source : null,
    type: SOURCE_RE.test(type) ? type : null,
    adId: ID_RE.test(adId) ? adId : null,
    ref: cleanRef(r.ref) || null,
    title: clean(ctx.ad_title, 150) || null,
    postId: POST_RE.test(postId) ? postId : null,
  };
  if (!out.adId && !out.ref && out.source !== 'ADS') return null;
  return out;
}

/** Из рекламы ли диалог (а не из ссылки в био или QR). */
export function fromAd(dialog) {
  return Boolean(dialog?.ad_id) || dialog?.ad_source === 'ADS';
}

/**
 * Метки для заявки в CRM. Шаблон сети — `utm_campaign={{campaign.name}}`,
 * `utm_content={{ad.name}}`; имени кампании Meta в переписку не присылает,
 * поэтому кампанией идёт заголовок объявления, а содержимым — id объявления
 * (по нему объявление находится в Ads Manager поиском).
 */
export function leadLabels(dialog) {
  const isMessenger = dialog.channel === 'messenger';
  const base = {
    utm_source: isMessenger ? 'facebook' : 'instagram',
    utm_medium: isMessenger ? 'messenger' : 'direct',
  };
  if (fromAd(dialog)) {
    return {
      ...base,
      utm_medium: 'paid',
      utm_campaign: dialog.ad_title || dialog.ad_ref || (isMessenger ? 'click-to-messenger' : 'click-to-direct'),
      utm_content: dialog.ad_id || null,
      utm_term: dialog.ad_ref || null,
    };
  }
  // Ссылка с ref без рекламы: био, QR, рассылка — метка кампанией.
  if (dialog.ad_ref) return { ...base, utm_campaign: dialog.ad_ref };
  return base;
}

/** Строка в заметку заявки: откуда человек пришёл. */
export function leadNote(dialog) {
  if (fromAd(dialog)) {
    const what = [dialog.ad_title ? `«${dialog.ad_title}»` : '', dialog.ad_id ? `id ${dialog.ad_id}` : ''].filter(Boolean).join(', ');
    return `Прийшов з реклами${what ? `: ${what}` : ''}`;
  }
  if (dialog.ad_ref) return `Прийшов за посиланням з міткою «${dialog.ad_ref}»`;
  return '';
}
