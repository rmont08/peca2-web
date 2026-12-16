"""Prova: el kiosk del fotomaton només ha de funcionar dins del restaurant.

Arrenca el servidor dues vegades:
  1) dient-li que només la xarxa 10.0.30.0/24 és «de dins» -> aquest ordinador fa de client de fora
  2) amb la configuració normal (aquest ordinador sí que pot)
i en cada cas prova d'obrir /kiosk/ i d'enviar una foto a /api/fotomaton.

Ús:  py .\\prova_kiosk_fora.py
"""
import json, os, subprocess, sys, tempfile, time, urllib.error, urllib.request

SERVIDOR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "servidor.py")


def peticio(url, cos=None):
    dades = json.dumps(cos).encode() if cos is not None else None
    req = urllib.request.Request(url, data=dades, headers={"Content-Type": "application/json"},
                                 method="POST" if cos is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, "(pàgina del kiosk)"
    except urllib.error.HTTPError as e:
        text = e.read().decode("utf-8", "replace").strip()
        if text.startswith("{"):
            return e.code, json.loads(text).get("error", "")
        return e.code, "(pàgina 404 de PECA2: el kiosk no existeix per a aquest equip)"


def prova(xarxes, port, titol):
    env = dict(os.environ, PECA2_SENSE_ENV="1", PORT=str(port), KIOSK_XARXES=xarxes,
               PECA2_DADES=os.path.join(tempfile.gettempdir(), f"peca2_prova_{port}"))
    srv = subprocess.Popen([sys.executable, SERVIDOR], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(3.5)
    print(f"# {titol}  (KIOSK_XARXES={xarxes})")
    base = f"http://127.0.0.1:{port}"
    for nom, url, cos in [("GET  /kiosk/", base + "/kiosk/", None),
                          ("POST /api/fotomaton", base + "/api/fotomaton", {"email": "prova@gmail.com", "rgpd": True, "imatge": "x"})]:
        codi, txt = peticio(url, cos)
        print(f"{nom:<21} -> HTTP {codi}  {txt}")
    srv.terminate(); srv.wait(); print()


if __name__ == "__main__":
    prova("10.0.30.0/24", 8098, "Ordinador de FORA de la xarxa del restaurant")
    prova("127.0.0.1/32,::1/128,10.0.30.0/24", 8099, "Kiosk DINS del restaurant")
