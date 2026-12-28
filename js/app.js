'use strict';
const CFG = window.CONFIG, sb = supabase.createClient(CFG.url, CFG.key);
const $ = s => document.querySelector(s), app = $('#app'), dlg = $('#dlg');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ICO = {
  spade: 'M12 2C7 7 3 10 3 14a4.6 4.6 0 0 0 7.9 3.2C10.7 19 10 20.6 8.5 22h7c-1.5-1.4-2.2-3-2.4-4.8A4.6 4.6 0 0 0 21 14c0-4-4-7-9-12z',
  heart: 'M12 21C5 15.500 2.500 12 2.500 8.300 2.500 5.300 4.800 3.200 7.500 3.200c1.900 0 3.500 1 4.500 2.700 1-1.700 2.600-2.700 4.500-2.700 2.700 0 5 2.100 5 5.100 0 3.700-2.500 7.200-9.500 12.700z',
  club: 'M12 2a4.700 4.700 0 0 0-4 7.200A4.700 4.700 0 1 0 10.900 17C10.700 19 10 20.600 8.500 22h7c-1.500-1.400-2.200-3-2.400-5A4.700 4.700 0 1 0 16 9.200 4.700 4.700 0 0 0 12 2z',
  diamond: 'M12 2l8 10-8 10-8-10z',
  crown: 'M3 7l4.500 4L12 4l4.500 7L21 7l-2 11H5zM5 19.500h14V22H5z'
};
const ic = n => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICO[n]}"/></svg>`;
const SUITS = ['spade', 'heart', 'club'], RAR = ['', 'Comum', 'Rara', 'Lendária'];
const S = { view: 'home', data: null, key: '', pick: null, pts: 1, draft: null, urls: {}, previews: {}, busy: false };

// ---------- Datas: dias de calendário em Bruxelas ----------
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const days = (a, b) => Math.round((Date.parse(b + 'T00:00Z') - Date.parse(a + 'T00:00Z')) / 864e5);
const left = n => n === 1 ? 'Falta 1 dia' : `Faltam ${n} dias`;
const fmt = (d, o = { day: 'numeric', month: 'long', year: 'numeric' }) => d ? new Date(d + 'T00:00Z').toLocaleDateString('pt-PT', { ...o, timeZone: 'UTC' }) : '';

function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), 4000); }
function msg(e) {
  const m = e?.message || '';
  if (/fetch|network|load failed/i.test(m)) return 'Sem ligação. Tenta outra vez.';
  if (/invalid login/i.test(m)) return 'Utilizador ou palavra-passe errados.';
  if (/different from the old/i.test(m)) return 'Escolhe uma palavra-passe diferente da atual.';
  if (/password/i.test(m) && !/palavra/i.test(m)) return 'Palavra-passe recusada. Usa uma mais longa, com letras e números, ou sai e volta a entrar.';
  return m || 'Algo correu mal. Tenta outra vez.';
}
const un = r => { if (r.error) throw r.error; return r.data; };
const rpc = async (n, a) => un(await sb.rpc(n, a));
const all = async (t, o) => { let q = sb.from(t).select('*'); if (o) q = q.order(o); return un(await q); };

// ---------- Dados ----------
async function load(force) {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { S.data = null; S.key = ''; return login(); }
  const uid = session.user.id;
  const [players, settings, phrases, rounds, stories, secrets, bets, votes] = await Promise.all(
    [all('players', 'display_name'), all('settings'), all('phrases', 'day'), all('rounds', 'number'), all('stories', 'position'), all('story_secrets'), all('bets'), all('rarity_votes')]);
  const me = players.find(p => p.user_id === uid && p.active);
  const d = { uid, me, players, settings: settings[0], phrases, rounds, stories, bets, votes, lies: secrets.filter(x => x.is_lie).map(x => x.story_id), today: today() };
  if (me) {
    d.cur = rounds.find(r => r.status !== 'revealed');
    [d.turns, d.canOpen, d.who, d.rank] = await Promise.all([rpc('upcoming_turns'), rpc('can_open_round'),
      d.cur?.status === 'betting' ? rpc('who_bet', { p_round: d.cur.id }).then(x => x.map(y => y.player_id)) : [],
      CFG.fase >= 2 ? rpc('rankings') : []]);
    if (CFG.fase >= 2) await signPhotos([...stories, { photo_path: settings[0]?.cover_path }]);
  }
  const key = JSON.stringify(d), changed = key !== S.key;
  S.data = d; S.key = key;
  if (S.draft && !(d.cur?.id === S.draft.round && d.cur.status === 'writing')) { S.draft = null; if (S.view === 'write') S.view = 'home'; }
  if (force || (changed && !editing())) render();
}
async function signPhotos(stories) {
  const need = stories.map(s => s.photo_path).filter(p => p && !(S.urls[p]?.t > Date.now() - 3e6));
  if (!need.length) return;
  for (const x of un(await sb.storage.from('fotos').createSignedUrls(need, 3600))) if (x.signedUrl) S.urls[x.path] = { u: x.signedUrl, t: Date.now() };
}
const editing = () => S.view === 'write' || dlg.open || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
const name = id => esc(S.data.players.find(p => p.id === id)?.display_name || 'Jogador');
const storiesOf = r => S.data.stories.filter(s => s.round_id === r.id);
const abroad = () => { const p = S.data.players.find(p => p.is_abroad && p.active); return p ? esc(p.display_name).replace(/ /g, '\u00a0') : 'nosso viajante'; };
const photo = p => CFG.fase >= 2 && p && (S.previews[p] || S.urls[p]?.u) ? `<img class="photo" alt="" src="${esc(S.previews[p] || S.urls[p].u)}">` : '';

// ---------- Ecrãs ----------
const hero = (img, slim) => `<header class="hero ${slim ? 'slim' : ''}" role="img" aria-label="Bluff da Semana"><span class="t1">Bluff</span><img ${img ? `src="${esc(img)}"` : 'class="art" src="icons/cartas.webp"'} alt=""><span class="t2">da</span><span class="t3">Semana</span></header>`;
function login() {
  app.innerHTML = `${hero()}<form class="login" data-form="login">
  <div class="card"><label for="u">Utilizador</label><input id="u" name="u" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required>
  <label for="p">Palavra-passe</label><input id="p" name="p" type="password" autocomplete="current-password" required><button class="big">Entrar na mesa</button></div></form><p class="route">PT BE NL</p>`;
}
function render() {
  const d = S.data; if (!d) return login();
  if (!d.me) { app.innerHTML = `<div class="card count"><strong>Quase lá</strong><p>A tua conta ainda não está ativa. Fala com o administrador.</p><button class="alt" data-do="logout">Sair</button></div>`; return; }
  const V = { home, write, history, rank, album, more };
  const tabs = [['home', 'spade', 'Jogo'], ['history', 'heart', 'Rondas'], ...(CFG.fase >= 2 ? [['rank', 'crown', 'Pódio']] : []), ...(CFG.fase >= 3 ? [['album', 'diamond', 'Álbum']] : []), ['more', 'club', 'Mais']];
  app.innerHTML = V[S.view]() + `<nav aria-label="Menu">${tabs.map(([v, i, t]) => `<button data-do="go" data-v="${v}" ${S.view === v ? 'aria-current="page"' : ''}>${ic(i)}${t}</button>`).join('')}</nav>`;
}
function counter() {
  const d = S.data, n = days(d.settings.departure_date, d.today) + 1, r = d.settings.reunion_date && days(d.today, d.settings.reunion_date);
  const say = n > 0 && d.phrases.find(p => p.day === n);
  return `<section class="card count"><strong>${n > 0 ? `Dia ${n} do ${abroad()} lá fora` : `${left(1 - n)} para a aventura`}</strong>${say ? `<p class="say">${esc(say.text)}</p>` : ''}
  <div class="meet">${r === 0 ? 'O reencontro é hoje!' : r > 0 ? `${left(r)} para o próximo reencontro` : 'Próximo reencontro: por marcar'}</div></section>`;
}
const storyInner = (s, i) => `<span class="suit ${i % 2 ? 'r' : ''}">${ic(SUITS[i % 3])}</span><h3>${esc(s.title)}</h3><span class="soft small">${fmt(s.story_date)} · ${esc(s.place)}</span>${photo(s.photo_path)}<div class="body">${esc(s.body)}</div>`;
function home() {
  const d = S.data, r = d.cur; let h = hero(S.urls[d.settings.cover_path]?.u, !!r) + counter();
  if (!r) {
    const nx = d.turns[0], last = d.rounds.at(-1);
    const deal = last && seen() !== last.id; if (deal) { S.dealt = last.id; try { localStorage.setItem('visto', last.id); } catch {} }
    const res = last ? `<div class="${deal ? 'deal' : ''}"><h2 id="res">${S.dealt === last.id ? `Ronda ${last.number} revelada` : 'Último resultado'}</h2>${verdict(last)}${result(last, deal)}</div>` : '';
    if (S.dealt === last?.id) h += res;
    h += `<h2>Próxima ronda</h2><div class="card"><h3>${nx ? `Narrador: ${name(nx.player_id)}` : 'Ainda sem jogadores'}</h3>
    ${d.canOpen && nx ? '<button class="big" data-do="open">Abrir ronda</button>' : '<p class="soft">A mesa está à espera da próxima ronda.</p>'}</div>`;
    if (S.dealt !== last?.id) h += res;
    if (deal) requestAnimationFrame(() => $('#res')?.scrollIntoView({ block: 'start' }));
    return h;
  }
  h += `<h2>Ronda ${r.number} · ${name(r.narrator_id)}</h2>`;
  const mine = r.narrator_id === d.me.id;
  if (r.status === 'writing') return h + (mine
    ? `<div class="card"><h3>És tu a contar!</h3><p>Escreve duas histórias verdadeiras e uma falsa.</p><button class="big" data-do="write">Escrever histórias</button></div>`
    : `<div class="card"><h3>${name(r.narrator_id)} está a preparar as histórias</h3><p class="soft">As apostas abrem assim que as três cartas estiverem na mesa.</p></div>`);
  const st = storiesOf(r), bet = d.bets.find(b => b.round_id === r.id && b.player_id === d.me.id);
  const others = d.players.filter(p => p.active && p.id !== r.narrator_id);
  const who = `<div class="card"><h3>Apostas: ${others.filter(p => d.who.includes(p.id)).length} de ${others.length}</h3><ul class="list">${others.map(p => `<li><span>${esc(p.display_name)}</span><span class="${d.who.includes(p.id) ? 'plus' : 'soft'}">${d.who.includes(p.id) ? 'Já apostou' : 'A pensar'}</span></li>`).join('')}</ul>
  ${mine || d.me.is_admin ? '<button class="big alt" data-do="reveal">Revelar</button>' : ''}</div>`;
  if (mine) return h + who + st.map((s, i) => `<article class="card story">${storyInner(s, i)}</article>`).join('');
  const pick = S.pick ?? bet?.story_id, pts = S.ptsSet ? S.pts : bet?.points || 1;
  const same = bet && bet.story_id === pick && bet.points === pts;
  return h + `<p>Duas são verdadeiras. Toca na que achas <strong>falsa</strong>.</p><section class="table">` +
    st.map((s, i) => `<button class="card story pick" data-do="pick" data-id="${s.id}" aria-pressed="${s.id === pick}">${storyInner(s, i)}</button>`).join('') +
    (pick ? `<div class="betbar"><span id="ql">${bet && same ? 'A tua aposta' : 'Quantos pontos?'}</span><div class="chips" role="group" aria-labelledby="ql">${[1, 2, 3].map(n => `<button data-do="pts" data-n="${n}" aria-label="${n} ${n > 1 ? 'pontos' : 'ponto'}" aria-pressed="${n === pts}">${n}</button>`).join('')}</div>
    <button data-do="bet" ${same ? 'disabled' : ''}>${same ? 'Apostado' : bet ? 'Mudar' : 'Apostar'}</button></div>` : '') +
    `</section><p class="small">Podes mudar a aposta até à revelação. A última aposta revela logo a ronda.</p>` + who;
}
const seen = () => { try { return localStorage.getItem('visto'); } catch { return S.dealt; } };
function verdict(r) {
  const d = S.data, bets = d.bets.filter(b => b.round_id === r.id), mine = bets.find(b => b.player_id === d.me.id), n = bets.filter(b => !d.lies.includes(b.story_id)).length;
  const [t, c] = r.narrator_id === d.me.id ? [n ? `Enganaste ${n} ${n > 1 ? 'pessoas' : 'pessoa'}!` : 'Ninguém caiu no teu bluff.', n ? 'win' : '']
    : !mine ? ['Desta vez não apostaste.', ''] : d.lies.includes(mine.story_id) ? [`Apanhaste a mentira! +${mine.points}`, 'win'] : [`Caíste no bluff. −${mine.points}`, 'lose'];
  return `<p class="verdict ${c}">${t}</p>`;
}
function result(r, deal) {
  const d = S.data, bets = d.bets.filter(b => b.round_id === r.id);
  let k = 0;
  return storiesOf(r).map((s, i) => { const lie = d.lies.includes(s.id); return `<div class="slot" style="--d:${lie ? 1.9 : .4 + .7 * k++}s">${deal ? `<i class="back">${ic('diamond')}</i>` : ''}<article class="card story ${lie ? 'lied' : ''}"><span class="tag ${lie ? 'lie' : ''}">${lie ? 'Falsa' : 'Verdadeira'}</span>${storyInner(s, i)}</article></div>`; }).join('') +
    `<div class="card"><h3>Pontos</h3><ul class="list">${d.players.filter(p => p.id !== r.narrator_id && (p.active || bets.some(b => b.player_id === p.id))).map(p => { const b = bets.find(b => b.player_id === p.id), ok = b && d.lies.includes(b.story_id); return `<li><span>${esc(p.display_name)}</span><span class="${b ? ok ? 'plus' : 'minus' : 'soft'}">${b ? (ok ? '+' : '−') + b.points : '0 · não apostou'}</span></li>`; }).join('')}</ul></div>`;
}
function history() {
  const rs = S.data.rounds.filter(r => r.status === 'revealed').reverse();
  return `<h1>Rondas</h1>` + (rs.length ? rs.map(r => `<details><summary>Ronda ${r.number} · ${name(r.narrator_id)}</summary>${result(r)}${S.data.me.is_admin ? `<button class="alt" data-do="del" data-id="${r.id}">Apagar esta ronda</button>` : ''}</details>`).join('') : '<p class="soft">As rondas reveladas aparecem aqui.</p>');
}
function write() {
  const r = S.data.cur;
  if (!S.draft) {
    const st = storiesOf(r);
    S.draft = { round: r.id, s: [0, 1, 2].map(i => { const x = st[i] || {}; return { title: x.title || '', body: x.body || '', story_date: x.story_date || '', place: x.place || '', photo_path: x.photo_path || '', is_lie: S.data.lies.includes(x.id) }; }) };
  }
  return `<h1>As tuas histórias</h1><p>Duas verdadeiras e uma falsa. A ordem é baralhada quando publicares.</p><form data-form="stories" novalidate>` + S.draft.s.map((s, i) => `<fieldset class="card" style="border:0"><h3>História ${i + 1}</h3>
  <label for="t${i}">Título</label><input id="t${i}" data-i="${i}" data-f="title" maxlength="80" value="${esc(s.title)}">
  <label for="b${i}">História</label><textarea id="b${i}" data-i="${i}" data-f="body" maxlength="2000">${esc(s.body)}</textarea>
  <label for="d${i}">Data</label><input id="d${i}" type="date" data-i="${i}" data-f="story_date" value="${esc(s.story_date)}">
  <label for="l${i}">Local</label><input id="l${i}" data-i="${i}" data-f="place" maxlength="80" value="${esc(s.place)}">
  ${CFG.fase >= 2 ? `<label for="f${i}">Foto (opcional)</label>${photo(s.photo_path)}<div class="file"><span>${s.photo_path ? 'Trocar foto' : 'Escolher foto'}</span><input id="f${i}" type="file" accept="image/*" data-photo="${i}"></div>${s.photo_path ? `<button type="button" class="alt big" data-do="nophoto" data-i="${i}">Remover foto</button>` : ''}` : ''}
  <div class="chips" style="margin-top:14px"><button type="button" data-do="lie" data-i="${i}" aria-pressed="${s.is_lie}">${s.is_lie ? 'Esta é a falsa' : 'Marcar como falsa'}</button></div></fieldset>`).join('') +
    `<button type="button" class="big alt" data-do="draft">Guardar rascunho</button><button class="big gold">Pôr as cartas na mesa</button></form>`;
}
function rank() {
  const R = S.data.rank, tb = (t, sub, f, n, unit) => { const l = R.filter(x => +x[n] > 0).sort((a, b) => b[f] - a[f]);
    return `<h2>${t}</h2><div class="card"><p class="soft small">${sub}</p>${l.length ? `<ul class="list">${l.map(x => `<li class="${+x[f] === +l[0][f] ? 'top' : ''}"><span>${1 + l.filter(y => +y[f] > +x[f]).length}.º ${name(x.player_id)}<br><span class="soft small">${x[n]} ${+x[n] === 1 ? unit[0] : unit[1]}</span></span><strong>${(+x[f]).toLocaleString('pt-PT', { maximumFractionDigits: 2 }).replace('-', '−')}</strong></li>`).join('')}</ul>` : '<p>Ainda sem resultados.</p>'}</div>`; };
  return `<h1>Pódio</h1>` + tb('Melhor Detetive', 'Média de pontos por ronda apostada', 'detective', 'bets', ['ronda apostada', 'rondas apostadas']) + tb('Melhor Mentiroso', 'Média de pessoas enganadas por ronda narrada', 'liar', 'narrated', ['ronda narrada', 'rondas narradas']);
}
function rarity(id) {
  const v = S.data.votes.filter(x => x.story_id === id), c = [0, 0, 0, 0]; v.forEach(x => c[x.rarity]++);
  let best = 0; for (let i = 1; i < 4; i++) if (c[i] && c[i] >= c[best]) best = i;
  return { best, n: v.length, mine: v.find(x => x.player_id === S.data.me.id)?.rarity };
}
const cards = () => { const ok = S.data.rounds.filter(r => r.status === 'revealed').map(r => r.id); return S.data.stories.filter(s => ok.includes(s.round_id) && !S.data.lies.includes(s.id)); };
function album() {
  const g = {}; cards().sort((a, b) => b.story_date.localeCompare(a.story_date)).forEach(s => (g[s.story_date.slice(0, 7)] ??= []).push(s));
  return `<h1>Álbum</h1>` + (Object.keys(g).length ? Object.entries(g).map(([m, l]) => `<h2 class="month">${fmt(m + '-01', { month: 'long', year: 'numeric' })}</h2><div class="album">${l.map(s => { const r = rarity(s.id); return `<button class="mini r${r.best}" data-do="card" data-id="${s.id}">${photo(s.photo_path) || `<span class="nop">${ic('diamond')}</span>`}<h3>${esc(s.title)}</h3><span class="soft small">${fmt(s.story_date)}<br>${esc(s.place)}</span><span class="rar">${r.best ? RAR[r.best] : 'Raridade por votar'}</span></button>`; }).join('')}</div>`).join('') : '<p class="soft">Depois da revelação, as histórias verdadeiras viram cartas aqui.</p>');
}
function openCard(id) {
  const s = S.data.stories.find(x => x.id === id), r = rarity(id), rd = S.data.rounds.find(x => x.id === s.round_id);
  dlg.innerHTML = `<h2 style="margin-top:0">${esc(s.title)}</h2><p class="soft small">${fmt(s.story_date)} · ${esc(s.place)} · contada por ${name(rd.narrator_id)}</p>${photo(s.photo_path)}<p style="white-space:pre-wrap">${esc(s.body)}</p>
  <h3>${r.best ? RAR[r.best] : 'Que raridade tem?'}</h3><p class="small">${r.n === 1 ? '1 voto' : r.n + ' votos'}</p><div class="chips">${[1, 2, 3].map(n => `<button style="padding:8px 4px" data-do="vote" data-id="${id}" data-n="${n}" aria-pressed="${r.mine === n}">${RAR[n]}</button>`).join('')}</div><div class="foot"><button class="big" data-do="close">Fechar</button></div>`;
  if (!dlg.open) { dlg.showModal(); dlg.scrollTop = 0; }
}
function more() {
  const d = S.data; let h = `<h1>Mais</h1><div class="card"><h3>Olá, ${esc(d.me.display_name)}</h3>
  <details><summary>Instalar no iPhone</summary><p>Abre esta página no Safari, toca em Partilhar e escolhe “Adicionar ao ecrã principal”.</p></details>
  <details><summary>Instalar no Android</summary><p>Abre esta página no Chrome, toca no menu ⋮ e escolhe “Instalar aplicação” ou “Adicionar ao ecrã principal”.</p></details><details><summary>Mudar palavra-passe</summary><form data-form="pass"><input type="hidden" name="username" autocomplete="username" value="${esc(d.me.username)}"><label for="np">Nova palavra-passe (10 caracteres ou mais)</label><input id="np" name="a" type="password" autocomplete="new-password" minlength="10" required><label for="np2">Repete a palavra-passe</label><input id="np2" name="b" type="password" autocomplete="new-password" minlength="10" required><button class="big">Guardar palavra-passe</button></form></details>
  <button class="alt" data-do="logout">Sair da conta</button></div>`;
  if (!d.me.is_admin) return h;
  const act = d.players.filter(p => p.active);
  h += `<h2>Administração</h2>`;
  if (d.cur) h += `<div class="card"><h3>Ronda ${d.cur.number} a decorrer</h3><p>Cancelar apaga as histórias e as apostas, e devolve a vez ao narrador.</p><button class="alt" data-do="del" data-id="${d.cur.id}">Cancelar ronda</button></div>`;
  h += `<details class="card box" data-k="turns" ${S.open?.turns ? 'open' : ''}><summary>Próximos narradores</summary><p class="soft small">Escolhe outro nome para trocar a vez.</p>${d.turns.map((t, i) => `<div class="row" style="margin-top:10px"><select aria-label="Vez ${i + 1}" data-swap="${t.id}">${act.map(p => `<option value="${p.id}" ${p.id === t.player_id ? 'selected' : ''}>${i + 1}. ${esc(p.display_name)}</option>`).join('')}</select>${i ? '' : `<button class="fit alt" data-do="skip" data-id="${t.id}">Saltar</button>`}</div>`).join('')}</details>
  <details class="card box" data-k="reunion" ${S.open?.reunion ? 'open' : ''}><summary>Próximo reencontro</summary><form data-form="reunion"><label for="rd">Data (deixa vazia se não estiver marcada)</label><input id="rd" name="d" type="date" value="${d.settings.reunion_date || ''}"><button class="big">Guardar data</button></form></details>
  <details class="card box" data-k="cover" ${S.open?.cover ? 'open' : ''}><summary>Foto de capa</summary><p class="soft small">Aparece no início, só para quem entra. Usa uma imagem recortada, WebP ou PNG, até 3 MB.</p><label for="cv">Imagem</label><div class="file"><span>Escolher imagem</span><input id="cv" type="file" accept="image/webp,image/png" data-cover></div></details>
  <details class="card box" data-k="players" ${S.open?.players ? 'open' : ''}><summary>Jogadores</summary>${d.players.map(p => `<form data-form="player" data-id="${p.id}" style="border-top:1px solid var(--line);padding:12px 0"><label for="n${p.id}">Utilizador: ${esc(p.username)}</label><div class="row"><input id="n${p.id}" name="n" maxlength="30" required value="${esc(p.display_name)}"><button class="fit">Guardar</button></div>${p.id === d.me.id ? '' : `<button type="button" class="alt" style="margin-top:8px" data-do="active" data-id="${p.id}">${p.active ? 'Desativar' : 'Ativar jogador'}</button>`}</form>`).join('')}
  <details><summary>Adicionar um jogador novo</summary><p>No Supabase, abre Authentication, Users, Add user, Create new user. No email escreve <strong>nome@bluff.invalid</strong>, sem espaços nem acentos, e assinala Auto Confirm User. Depois volta aqui e ativa o jogador.</p></details></details>
  <details class="card box" data-k="phrases" ${S.open?.phrases ? 'open' : ''}><summary>Frases especiais</summary>${d.phrases.map(p => `<form data-form="phrase" style="border-top:1px solid var(--line);padding:12px 0"><input type="hidden" name="d" value="${p.day}"><label for="p${p.day}">Dia ${p.day}</label><textarea id="p${p.day}" name="t" maxlength="200" style="min-height:76px">${esc(p.text)}</textarea><button>Guardar</button></form>`).join('')}
  <form data-form="phrase"><h3>Nova frase</h3><label for="nd">Dia</label><input id="nd" name="d" type="number" inputmode="numeric" min="1" required><label for="nt">Frase</label><input id="nt" name="t" maxlength="200" required><button class="big">Adicionar</button></form><p class="soft small">Para apagar uma frase, deixa o texto vazio e guarda.</p></details>`;
  return h;
}

// ---------- Foto: reduzida no telemóvel (também retira a localização GPS) ----------
async function shrink(file) {
  const u = URL.createObjectURL(file), im = new Image();
  try { im.src = u; await im.decode(); } catch { throw new Error('Não consegui abrir esta foto. Experimenta outra.'); } finally { setTimeout(() => URL.revokeObjectURL(u), 1e4); }
  const k = Math.min(1, 1280 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
  c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height);
  const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .8)); if (!b) throw new Error('Não consegui preparar a foto.'); return b;
}
const uuid = () => crypto.randomUUID ? crypto.randomUUID() : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));

// ---------- Ações ----------
async function run(f) { if (S.busy) return; S.busy = true; try { await f(); } catch (e) { toast(msg(e)); } finally { S.busy = false; } }
const saveDraft = p => rpc('save_stories', { p_round: S.draft.round, p_stories: S.draft.s, p_publish: p });
const go = v => { S.view = v; render(); scrollTo(0, 0); };
const A = {
  go: b => go(b.dataset.v), close: () => { dlg.close(); render(); },
  logout: async () => { await sb.auth.signOut({ scope: 'local' }); S.view = 'home'; S.draft = null; S.pick = null; await load(true); },
  open: async () => { await rpc('open_round'); S.pick = null; S.ptsSet = false; await load(true); },
  write: () => go('write'),
  pick: b => { S.pick = b.dataset.id; const y = scrollY; render(); scrollTo(0, y); },
  pts: b => { if (!S.ptsSet && !S.pick) S.pick = S.data.bets.find(x => x.round_id === S.data.cur.id && x.player_id === S.data.me.id)?.story_id ?? null; S.pts = +b.dataset.n; S.ptsSet = true; const y = scrollY; render(); scrollTo(0, y); },
  bet: async () => { const d = S.data, o = d.bets.find(b => b.round_id === d.cur.id && b.player_id === d.me.id); await rpc('place_bet', { p_story: S.pick ?? o.story_id, p_points: S.ptsSet ? S.pts : o?.points || 1 }); S.pick = null; S.ptsSet = false; await load(true); toast('Aposta na mesa.'); },
  reveal: async () => { if (confirm('Revelar agora? Quem ainda não apostou fica com 0 pontos.')) { await rpc('reveal_round', { p_round: S.data.cur.id }); await load(true); scrollTo(0, 0); } },
  lie: b => { S.draft.s.forEach((s, i) => s.is_lie = i === +b.dataset.i); const y = scrollY; render(); scrollTo(0, y); },
  nophoto: b => { S.draft.s[b.dataset.i].photo_path = ''; const y = scrollY; render(); scrollTo(0, y); },
  draft: async () => { await saveDraft(false); toast('Rascunho guardado. Só tu o vês.'); },
  del: async b => { if (confirm('Apagar esta ronda para sempre, com as histórias e apostas?')) { await rpc('delete_round', { p_round: b.dataset.id }); await load(true); toast('Ronda apagada.'); } },
  skip: async b => { await rpc('skip_turn', { p_turn: +b.dataset.id }); await load(true); toast('Vez saltada.'); },
  active: async b => { const p = S.data.players.find(p => p.id === b.dataset.id); await rpc('update_player', { p_player: p.id, p_name: p.display_name, p_active: !p.active }); await load(true); toast(p.active ? 'Jogador desativado.' : 'Jogador ativado.'); },
  card: b => openCard(b.dataset.id),
  vote: async b => { await rpc('vote_rarity', { p_story: b.dataset.id, p_rarity: +b.dataset.n }); await load(); openCard(b.dataset.id); }
};
const F = {
  login: async f => { const u = f.get('u').trim().toLowerCase(); un(await sb.auth.signInWithPassword({ email: u.includes('@') ? u : u + '@bluff.invalid', password: f.get('p') })); S.view = 'home'; await load(true); scrollTo(0, 0); },
  stories: async () => { if (!confirm('Publicar? Depois já não podes alterar as histórias.')) return; await saveDraft(true); S.draft = null; S.view = 'home'; await load(true); scrollTo(0, 0); toast('Cartas na mesa!'); },
  pass: async f => {
    if (f.get('a') !== f.get('b')) throw new Error('As duas palavras-passe não são iguais.');
    un(await sb.auth.updateUser({ password: f.get('a') })); render(); toast('Palavra-passe mudada.');
  },
  reunion: async f => { await rpc('set_reunion', { p_date: f.get('d') || null }); await load(true); toast('Data guardada.'); },
  player: async (f, e) => { const p = S.data.players.find(p => p.id === e.dataset.id); await rpc('update_player', { p_player: p.id, p_name: f.get('n'), p_active: p.active }); await load(true); toast('Nome guardado.'); },
  phrase: async f => { await rpc('save_phrase', { p_day: +f.get('d'), p_text: f.get('t') }); await load(true); toast('Frase guardada.'); }
};
document.addEventListener('click', e => { const b = e.target.closest('[data-do]'); if (b) run(() => A[b.dataset.do](b)); });
document.addEventListener('submit', e => { e.preventDefault(); const f = e.target; if (f.dataset.form) run(() => F[f.dataset.form](new FormData(f), f)); });
document.addEventListener('input', e => { const t = e.target; if (t.dataset.f && S.draft) S.draft.s[t.dataset.i][t.dataset.f] = t.value; });
document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.swap) run(async () => { try { await rpc('swap_turn', { p_turn: +t.dataset.swap, p_player: t.value }); toast('Vez trocada.'); } finally { await load(true); } });
  if ('cover' in t.dataset && t.files[0]) run(async () => {
    const f = t.files[0], ext = (f.type || f.name).toLowerCase().match(/(webp|png)$/)?.[1]; if (!ext || f.size > 3e6) throw new Error('Usa uma imagem WebP ou PNG até 3 MB.');
    toast('A enviar a capa…'); const p = `capa/${uuid()}.${ext}`;
    const mem = new Blob([await f.arrayBuffer()], { type: 'image/' + ext });
    un(await sb.storage.from('fotos').upload(p, mem, { contentType: 'image/' + ext })); await rpc('set_cover', { p_path: p }); await load(true); toast('Capa guardada.');
  });
  if (t.dataset.photo && t.files[0]) run(async () => {
    toast('A preparar a foto…'); const s = S.draft.s[t.dataset.photo], b = await shrink(t.files[0]), p = `${S.draft.round}/${uuid()}.jpg`;
    un(await sb.storage.from('fotos').upload(p, b, { contentType: 'image/jpeg' })); s.photo_path = p; S.previews[p] = URL.createObjectURL(b);
    const y = scrollY; render(); scrollTo(0, y); toast('Foto pronta.');
  });
});
document.addEventListener('toggle', e => { const k = e.target.dataset?.k; if (k) (S.open ??= {})[k] = e.target.open; }, true);
dlg.addEventListener('cancel', () => setTimeout(render));
const tick = () => { if (S.data && !document.hidden && !S.busy) load().catch(() => {}); };
setInterval(tick, 8000); document.addEventListener('visibilitychange', tick);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
const start = () => load(true).catch(e => { app.innerHTML = `<div class="card count"><strong>Sem jogo</strong><p>${esc(msg(e))}</p><button id="retry">Tentar outra vez</button></div>`; $('#retry').onclick = start; });
start();
