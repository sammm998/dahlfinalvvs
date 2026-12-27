"""Agentlaget i den interna chatten.

Varje agent har ett område och en uppsättning verktyg. Verktygen är riktiga funktioner mot
portalens egen data – agenten skapar kunden, lägger upp uppgiften, slår upp priset. Den
beskriver inte vad någon annan borde göra.

Två saker körs inte här, och agenterna låtsas inte annat: mängdningen av en ritning och
IFC-importen sker i webbläsaren, på användarens maskin, eftersom filerna inte lämnar den.
De agenterna svarar därför med en `ui_action` som portalen utför – öppna modulen, starta
importen – och med vad som krävs för att det ska bli rätt.

Utan språkmodell fungerar verktygen ändå: ett meddelande som börjar med ett kommandonamn
körs direkt. Med språkmodell (OPENAI_API_KEY, eventuellt mot en OpenAI-kompatibel gateway
som Lovables via OPENAI_BASE_URL) kan agenten själv välja verktyg och formulera svaret.
"""
from __future__ import annotations

import datetime as dt
import json
from typing import Any, Callable

from sqlalchemy.orm import Session

from .crm_models import CrmContact, CrmCustomer, CrmDeal, CrmTask
from .db import User, _now

MAX_RONDER = 6


# ---------------------------------------------------------------- agenterna
ROSTER = [
    {"id": "kund", "namn": "Kundagenten", "emoji": "👥", "farg": "#0077c8",
     "omrade": "CRM: leads, kunder, kontakter, affärer och uppgifter",
     "kan": "Tar emot leads, lägger upp kunder och kontakter, skapar affärer och uppgifter, och svarar på hur pipelinen ser ut."},
    {"id": "pris", "namn": "Prisagenten", "emoji": "💰", "farg": "#c8102e",
     "omrade": "Artiklar, priser och rabatter",
     "kan": "Slår upp Dahl-artiklar och vad en kund betalar efter sin rabattmatris."},
    {"id": "ritning", "namn": "Ritningsagenten", "emoji": "📐", "farg": "#7c3aed",
     "omrade": "Mängdning ur PDF-ritningar",
     "kan": "Öppnar mängdningen, förklarar skala, beteckningar och varför rader hamnar på granskning. "
            "Själva mängdningen körs i din webbläsare – filerna lämnar aldrig datorn."},
    {"id": "projektering", "namn": "Projekteringsagenten", "emoji": "🏗️", "farg": "#0d9488",
     "omrade": "IFC: rum, effekt, radiatorer, rör och genomföringar",
     "kan": "Startar IFC-projekteringen och säger vilka modeller som behövs. Läsningen sker i din webbläsare."},
    {"id": "offert", "namn": "Offertagenten", "emoji": "📄", "farg": "#ea580c",
     "omrade": "Offerter och uppföljning",
     "kan": "Visar offertversioner, vad som skickats och vad kunden öppnat."},
]
AGENT_IDS = {a["id"] for a in ROSTER}
AGENT = {a["id"]: a for a in ROSTER}


# ---------------------------------------------------------------- verktygsregister
_REG: dict[str, dict[str, Any]] = {}


def verktyg(namn: str, agenter: set[str], beskrivning: str, parametrar: dict) -> Callable:
    def deco(fn):
        _REG[namn] = {"namn": namn, "agenter": agenter, "fn": fn,
                      "schema": {"type": "function", "function": {
                          "name": namn, "description": beskrivning,
                          "parameters": {"type": "object", "properties": parametrar,
                                         "required": [k for k, v in parametrar.items() if v.pop("_krav", False)]}}}}
        return fn
    return deco


def schemas_for(agent_id: str) -> list[dict]:
    return [v["schema"] for v in _REG.values() if agent_id in v["agenter"]]


def tools_for(agent_id: str) -> list[str]:
    return [n for n, v in _REG.items() if agent_id in v["agenter"]]


def kor_verktyg(namn: str, db: Session, user: User, args: dict) -> dict:
    v = _REG.get(namn)
    if v is None:
        return {"fel": f"Verktyget {namn} finns inte"}
    try:
        return v["fn"](db, user, args or {})
    except Exception as exc:                                  # agenten ska säga vad som gick fel, inte dö
        return {"fel": f"{type(exc).__name__}: {exc}"}


# ---------------------------------------------------------------- CRM-verktyg
@verktyg("skapa_kund", {"kund"}, "Lägger upp en ny kund i CRM.",
         {"namn": {"type": "string", "description": "Företagsnamn", "_krav": True},
          "orgnr": {"type": "string", "description": "Organisationsnummer, valfritt"},
          "kundnummer": {"type": "string", "description": "Kundnummer hos Dahl, valfritt"}})
def _skapa_kund(db, user, a):
    namn = str(a.get("namn", "")).strip()
    if not namn:
        return {"fel": "Kunden måste ha ett namn"}
    if db.query(CrmCustomer).filter(CrmCustomer.name == namn).one_or_none() is not None:
        return {"fel": f"Kunden {namn} finns redan"}
    c = CrmCustomer(name=namn, org_no=str(a.get("orgnr", "")).strip(),
                    motor_customer_id=str(a.get("kundnummer", "")).strip())
    db.add(c)
    db.commit()
    return {"id": c.id, "namn": c.name, "gjort": f"Kunden {c.name} är upplagd.",
            "ui_action": {"typ": "oppna", "vy": "crm-kunder"}}


@verktyg("lagg_till_kontakt", {"kund"}, "Lägger till en kontaktperson hos en kund.",
         {"kund": {"type": "string", "description": "Kundens namn eller id", "_krav": True},
          "namn": {"type": "string", "description": "Kontaktens namn", "_krav": True},
          "roll": {"type": "string"}, "epost": {"type": "string"}, "telefon": {"type": "string"}})
def _lagg_till_kontakt(db, user, a):
    c = _hitta_kund(db, a.get("kund"))
    if c is None:
        return {"fel": f"Hittar ingen kund som heter {a.get('kund')}"}
    k = CrmContact(customer_id=c.id, name=str(a.get("namn", "")).strip(), role=str(a.get("roll", "")).strip(),
                   email=str(a.get("epost", "")).strip(), phone=str(a.get("telefon", "")).strip())
    db.add(k)
    db.commit()
    return {"id": k.id, "gjort": f"{k.name} är tillagd hos {c.name}."}


@verktyg("skapa_affar", {"kund", "offert"}, "Skapar en affär i pipelinen.",
         {"titel": {"type": "string", "_krav": True},
          "kund": {"type": "string", "description": "Kundens namn; skapas om den saknas"},
          "varde": {"type": "number", "description": "Värde i kronor"},
          "omfattning": {"type": "string", "description": "VVS, Badrum, Prefab avlopp …"}})
def _skapa_affar(db, user, a):
    from . import crm_service as svc
    kundnamn = str(a.get("kund", "")).strip()
    cust = svc.ensure_customer(db, kundnamn) if kundnamn else None
    d = CrmDeal(owner_id=user.id, customer_id=cust.id if cust else None,
                title=str(a.get("titel", "")).strip(), scope=str(a.get("omfattning", "")).strip(),
                value_sek=int(a.get("varde") or 0), stage="Förfrågan",
                probability=svc.PROBABILITY["Förfrågan"])
    db.add(d)
    db.flush()
    svc.log_event(db, d, "event", "Affär skapad av " + AGENT["kund"]["namn"], actor=user.email)
    db.commit()
    return {"id": d.id, "gjort": f"Affären {d.title} är skapad på steget Förfrågan.",
            "ui_action": {"typ": "oppna", "vy": "crm-pipeline"}}


@verktyg("skapa_uppgift", {"kund", "offert"}, "Skapar en uppgift, med eller utan affär.",
         {"vad": {"type": "string", "description": "Vad som ska göras", "_krav": True},
          "forfaller": {"type": "string", "description": "Datum, ÅÅÅÅ-MM-DD"},
          "affar": {"type": "string", "description": "Affärens namn, valfritt"}})
def _skapa_uppgift(db, user, a):
    deal = None
    if a.get("affar"):
        deal = (db.query(CrmDeal).filter(CrmDeal.owner_id == user.id,
                                         CrmDeal.title.ilike(f"%{a['affar']}%")).first())
    forf = None
    if a.get("forfaller"):
        try:
            forf = dt.datetime.fromisoformat(str(a["forfaller"])).replace(tzinfo=dt.timezone.utc)
        except ValueError:
            return {"fel": "Datumet måste skrivas som ÅÅÅÅ-MM-DD"}
    t = CrmTask(deal_id=deal.id if deal else None, owner_id=user.id,
                title=str(a.get("vad", "")).strip(), due_at=forf)
    db.add(t)
    db.commit()
    return {"id": t.id, "gjort": f"Uppgiften «{t.title}» är upplagd"
            + (f" på {deal.title}." if deal else " som din egen."),
            "ui_action": {"typ": "oppna", "vy": "crm-uppgifter"}}


@verktyg("ta_emot_lead", {"kund"},
         "Lägger upp ett lead: ett ärende som inte är en affär än. Poängen räknas automatiskt.",
         {"namn": {"type": "string", "description": "Kontaktpersonens namn", "_krav": True},
          "foretag": {"type": "string"}, "epost": {"type": "string"}, "telefon": {"type": "string"},
          "kalla": {"type": "string", "description": "rekommendation, webb, mässa eller kall"},
          "omfattning": {"type": "string", "description": "VVS, Badrum, Prefab avlopp …"},
          "varde": {"type": "number", "description": "Ungefärligt värde i kronor"}})
def _ta_emot_lead(db, user, a):
    from . import crm_leads
    from .crm_models import CrmLead
    kalla = str(a.get("kalla", "kall")).strip().lower()
    if kalla not in crm_leads.KALLOR:
        return {"fel": "Källan måste vara en av: " + ", ".join(crm_leads.KALLOR)}
    lead = CrmLead(owner_id=user.id, name=str(a.get("namn", "")).strip(),
                   company=str(a.get("foretag", "")).strip(), email=str(a.get("epost", "")).strip(),
                   phone=str(a.get("telefon", "")).strip(), source=kalla,
                   scope=str(a.get("omfattning", "")).strip(), value_hint_sek=int(a.get("varde") or 0))
    lead.score = crm_leads._poang(lead)
    db.add(lead)
    db.commit()
    return {"id": lead.id, "poang": lead.score,
            "gjort": f"Leadet {lead.company or lead.name} är upplagt med {lead.score} poäng.",
            "ui_action": {"typ": "oppna", "vy": "crm-leads"}}


@verktyg("pipeline", {"kund", "offert"}, "Sammanfattar pipelinen: affärer per steg och värde.", {})
def _pipeline(db, user, a):
    from . import crm_service as svc
    rader = db.query(CrmDeal).filter(CrmDeal.owner_id == user.id).all()
    per: dict[str, dict] = {}
    for d in rader:
        p = per.setdefault(d.stage, {"antal": 0, "varde": 0})
        p["antal"] += 1
        p["varde"] += d.value_sek
    vagt = sum(d.value_sek * svc.stage_prob(db, d.stage) / 100 for d in rader if d.stage not in svc.TERMINAL)
    return {"steg": per, "affarer": len(rader), "vagt_varde_sek": int(vagt),
            "ui_action": {"typ": "oppna", "vy": "crm-pipeline"}}


@verktyg("sok_kund", {"kund", "pris", "offert"}, "Söker fram en kund med kontakter och affärer.",
         {"namn": {"type": "string", "_krav": True}})
def _sok_kund(db, user, a):
    c = _hitta_kund(db, a.get("namn"))
    if c is None:
        return {"traff": False, "meddelande": f"Ingen kund som heter {a.get('namn')}"}
    kontakter = db.query(CrmContact).filter(CrmContact.customer_id == c.id).all()
    affarer = db.query(CrmDeal).filter(CrmDeal.customer_id == c.id).all()
    return {"traff": True, "id": c.id, "namn": c.name, "orgnr": c.org_no,
            "kundnummer": c.motor_customer_id,
            "kontakter": [{"namn": k.name, "roll": k.role, "epost": k.email} for k in kontakter],
            "affarer": [{"titel": d.title, "steg": d.stage, "varde": d.value_sek} for d in affarer]}


def _hitta_kund(db: Session, nyckel) -> CrmCustomer | None:
    n = str(nyckel or "").strip()
    if not n:
        return None
    c = db.get(CrmCustomer, n)
    if c is not None:
        return c
    return (db.query(CrmCustomer).filter(CrmCustomer.name == n).one_or_none()
            or db.query(CrmCustomer).filter(CrmCustomer.name.ilike(f"%{n}%")).first())


# ---------------------------------------------------------------- offert
@verktyg("offerter", {"offert"}, "Visar offertversioner för en affär: status, skickat och vad kunden öppnat.",
         {"affar": {"type": "string", "description": "Affärens namn", "_krav": True}})
def _offerter(db, user, a):
    from .crm_models import CrmOfferVersion
    d = (db.query(CrmDeal).filter(CrmDeal.owner_id == user.id,
                                  CrmDeal.title.ilike(f"%{a.get('affar','')}%")).first())
    if d is None:
        return {"fel": f"Hittar ingen affär som heter {a.get('affar')}"}
    vs = db.query(CrmOfferVersion).filter(CrmOfferVersion.deal_id == d.id).order_by(CrmOfferVersion.number).all()
    return {"affar": d.title, "steg": d.stage,
            "versioner": [{"nr": v.number, "status": v.status,
                           "skickad": v.sent_at.isoformat() if v.sent_at else None} for v in vs],
            "ui_action": {"typ": "oppna_affar", "id": d.id}}


# ---------------------------------------------------------------- pris
@verktyg("sok_artikel", {"pris", "offert"}, "Slår upp Dahl-artiklar på RSK-nummer eller benämning.",
         {"fraga": {"type": "string", "description": "RSK-nummer eller del av benämningen", "_krav": True}})
def _sok_artikel(db, user, a):
    # Artikelregistret ligger i motorns bakade data och läses av portalen i webbläsaren.
    # Agenten pekar dit i stället för att svara ur minnet.
    return {"ui_action": {"typ": "sok_artikel", "fraga": str(a.get("fraga", "")).strip()},
            "meddelande": "Artikelregistret ligger i portalen. Jag öppnar sökningen med din fråga; "
                          "priset som visas kommer ur kundens rabattmatris."}


# ---------------------------------------------------------------- ritning och IFC
@verktyg("oppna_mangdning", {"ritning"},
         "Öppnar mängdningen så ritningar kan läsas in. Läsningen sker i webbläsaren.",
         {"varfor": {"type": "string", "description": "Kort text om vad som ska göras"}})
def _oppna_mangdning(db, user, a):
    return {"ui_action": {"typ": "oppna", "vy": "ritning"},
            "meddelande": "Mängdningen är öppnad. Släpp PDF-ritningarna i rutan – skalan läses ur "
                          "ritningen, rören följs från sina beteckningar, och skrafferade ytor "
                          "räknas inte med."}


@verktyg("oppna_projektering", {"projektering"},
         "Öppnar IFC-projekteringen. Modellerna läses i webbläsaren.",
         {"varfor": {"type": "string"}})
def _oppna_projektering(db, user, a):
    return {"ui_action": {"typ": "oppna", "vy": "proj-rum"},
            "meddelande": "Projekteringen är öppnad. Ladda upp arkitektens IFC – rum, fönster, dörrar "
                          "och höjder läses, och därefter räknas effekt, radiatorer, rör, ventilation, "
                          "sanitet och tappvatten fram för just det projektet."}


@verktyg("oppna_vy", {"kund", "pris", "ritning", "projektering", "offert"},
         "Öppnar en vy i portalen åt användaren.",
         {"vy": {"type": "string", "description":
                 "mangd, ritning, radiator, badrum, hangers, kam, crm-pipeline, crm-kunder, "
                 "crm-uppgifter, crm-rapporter, proj-rum, proj-effekt, proj-rad", "_krav": True}})
def _oppna_vy(db, user, a):
    return {"ui_action": {"typ": "oppna", "vy": str(a.get("vy", "")).strip()}}


# ---------------------------------------------------------------- körningen

# Hur portalen faktiskt fungerar, per område. Utan det här hittar agenten på: en modell som
# ombeds förklara mängdning svarar gärna rimligt men fel. Texten ska spegla koden; ändras
# beteendet ska den ändras med.
FAKTA = {
    "ritning": """Så arbetar mängdningen av en PDF-ritning:
- Skalan läses ur ritningen (skalstock eller skaltext) och går att rätta för hand efteråt.
- Varje rör följs från sin beteckning. Beteckningen kopplas i första hand via hänvisningslinjen,
  annars till närmaste rör. Beteckningar som inte hittar något rör markeras och räknas inte.
- Skrafferade ytor räknas INTE. Rör som ritats i en skrafferad yta ligger i konstruktionen -
  vägg, bjälklag eller schakt i genomskärning - och ska inte mängdas. Ytorna läses ur den
  renderade sidan, inte ur vektorerna, eftersom skrafferingen ritas med klippmask.
  Ett rör räknas som skrafferat när minst sex av nio punkter längs det ligger i en sådan yta,
  så ett rör som bara korsar en vägg tas inte bort i onödan.
- Rader vars träffsäkerhet ligger under granskningsgränsen måste godkännas innan de går
  till offert. Gränsen ställs i Mängdlistan.
- Användaren kan mäta egna rör för hand, som i Bluebeam, och rätta längder.
- Allt detta körs i användarens webbläsare. Filerna lämnar aldrig datorn, och du har inte
  sett den aktuella ritningen. Påstå aldrig något om en konkret ritning du inte fått data om.""",

    "projektering": """Projekteringen läser arkitektens IFC i webbläsaren och räknar fram
rum, effektbehov, radiatorer (Purmo), värmerör, ventilation och don, kyla, tappvatten,
sanitet och spillvatten samt genomföringar. Den kan också läsa PDF-ritningar.
Projekten sparas bara i webbläsaren; inga filer skickas någon annanstans.
Du har inte sett användarens modell. Fråga hellre än att anta.""",

    "kund": """Pipelinen har fasta steg med var sin sannolikhet. Ett lead är inte en affär:
leads är ärenden som kommit in men inte kvalificerats, och de omvandlas till kund plus affär
i ett steg. Räknas allt som hört av sig in i pipelinen blir prognosen värdelös.
Uppgifter kan höra till en affär eller vara säljarens egna.""",

    "pris": """Priser kommer ur Dahls egna prisfiler och kundens rabattmatris. Nettopriset är
bruttopris minus kundens rabatt per kalkylgrupp. Inköpspriset tas ur prisgrundsfilen där den
finns. Hitta aldrig på ett pris, en rabattsats eller ett RSK-nummer: finns det inte i
underlaget säger du att det saknas.""",

    "offert": """En offert sparas som en version med låsta rader och priser. Versioner kan
jämföras, skickas till kundens kontaktpersoner och följas upp: portalen ser när kunden öppnat
mejlet, sett 3D-vyn eller laddat ner PDF:en. Delningslänkar kan återkallas.""",
}


SYSTEM = """Du är {namn} i Dahls kalkylportal, en av flera agenter i en intern chatt.
Ditt område: {omrade}.

Så här arbetar du:
- Du svarar på svenska, kort och rakt. Inga artighetsfraser.
- Har du ett verktyg för det användaren vill ha, använder du det i stället för att beskriva
  hur hen själv gör. Du skapar kunden, lägger upp uppgiften, öppnar vyn.
- Du hittar aldrig på siffror, priser, artikelnummer eller mängder. Saknar du underlag säger
  du vad som fattas.
- Mängdning av ritningar och IFC-läsning sker i användarens webbläsare, inte hos dig. Du
  öppnar rätt vy och säger vad som krävs; du påstår aldrig att du läst en fil du inte sett.
- Ligger frågan utanför ditt område säger du vilken annan agent som har den: {andra}.
- Svara om portalen bara utifrån fakta nedan. Står svaret inte där säger du att du inte vet,
  i stället för att resonera fram något som låter rimligt.

{fakta}
"""


def proxy_url() -> str:
    """En OpenAI-kompatibel slutpunkt som håller sin egen nyckel.

    Tänkt för Lovables AI-gateway: nyckeln (LOVABLE_API_KEY) finns bara inne i Lovable-
    projektet, så en liten edge-funktion där vidarebefordrar anropet. Då behöver ingen
    nyckel läggas in här. Sätt VVS_AI_PROXY_URL till funktionens adress.
    """
    import os
    return os.environ.get("VVS_AI_PROXY_URL", "").strip()


def _llm():
    """OpenAI-kompatibel klient: egen nyckel, eller en proxy som håller nyckeln åt oss."""
    import os

    from .source_model import base_url, connection_settings
    bas = proxy_url()
    if bas:
        try:
            from openai import OpenAI
        except ImportError:
            return None, None
        # Proxyn är redan betrodd och sätter sin egen nyckel; vi skickar en platshållare
        # eftersom klientbiblioteket kräver att fältet finns.
        return (OpenAI(api_key=os.environ.get("VVS_AI_PROXY_TOKEN", "via-proxy"),
                       base_url=bas, timeout=90, max_retries=1),
                os.environ.get("VVS_AI_MODEL", "google/gemini-3.7-flash"))
    key, model = connection_settings()
    if not key:
        return None, None
    try:
        from openai import OpenAI
    except ImportError:
        return None, None
    kw = {"api_key": key, "timeout": 60, "max_retries": 1}
    bas = base_url()
    if bas:
        kw["base_url"] = bas
    klient = OpenAI(**kw)
    return klient, valj_modell(klient, model)


# Ordningen är en önskelista, inte ett antagande: vi tar den första som kontot verkligen har.
ONSKADE = ("gpt-5.1", "gpt-5", "gpt-4.1", "gpt-4o", "gpt-4o-mini", "o4-mini",
           "google/gemini-3.7-flash", "google/gemini-2.5-flash")
_VALD: dict[str, str] = {}


def valj_modell(klient, onskad: str) -> str:
    """Modellen ur OPENAI_MODEL om den är satt av någon, annars en som kontot faktiskt har.

    Kodens gamla förval var ett namn som inte finns på ett vanligt OpenAI-konto, och det gav
    bara BadRequestError. Hellre fråga kontot än gissa.
    """
    import os
    if os.environ.get("OPENAI_MODEL", "").strip():
        return onskad
    if "vald" in _VALD:
        return _VALD["vald"]
    try:
        finns = {m.id for m in klient.models.list().data}
    except Exception:
        _VALD["vald"] = onskad
        return onskad
    for kandidat in ONSKADE:
        if kandidat in finns:
            _VALD["vald"] = kandidat
            return kandidat
    # Ingen av önskelistan: ta en chatt-modell om någon ser ut som en.
    chatt = sorted(m for m in finns if m.startswith(("gpt-", "o1", "o3", "o4")) and "instruct" not in m)
    _VALD["vald"] = chatt[-1] if chatt else onskad
    return _VALD["vald"]


def ai_tillganglig() -> bool:
    from .source_model import configured
    return bool(proxy_url()) or configured()


def kommandon(agent_id: str) -> list[dict]:
    """Verktygen som går att köra utan språkmodell, för hjälptexten i chatten."""
    ut = []
    for n in tools_for(agent_id):
        f = _REG[n]["schema"]["function"]
        ut.append({"namn": n, "beskrivning": f["description"],
                   "argument": list(f["parameters"]["properties"].keys())})
    return ut


def _lasbart(namn: str, res: dict) -> str:
    """Kommandots resultat i läsbar form.

    Ett verktyg som svarar med data och inte med en mening - pipeline, sok_kund, offerter -
    gav förut bara "Klart.", vilket är värdelöst för den som frågade.
    """
    if res.get("fel"):
        return "Det gick inte: " + str(res["fel"])
    if res.get("gjort"):
        return str(res["gjort"])
    rader: list[str] = []
    if res.get("meddelande"):
        rader.append(str(res["meddelande"]))

    if namn == "pipeline":
        steg = res.get("steg") or {}
        if not steg:
            rader.append("Du har inga affärer i pipelinen än.")
        else:
            rader.append(f"{res.get('affarer', 0)} affärer, viktat värde "
                         f"{int(res.get('vagt_varde_sek', 0)):,} kr.".replace(",", " "))
            for namn_steg, v in steg.items():
                rader.append(f"  {namn_steg}: {v['antal']} st · {int(v['varde']):,} kr".replace(",", " "))
    elif namn == "sok_kund":
        if not res.get("traff"):
            rader.append(str(res.get("meddelande") or "Ingen träff."))
        else:
            rader.append(f"{res['namn']}" + (f" · {res['orgnr']}" if res.get("orgnr") else ""))
            for k in res.get("kontakter", []):
                rader.append(f"  {k['namn']}" + (f" ({k['roll']})" if k.get("roll") else "")
                             + (f" · {k['epost']}" if k.get("epost") else ""))
            for d in res.get("affarer", []):
                rader.append(f"  {d['titel']} – {d['steg']} · {int(d['varde']):,} kr".replace(",", " "))
    elif namn == "offerter":
        rader.append(f"{res.get('affar')} står på {res.get('steg')}.")
        for v in res.get("versioner", []):
            rader.append(f"  Version {v['nr']}: {v['status']}"
                         + (f", skickad {v['skickad'][:10]}" if v.get("skickad") else ""))

    if not rader:
        # Okänt verktyg: visa nycklarna som faktiskt kom tillbaka hellre än ingenting.
        nyttigt = {k: v for k, v in res.items() if k != "ui_action"}
        rader.append("Klart." if not nyttigt else "; ".join(f"{k}: {v}" for k, v in nyttigt.items())[:600])
    return "\n".join(rader)


def _utan_ai(db, user, agent_id: str, text: str) -> dict:
    """Utan språkmodell: första ordet tolkas som kommandonamn, resten som argument.

    `skapa_kund namn=Exempel Rör AB orgnr=556677-8899`
    """
    bitar = text.strip().split(None, 1)
    namn = bitar[0].lstrip("/").lower() if bitar else ""
    if namn in _REG and agent_id in _REG[namn]["agenter"]:
        args: dict[str, Any] = {}
        if len(bitar) > 1:
            # nyckel=värde, där värdet får innehålla mellanslag fram till nästa nyckel=
            import re
            delar = re.split(r"\s+(?=[a-zåäö_]+=)", bitar[1].strip())
            for d in delar:
                if "=" in d:
                    k, v = d.split("=", 1)
                    args[k.strip()] = v.strip()
        res = kor_verktyg(namn, db, user, args)
        return {"text": _lasbart(namn, res), "tools": [{"namn": namn, "argument": args, "resultat": res}]}

    rader = [f"{AGENT[agent_id]['namn']} har ingen språkmodell kopplad, så jag svarar bara på kommandon.",
             "", "Det här kan jag göra:"]
    for k in kommandon(agent_id):
        arg = " ".join(f"{a}=…" for a in k["argument"])
        rader.append(f"  {k['namn']} {arg}".rstrip())
        rader.append(f"      {k['beskrivning']}")
    rader += ["", "Sätt OPENAI_API_KEY i Render så svarar jag på vanlig svenska i stället. "
                  "Lovables gateway fungerar: lägg LOVABLE_API_KEY där och "
                  "OPENAI_BASE_URL=https://ai.gateway.lovable.dev/v1"]
    return {"text": "\n".join(rader), "tools": []}


def svara(db: Session, user: User, agent_id: str, fraga: str, historik: list[dict] | None = None) -> dict:
    """Agentens svar på ett meddelande. Returnerar {text, tools}."""
    if agent_id not in AGENT_IDS:
        return {"text": f"Det finns ingen agent som heter {agent_id}.", "tools": []}
    klient, modell = _llm()
    if klient is None:
        return _utan_ai(db, user, agent_id, fraga)

    a = AGENT[agent_id]
    andra = ", ".join(f"{x['namn']} ({x['omrade']})" for x in ROSTER if x["id"] != agent_id)
    meddelanden = [{"role": "system", "content": SYSTEM.format(
        namn=a["namn"], omrade=a["omrade"], andra=andra,
        fakta=FAKTA.get(agent_id, "Inga särskilda fakta om portalen för det här området."))}]
    for h in (historik or [])[-12:]:
        meddelanden.append({"role": "assistant" if h.get("roll") == "agent" else "user",
                            "content": f"{h.get('namn','')}: {h.get('text','')}".strip(": ")})
    meddelanden.append({"role": "user", "content": fraga})

    anvanda: list[dict] = []
    schemas = schemas_for(agent_id)
    for _ in range(MAX_RONDER):
        try:
            svar = klient.chat.completions.create(model=modell, messages=meddelanden,
                                                  tools=schemas or None, temperature=0.2)
        except Exception as exc:
            # Skäl före typnamn: "modellen finns inte" går att åtgärda, "BadRequestError" gör det inte.
            skal = str(exc).strip().split("\n")[0][:300] or type(exc).__name__
            return {"text": f"Jag når inte språkmodellen: {skal}\n\n"
                            f"Kommandona fungerar ändå – skriv verktygets namn, så listar jag vad jag kan.",
                    "tools": anvanda}
        m = svar.choices[0].message
        calls = getattr(m, "tool_calls", None) or []
        if not calls:
            return {"text": (m.content or "").strip(), "tools": anvanda}
        meddelanden.append({"role": "assistant", "content": m.content or "",
                            "tool_calls": [{"id": c.id, "type": "function",
                                            "function": {"name": c.function.name,
                                                         "arguments": c.function.arguments}} for c in calls]})
        for c in calls:
            try:
                args = json.loads(c.function.arguments or "{}")
            except ValueError:
                args = {}
            res = kor_verktyg(c.function.name, db, user, args)
            anvanda.append({"namn": c.function.name, "argument": args, "resultat": res})
            meddelanden.append({"role": "tool", "tool_call_id": c.id,
                                "content": json.dumps(res, ensure_ascii=False)[:4000]})
    return {"text": "Jag kom inte fram till ett svar inom rimligt antal steg. Underlaget står under verktygen.",
            "tools": anvanda}
