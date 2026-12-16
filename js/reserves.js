/* PECA2 · Reserves per passos: persones + dia (calendari) → torn → taula (plànol) → dades → confirmació */
(() => {
  const API = window.PECA2_API || '';
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const estat = { persones: 2, data: null, hora: null, taula: null, mes: null, taules: [], torns: [] };
  const MESOS = ['gener','febrer','març','abril','maig','juny','juliol','agost','setembre','octubre','novembre','desembre'];
  const DIES = ['diumenge','dilluns','dimarts','dimecres','dijous','divendres','dissabte'];
  const iso = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const llarga = s => { const d = new Date(s + 'T12:00'); return `${DIES[d.getDay()]} ${d.getDate()} de ${MESOS[d.getMonth()]}`; };
  const avis = (el, txt, ok = false) => { el.innerHTML = txt ? `<div class="avis${ok ? ' ok' : ''}" role="alert">${txt}</div>` : ''; };

  async function api(ruta, opts) {
    let r;
    try { r = await fetch(API + ruta, opts); }
    catch (e) { throw new Error('No hi ha connexió amb el servidor de reserves. Obre la web amb el servidor (python servidor/servidor.py).'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || 'Error ' + r.status); e.camps = d.camps; e.status = r.status; throw e; }
    return d;
  }

  // ---------- Passos
  let pas = 1;
  function vesA(n) {
    pas = n;
    $$('.pas').forEach((p, i) => p.classList.toggle('actiu', i + 1 === n));
    $$('.progres li').forEach((l, i) => { l.classList.toggle('actual', i + 1 === n); l.classList.toggle('fet', i + 1 < n); });
    resum();
    const p = $(`.pas[data-pas="${n}"]`); p.querySelector('h2')?.focus();
    window.scrollTo({ top: $('.assistent').offsetTop - 100, behavior: 'smooth' });
  }
  $$('[data-anar]').forEach(b => b.addEventListener('click', () => vesA(+b.dataset.anar)));

  function resum() {
    const t = estat.taules.find(x => x.id === estat.taula);
    const v = (x, buit) => x ? x : `<span class="buit">${buit}</span>`;
    $('#resum').innerHTML = `<dt>Persones</dt><dd>${estat.persones}</dd>
      <dt>Dia</dt><dd>${v(estat.data && llarga(estat.data), 'per triar')}</dd>
      <dt>Hora</dt><dd>${v(estat.hora, 'per triar')}</dd>
      <dt>Taula</dt><dd>${v(t && `${t.id} · ${t.zona}`, 'per triar')}</dd>`;
  }

  // ---------- Pas 1: persones + calendari
  const pers = $('#persones');
  for (let i = 1; i <= 12; i++) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = i; b.setAttribute('aria-pressed', i === estat.persones);
    b.onclick = () => { estat.persones = i; $$('#persones button').forEach(x => x.setAttribute('aria-pressed', x === b));
      estat.data = estat.hora = estat.taula = null; $('#seg1').disabled = true; pinta(); resum(); };
    pers.appendChild(b);
  }
  const avui = new Date(); avui.setHours(0, 0, 0, 0);
  estat.mes = new Date(avui.getFullYear(), avui.getMonth(), 1);
  let calInfo = { dies: {} };

  async function pinta() {
    const g = $('#cal-graella'); const m = estat.mes;
    $('#cal-mes').textContent = `${MESOS[m.getMonth()]} ${m.getFullYear()}`;
    $('#cal-ant').disabled = m <= new Date(avui.getFullYear(), avui.getMonth(), 1);
    const maxim = new Date(avui); maxim.setDate(maxim.getDate() + 60);
    $('#cal-seg').disabled = new Date(m.getFullYear(), m.getMonth() + 1, 1) > maxim;
    g.classList.add('carregant');
    try { calInfo = await api(`/api/calendari?mes=${iso(m).slice(0, 7)}&persones=${estat.persones}`); avis($('#avis1'), ''); }
    catch (e) { calInfo = { dies: {} }; avis($('#avis1'), e.message); }
    g.classList.remove('carregant');
    g.querySelectorAll('.dia').forEach(x => x.remove());
    const primer = (m.getDay() + 6) % 7, nDies = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    for (let i = 0; i < primer; i++) { const e = document.createElement('span'); e.className = 'dia buit'; g.appendChild(e); }
    for (let d = 1; d <= nDies; d++) {
      const dt = new Date(m.getFullYear(), m.getMonth(), d), k = iso(dt);
      let st = calInfo.dies[k] || (dt < avui ? 'passat' : (dt.getDay() === 1 || dt.getDay() === 2) ? 'tancat' : 'disponible');
      const b = document.createElement('button'); b.type = 'button'; b.className = 'dia ' + st; b.textContent = d;
      const etiq = { passat: 'passat, no disponible', tancat: 'tancat', complet: 'complet', poques: 'poques taules lliures', disponible: 'disponible', massa_lluny: 'encara no es pot reservar' }[st];
      b.setAttribute('aria-label', `${llarga(k)}: ${etiq}`); b.title = etiq;
      if (+dt === +avui) b.classList.add('avui');
      b.disabled = !['disponible', 'poques'].includes(st);
      b.setAttribute('aria-pressed', k === estat.data);
      b.onclick = () => { estat.data = k; estat.hora = estat.taula = null; $$('.dia').forEach(x => x.setAttribute('aria-pressed', x === b)); $('#seg1').disabled = false; resum(); };
      g.appendChild(b);
    }
  }
  $('#cal-ant').onclick = () => { estat.mes = new Date(estat.mes.getFullYear(), estat.mes.getMonth() - 1, 1); pinta(); };
  $('#cal-seg').onclick = () => { estat.mes = new Date(estat.mes.getFullYear(), estat.mes.getMonth() + 1, 1); pinta(); };
  $('#seg1').onclick = async () => { await carregaTorns(); vesA(2); };

  // ---------- Pas 2: torn
  async function carregaTorns() {
    const h = $('#hores'); h.innerHTML = ''; avis($('#avis2'), '');
    try {
      const d = await api(`/api/disponibilitat?data=${estat.data}&persones=${estat.persones}`);
      estat.taules = d.taules; estat.torns = d.torns;
      $('#titol-dia').textContent = llarga(estat.data);
      d.torns.forEach(t => {
        const b = document.createElement('button'); b.type = 'button';
        const n = t.lliures.length; b.disabled = n === 0 || t.passat;
        b.innerHTML = `${t.hora}<small>${t.passat ? 'ja ha passat' : n === 0 ? 'complet' : n + (n === 1 ? ' taula lliure' : ' taules lliures')}</small>`;
        b.setAttribute('aria-pressed', t.hora === estat.hora);
        b.onclick = () => { estat.hora = t.hora; estat.taula = null; $$('#hores button').forEach(x => x.setAttribute('aria-pressed', x === b)); $('#seg2').disabled = false; resum(); };
        h.appendChild(b);
      });
      $('#seg2').disabled = !estat.hora;
    } catch (e) { avis($('#avis2'), e.message); }
  }
  $('#seg2').onclick = async () => { await carregaTorns(); mapa(); vesA(3); };

  // ---------- Pas 3: plànol de taules
  function mapa() {
    const m = $('#mapa'); m.querySelectorAll('.taula').forEach(x => x.remove());
    const torn = estat.torns.find(t => t.hora === estat.hora) || { ocupades: [], lliures: [] };
    estat.taules.forEach(t => {
      const b = document.createElement('button'); b.type = 'button';
      const ocupada = torn.ocupades.includes(t.id), apta = t.min <= estat.persones && estat.persones <= t.cap;
      b.className = `taula ${t.forma}${ocupada ? ' ocupada' : ''}${!ocupada && !apta ? ' no-apta' : ''}`;
      b.style.left = t.x + '%'; b.style.top = t.y + '%';
      b.innerHTML = `${t.id}<small>${ocupada ? 'reservada' : t.min > 1 ? t.min + '–' + t.cap + ' p.' : 'fins a ' + t.cap}</small>`;
      b.disabled = ocupada || !apta;
      b.setAttribute('aria-label', `Taula ${t.id}, ${t.zona}, ${ocupada ? 'ja reservada' : apta ? 'disponible' : 'no apta per a ' + estat.persones + ' persones'}`);
      b.setAttribute('aria-pressed', t.id === estat.taula);
      b.onclick = () => { estat.taula = t.id; $$('.taula').forEach(x => x.setAttribute('aria-pressed', x === b)); $('#seg3').disabled = false;
        $('#taula-triada').textContent = `Taula ${t.id} · ${t.zona} · fins a ${t.cap} persones`; resum(); };
      m.appendChild(b);
    });
    $('#seg3').disabled = !estat.taula;
  }
  $('#auto').onclick = () => {
    const torn = estat.torns.find(t => t.hora === estat.hora);
    const lliures = estat.taules.filter(t => torn.lliures.includes(t.id)).sort((a, b) => a.cap - b.cap);
    if (lliures.length) document.querySelector(`.taula[aria-label^="Taula ${lliures[0].id},"]`)?.click();
  };
  $('#seg3').onclick = () => vesA(4);

  // ---------- Pas 4: dades i confirmació
  const f = $('#form-dades');

  // Condicions: s'han de llegir fins a baix i acceptar les dues (reserva i fotomaton)
  const dlg = $('#condicions'), txt = $('#cond-text'), accW = $('#acc-web'), accF = $('#acc-foto'), okC = $('#cond-ok');
  const obreCond = () => { dlg.showModal(); txt.scrollTop = 0; revisaFinal(); };
  function revisaFinal() {
    const max = txt.scrollHeight - txt.clientHeight;
    $('#cond-progres').style.width = (max > 0 ? Math.min(100, txt.scrollTop / max * 100) : 100) + '%';
    if (txt.scrollTop + txt.clientHeight >= txt.scrollHeight - 8) {
      accW.disabled = accF.disabled = false; $('#cond-pista').textContent = 'Marca les dues caselles per continuar.';
    }
  }
  txt.addEventListener('scroll', revisaFinal);
  [accW, accF].forEach(c => c.addEventListener('change', () => { okC.disabled = !(accW.checked && accF.checked); }));
  okC.onclick = () => { f.rgpd.checked = true; $('#err-rgpd').textContent = ''; dlg.close(); };
  dlg.querySelector('.cond-tanca').onclick = () => dlg.close();
  $('#cond-no').onclick = () => dlg.close();
  $('#obre-cond').onclick = ev => { ev.preventDefault(); obreCond(); };
  f.rgpd.addEventListener('click', ev => {
    if (!(accW.checked && accF.checked)) { ev.preventDefault(); obreCond(); }
    else if (!f.rgpd.checked) { accW.checked = accF.checked = false; okC.disabled = true; }
  });
  const valida = {
    nom: v => v.trim().length >= 2 || 'Escriu el teu nom.',
    email: v => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(v.trim()) || 'Aquest correu no sembla correcte.',
    telefon: v => v.replace(/\D/g, '').length >= 9 || 'Escriu un telèfon de 9 xifres.',
  };
  function comprova(camp) {
    const r = valida[camp.name] ? valida[camp.name](camp.value) : true;
    camp.parentElement.querySelector('.error').textContent = r === true ? '' : r;
    camp.setAttribute('aria-invalid', r !== true); return r === true;
  }
  f.querySelectorAll('input[name]:not([type=checkbox])').forEach(c => { c.addEventListener('blur', () => c.value && comprova(c)); c.addEventListener('input', () => c.getAttribute('aria-invalid') === 'true' && comprova(c)); });
  f.addEventListener('submit', async ev => {
    ev.preventDefault();
    const ok = ['nom', 'email', 'telefon'].map(n => comprova(f[n])).every(Boolean);
    const rg = f.rgpd.checked; $('#err-rgpd').textContent = rg ? '' : 'Cal llegir i acceptar les condicions.';
    if (!ok || !rg) { f.querySelector('[aria-invalid=true]')?.focus(); return; }
    const boto = f.querySelector('button[type=submit]'); boto.disabled = true; boto.textContent = 'Confirmant…';
    try {
      const d = await api('/api/reserves', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...estat, taules: undefined, torns: undefined, mes: undefined, nom: f.nom.value, email: f.email.value, telefon: f.telefon.value, nota: f.nota.value, rgpd: true }) });
      $('#exit').innerHTML = `<div class="segell">✓</div><h2 tabindex="-1">Pacte segellat, ${f.nom.value.trim().split(' ')[0]}.</h2>
        <p class="lead" style="margin:10px auto 24px">${d.persones} persones · ${d.data_text} a les ${d.hora} · taula ${d.taula} (${d.zona})</p>
        <p>Codi de reserva: <strong style="color:var(--or)">${d.codi}</strong></p>
        <p>${d.correu === 'error' ? 'La reserva està feta, però no hem pogut enviar el correu. Truca\'ns si cal.' : `T'hem enviat la confirmació a <strong>${f.email.value}</strong> (amb l'esdeveniment per al calendari).`}</p>
        ${d.correu === 'prova' ? '<p class="small" style="color:var(--gris)">Mode de prova: el correu s\'ha desat al servidor (servidor/correus_enviats).</p>' : ''}
        <div class="botons-pas" style="justify-content:center"><a class="btn" href="carta.html">Veure la carta</a><a class="btn buit" href="index.html">Tornar a l'inici</a></div>`;
      $$('.progres li').forEach(l => { l.classList.add('fet'); l.classList.remove('actual'); });
      $$('.pas').forEach(p => p.classList.remove('actiu')); $('#exit').hidden = false; $('#exit h2').focus();
    } catch (e) {
      if (e.status === 409) { avis($('#avis4'), e.message + ' <button type="button" class="btn buit" style="padding:8px 12px;margin-left:8px" id="tria-altra">Triar una altra taula</button>');
        $('#tria-altra').onclick = async () => { estat.taula = null; await carregaTorns(); mapa(); vesA(3); };
      } else if (e.camps) { Object.entries(e.camps).forEach(([k, v]) => { const el = f[k]; if (el && el.parentElement.querySelector('.error')) el.parentElement.querySelector('.error').textContent = v; }); avis($('#avis4'), e.message); }
      else avis($('#avis4'), e.message);
    } finally { boto.disabled = false; boto.textContent = 'Confirmar la reserva'; }
  });

  resum(); pinta();
})();
