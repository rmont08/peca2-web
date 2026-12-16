/*
  PECA2 · Motor de filtres infernals del fotomaton (WebGL + capa de realitat augmentada)
  Filtres: Original, Foc de l'Infern, Llucifer, Pacte de sang, Àngel caigut (AR) i Corona del Diable (AR).
  Els efectes són procedurals (soroll fBm al shader). Els dos filtres AR detecten les cares amb
  MediaPipe Face Landmarker: «Àngel caigut» hi posa un halo trencat i llàgrimes negres, i
  «Corona del Diable» banyes i ulls de foc. Tot segueix el moviment del cap.

  Ús:
    const fx = new FiltresPECA2(canvas, { mirall: true, capa: canvasAR });
    fx.font(videoOImatge); fx.filtre('foc'); fx.inicia();
    const foto = fx.captura(1600, 1200, { marc: true, logo });
    const mini = await FiltresPECA2.miniatures(imatge, 320, 240);
*/
(function () {
  const VS = `attribute vec2 p; varying vec2 v; void main(){ v = p*0.5+0.5; gl_Position = vec4(p,0.,1.); }`;

  const COMU = `
    precision highp float;
    varying vec2 v; uniform sampler2D t; uniform float temps; uniform vec2 res; uniform vec4 retall; uniform float mirall;
    vec2 uvf(vec2 uv){ uv.y = 1.0-uv.y; if(mirall>0.5) uv.x = 1.0-uv.x; return retall.xy + uv*retall.zw; }
    vec3 tx(vec2 uv){ return texture2D(t, uvf(clamp(uv,0.001,0.999))).rgb; }
    float lum(vec3 c){ return dot(c, vec3(0.299,0.587,0.114)); }
    vec2 asp(){ return vec2(res.x/res.y, 1.0); }
    float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
    float soroll(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
      return mix(mix(h21(i), h21(i+vec2(1.,0.)), u.x), mix(h21(i+vec2(0.,1.)), h21(i+vec2(1.,1.)), u.x), u.y); }
    float fbm(vec2 p){ float s = 0.0, a = 0.5; for(int i=0;i<5;i++){ s += a*soroll(p); p = p*2.03 + vec2(1.7,9.2); a *= 0.5; } return s; }
    vec3 contrast(vec3 c, float k){ return (c-0.5)*k + 0.5; }
    vec3 satura(vec3 c, float k){ return mix(vec3(lum(c)), c, k); }
    float vinyeta(vec2 uv, float f){ vec2 d = (uv-0.5)*asp(); return 1.0 - smoothstep(0.28, 1.0, length(d))*f; }
    float vora(vec2 uv){ vec2 a = asp(); return min(min(uv.x*a.x, (1.0-uv.x)*a.x), min(uv.y, 1.0-uv.y)); }
    vec3 rampaFoc(float x){
      vec3 c = mix(vec3(0.0), vec3(0.55,0.02,0.0), smoothstep(0.0,0.3,x));
      c = mix(c, vec3(1.0,0.32,0.02), smoothstep(0.25,0.6,x));
      c = mix(c, vec3(1.0,0.78,0.28), smoothstep(0.55,0.85,x));
      return mix(c, vec3(1.0,0.97,0.86), smoothstep(0.85,1.0,x)); }
    float flames(vec2 uv, float alcada, float vel){
      vec2 p = uv*asp();
      float n  = fbm(vec2(p.x*3.0, p.y*2.2 - temps*vel));
      float n2 = fbm(vec2(p.x*7.0, p.y*5.5 - temps*vel*1.6));
      return clamp(((n*0.75 + n2*0.45) - uv.y/alcada)*2.4, 0.0, 1.0); }
    float particules(vec2 uv, float dens, float vel, float llindar, float mida){
      vec2 g = uv*asp()*vec2(dens, dens*0.6) - vec2(0.0, temps*vel);
      vec2 id = floor(g); vec2 fr = fract(g) - 0.5; float h = h21(id);
      vec2 o = vec2(h21(id+3.1), h21(id+7.7)) - 0.5; o.x += 0.25*sin(temps*2.0 + h*30.0);
      return step(llindar, h) * smoothstep(mida, 0.0, length(fr - o*0.7)) * (0.6 + 0.4*sin(temps*8.0 + h*50.0)); }
    vec3 gra(vec3 c, float k){ return c + (h21(v*res + fract(temps)*91.0) - 0.5)*k; }
    float vores(vec2 uv, float r){ vec2 px = r/res;
      return length(tx(uv+vec2(px.x,0.)) - tx(uv-vec2(px.x,0.))) + length(tx(uv+vec2(0.,px.y)) - tx(uv-vec2(0.,px.y))); }
  `;

  const FILTRES = {
    original: { nom: 'Original', desc: 'Color natural', fs: `
      void main(){ vec3 c = contrast(tx(v), 1.06)*vec3(1.03,1.0,0.97); c *= vinyeta(v, 0.35); gl_FragColor = vec4(c,1.); }` },

    foc: { nom: "Foc de l'Infern", desc: 'Flames que pugen', fs: `
      void main(){
        float calor = (fbm(vec2(v.x*8.0, v.y*6.0 - temps*3.0)) - 0.5) * 0.014 * smoothstep(0.75, 0.0, v.y);
        vec3 c = tx(v + vec2(calor, calor*0.6)); float l = lum(c);
        vec3 col = mix(c*vec3(1.22,0.7,0.48), rampaFoc(l), 0.3);
        col = contrast(col, 1.15);
        col *= 0.55 + 0.6*smoothstep(1.0, 0.05, v.y);
        float f = flames(v, 0.42, 1.7);
        col = mix(col, rampaFoc(f), smoothstep(0.04, 0.55, f));
        col += rampaFoc(f)*f*0.3;
        col += vec3(1.0,0.55,0.15) * particules(v, 22.0, 0.35, 0.86, 0.09) * 1.4;
        col += vec3(1.0,0.75,0.3) * particules(v + 0.37, 40.0, 0.6, 0.93, 0.07);
        col *= vinyeta(v, 0.55);
        gl_FragColor = vec4(gra(col, 0.025), 1.); }` },

    llucifer: { nom: 'Llucifer', desc: 'Llum vermella de cinema', fs: `
      void main(){
        vec3 c = tx(v); float l = lum(c);
        // Gradació de cinema: ombres granat, llums càlides, pell natural (saturació moderada)
        vec3 ombres = vec3(0.18, 0.02, 0.03), llums = vec3(1.0, 0.86, 0.76);
        vec3 grad = mix(ombres, llums, smoothstep(0.02, 0.95, l));
        vec3 col = mix(satura(c, 0.75), grad, 0.42);
        col = mix(col, col*vec3(1.12,0.84,0.82), 0.5);                        // dominant vermella suau
        float vo = vores(v, 1.5);
        col += vec3(0.85,0.12,0.06) * smoothstep(0.18, 0.55, vo) * 0.22;      // contorn de brasa discret
        col += vec3(0.5,0.05,0.02) * smoothstep(0.55, 0.0, v.y) * 0.18;        // llum de baix
        float fum = fbm(v*asp()*2.6 + vec2(0.0, -temps*0.18));
        col = mix(col, vec3(0.22,0.04,0.04), smoothstep(0.62, 0.9, fum) * (1.0 - v.y) * 0.35);
        col = contrast(col, 1.08);
        col *= vinyeta(v, 0.7);
        gl_FragColor = vec4(gra(col, 0.018), 1.); }` },

    pacte: { nom: 'Pacte de sang', desc: 'Pergamí cremat', fs: `
      void main(){
        vec3 c = tx(v); float l = lum(c);
        vec3 col = mix(vec3(0.17,0.08,0.035), vec3(0.98,0.88,0.68), smoothstep(0.0, 0.95, l));
        col *= 0.9 + 0.1*fbm(v*asp()*18.0);
        col *= 1.0 - 0.22*smoothstep(0.6, 0.9, fbm(v*asp()*3.0 + 4.0));
        float crema = vora(v) + (fbm(v*asp()*7.0 + temps*0.04) - 0.5)*0.11;
        col = mix(vec3(0.1,0.05,0.02), col, smoothstep(0.05, 0.1, crema));
        float brasa = smoothstep(0.062, 0.036, crema) * smoothstep(0.014, 0.034, crema);
        col += vec3(1.0,0.4,0.05) * brasa * (1.25 + 0.4*sin(temps*6.0 + v.x*30.0));
        col = mix(vec3(0.03,0.0,0.0), col, smoothstep(0.012, 0.024, crema));
        gl_FragColor = vec4(gra(col, 0.02), 1.); }` },

    angel: { nom: 'Àngel caigut', desc: 'Halo trencat i llàgrimes negres', ar: 'angel', fs: `
      void main(){
        vec3 c = tx(v); float l = lum(c);
        vec3 col = mix(satura(c, 0.45), vec3(l)*vec3(0.86,0.9,1.0), 0.25);     // colors apagats i freds
        col = mix(col, col*vec3(1.12,1.0,0.8), smoothstep(0.55, 0.95, l));      // llums daurades
        col += vec3(1.0,0.85,0.55) * smoothstep(0.35, 1.0, v.y) * 0.12;        // llum de dalt, com del cel
        col = contrast(col, 1.1);
        col += vec3(0.78,0.76,0.74) * particules(v, 14.0, -0.12, 0.9, 0.08) * 0.8;        // cendra que cau
        col += vec3(1.0,0.86,0.6) * particules(v + 0.43, 30.0, -0.2, 0.95, 0.05) * 0.6;
        col *= vinyeta(v, 0.8);
        gl_FragColor = vec4(gra(col, 0.02), 1.); }` },

    corona: { nom: 'Corona del Diable', desc: 'Banyes i ulls de foc', ar: 'banyes', fs: `
      void main(){
        vec3 c = tx(v); float l = lum(c);
        vec3 col = mix(satura(c, 0.85), vec3(l)*vec3(1.1,0.82,0.74), 0.2);
        col = mix(col, col*vec3(1.1,0.86,0.82), 0.6);
        col *= 0.72 + 0.4*smoothstep(1.0, 0.1, v.y);
        col += vec3(1.0,0.45,0.1) * particules(v, 16.0, 0.3, 0.9, 0.08) * 0.9;
        col *= vinyeta(v, 0.75);
        gl_FragColor = vec4(gra(col, 0.015), 1.); }` },
  };

  // ---------------------------------------------------------------- Realitat augmentada (MediaPipe)
  const AR = { estat: 'res', detector: null, cares: [], ultim: -1 };
  const MP_JS = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';
  const MP_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
  const MP_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

  async function carregaAR() {
    if (AR.estat !== 'res') return AR.promesa;
    AR.estat = 'carregant';
    AR.promesa = (async () => {
      try {
        const vision = await import(MP_JS);
        const fileset = await vision.FilesetResolver.forVisionTasks(MP_WASM);
        AR.detector = await vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MP_MODEL, delegate: 'CPU' }, runningMode: 'VIDEO', numFaces: 4,
          minFaceDetectionConfidence: 0.4, minTrackingConfidence: 0.4 });
        AR.estat = 'llest';
      } catch (e) { console.warn('AR no disponible', e); AR.estat = 'error'; }
    })();
    return AR.promesa;
  }

  function detecta(font, w, h, [ox, oy, sx, sy]) {
    if (AR.estat !== 'llest') return AR.cares;
    // Busquem les cares només a la part que es veu a la pantalla i en una còpia més petita (900 px d'ample):
    // amb la imatge sencera i gran el detector no troba les cares i va més lent
    const rw = w * sx, rh = h * sy, k = Math.min(1, 900 / rw);
    if (!AR.petit) AR.petit = document.createElement('canvas');
    AR.petit.width = Math.round(rw * k); AR.petit.height = Math.round(rh * k);
    AR.petit.getContext('2d').drawImage(font, w * ox, h * oy, rw, rh, 0, 0, AR.petit.width, AR.petit.height);
    let t = performance.now(); if (t <= AR.ultim) t = AR.ultim + 1; AR.ultim = t;
    try { AR.cares = AR.detector.detectForVideo(AR.petit, t).faceLandmarks || []; } catch (e) { /* fotograma no vàlid */ }
    return AR.cares;
  }

  function banya(x, ox, oy, mida, costat, temps) {
    // Banya corbada: base ampla al front, punta cap amunt i enfora
    const s = costat, h = mida * 1.15, w = mida * 0.42;
    x.save(); x.translate(ox, oy);
    const g = x.createLinearGradient(0, 0, s * w * 0.6, -h);
    g.addColorStop(0, '#5a0a06'); g.addColorStop(0.45, '#b3160c'); g.addColorStop(0.85, '#2a0302'); g.addColorStop(1, '#0c0000');
    x.shadowColor = 'rgba(255,60,20,.75)'; x.shadowBlur = mida * 0.35;
    x.beginPath();
    x.moveTo(-s * w * 0.5, 0);
    x.bezierCurveTo(-s * w * 0.55, -h * 0.45, s * w * 0.05, -h * 0.8, s * w * 0.75, -h);
    x.bezierCurveTo(s * w * 0.35, -h * 0.72, s * w * 0.42, -h * 0.35, s * w * 0.5, 0);
    x.closePath(); x.fillStyle = g; x.fill();
    x.shadowBlur = 0; x.strokeStyle = 'rgba(255,190,120,.35)'; x.lineWidth = Math.max(1, mida * 0.03);
    x.beginPath(); x.moveTo(-s * w * 0.15, -h * 0.08); x.bezierCurveTo(-s * w * 0.2, -h * 0.45, s * w * 0.1, -h * 0.72, s * w * 0.6, -h * 0.93); x.stroke();
    x.restore();
  }

  function ull(x, px, py, r, temps) {
    const pols = 0.85 + 0.15 * Math.sin(temps * 6);
    const g = x.createRadialGradient(px, py, 0, px, py, r * 2.2);
    g.addColorStop(0, `rgba(255,240,200,${0.95 * pols})`); g.addColorStop(0.25, `rgba(255,70,20,${0.9 * pols})`);
    g.addColorStop(0.6, 'rgba(200,0,0,.35)'); g.addColorStop(1, 'rgba(120,0,0,0)');
    x.fillStyle = g; x.beginPath(); x.arc(px, py, r * 2.2, 0, Math.PI * 2); x.fill();
  }

  function halo(x, cx, cy, rx, temps) {
    // Halo daurat inclinat i trencat per un costat
    const ry = rx * 0.3, forat = 0.55 + 0.05 * Math.sin(temps * 1.5);
    x.save(); x.translate(cx, cy);
    x.lineCap = 'round';
    const aura = x.createRadialGradient(0, 0, rx * 0.2, 0, 0, rx * 1.5);           // resplendor de darrere
    aura.addColorStop(0, 'rgba(255,225,150,.35)'); aura.addColorStop(1, 'rgba(255,225,150,0)');
    x.save(); x.scale(1, 0.45); x.fillStyle = aura; x.beginPath(); x.arc(0, 0, rx * 1.5, 0, Math.PI * 2); x.fill(); x.restore();
    x.shadowColor = 'rgba(255,215,120,1)'; x.shadowBlur = rx * 0.5;
    const or = x.createLinearGradient(-rx, 0, rx, 0);
    or.addColorStop(0, '#b8862b'); or.addColorStop(0.5, '#ffe39a'); or.addColorStop(1, '#c9952f');
    x.strokeStyle = or; x.lineWidth = Math.max(4, rx * 0.16);
    x.beginPath(); x.ellipse(0, 0, rx, ry, 0, forat, Math.PI * 2 - 0.15); x.stroke();
    x.beginPath(); x.ellipse(0, 0, rx, ry, 0, forat, Math.PI * 2 - 0.15); x.stroke();          // dues passades = més brillant
    for (let i = 0; i < 6; i++) {                                                // espurnes daurades al voltant
      const a = i * 1.05 + temps * 0.8, r = 0.5 + 0.5 * Math.sin(temps * 3 + i * 2);
      x.fillStyle = `rgba(255,240,190,${0.4 + 0.6 * r})`;
      x.beginPath(); x.arc(Math.cos(a) * rx * 1.15, Math.sin(a) * ry * 1.6, rx * 0.025 * (1 + r), 0, Math.PI * 2); x.fill();
    }
    x.shadowBlur = 0; x.strokeStyle = 'rgba(255,250,225,.9)'; x.lineWidth = Math.max(1, rx * 0.035);
    x.beginPath(); x.ellipse(0, -ry * 0.05, rx, ry, 0, Math.PI + 0.2, Math.PI * 2 - 0.3); x.stroke();
    // trossos que cauen del forat
    x.fillStyle = '#f7d27a'; x.shadowColor = 'rgba(255,215,120,.9)'; x.shadowBlur = rx * 0.15;
    for (let i = 0; i < 3; i++) {
      const k = (temps * 0.35 + i / 3) % 1;
      const px = Math.cos(0.3) * rx + i * rx * 0.06, py = Math.sin(0.3) * ry + k * rx * 0.9;
      x.globalAlpha = 1 - k; x.beginPath(); x.arc(px, py, rx * (0.05 - i * 0.012), 0, Math.PI * 2); x.fill();
    }
    x.restore();
  }

  function llagrima(x, px, py, llarg, gruix, temps, fase) {
    // Llàgrima de rímel que baixa per la galta (en coordenades ja girades amb el cap)
    x.save(); x.translate(px, py);
    const taca = x.createRadialGradient(0, 0, 0, 0, 0, gruix * 3);                // ombra de rímel sota l'ull
    taca.addColorStop(0, 'rgba(10,4,6,.55)'); taca.addColorStop(1, 'rgba(10,4,6,0)');
    x.fillStyle = taca; x.save(); x.scale(1.6, 0.7); x.beginPath(); x.arc(0, 0, gruix * 3, 0, Math.PI * 2); x.fill(); x.restore();
    // regalim: més ample a dalt i més prim a baix, amb una ona que es mou poc a poc
    const N = 14, ona = k => Math.sin(k * 5 + temps * 1.2 + fase) * gruix * 0.5;
    const g = x.createLinearGradient(0, 0, 0, llarg);
    g.addColorStop(0, 'rgba(10,4,6,.9)'); g.addColorStop(0.75, 'rgba(10,4,6,.75)'); g.addColorStop(1, 'rgba(10,4,6,.5)');
    x.fillStyle = g; x.beginPath();
    for (let i = 0; i <= N; i++) { const k = i / N; x.lineTo(ona(k) - gruix * (0.6 - 0.42 * k), k * llarg * 0.86); }
    for (let i = N; i >= 0; i--) { const k = i / N; x.lineTo(ona(k) + gruix * (0.6 - 0.42 * k), k * llarg * 0.86); }
    x.closePath(); x.fill();
    // gota al final
    const gx = ona(1), gy = llarg * 0.86, r = gruix * 0.6;
    x.fillStyle = 'rgba(10,4,6,.85)'; x.beginPath();
    x.moveTo(gx, gy - r * 1.6); x.quadraticCurveTo(gx + r * 1.1, gy, gx, gy + r); x.quadraticCurveTo(gx - r * 1.1, gy, gx, gy - r * 1.6); x.fill();
    x.fillStyle = 'rgba(255,255,255,.35)'; x.beginPath(); x.arc(gx - r * 0.3, gy - r * 0.1, r * 0.22, 0, Math.PI * 2); x.fill();
    x.restore();
  }

  class FiltresPECA2 {
    constructor(canvas, opcions = {}) {
      this.canvas = canvas; this.capa = opcions.capa || null;
      this.mirall = opcions.mirall !== false;
      const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true, premultipliedAlpha: false }) ||
                 canvas.getContext('experimental-webgl', { preserveDrawingBuffer: true });
      if (!gl) throw new Error('Aquest navegador no admet WebGL');
      this.gl = gl; this.programes = {}; this.actiu = 'foc'; this.t0 = performance.now(); this.src = null; this.tempsFix = null;
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex);
      for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, val);
      this.retall = [0, 0, 1, 1];
    }
    static get LLISTA() { return Object.entries(FILTRES).map(([id, f]) => ({ id, nom: f.nom, desc: f.desc, ar: !!f.ar })); }
    static carregaAR() { return carregaAR(); }
    static get estatAR() { return AR.estat; }
    _programa(id) {
      if (this.programes[id]) return this.programes[id];
      const gl = this.gl;
      const sh = (tipus, codi) => { const s = gl.createShader(tipus); gl.shaderSource(s, codi); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader ' + id + ': ' + gl.getShaderInfoLog(s)); return s; };
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, COMU + FILTRES[id].fs)); gl.linkProgram(p);
      const u = n => gl.getUniformLocation(p, n);
      return (this.programes[id] = { p, a: gl.getAttribLocation(p, 'p'), temps: u('temps'), res: u('res'), retall: u('retall'), mirall: u('mirall'), t: u('t') });
    }
    font(el) { this.src = el; }
    filtre(id) { if (FILTRES[id]) { this.actiu = id; if (FILTRES[id].ar) carregaAR(); if (!FILTRES[id].ar && this.capa) this._netejaCapa(); } }
    nom() { return FILTRES[this.actiu].nom; }
    _temps() { return this.tempsFix ?? (performance.now() - this.t0) / 1000; }
    _mida(el) { return el.videoWidth ? [el.videoWidth, el.videoHeight] : [el.naturalWidth || el.width, el.naturalHeight || el.height]; }
    dibuixa() {
      const gl = this.gl, el = this.src; if (!el) return;
      const [sw, sh] = this._mida(el); if (!sw || !sh) return;
      const W = this.canvas.width, Hh = this.canvas.height;
      gl.viewport(0, 0, W, Hh);
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, el); } catch (e) { return; }
      const ra = W / Hh, rs = sw / sh; let ox = 0, oy = 0, sx = 1, sy = 1;
      if (rs > ra) { sx = ra / rs; ox = (1 - sx) / 2; } else { sy = rs / ra; oy = (1 - sy) / 2; }
      this.retall = [ox, oy, sx, sy];
      const P = this._programa(this.actiu);
      gl.useProgram(P.p); gl.enableVertexAttribArray(P.a); gl.vertexAttribPointer(P.a, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(P.temps, this._temps()); gl.uniform2f(P.res, W, Hh);
      gl.uniform4f(P.retall, ox, oy, sx, sy); gl.uniform1f(P.mirall, this.mirall ? 1 : 0); gl.uniform1i(P.t, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (FILTRES[this.actiu].ar && this.capa) this._dibuixaAR(this.capa.getContext('2d'), this.capa.width, this.capa.height, true);
    }
    _netejaCapa() { const x = this.capa.getContext('2d'); x.clearRect(0, 0, this.capa.width, this.capa.height); }
    /** Converteix un punt de la cara (ja relatiu a la part visible) a píxels del canvas, amb mirall si cal. */
    _punt(p, W, H) {
      const u = this.mirall ? 1 - p.x : p.x;
      return [u * W, p.y * H];
    }
    _dibuixaAR(x, W, H, netejar) {
      if (netejar) x.clearRect(0, 0, W, H);
      const cares = detecta(this.src, ...this._mida(this.src), this.retall); const t = this._temps();
      for (const lm of cares) {
        const P = i => this._punt(lm[i], W, H);
        let [ex, ey] = P(234), [dx, dy] = P(454);                   // vores de la cara
        if (dx < ex) [ex, ey, dx, dy] = [dx, dy, ex, ey];           // d'esquerra a dreta a la pantalla
        const ample = Math.hypot(dx - ex, dy - ey); if (ample < 20) continue;
        const cx = (ex + dx) / 2;
        const ang = Math.atan2(dy - ey, dx - ex);                   // inclinació del cap
        if (FILTRES[this.actiu].ar === 'angel') {
          const [fx, fy] = P(10);                                   // dalt del front
          const puja = ample * (0.62 + 0.03 * Math.sin(t * 2));     // el halo flota i es mou una mica
          x.save(); x.translate(fx + Math.sin(ang) * puja, fy - Math.cos(ang) * puja); x.rotate(ang);
          halo(x, 0, 0, ample * 0.52, t); x.restore();
          [145, 374].forEach((i, k) => {                            // parpella de sota de cada ull
            const [lx, ly] = P(i); x.save(); x.translate(lx, ly); x.rotate(ang);
            llagrima(x, 0, 0, ample * 0.5, ample * 0.04, t, k * 2); x.restore();
          });
          continue;
        }
        const mida = ample * 0.55;
        for (const i of [103, 332]) {                               // parts altes del front
          const [bx, by] = P(i); const costat = bx < cx ? -1 : 1;
          x.save(); x.translate(bx, by); x.rotate(ang); banya(x, 0, -mida * 0.32, mida, costat, t); x.restore();
        }
        if (lm.length > 473) { const r = ample * 0.035; ull(x, ...P(468), r, t); ull(x, ...P(473), r, t); }
      }
    }
    inicia() { const loop = () => { this.dibuixa(); this.raf = requestAnimationFrame(loop); }; cancelAnimationFrame(this.raf); loop(); }
    atura() { cancelAnimationFrame(this.raf); }
    /** Foto final (filtre + banyes si cal + marc PECA2) en un canvas 2D. */
    captura(w, h, { marc = true, logo = null } = {}) {
      const W0 = this.canvas.width, H0 = this.canvas.height;
      this.canvas.width = w; this.canvas.height = h; this.dibuixa();
      const out = document.createElement('canvas'); out.width = w; out.height = h;
      const x = out.getContext('2d'); x.drawImage(this.canvas, 0, 0);
      if (FILTRES[this.actiu].ar) this._dibuixaAR(x, w, h, false);
      this.canvas.width = W0; this.canvas.height = H0;
      if (marc) FiltresPECA2.marc(x, w, h, logo, this.nom());
      return out;
    }
    /** Miniatures reals de cada filtre a partir d'una imatge d'exemple. */
    static async miniatures(img, w = 320, h = 240) {
      if (!img.complete) await img.decode();
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const fx = new FiltresPECA2(c, { mirall: false }); fx.font(img); fx.tempsFix = 2.4;
      const res = {};
      for (const { id, ar } of FiltresPECA2.LLISTA) {
        fx.filtre(id);
        if (ar) { await carregaAR(); const f = fx.captura(w, h, { marc: false }); res[id] = f.toDataURL('image/jpeg', 0.85); continue; }
        fx.dibuixa(); res[id] = c.toDataURL('image/jpeg', 0.85);
      }
      return res;
    }
    static marc(x, w, h, logo, nomFiltre) {
      const m = Math.round(w * 0.024);
      const g = x.createLinearGradient(0, h * 0.7, 0, h); g.addColorStop(0, 'rgba(12,7,8,0)'); g.addColorStop(1, 'rgba(12,7,8,.9)');
      x.fillStyle = g; x.fillRect(0, h * 0.7, w, h * 0.3);
      x.strokeStyle = 'rgba(197,163,116,.9)'; x.lineWidth = Math.max(2, w * 0.002); x.strokeRect(m, m, w - 2 * m, h - 2 * m);
      x.strokeStyle = 'rgba(197,163,116,.45)'; x.strokeRect(m * 1.45, m * 1.45, w - 2.9 * m, h - 2.9 * m);
      x.strokeStyle = 'rgba(238,65,43,.95)'; x.lineWidth = Math.max(3, w * 0.0035); const c = m * 2.8;
      for (const [px, py, sx, sy] of [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]]) {
        x.beginPath(); x.moveTo(px, py + sy * c); x.lineTo(px, py); x.lineTo(px + sx * c, py); x.stroke();
        x.beginPath(); x.arc(px + sx * m * 0.9, py + sy * m * 0.9, m * 0.22, 0, Math.PI * 2); x.fillStyle = 'rgba(238,65,43,.95)'; x.fill(); }
      if (logo && logo.complete) { const lw = w * 0.15; x.drawImage(logo, w - lw - m * 2.2, h - lw - m * 1.6, lw, lw); }
      x.textBaseline = 'alphabetic';
      x.fillStyle = '#fff0dc'; x.font = `600 ${Math.round(w * 0.026)}px Cinzel, Georgia, serif`;
      x.fillText('PECA2 · Una experiència infernal', m * 2.4, h - m * 3.4);
      x.fillStyle = '#c5a374'; x.font = `700 ${Math.round(w * 0.0145)}px Inter, Arial, sans-serif`;
      const data = new Date().toLocaleDateString('ca-ES', { day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase();
      x.fillText(`${data}  ·  FILTRE ${String(nomFiltre || '').toUpperCase()}  ·  PECA2.CAT`, m * 2.4, h - m * 2.0);
    }
  }
  window.FiltresPECA2 = FiltresPECA2;
})();
