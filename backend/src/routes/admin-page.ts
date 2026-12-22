import { escapeHtml } from '../lib/html.js';

/**
 * Single-page admin panel. All user data is inserted with textContent, never innerHTML.
 * Without `adminName` (no valid admin session) only the login form is sent.
 */
export function adminPage(serverName: string, nonce: string, adminName?: string): string {
  const head = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Админка — ${escapeHtml(serverName)}</title>
<style>
:root{color-scheme:light dark;--bg:#f4f1ea;--fg:#1d1b18;--muted:#6b655c;--card:#fff;--accent:#7a4f1d;--border:#ddd5c8;--ok:#2f7d32;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#16140f;--fg:#ece6dc;--muted:#a59d90;--card:#211e18;--accent:#e0a458;--border:#3a342a;--ok:#7bc47f;--bad:#f2867d}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
header{display:flex;align-items:center;gap:16px;padding:14px 20px;border-bottom:1px solid var(--border);background:var(--card);flex-wrap:wrap}
header b{color:var(--accent);letter-spacing:.06em;text-transform:uppercase;font-size:13px}
nav{display:flex;gap:4px;flex-wrap:wrap}nav button{background:none;color:var(--fg);border:1px solid transparent;padding:6px 12px;border-radius:6px;cursor:pointer;font:inherit}
nav button.on{border-color:var(--border);background:var(--bg)}
.sp{flex:1}main{padding:20px;max-width:1100px;margin:0 auto}
.card{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:18px;margin-bottom:16px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid var(--border);vertical-align:top}
th{font-size:12px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.04em}
.muted{color:var(--muted);font-size:13px}.st{font-size:12px;padding:2px 8px;border-radius:99px;border:1px solid var(--border);white-space:nowrap}
.st.active{color:var(--ok)}.st.banned,.st.rejected{color:var(--bad)}
.acts{display:flex;gap:6px;flex-wrap:wrap}
button.a{padding:5px 10px;border-radius:6px;border:1px solid var(--border);background:var(--bg);color:var(--fg);cursor:pointer;font:inherit;font-size:13px}
button.a.p{background:var(--accent);border-color:var(--accent);color:#fff}button.a.d{color:var(--bad)}
input,textarea,select{width:100%;padding:9px 11px;border:1px solid var(--border);border-radius:8px;background:transparent;color:inherit;font:inherit;margin:4px 0 12px}
textarea{min-height:120px;resize:vertical}
#login{max-width:380px;margin:12vh auto}#err{color:var(--bad);min-height:1.4em}
h3{margin:0 0 12px}.scroll{overflow-x:auto}.pre{white-space:pre-wrap}
.badge{display:inline-block;margin-left:6px;min-width:18px;padding:0 6px;border-radius:99px;background:var(--bad);color:#fff;font-size:12px;font-weight:600;text-align:center}.badge:empty{display:none}
</style></head><body>`;
  if (!adminName) return `${head}
<div id="login" class="card">
  <b style="color:var(--accent)">${escapeHtml(serverName)}</b><h2 style="margin:6px 0 14px">Вход в админку</h2>
  <form id="lf" method="post"><label>Ник или почта<input name="login" required autocomplete="username"></label>
  <label>Пароль<input name="password" type="password" required autocomplete="current-password"></label>
  <button class="a p" style="width:100%;padding:10px">Войти</button></form><p id="err"></p>
</div>
<script nonce="${nonce}">
(() => {
  const api = (path, init) => fetch('/admin/api' + path, init);
  // A link from a mail doesn't carry a SameSite=Strict cookie; a reload from this page does.
  if (!location.search) api('/me').then((r) => { if (r.ok) location.replace('/admin?in'); });
  document.querySelector('#lf').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.querySelector('#err'); err.textContent = '';
    const f = new FormData(e.target);
    const res = await api('/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: f.get('login'), password: f.get('password') }) });
    if (res.ok) return location.replace('/admin?in');
    err.textContent = (await res.json().catch(() => ({}))).errorMessage || ('Ошибка ' + res.status);
  });
})();
</script></body></html>`;
  return `${head}
<div id="app">
<header><b>${escapeHtml(serverName)}</b>
<nav id="tabs"><button data-t="pending">На рассмотрении<span class="badge" id="badge"></span></button><button data-t="users">Игроки<span id="n-users"></span></button><button data-t="off">Деактивированные<span id="n-off"></span></button><button data-t="news">Новости</button><button data-t="audit">Журнал</button></nav>
<span class="sp"></span><span class="muted">${escapeHtml(adminName)}</span><button class="a" id="logout">Выйти</button></header>
<main id="view"></main></div>
<script nonce="${nonce}">
(() => {
  const STATUS = {pending_email:'ждёт почту',pending_approval:'ждёт одобрения',active:'активен',rejected:'отклонён',banned:'забанен',deactivated:'деактивирован'};
  const BS = {none:'квента: нет',pending:'квента: на рассмотрении',approved:'квента: одобрена',rejected:'квента: отклонена'};
  const ACTION = {approve:'Одобрить',reject:'Отклонить',ban:'Бан',unban:'Разбан',delete:'Удалить',deactivate:'Деактивировать',activate:'Активировать'};
  const AUDIT = {approve:'одобрил',reject:'отклонил',ban:'забанил',unban:'разбанил',delete:'удалил',news_create:'добавил новость',news_delete:'удалил новость',backstory_edit:'изменил квенту',backstory_approve:'одобрил квенту',backstory_reject:'отклонил квенту',discord_edit:'изменил Discord ID',reset_link:'создал ссылку сброса пароля',deactivate:'деактивировал',activate:'активировал'};
  const ALLOWED = {approve:['pending_email','pending_approval','rejected'],reject:['pending_email','pending_approval'],ban:['pending_email','pending_approval','active','rejected','deactivated'],unban:['banned'],delete:['pending_email','pending_approval','rejected'],deactivate:['active'],activate:['deactivated']};
  let tab = 'pending';
  const $ = (s) => document.querySelector(s);
  const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e[k] = v; } for (const c of kids) if (c != null) e.append(c); return e; };
  const fmt = (iso) => iso ? new Date(iso).toLocaleString('ru-RU', {dateStyle:'short', timeStyle:'short'}) : '—';

  const toLogin = () => location.replace('/admin?in');
  async function api(method, path, body) {
    const res = await fetch('/admin/api' + path, { method, headers: { 'X-Admin': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 401) { toLogin(); throw new Error('Сессия истекла, войдите снова.'); }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.errorMessage || ('Ошибка ' + res.status));
    return data;
  }
  $('#logout').addEventListener('click', async () => { try { await api('POST', '/logout'); } catch {} toLogin(); });
  $('#tabs').addEventListener('click', (e) => { const t = e.target.closest('button')?.dataset.t; if (t) { tab = t; render(); } });

  // Everything an admin still has to decide on: new accounts and (re)submitted backstories.
  const waitingAccounts = (all) => all.filter((u) => u.status === 'pending_approval');
  const waitingBackstories = (all) => all.filter((u) => u.status === 'active' && !u.isAdmin && u.backstoryStatus === 'pending');
  const waitingReturns = (all) => all.filter((u) => u.status === 'deactivated' && u.reactivationRequestedAt);
  // A deactivated account is not a player of the server: it has its own tab and is left out of the players count.
  const activePlayers = (all) => all.filter((u) => u.status === 'active');
  const deactivated = (all) => all.filter((u) => u.status === 'deactivated');
  function showCount(all) {
    $('#n-users').textContent = ' (' + activePlayers(all).length + ')';
    $('#n-off').textContent = ' (' + deactivated(all).length + ')';
    const n = waitingAccounts(all).length + waitingBackstories(all).length + waitingReturns(all).length;
    $('#badge').textContent = n || '';
    document.title = (n ? '(' + n + ') ' : '') + 'Админка';
  }
  // Keeps the counter fresh without re-rendering, so nothing typed on the page is lost.
  setInterval(() => { api('GET', '/users').then(showCount).catch(() => {}); }, 60000);

  function backstoryCard(u) {
    const pics = el('div', {});
    for (const id of u.images) thumb(id).then((i) => pics.append(i));
    return el('div', { class: 'card' },
      el('h3', { textContent: u.username }),
      el('div', { class: 'muted', textContent: u.email + (u.discordId ? ' · Discord: ' + u.discordId : '') }),
      el('p', { class: 'pre', textContent: u.backstory }), pics,
      el('div', { class: 'acts' },
        el('button', { class: 'a p', textContent: 'Одобрить квенту', onclick: () => review(u, 'approve') }),
        el('button', { class: 'a d', textContent: 'Отклонить квенту', onclick: () => review(u, 'reject') })));
  }

  async function act(u, action) {
    let reason;
    if (action === 'ban' || action === 'reject') { reason = prompt(ACTION[action] + ' ' + u.username + '. Причина (необязательно):'); if (reason === null) return; }
    else if (action === 'delete' && !confirm('Удалить заявку ' + u.username + '? Ник освободится.')) return;
    else if (action === 'deactivate' && !confirm('Деактивировать ' + u.username + '? Зайти на сервер не получится, пока вы не активируете аккаунт. Данные сохранятся.')) return;
    try { await api('POST', '/users/' + u.id + '/' + action, { reason: reason || undefined }); render(); } catch (err) { alert(err.message); }
  }

  // The session cookie goes along with the image request by itself.
  async function thumb(id) {
    const src = '/admin/api/images/' + id;
    return el('img', { src, style: 'height:90px;margin:4px;border-radius:6px;border:1px solid var(--border);cursor:zoom-in', alt: 'Фото к квенте', onclick: () => window.open(src, '_blank') });
  }
  async function review(u, decision) {
    let reason;
    if (decision === 'reject') { reason = prompt('Причина отказа (её увидит игрок):'); if (!reason) return; }
    try { await api('POST', '/users/' + u.id + '/backstory-review', { decision, reason }); render(); } catch (err) { alert(err.message); }
  }

  function returnCard(u) {
    return el('div', { class: 'card' },
      el('h3', { textContent: u.username }),
      el('div', { class: 'muted', textContent: u.email + (u.discordId ? ' · Discord: ' + u.discordId : '') }),
      el('p', { class: 'muted', textContent: 'Просит активацию с ' + fmt(u.reactivationRequestedAt) + ' · последний вход: ' + fmt(u.lastSeenAt) }),
      el('button', { class: 'a p', textContent: 'Окей', onclick: () => act(u, 'activate') }));
  }

  function usersTable(list, empty) {
    if (!list.length) return el('p', { class: 'muted', textContent: empty });
    const rows = list.flatMap((u) => {
      const ta = el('textarea', { value: u.backstory, maxLength: 10000 });
      const save = el('button', { class: 'a p', textContent: 'Сохранить квенту', onclick: async () => { try { u.backstory = (await api('PUT', '/users/' + u.id + '/backstory', { backstory: ta.value })).backstory; alert('Сохранено.'); } catch (err) { alert(err.message); } } });
      const dc = el('input', { value: u.discordId || '', placeholder: 'Discord ID (17–20 цифр)', maxLength: 20, inputMode: 'numeric' });
      const dcSave = el('button', { class: 'a', textContent: 'Сохранить Discord ID', onclick: async () => { try { u.discordId = (await api('PUT', '/users/' + u.id + '/discord', { discordId: dc.value })).discordId; alert('Сохранено.'); render(); } catch (err) { alert(err.message); } } });
      const resetBtn = u.isAdmin ? null : el('button', { class: 'a', textContent: 'Ссылка для сброса пароля', onclick: async () => { try { const { url } = await api('POST', '/users/' + u.id + '/reset-link'); try { await navigator.clipboard.writeText(url); } catch {} prompt('Ссылка для ' + u.username + ' (действует 1 час, скопирована). Отправьте её игроку:', url); } catch (err) { alert(err.message); } } });
      const pics = el('div', {}); let loaded = false;
      const rev = u.backstoryStatus === 'none' ? null : el('div', { class: 'acts' },
        el('button', { class: 'a p', textContent: 'Одобрить квенту', disabled: u.backstoryStatus === 'approved', onclick: () => review(u, 'approve') }),
        el('button', { class: 'a d', textContent: 'Отклонить квенту', onclick: () => review(u, 'reject') }));
      const detail = el('tr', { hidden: true }, el('td', { colSpan: 5 }, el('div', { class: 'muted', textContent: 'Квента ' + u.username + ' — ' + BS[u.backstoryStatus] + (u.backstoryReview ? ' (' + u.backstoryReview + ')' : '') }), ta, save, el('div', { class: 'muted', textContent: 'Discord ID' }), dc, dcSave, el('div', {}, resetBtn), pics, rev));
      const toggle = el('button', { class: 'a', textContent: u.backstory ? 'Квента' : 'Квента (пусто)', onclick: () => { detail.hidden = !detail.hidden; if (!detail.hidden && !loaded) { loaded = true; for (const id of u.images) thumb(id).then((i) => pics.append(i)); } } });
      const main = el('tr', {},
        el('td', {}, el('div', { textContent: u.username + (u.isAdmin ? ' ★' : '') }), el('div', { class: 'muted', textContent: u.email }), u.discordId ? el('div', { class: 'muted', textContent: 'Discord: ' + u.discordId }) : null),
        el('td', {}, el('span', { class: 'st ' + u.status, textContent: STATUS[u.status] || u.status }), u.statusReason ? el('div', { class: 'muted', textContent: u.statusReason }) : null, u.reactivationRequestedAt ? el('div', { class: 'muted', textContent: 'просит активацию' }) : null, el('div', { class: 'muted', textContent: BS[u.backstoryStatus] })),
        el('td', { class: 'muted', textContent: fmt(u.createdAt) }),
        el('td', { class: 'muted', textContent: fmt(u.lastSeenAt) }),
        el('td', {}, el('div', { class: 'acts' }, toggle, ...Object.keys(ACTION).filter((a) => ALLOWED[a].includes(u.status) && !u.isAdmin).map((a) =>
          el('button', { class: 'a' + (a === 'approve' || a === 'unban' || a === 'activate' ? ' p' : a === 'ban' || a === 'delete' ? ' d' : ''), textContent: ACTION[a], onclick: () => act(u, a) })))),
      );
      return [main, detail];
    });
    return el('div', { class: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ...['Игрок', 'Статус', 'Создан', 'Заходил', ''].map((h) => el('th', { textContent: h })))), el('tbody', {}, ...rows)));
  }

  async function render() {
    for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', b.dataset.t === tab);
    const view = $('#view'); view.replaceChildren(el('p', { class: 'muted', textContent: 'Загрузка…' }));
    try {
      const all = await api('GET', '/users');
      showCount(all);
      if (tab === 'pending' || tab === 'users' || tab === 'off') {
        if (tab === 'pending') {
          const waiting = waitingAccounts(all);
          const quests = waitingBackstories(all);
          const noMail = all.filter((u) => u.status === 'pending_email');
          const returns = waitingReturns(all);
          view.replaceChildren(
            ...(returns.length ? [el('h3', { textContent: 'Просят активацию (' + returns.length + ')' }), ...returns.map(returnCard)] : []),
            el('div', { class: 'card' }, el('h3', { textContent: 'Новые аккаунты (' + waiting.length + ')' }), usersTable(waiting, 'Новых заявок нет.')),
            el('h3', { textContent: 'Квенты на проверке (' + quests.length + ')' }),
            ...(quests.length ? quests.map(backstoryCard) : [el('div', { class: 'card muted', textContent: 'Квент на проверке нет.' })]),
            el('div', { class: 'card' }, el('h3', { textContent: 'Не подтвердили почту (' + noMail.length + ')' }), usersTable(noMail, 'Таких нет.')));
        } else if (tab === 'users') {
          const players = activePlayers(all);
          // Waiting, rejected and banned accounts still need a place to be managed from.
          const rest = all.filter((u) => u.status !== 'active' && u.status !== 'deactivated');
          view.replaceChildren(
            el('div', { class: 'card' }, el('h3', { textContent: 'Активные игроки (' + players.length + ')' }), usersTable(players, 'Пока никого.')),
            ...(rest.length ? [el('div', { class: 'card' }, el('h3', { textContent: 'Остальные аккаунты (' + rest.length + ')' }), usersTable(rest, ''))] : []));
        } else {
          // Those asking to come back go first.
          const off = deactivated(all).sort((a, b) => !!b.reactivationRequestedAt - !!a.reactivationRequestedAt);
          view.replaceChildren(el('div', { class: 'card' }, el('h3', { textContent: 'Деактивированные (' + off.length + ')' }), usersTable(off, 'Деактивированных аккаунтов нет.')));
        }
      } else if (tab === 'news') {
        const list = await api('GET', '/news');
        const form = el('form', {}, el('label', {}, 'Заголовок', el('input', { name: 'title', required: true, maxLength: 200 })), el('label', {}, 'Текст', el('textarea', { name: 'body', required: true, maxLength: 5000 })), el('button', { class: 'a p', textContent: 'Опубликовать' }));
        form.addEventListener('submit', async (e) => { e.preventDefault(); const f = new FormData(form); try { await api('POST', '/news', { title: f.get('title'), body: f.get('body') }); render(); } catch (err) { alert(err.message); } });
        view.replaceChildren(el('div', { class: 'card' }, el('h3', { textContent: 'Новая новость' }), form),
          ...list.map((n) => el('div', { class: 'card' }, el('div', { class: 'muted', textContent: fmt(n.createdAt) }), el('h3', { textContent: n.title, style: 'margin:4px 0' }), el('div', { class: 'pre', textContent: n.body }),
            el('p', {}, el('button', { class: 'a d', textContent: 'Удалить', onclick: async () => { if (confirm('Удалить новость?')) { try { await api('DELETE', '/news/' + n.id); render(); } catch (err) { alert(err.message); } } } })))));
      } else {
        const list = await api('GET', '/audit');
        view.replaceChildren(el('div', { class: 'card' }, el('h3', { textContent: 'Журнал действий' }), list.length ? el('div', { class: 'scroll' }, el('table', {}, el('tbody', {}, ...list.map((r) => el('tr', {},
          el('td', { class: 'muted', textContent: fmt(r.createdAt) }),
          el('td', { textContent: (r.admin || '?') + ' ' + (AUDIT[r.action] || r.action) + ' ' + ((r.details && (r.details.username || r.details.title)) || '') }),
          el('td', { class: 'muted', textContent: (r.details && r.details.reason) || '' })))))) : el('p', { class: 'muted', textContent: 'Пусто.' })));
      }
    } catch (err) { view.replaceChildren(el('p', { id: 'err', textContent: err.message })); }
  }

  render();
})();
</script></body></html>`;
}
