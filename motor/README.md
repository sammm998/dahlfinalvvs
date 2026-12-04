# Motorn – Dahl Kalkylportalen som API

Motorn är artefakten *Dahl Kalkylportal*. Mappen `artifact/` innehåller samma filer som portalen. `runtime.js` läser in dem headless (jsdom) i samma ordning som `index.html`. Därför räknar API:t med exakt samma regler som portalen: mängd, rörföljning, markerad PDF, radiatorkors, badrum, hängare, KAM och offert.

Plattformen startar motorn bredvid FastAPI i samma container (se `Dockerfile`). Den nås bara via backend:

```
Lovable-appen ──Bearer-token──▶ https://<plattformen>/api/motor/*  ──▶ 127.0.0.1:8790 (motor/server.js)
                                 (inloggning: POST /api/auth/login)       └─ artifact/*.js + data/*.json
```

## Uppdatera motorn när portalen ändras

```
node motor/tools/sync-artifact.js <mapp med artefaktens filer>
```

Skriptet kopierar allt utom `lib/tess`, eftersom motorn har tesseract i systemet.

## Endpoints (prefix `/api/motor`, alla utom `/health` kräver `Authorization: Bearer <token>`)

| Metod | Väg | In | Ut |
|---|---|---|---|
| GET | `/health` | – | `{ok, artefakt}` |
| GET | `/meta` | – | moduler, antal artiklar, kunder, inställningar |
| GET | `/kunder` | – | kunder med rabattmatris/bonus |
| GET | `/artiklar?q=&limit=&kund=` | sökord | artiklar, med pris om `kund` anges |
| GET | `/artiklar/{rsk}` | – | en artikel |
| POST | `/ritning?format=json\|markerad-pdf\|csv\|dxf\|dwg&skala=&ocr=0&mangd=0` | multipart `fil` (PDF, flera tillåts) | blad med skala, kategorier och rader, eller fil |
| POST | `/tb` | multipart `fil` (TB-PDF) | positioner, förutsättningar, gränsdragning |
| POST | `/mangd?format=json\|offert-xlsx&intern=0` | multipart `tb`, `ritning`, `bom` + fält `projekt`, `kund`, `offerttyp` (`material`/`kalkyl`) | mängdlista, flaggor, offert (eller Dahl-offerten i Excel) |
| GET | `/mangd/demo` | – | demoprojektet Arjäng |
| POST | `/radiator?format=json\|xlsx` | multipart `fil` (Excel/CSV/txt) eller JSON `{rader:[...], projekt}` eller `{exempel:"explora"}` | korsning mot Altech, QA, Prixel (eller arbetsboken med 9 blad) |
| POST | `/badrum` | JSON `{rader:[{krav, antal}]}` | Alterna-förslag per rad |
| POST | `/hangare` | multipart `fil` (IFC: VS + konstruktion), fält `uk` (JSON per plan) eller JSON `{demo:true}` | hängare per rör |
| GET/POST | `/kam` · `/kam/berakna` | JSON `{rabattNy:{kalkylgrupp: %}}` | totaler kund/riksare |
| GET/POST | `/kam/grupper?q=&limit=` | samma | justeringsvy per kalkylgrupp |
| GET/POST | `/kam/omraden` | samma | per produktområde: netnet, prisgrund, BRV, prisdiff, inprisdiff |
| GET/POST | `/kam/kundpresentation` | samma | effekten för kunden per område, rabattgrupp och artikel (utan prisgrund/BRV) |
| POST | `/kam/losa` | `{kalkylgrupp, nyckel:"kund", mal:"brv"\|"inpris"}` | rabatt som håller BRV / följer inpris |
| GET/POST | `/kam/justeringsvy` · `/kam/rabattbrev` · `/kam/varukorg` · `/kam/kundpresentation-xlsx` | samma | fil |
| GET | `/krav` | – | kravspårningen ur mailen |

Filer returneras med `content-disposition`, och filnamnet står även i `x-filename`. KAM-anropen är tillståndslösa: varje anrop räknar med de rabatter det skickar.

## Lokalt

```
cd motor && npm ci && node server.js     # motorn på :8790
node test/smoke.js                       # anropar alla endpoints mot en körande motor
```
