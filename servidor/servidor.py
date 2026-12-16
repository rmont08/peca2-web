"""
PECA2 · Servidor de la web (Flask)
  - Serveix la web estàtica (carpeta 09_web)
  - Reserves: calendari, disponibilitat per torn i taula, confirmació per correu.
    Una taula + data + torn només es pot reservar UNA vegada (restricció UNIQUE a la BBDD).
  - Fotomaton (servei Soul Capture): rep la foto amb filtre i l'envia per correu al client.
  - /admin/reserves: llistat per al personal (usuari/contrasenya)

Correu: SMTP configurable amb variables d'entorn (vegeu .env.example). Si no hi ha SMTP configurat,
el servidor funciona en MODE PROVA i desa els correus com a fitxers .eml a servidor/correus_enviats/.
"""
import base64, ipaddress, os, re, secrets, smtplib, sqlite3, ssl, threading, time, logging
from datetime import date, datetime, timedelta
from email.message import EmailMessage
from email.utils import make_msgid, formataddr
from functools import wraps
from flask import Flask, abort, g, jsonify, request, send_from_directory, Response

AQUI = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.dirname(AQUI)
DADES = os.environ.get("PECA2_DADES", os.path.join(AQUI, "dades"))
SORTIDA = os.path.join(AQUI, "correus_enviats")
os.makedirs(DADES, exist_ok=True)


def carrega_env():
    f = os.path.join(AQUI, ".env")
    if os.environ.get("PECA2_SENSE_ENV") == "1":   # proves automàtiques: no llegir el .env real
        return
    if os.path.exists(f):
        for linia in open(f, encoding="utf-8"):
            if "=" in linia and not linia.lstrip().startswith("#"):
                k, v = linia.strip().split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())


carrega_env()
SMTP_HOST = os.environ.get("SMTP_HOST", "")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USER = os.environ.get("SMTP_USER", "")
SMTP_PASS = os.environ.get("SMTP_PASS", "").replace(" ", "")   # Google mostra la contrasenya d'aplicació amb espais
SMTP_TLS = os.environ.get("SMTP_TLS", "starttls")          # starttls | ssl | cap
REMITENT = os.environ.get("CORREU_REMITENT", "peca2bcn@gmail.com")
CORREU_RESTAURANT = os.environ.get("CORREU_RESTAURANT", "peca2bcn@gmail.com")
if SMTP_HOST and SMTP_USER and not SMTP_PASS.strip():
    print("AVÍS: falta SMTP_PASS al fitxer servidor/.env -> es treballa en MODE PROVA (correus desats com a .eml)")
    SMTP_HOST = ""
# El fotomaton és EXCLUSIU per als comensals: només funciona des del PC de la cabina o la xarxa interna IoT
KIOSK_XARXES = [ipaddress.ip_network(x.strip()) for x in
                os.environ.get("KIOSK_XARXES", "127.0.0.1/32,::1/128,10.0.30.0/24").split(",") if x.strip()]
CONFIA_PROXY = os.environ.get("CONFIA_PROXY") == "1"     # posar-ho a 1 només darrere del WAF de DOCKER01
ADMIN_USER = os.environ.get("ADMIN_USER", "admin")
ADMIN_PASS = os.environ.get("ADMIN_PASS", "infern")
DIES_ANTELACIO = 60

# Horaris: NOMÉS SOPARS. dl=0 … dg=6
TORNS = {2: ["20:30"], 3: ["20:30"], 4: ["20:00", "22:15"], 5: ["20:00", "22:15"], 6: ["20:30"]}
# Taules del plànol PL-01 (x, y en % sobre el mapa de la web)
TAULES = (
    [dict(id=f"S{i+1}", cap=4, min=1, forma="rodona", zona="Sala nord", x=25 + i * 17, y=11) for i in range(4)]
    + [dict(id=f"S{i+5}", cap=4, min=1, forma="quadrada", zona="Sala centre", x=25 + i * 17, y=32) for i in range(4)]
    + [dict(id=f"S{i+9}", cap=4, min=1, forma="quadrada", zona="Sala centre", x=25 + i * 17, y=53) for i in range(4)]
    + [dict(id=f"S{i+13}", cap=4, min=1, forma="rodona", zona="Sala sud", x=25 + i * 17, y=78) for i in range(3)]
    + [dict(id="S16", cap=8, min=5, forma="llarga", zona="Prop del DJ", x=91, y=40),
       dict(id="VIP", cap=12, min=7, forma="vip", zona="Sala VIP privada", x=84, y=83)]
)
TAULA = {t["id"]: t for t in TAULES}
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$")

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 9 * 1024 * 1024
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("peca2")


# ------------------------------------------------------------------ BBDD
def db():
    if "db" not in g:
        g.db = sqlite3.connect(os.path.join(DADES, "reserves.db"), timeout=10)
        g.db.row_factory = sqlite3.Row
    return g.db


@app.teardown_appcontext
def _tanca(_):
    d = g.pop("db", None)
    if d:
        d.close()


def init_db():
    c = sqlite3.connect(os.path.join(DADES, "reserves.db"))
    c.executescript("""
    CREATE TABLE IF NOT EXISTS reserves(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codi TEXT NOT NULL UNIQUE,
      data TEXT NOT NULL, hora TEXT NOT NULL, taula TEXT NOT NULL,
      persones INTEGER NOT NULL, nom TEXT NOT NULL, email TEXT NOT NULL, telefon TEXT NOT NULL,
      nota TEXT, creada TEXT NOT NULL, correu_enviat INTEGER DEFAULT 0,
      UNIQUE(data, hora, taula)          -- una taula no es pot reservar dues vegades al mateix torn
    );
    CREATE TABLE IF NOT EXISTS limit_peticions(ip TEXT, accio TEXT, moment REAL);
    """)
    c.commit(); c.close()


def limita(accio, maxim, finestra_s):
    ip = request.headers.get("X-Forwarded-For", request.remote_addr or "?").split(",")[0].strip()
    ara = time.time(); d = db()
    d.execute("DELETE FROM limit_peticions WHERE moment < ?", (ara - finestra_s,))
    n = d.execute("SELECT COUNT(*) FROM limit_peticions WHERE ip=? AND accio=?", (ip, accio)).fetchone()[0]
    if n >= maxim:
        abort(429, "Massa peticions. Torna-ho a provar d'aquí a uns minuts.")
    d.execute("INSERT INTO limit_peticions VALUES(?,?,?)", (ip, accio, ara)); d.commit()


# ------------------------------------------------------------------ Correu
LOGO_CORREU = os.path.join(WEB, "img", "logo-correu.png")
MAPA_URL = "https://www.openstreetmap.org/?mlat=41.3990&mlon=2.1945#map=17/41.3990/2.1945"


def envia_correu(destinatari, assumpte, text, html, adjunts=(), inline=None):
    """Envia un correu HTML amb el logotip incrustat (cid:logo-peca2).
    inline = (bytes_jpeg, cid) per incrustar també una foto al cos."""
    m = EmailMessage()
    m["From"] = formataddr(("PECA2 · Una experiència infernal", REMITENT)); m["To"] = destinatari; m["Subject"] = assumpte
    m["Reply-To"] = CORREU_RESTAURANT
    m.set_content(text)
    m.add_alternative(html, subtype="html")
    cos_html = m.get_payload()[1]
    if os.path.exists(LOGO_CORREU):
        cos_html.add_related(open(LOGO_CORREU, "rb").read(), maintype="image", subtype="png", cid="<logo-peca2>")
    if inline:
        dades_img, cid = inline
        cos_html.add_related(dades_img, maintype="image", subtype="jpeg", cid=f"<{cid}>")
    for nom, dades_f, mime in adjunts:
        mt, st = mime.split("/")
        m.add_attachment(dades_f, maintype=mt, subtype=st, filename=nom)
    if not SMTP_HOST:
        os.makedirs(SORTIDA, exist_ok=True)
        f = os.path.join(SORTIDA, f"{datetime.now():%Y%m%d-%H%M%S}-{secrets.token_hex(3)}.eml")
        open(f, "wb").write(bytes(m))
        log.info("[MODE PROVA] Correu a %s desat a %s", destinatari, f)
        return "prova"
    ctx = ssl.create_default_context()
    if SMTP_TLS == "ssl":
        s = smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, context=ctx, timeout=25)
    else:
        s = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=25)
        if SMTP_TLS == "starttls":
            s.starttls(context=ctx)
    with s:
        if SMTP_USER:
            s.login(SMTP_USER, SMTP_PASS)
        s.send_message(m)
    log.info("Correu enviat a %s (%s)", destinatari, assumpte)
    return "enviat"


# ---- Components de correu (taules i estils en línia: compatibles amb Gmail, Outlook i mòbil)
def fila(etiqueta, valor):
    return (f"<tr><td style='padding:11px 0;border-bottom:1px solid #2e1915;color:#c5a374;font-size:12px;letter-spacing:1.5px;"
            f"text-transform:uppercase;width:38%'>{etiqueta}</td><td style='padding:11px 0;border-bottom:1px solid #2e1915;"
            f"color:#fff0dc;font-size:16px;font-weight:bold'>{valor}</td></tr>")


def targeta(files):
    return (f"<table role='presentation' width='100%' cellpadding='0' cellspacing='0' style='background:#1f1012;border:1px solid #5a2e23;"
            f"border-left:4px solid #ee412b;margin:22px 0'><tr><td style='padding:8px 22px'><table role='presentation' width='100%' "
            f"cellpadding='0' cellspacing='0'>{''.join(files)}</table></td></tr></table>")


def boto(text, url, principal=True):
    estil = ("background:#ee412b;color:#ffffff;border:1px solid #ee412b" if principal
             else "background:transparent;color:#fff0dc;border:1px solid #6b4a3c")
    return (f"<a href='{url}' style='display:inline-block;{estil};padding:13px 22px;margin:4px 8px 4px 0;font-size:13px;"
            f"font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;text-decoration:none'>{text}</a>")


def plantilla_html(titol, cos, preheader="", etiqueta="PECA2"):
    return f"""<!doctype html><html lang="ca"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light"><title>{titol}</title></head>
<body style="margin:0;padding:0;background:#0c0708;font-family:Arial,Helvetica,sans-serif;color:#fff0dc">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">{preheader}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0c0708"><tr><td align="center" style="padding:30px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#160c0d;border:1px solid #3a1f1a">
<tr><td style="height:4px;background:#ee412b;line-height:4px;font-size:0">&nbsp;</td></tr>
<tr><td align="center" style="padding:30px 32px 6px"><img src="cid:logo-peca2" width="150" alt="PECA2" style="display:block;width:150px;max-width:150px;height:auto;border:0"></td></tr>
<tr><td align="center" style="padding:0 32px;color:#c5a374;font-size:11px;letter-spacing:4px;text-transform:uppercase">{etiqueta}</td></tr>
<tr><td style="padding:26px 36px 4px;font-family:Georgia,'Times New Roman',serif;font-size:28px;line-height:1.25;color:#fff0dc">{titol}</td></tr>
<tr><td style="padding:10px 36px 30px;font-size:15px;line-height:1.65;color:#e2d2c6">{cos}</td></tr>
<tr><td style="padding:22px 36px;background:#100809;border-top:1px solid #2e1915;font-size:12px;line-height:1.7;color:#9c8a80">
<strong style="color:#fff0dc;font-family:Georgia,serif;letter-spacing:2px">PECA2</strong> · Restaurant temàtic<br>
Carrer de Pujades, Poblenou · 08005 Barcelona<br>
Només sopars · dimecres a diumenge des de les 20:00<br>
<a href="https://www.peca2.cat" style="color:#c5a374;text-decoration:none">peca2.cat</a> · <a href="mailto:{CORREU_RESTAURANT}" style="color:#c5a374;text-decoration:none">{CORREU_RESTAURANT}</a> · Instagram <span style="color:#c5a374">@peca2bcn</span><br>
<span style="color:#6f5f57">Has rebut aquest correu perquè has fet servir un servei de PECA2. Les teves dades només s'utilitzen per a aquesta gestió (RGPD).</span>
</td></tr></table></td></tr></table></body></html>"""


def data_llarga(d):
    dies = ["dilluns", "dimarts", "dimecres", "dijous", "divendres", "dissabte", "diumenge"]
    mesos = ["gener", "febrer", "març", "abril", "maig", "juny", "juliol", "agost", "setembre", "octubre", "novembre", "desembre"]
    de = "d'" if mesos[d.month - 1][0] in "aeiou" else "de "
    return f"{dies[d.weekday()]} {d.day} {de}{mesos[d.month - 1]} de {d.year}"


def ics(r, d):
    h, mi = map(int, r["hora"].split(":"))
    ini = datetime(d.year, d.month, d.day, h, mi); fi = ini + timedelta(hours=2, minutes=15)
    f = lambda x: x.strftime("%Y%m%dT%H%M%S")
    return ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//PECA2//Reserves//CA\r\nBEGIN:VEVENT\r\n"
            f"UID:{r['codi']}@peca2.cat\r\nDTSTAMP:{datetime.utcnow():%Y%m%dT%H%M%SZ}\r\n"
            f"DTSTART;TZID=Europe/Madrid:{f(ini)}\r\nDTEND;TZID=Europe/Madrid:{f(fi)}\r\n"
            f"SUMMARY:Sopar a PECA2 ({r['persones']} pers.)\r\nLOCATION:PECA2 · Poblenou\\, Barcelona\r\n"
            f"DESCRIPTION:Reserva {r['codi']} · taula {r['taula']}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n").encode()


# ------------------------------------------------------------------ Lògica de reserves
def parse_data(s):
    try:
        return datetime.strptime(s, "%Y-%m-%d").date()
    except (TypeError, ValueError):
        abort(400, "Data no vàlida")


def estat_dia(d, persones=None):
    avui = date.today()
    if d < avui:
        return "passat"
    if d > avui + timedelta(days=DIES_ANTELACIO):
        return "massa_lluny"
    if d.weekday() not in TORNS:
        return "tancat"
    torns = TORNS[d.weekday()]
    candidates = [t for t in TAULES if persones is None or t["min"] <= persones <= t["cap"]]
    ocupades = db().execute("SELECT hora, taula FROM reserves WHERE data=?", (d.isoformat(),)).fetchall()
    ocup = {(o["hora"], o["taula"]) for o in ocupades}
    lliures = sum(1 for h in torns for t in candidates if (h, t["id"]) not in ocup and not torn_passat(d, h))
    total = len(torns) * len(candidates)
    if lliures == 0:
        return "complet"
    return "poques" if lliures <= max(2, total // 6) else "disponible"


def torn_passat(d, hora):
    h, m = map(int, hora.split(":"))
    return datetime(d.year, d.month, d.day, h, m) - timedelta(minutes=30) < datetime.now()


@app.get("/api/calendari")
def api_calendari():
    mes = request.args.get("mes", date.today().strftime("%Y-%m"))
    persones = request.args.get("persones", type=int)
    try:
        a, m = map(int, mes.split("-")); primer = date(a, m, 1)
    except ValueError:
        abort(400)
    seg = date(a + (m == 12), m % 12 + 1, 1)
    dies, d = {}, primer
    while d < seg:
        dies[d.isoformat()] = estat_dia(d, persones); d += timedelta(days=1)
    return jsonify(mes=mes, avui=date.today().isoformat(), max=(date.today() + timedelta(days=DIES_ANTELACIO)).isoformat(), dies=dies)


@app.get("/api/disponibilitat")
def api_disponibilitat():
    d = parse_data(request.args.get("data")); persones = request.args.get("persones", type=int) or 2
    estat = estat_dia(d)
    if estat in ("passat", "tancat", "massa_lluny"):
        return jsonify(data=d.isoformat(), estat=estat, torns=[], taules=TAULES)
    ocupades = db().execute("SELECT hora, taula FROM reserves WHERE data=?", (d.isoformat(),)).fetchall()
    torns = []
    for h in TORNS[d.weekday()]:
        oc = sorted(o["taula"] for o in ocupades if o["hora"] == h)
        aptes = [t["id"] for t in TAULES if t["min"] <= persones <= t["cap"] and t["id"] not in oc]
        torns.append(dict(hora=h, ocupades=oc, lliures=aptes, passat=torn_passat(d, h)))
    return jsonify(data=d.isoformat(), estat=estat, torns=torns, taules=TAULES)


@app.post("/api/reserves")
def api_reserva():
    limita("reserva", 6, 600)
    r = request.get_json(silent=True) or {}
    d = parse_data(r.get("data")); hora = str(r.get("hora", "")); taula = str(r.get("taula", ""))
    nom = str(r.get("nom", "")).strip()[:80]; email = str(r.get("email", "")).strip()[:120]
    telefon = re.sub(r"[^\d+ ]", "", str(r.get("telefon", "")))[:20]; nota = str(r.get("nota", "")).strip()[:500]
    try:
        persones = int(r.get("persones", 0))
    except (TypeError, ValueError):
        persones = 0
    errors = {}
    if estat_dia(d) in ("passat", "tancat", "massa_lluny"):
        errors["data"] = "Aquest dia no es pot reservar."
    elif hora not in TORNS[d.weekday()] or torn_passat(d, hora):
        errors["hora"] = "Torn no disponible."
    if taula not in TAULA:
        errors["taula"] = "Tria una taula."
    elif not (TAULA[taula]["min"] <= persones <= TAULA[taula]["cap"]):
        errors["taula"] = f"La taula {taula} és per a {TAULA[taula]['min']}–{TAULA[taula]['cap']} persones."
    if len(nom) < 2:
        errors["nom"] = "Escriu el teu nom."
    if not EMAIL_RE.match(email):
        errors["email"] = "Correu electrònic no vàlid."
    if len(re.sub(r"\D", "", telefon)) < 9:
        errors["telefon"] = "Telèfon no vàlid."
    if not r.get("rgpd"):
        errors["rgpd"] = "Cal acceptar la política de privacitat."
    if errors:
        return jsonify(error="Revisa les dades", camps=errors), 400
    codi = "PC2-" + secrets.token_hex(3).upper()
    try:
        db().execute("INSERT INTO reserves(codi,data,hora,taula,persones,nom,email,telefon,nota,creada) VALUES(?,?,?,?,?,?,?,?,?,?)",
                     (codi, d.isoformat(), hora, taula, persones, nom, email, telefon, nota, datetime.now().isoformat(timespec="seconds")))
        db().commit()
    except sqlite3.IntegrityError:
        return jsonify(error=f"Ho sentim: la taula {taula} acaba de ser reservada per una altra persona per a les {hora}. Tria'n una altra."), 409
    res = dict(codi=codi, data=d.isoformat(), hora=hora, taula=taula, persones=persones, nom=nom, email=email, telefon=telefon, nota=nota)
    mode = "error"
    try:
        mode = correus_reserva(res, d)
        db().execute("UPDATE reserves SET correu_enviat=1 WHERE codi=?", (codi,)); db().commit()
    except Exception as e:
        log.error("No s'ha pogut enviar el correu de la reserva %s: %s", codi, e)
    return jsonify(ok=True, codi=codi, data_text=data_llarga(d), hora=hora, taula=taula, zona=TAULA[taula]["zona"],
                   persones=persones, correu=mode), 201


def correus_reserva(r, d):
    nom1 = r["nom"].split()[0]
    t = TAULA[r["taula"]]
    detall = targeta([fila("Codi de reserva", r["codi"]), fila("Dia", data_llarga(d).capitalize()), fila("Hora", r["hora"]),
                      fila("Persones", r["persones"]), fila("Taula", f"{r['taula']} · {t['zona']}")]
                     + ([fila("Observacions", r["nota"])] if r["nota"] else []))
    cos = (f"Hola {nom1},<br><br>El teu pacte amb <strong>PECA2</strong> està segellat. T'esperem per sopar:"
           f"{detall}"
           "Et guardem la taula <strong>15 minuts</strong>. Adjuntem un fitxer per afegir la reserva al teu calendari.<br><br>"
           f"{boto('Com arribar', MAPA_URL)}{boto('Veure la carta', 'https://www.peca2.cat/carta.html', False)}<br><br>"
           "Si necessites canviar o cancel·lar la reserva, o ens vols avisar d'alguna al·lèrgia, només cal que responguis aquest correu.<br><br>"
           "<span style='color:#c5a374'>Abans de marxar, passa pel fotomaton: tria el teu filtre infernal i la foto t'arribarà al correu.</span><br><br>"
           "Fins aviat,<br><strong>L'equip de PECA2</strong>")
    text = (f"Hola {nom1},\n\nLa teva reserva a PECA2 està confirmada.\n\nCodi: {r['codi']}\nDia: {data_llarga(d)}\nHora: {r['hora']}\n"
            f"Persones: {r['persones']}\nTaula: {r['taula']} ({t['zona']})\n\nEt guardem la taula 15 minuts.\n"
            f"Per canviar o cancel·lar, respon aquest correu.\n\nL'equip de PECA2 · peca2.cat")
    mode = envia_correu(r["email"], f"Reserva confirmada · {data_llarga(d)}, {r['hora']} · PECA2", text,
                        plantilla_html("La teva taula t'espera", cos, f"Reserva {r['codi']}: {r['persones']} persones, {data_llarga(d)} a les {r['hora']}.", "Confirmació de reserva"),
                        adjunts=[("reserva-peca2.ics", ics(r, d), "text/calendar")])
    intern = targeta([fila("Codi", r["codi"]), fila("Dia", data_llarga(d)), fila("Hora", r["hora"]), fila("Persones", r["persones"]),
                      fila("Taula", f"{r['taula']} · {t['zona']}"), fila("Client", r["nom"]), fila("Correu", r["email"]),
                      fila("Telèfon", r["telefon"]), fila("Observacions", r["nota"] or "—")])
    envia_correu(CORREU_RESTAURANT, f"[Reserva] {r['data']} {r['hora']} · {r['taula']} · {r['nom']}",
                 f"Nova reserva {r['codi']}: {r['data']} {r['hora']} · {r['persones']} pers · {r['taula']} · {r['nom']} · {r['telefon']}",
                 plantilla_html("Nova reserva", f"S'ha registrat una reserva nova des de la web:{intern}"
                                f"{boto('Veure totes les reserves', 'https://www.peca2.cat/admin/reserves')}", f"{r['nom']} · {r['persones']} pers · {r['hora']}", "Avís intern"))
    return mode


# ------------------------------------------------------------------ Fotomaton
def ip_kiosk():
    ip = request.remote_addr or ""
    if CONFIA_PROXY and request.headers.get("X-Forwarded-For"):
        ip = request.headers["X-Forwarded-For"].split(",")[0].strip()
    try:
        adr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return any(adr in xarxa for xarxa in KIOSK_XARXES)


@app.post("/api/fotomaton")
def api_fotomaton():
    if not ip_kiosk():
        return jsonify(error="El fotomaton només funciona dins del restaurant."), 403
    limita("foto", 8, 600)
    r = request.get_json(silent=True) or {}
    email = str(r.get("email", "")).strip()
    if not EMAIL_RE.match(email):
        return jsonify(error="El correu no és vàlid."), 400
    if not r.get("rgpd"):
        return jsonify(error="Cal acceptar l'enviament de la foto."), 400
    img = str(r.get("imatge", ""))
    if not img.startswith("data:image/jpeg;base64,"):
        return jsonify(error="Imatge no vàlida."), 400
    raw = base64.b64decode(img.split(",", 1)[1])
    if raw[:3] != b"\xff\xd8\xff" or len(raw) > 7 * 1024 * 1024:
        return jsonify(error="Imatge no vàlida."), 400
    filtre = re.sub(r"[^\w '·]", "", str(r.get("filtre", "Original")))[:30] or "Original"
    cid = make_msgid(domain="peca2.cat")[1:-1]
    cos = (f"La teva ànima ja és nostra. Aquí tens la foto del fotomaton amb el filtre <strong style='color:#ee412b'>{filtre}</strong>:"
           f"<table role='presentation' width='100%' cellpadding='0' cellspacing='0' style='margin:22px 0'><tr><td style='border:1px solid #5a2e23;padding:6px;background:#0c0708'>"
           f"<img src='cid:{cid}' width='520' alt='La teva foto de PECA2' style='display:block;width:100%;max-width:520px;height:auto;border:0'></td></tr></table>"
           "La tens adjunta en alta qualitat per descarregar-la o imprimir-la.<br><br>"
           "Comparteix-la a Instagram amb <strong style='color:#c5a374'>#PECA2</strong> i etiqueta <strong style='color:#c5a374'>@peca2bcn</strong>: "
           "cada mes sortegem un sopar per a dues persones entre les fotos publicades.<br><br>"
           f"{boto('Reservar una altra nit', 'https://www.peca2.cat/reserves.html')}<br><br>"
           "<span style='color:#8d7b72;font-size:12px'>Privacitat: no guardem la foto als nostres servidors. Només te l'hem enviada a tu.</span>")
    try:
        mode = envia_correu(email, "La teva foto del fotomaton · PECA2", "Aquí tens la teva foto del fotomaton de PECA2 (adjunta).",
                            plantilla_html("La teva foto infernal", cos, "La teva foto del fotomaton de PECA2 ja és aquí.", "Fotomaton"),
                            adjunts=[("PECA2-fotomaton.jpg", raw, "image/jpeg")], inline=(raw, cid))
    except Exception as e:
        log.error("Fotomaton: error enviant a %s: %s", email, e)
        return jsonify(error="No s'ha pogut enviar el correu. Torna-ho a provar."), 502
    return jsonify(ok=True, correu=mode)




# ------------------------------------------------------------------ Admin
def admin(f):
    @wraps(f)
    def w(*a, **k):
        au = request.authorization
        if not au or not (secrets.compare_digest(au.username or "", ADMIN_USER) and secrets.compare_digest(au.password or "", ADMIN_PASS)):
            return Response("Accés restringit", 401, {"WWW-Authenticate": 'Basic realm="PECA2"'})
        return f(*a, **k)
    return w


@app.get("/admin/reserves")
@admin
def admin_reserves():
    rows = db().execute("SELECT * FROM reserves WHERE data >= ? ORDER BY data, hora, taula", (date.today().isoformat(),)).fetchall()
    files = "".join(f"<tr><td>{r['data']}</td><td>{r['hora']}</td><td>{r['taula']}</td><td>{r['persones']}</td><td>{r['nom']}</td>"
                    f"<td>{r['email']}</td><td>{r['telefon']}</td><td>{r['codi']}</td><td>{'✔' if r['correu_enviat'] else '✖'}</td></tr>" for r in rows)
    return (f"<!doctype html><meta charset=utf-8><title>Reserves PECA2</title><style>body{{font:14px Arial;background:#0c0708;color:#fff0dc;padding:20px}}"
            f"table{{border-collapse:collapse;width:100%}}td,th{{border-bottom:1px solid #333;padding:8px;text-align:left}}th{{color:#c5a374}}</style>"
            f"<h1>Reserves properes ({len(rows)})</h1><table><tr><th>Data</th><th>Hora</th><th>Taula</th><th>Pers.</th><th>Nom</th>"
            f"<th>Correu</th><th>Telèfon</th><th>Codi</th><th>Correu enviat</th></tr>{files}</table>")


# ------------------------------------------------------------------ Web estàtica
@app.after_request
def capcaleres(resp):
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    resp.headers["Permissions-Policy"] = "camera=(self), microphone=()"
    return resp


@app.errorhandler(400)
@app.errorhandler(429)
def err(e):
    if request.path.startswith("/api/"):
        return jsonify(error=e.description), e.code
    return e


@app.get("/")
@app.get("/<path:ruta>")
def estatic(ruta="index.html"):
    if ruta.startswith("kiosk") and not ip_kiosk():
        return send_from_directory(WEB, "404.html"), 404
    if ruta.startswith(("servidor", ".")) or "/." in ruta:
        abort(404)
    full = os.path.join(WEB, ruta)
    if os.path.isdir(full):
        ruta = ruta.rstrip("/") + "/index.html"
    if not os.path.exists(os.path.join(WEB, ruta)):
        return send_from_directory(WEB, "404.html"), 404
    return send_from_directory(WEB, ruta)


init_db()
if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8080))   # el 8000 sol estar reservat per Windows (Hyper-V/WSL)
    print(f"PECA2 web a http://localhost:{port}  ·  correu: {'SMTP ' + SMTP_HOST if SMTP_HOST else 'MODE PROVA (fitxers .eml)'}")
    try:
        app.run(host=os.environ.get("HOST", "127.0.0.1"), port=port, threaded=True)
    except OSError as e:
        print(f"\nNo es pot obrir el port {port}: {e}\n"
              "El port està ocupat o reservat per Windows. Prova'n un altre, per exemple:\n"
              "  $env:PORT=8081; py servidor.py")
