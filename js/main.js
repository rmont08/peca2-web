/* PECA2 · comportament comú de la web */
(() => {
  // Capçalera sòlida en fer scroll
  const cap = document.querySelector('.cap');
  const onScroll = () => cap && cap.classList.toggle('solid', scrollY > 40 || !document.querySelector('.portada'));
  addEventListener('scroll', onScroll, { passive: true }); onScroll();

  // Menú mòbil
  const boto = document.querySelector('.obrir-menu'), menu = document.querySelector('.menu');
  boto?.addEventListener('click', () => {
    const obert = menu.classList.toggle('obert');
    boto.setAttribute('aria-expanded', obert); boto.textContent = obert ? 'Tancar' : 'Menú';
  });

  // Animació d'aparició
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('vist'); io.unobserve(e.target); } }), { threshold: .12 });
  document.querySelectorAll('.apareix').forEach(el => io.observe(el));

  // Brases a la portada
  const b = document.querySelector('.brases');
  if (b && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (let i = 0; i < 26; i++) {
      const s = document.createElement('i'); s.className = 'brasa';
      s.style.left = Math.random() * 100 + '%'; s.style.animationDuration = 9 + Math.random() * 10 + 's';
      s.style.animationDelay = Math.random() * 12 + 's'; b.appendChild(s);
    }
  }

  // Estat d'obertura (dimecres-diumenge)
  const estat = document.getElementById('estat-obert');
  if (estat) {
    const ara = new Date(), d = ara.getDay(), h = ara.getHours() + ara.getMinutes() / 60;
    const obert = (d >= 3 || d === 0) && ((h >= 20) || (h < 0.5) || ((d === 6 || d === 0) && h >= 13.5 && h < 16.5));
    estat.textContent = obert ? 'Obert ara · les portes de l\'infern són obertes' : 'Ara tancat · obrim de dimecres a diumenge';
  }

  // Avís de galetes (la web només usa emmagatzematge local tècnic)
  const g = document.querySelector('.galetes');
  let acceptat = null; try { acceptat = localStorage.getItem('peca2-galetes'); } catch (e) {}
  if (g && !acceptat) g.classList.add('visible');
  g?.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => {
    try { localStorage.setItem('peca2-galetes', btn.dataset.valor); } catch (e) {}
    g.classList.remove('visible');
  }));

  // Any al peu
  document.querySelectorAll('.any').forEach(e => e.textContent = new Date().getFullYear());
})();
