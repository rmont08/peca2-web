"""Prova l'enviament de correu amb la configuració de servidor/.env.
Ús:  python servidor/provar_correu.py [destinatari]
Si no indiques destinatari, s'envia al mateix compte (SMTP_USER)."""
import smtplib, socket, sys
import servidor as S

if not S.SMTP_HOST:
    sys.exit("No hi ha SMTP configurat (o falta SMTP_PASS a servidor/.env). Omple'l i torna-ho a provar.")
dest = sys.argv[1] if len(sys.argv) > 1 else S.SMTP_USER
print(f"Enviant correu de prova a {dest} via {S.SMTP_HOST}:{S.SMTP_PORT} ({S.SMTP_TLS})…")
try:
    S.envia_correu(dest, "Prova de correu · PECA2 🔥", "Si llegeixes això, el servidor de PECA2 ja envia correus.",
                   S.plantilla_html("Prova superada", "Si llegeixes això, les reserves i el fotomaton ja poden enviar correus."))
    print("✓ Enviat. Revisa la safata d'entrada (i el correu brossa).")
except smtplib.SMTPServerDisconnected:
    sys.exit("✖ Gmail ha tallat la connexió en rebre l'usuari i la contrasenya. Gairebé sempre vol dir que a SMTP_PASS "
             "no hi ha una CONTRASENYA D'APLICACIÓ (són 16 lletres minúscules, de myaccount.google.com/apppasswords). "
             "Genera'n una de nova i enganxa-la tal qual.")
except smtplib.SMTPAuthenticationError:
    sys.exit("✖ Gmail ha rebutjat l'usuari o la contrasenya. Has de fer servir una CONTRASENYA D'APLICACIÓ "
             "(myaccount.google.com/apppasswords), no la contrasenya normal, i tenir la verificació en 2 passos activada.")
except (socket.gaierror, TimeoutError, OSError) as e:
    sys.exit(f"✖ No es pot connectar amb {S.SMTP_HOST}:{S.SMTP_PORT} ({e}). Revisa Internet o el tallafoc/antivirus.")
