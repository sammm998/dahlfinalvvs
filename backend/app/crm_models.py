"""CRM Fas 1: datamodellen för affärer efter offerten.

Tabellerna ligger på samma Base som resten av tjänsten, så `init_db()` skapar dem. Det som kunden får se och det
som stannar internt är åtskilt redan i tabellerna: `CrmOfferVersion.snapshot_json` är kundsäker, och
`internal_json` (inköp, marginal, timpris) lämnar aldrig CRM-API:t och syns aldrig publikt.
"""
from __future__ import annotations

import datetime as dt

from sqlalchemy import JSON, Boolean, Date, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base, _now, _uuid


class CrmCustomer(Base):
    __tablename__ = "crm_customers"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(255))
    org_no: Mapped[str] = mapped_column(String(32), default="")
    motor_customer_id: Mapped[str] = mapped_column(String(64), default="")     # kundnummer i motorn (rabattmatrisen i KAM)
    distrikt: Mapped[str] = mapped_column(String(64), default="")              # säljdistrikt, för hitrate per distrikt
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    # Kundkortet: vilken sorts kund, var, vem som äger kundrelationen, och om kunden hör till exempelprojektet
    segment: Mapped[str] = mapped_column(String(64), default="")               # installatör, byggentreprenör …
    ort: Mapped[str] = mapped_column(String(120), default="")
    ansvarig_id: Mapped[str] = mapped_column(String(32), default="")           # kundansvarig säljare (users.id)
    anteckning: Mapped[str] = mapped_column(Text, default="")
    extern_id: Mapped[str] = mapped_column(String(64), default="")             # id i källsystemet vid import (Salesforce)
    exempel: Mapped[bool] = mapped_column(Boolean, default=False)              # exempelprojektet, tas bort med ett klick


class CrmContact(Base):
    __tablename__ = "crm_contacts"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    customer_id: Mapped[str] = mapped_column(ForeignKey("crm_customers.id"), index=True)
    name: Mapped[str] = mapped_column(String(255))
    email: Mapped[str] = mapped_column(String(255), default="")
    phone: Mapped[str] = mapped_column(String(64), default="")
    role: Mapped[str] = mapped_column(String(128), default="")


class CrmDeal(Base):
    __tablename__ = "crm_deals"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    customer_id: Mapped[str | None] = mapped_column(ForeignKey("crm_customers.id"), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(255))
    scope: Mapped[str] = mapped_column(String(64), default="")          # VVS, Badrum, Prefab avlopp ...
    value_sek: Mapped[int] = mapped_column(Integer, default=0)
    probability: Mapped[int] = mapped_column(Integer, default=10)        # procent, följer steget som standard
    stage: Mapped[str] = mapped_column(String(32), default="Förfrågan")
    heat: Mapped[str] = mapped_column(String(16), default="kall")       # het | ljummen | kall
    lost_reason: Mapped[str] = mapped_column(String(255), default="")
    close_date: Mapped[dt.date | None] = mapped_column(Date, nullable=True)          # förväntat avslut, för månadsprognos
    meeting_url: Mapped[str] = mapped_column(String(512), default="")               # "Boka genomgång" på kundsidan
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    stage_changed_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    decided_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # 01.03, 07.01: när kunden ska ha svar
    svarsdatum: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    # 06.24, 07.02: tilldelad av projektkontoret och låst för mängd och artikel tills säljaren lämnar tillbaka
    last_mangd: Mapped[bool] = mapped_column(Boolean, default=False)
    tilldelad_av: Mapped[str] = mapped_column(String(255), default="")
    # 08.09: säljarens ja eller nej på frågan om kundanpassad logistik ("" = inte besvarad)
    kundanpassad_logistik: Mapped[str] = mapped_column(String(8), default="")


class CrmEvent(Base):
    """Tidslinjen: händelser (stegbyten, öppningar, utskick) och kommentarer, i tidsordning."""
    __tablename__ = "crm_events"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    deal_id: Mapped[str] = mapped_column(ForeignKey("crm_deals.id"), index=True)
    kind: Mapped[str] = mapped_column(String(24))        # event | comment | rule
    actor: Mapped[str] = mapped_column(String(255), default="")
    text: Mapped[str] = mapped_column(Text, default="")
    data: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)


class CrmTask(Base):
    __tablename__ = "crm_tasks"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    # Valfri: en uppgift behöver inte höra till en affär. Säljaren lägger upp egna uppgifter
    # ("ring Exempelkunden om måtten") som inte har någon affär ännu.
    deal_id: Mapped[str | None] = mapped_column(ForeignKey("crm_deals.id"), nullable=True, index=True)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    title: Mapped[str] = mapped_column(String(255))
    due_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    done: Mapped[bool] = mapped_column(Boolean, default=False)
    rule: Mapped[str] = mapped_column(String(48), default="")      # tomt = handskriven
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmOfferVersion(Base):
    __tablename__ = "crm_offer_versions"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    deal_id: Mapped[str] = mapped_column(ForeignKey("crm_deals.id"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), default="utkast")   # utkast | skickad | godkand | nekad | tillbakadragen
    snapshot_json: Mapped[dict] = mapped_column(JSON, default=dict)     # kundsäker, det enda kunden ser
    internal_json: Mapped[dict] = mapped_column(JSON, default=dict)     # inköp, marginal, TB - internt
    snapshot_sha256: Mapped[str] = mapped_column(String(64), default="")
    sent_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    decided_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    decided_by: Mapped[str] = mapped_column(String(255), default="")
    handlaggare: Mapped[str] = mapped_column(String(255), default="")      # offerthandläggaren som byggde versionen
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmShareLink(Base):
    """Publik länk till en offertversion. Bara hashen av token sparas; klartexten visas en gång."""
    __tablename__ = "crm_share_links"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    offer_version_id: Mapped[str] = mapped_column(ForeignKey("crm_offer_versions.id"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    contact_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)   # personlig länk per kontakt
    recipient_name: Mapped[str] = mapped_column(String(255), default="")
    recipient_email: Mapped[str] = mapped_column(String(255), default="")
    expires_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmViewSession(Base):
    """En visning av kundsidan. `human` blir sant först vid riktig interaktion; en skanner förblir `is_bot`."""
    __tablename__ = "crm_view_sessions"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    share_link_id: Mapped[str] = mapped_column(ForeignKey("crm_share_links.id"), index=True)
    human: Mapped[bool] = mapped_column(Boolean, default=False)
    visible_ms: Mapped[int] = mapped_column(Integer, default=0)
    interactions: Mapped[int] = mapped_column(Integer, default=0)
    user_agent: Mapped[str] = mapped_column(String(255), default="")
    started_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    last_seen_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmUpload(Base):
    """Chunkad, återupptagbar uppladdning. Varje del lagras för sig; sammanfogning sker strömmande."""
    __tablename__ = "crm_uploads"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    deal_id: Mapped[str | None] = mapped_column(ForeignKey("crm_deals.id"), nullable=True, index=True)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    filename: Mapped[str] = mapped_column(String(512))
    size_bytes: Mapped[int] = mapped_column(Integer)
    part_size: Mapped[int] = mapped_column(Integer)
    total_parts: Mapped[int] = mapped_column(Integer)
    parts_received: Mapped[list] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String(16), default="uppladdning")   # uppladdning | klar
    storage_key: Mapped[str] = mapped_column(String(1024), default="")
    sha256: Mapped[str] = mapped_column(String(64), default="")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmOutbox(Base):
    """E-post som köats. Leveransen går via EmailProvider; i denna miljö loggas den här och skickas inte."""
    __tablename__ = "crm_outbox"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    deal_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    to: Mapped[str] = mapped_column(String(255))
    subject: Mapped[str] = mapped_column(String(255))
    body: Mapped[str] = mapped_column(Text, default="")
    provider: Mapped[str] = mapped_column(String(32), default="log")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmAccountPlan(Base):
    __tablename__ = "crm_account_plans"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    customer_id: Mapped[str] = mapped_column(ForeignKey("crm_customers.id"), unique=True, index=True)
    data: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmCadence(Base):
    __tablename__ = "crm_cadences"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    deal_id: Mapped[str] = mapped_column(ForeignKey("crm_deals.id"), index=True)
    start_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    steps: Mapped[list] = mapped_column(JSON, default=list)


class CrmQuota(Base):
    __tablename__ = "crm_quotas"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    period: Mapped[str] = mapped_column(String(7))          # ÅÅÅÅ-MM
    amount_sek: Mapped[int] = mapped_column(Integer)


class CrmProjectRef(Base):
    """Kopplingen projektering → affär: en projektering (modell) hör till en affär och bär rörmängden."""
    __tablename__ = "crm_project_refs"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    deal_id: Mapped[str] = mapped_column(ForeignKey("crm_deals.id"), index=True)
    model_name: Mapped[str] = mapped_column(String(255), default="")
    pipes: Mapped[list] = mapped_column(JSON, default=list)  # [{system, material, dn, length_m, key}]
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmEngagementEvent(Base):
    """En händelse på kundsidan: sektion sedd, 3D-interaktion, rad i fokus, option kryssad, PDF hämtad m.m."""
    __tablename__ = "crm_engagement_events"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    share_link_id: Mapped[str] = mapped_column(ForeignKey("crm_share_links.id"), index=True)
    session_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    type: Mapped[str] = mapped_column(String(32))
    payload: Mapped[dict] = mapped_column(JSON, default=dict)
    occurred_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)


class CrmComment(Base):
    """Kommentarstråd på en offertversion. Kunden kommenterar; säljaren svarar med parent_id."""
    __tablename__ = "crm_comments"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    offer_version_id: Mapped[str] = mapped_column(ForeignKey("crm_offer_versions.id"), index=True)
    parent_id: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    line_id: Mapped[str] = mapped_column(String(64), default="")
    author_type: Mapped[str] = mapped_column(String(16))          # customer | user
    author_name: Mapped[str] = mapped_column(String(255), default="")
    body: Mapped[str] = mapped_column(Text)
    resolved_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmAcceptance(Base):
    """Ett godkännande. Låser versionen: snapshot_sha256 är det kunden såg, och valda optioner och totalen sparas."""
    __tablename__ = "crm_acceptances"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    offer_version_id: Mapped[str] = mapped_column(ForeignKey("crm_offer_versions.id"), unique=True, index=True)
    snapshot_sha256: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(255))
    title: Mapped[str] = mapped_column(String(255), default="")
    email: Mapped[str] = mapped_column(String(255))
    selected_options: Mapped[list] = mapped_column(JSON, default=list)
    total_sek: Mapped[int] = mapped_column(Integer)
    ip_truncated: Mapped[str] = mapped_column(String(64), default="")
    user_agent: Mapped[str] = mapped_column(String(255), default="")
    method: Mapped[str] = mapped_column(String(16), default="kryssruta")
    accepted_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmStageSetting(Base):
    """Säljchefens sannolikhet per pipelinesteg. Utan rad gäller standardvärdet i crm_service.STAGES."""
    __tablename__ = "crm_stage_settings"
    stage: Mapped[str] = mapped_column(String(32), primary_key=True)
    probability: Mapped[int] = mapped_column(Integer, default=0)


class CrmRuleSetting(Base):
    """Redigerbar regel (Fas 2): av/på, antal dagar och titel. Standardvärden ligger i crm_service.DEFAULT_RULES."""
    __tablename__ = "crm_rule_settings"
    key: Mapped[str] = mapped_column(String(32), primary_key=True)
    aktiv: Mapped[bool] = mapped_column(Boolean, default=True)
    dagar: Mapped[int] = mapped_column(Integer, default=0)
    titel: Mapped[str] = mapped_column(String(255), default="")


class CrmLead(Base):
    """Ett ärende innan det är en affär: någon hörde av sig, men det är inte kvalificerat än.

    Skilt från CrmDeal med flit. En affär har en kund, ett värde och ett steg i pipelinen; ett
    lead har bara ett namn och en väg in. Att blanda ihop dem gör pipelinen obrukbar som prognos,
    eftersom allt som någonsin hörts av sig då räknas med.
    """
    __tablename__ = "crm_leads"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"), index=True)
    name: Mapped[str] = mapped_column(String(255))                 # kontaktpersonen
    company: Mapped[str] = mapped_column(String(255), default="")
    email: Mapped[str] = mapped_column(String(255), default="")
    phone: Mapped[str] = mapped_column(String(64), default="")
    source: Mapped[str] = mapped_column(String(32), default="kall")   # rekommendation | webb | kall | mässa
    scope: Mapped[str] = mapped_column(String(64), default="")
    value_hint_sek: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(24), default="ny")     # ny | kontaktad | kvalificerad | omvandlad | avfard
    score: Mapped[int] = mapped_column(Integer, default=0)
    note: Mapped[str] = mapped_column(Text, default="")
    deal_id: Mapped[str | None] = mapped_column(ForeignKey("crm_deals.id"), nullable=True)   # satt vid omvandling
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmInquiry(Base):
    """En förfrågan som kommit in utifrån (Dahls steg 1, 12 och 13).

    Skild från både lead och affär med flit. En förfrågan är obehandlad post: den kan vara skräp,
    dubblett eller fel bransch, och ska inte synas i pipelinen förrän någon tittat på den. Först
    när den tilldelas och tas emot blir den någons ansvar, och det är just den övergången som
    brukar tappas bort - därför sparas både när den tilldelades och när den togs emot.
    """
    __tablename__ = "crm_inquiries"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    namn: Mapped[str] = mapped_column(String(255))
    foretag: Mapped[str] = mapped_column(String(255), default="")
    epost: Mapped[str] = mapped_column(String(255), default="")
    telefon: Mapped[str] = mapped_column(String(64), default="")
    ort: Mapped[str] = mapped_column(String(120), default="")
    omfattning: Mapped[str] = mapped_column(String(2000), default="")
    onskad_start: Mapped[dt.date | None] = mapped_column(Date, nullable=True)
    varde_hint_sek: Mapped[int] = mapped_column(Integer, default=0)
    kalla: Mapped[str] = mapped_column(String(32), default="webb")
    projekt: Mapped[str] = mapped_column(String(255), default="")               # 02.01
    svarsdatum: Mapped[dt.date | None] = mapped_column(Date, nullable=True)      # 02.01

    status: Mapped[str] = mapped_column(String(16), default="ny")     # se STATUS
    tilldelad_id: Mapped[str] = mapped_column(String(32), default="")
    tilldelad_av: Mapped[str] = mapped_column(String(255), default="")
    tilldelad_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    mottagen_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    avfard_skal: Mapped[str] = mapped_column(String(500), default="")
    lead_id: Mapped[str] = mapped_column(String(32), default="")
    deal_id: Mapped[str] = mapped_column(String(32), default="")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmLogistics(Base):
    """Kundens stående logistikönskemål (Dahls steg 19).

    Det som gäller varje leverans till den här kunden om inget annat sägs: vart den går, när
    den får komma, hur den ska lossas och märkas, och hur lång varseltid som behövs. En leverans
    ärver det här och kan sedan avvika - men avvikelsen syns då, i stället för att varje leverans
    börjar från ingenting.
    """
    __tablename__ = "crm_logistics"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    customer_id: Mapped[str] = mapped_column(ForeignKey("crm_customers.id"), index=True, unique=True)

    adress: Mapped[str] = mapped_column(String(500), default="")
    mottagare: Mapped[str] = mapped_column(String(255), default="")
    telefon: Mapped[str] = mapped_column(String(64), default="")
    veckodagar: Mapped[list] = mapped_column(JSON, default=list)      # 0=mån … 6=sön, tomt = alla
    tid_fran: Mapped[str] = mapped_column(String(5), default="")      # "07:00"
    tid_till: Mapped[str] = mapped_column(String(5), default="")
    varseltid_dagar: Mapped[int] = mapped_column(Integer, default=0)
    lossning: Mapped[list] = mapped_column(JSON, default=list)        # se LOSSNING
    markning: Mapped[str] = mapped_column(String(32), default="")     # se MARKNING
    anvisning: Mapped[str] = mapped_column(String(2000), default="")
    uppdaterad_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmDelivery(Base):
    """En leveransetapp ur en offert (Dahls steg 20)."""
    __tablename__ = "crm_deliveries"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    version_id: Mapped[str] = mapped_column(ForeignKey("crm_offer_versions.id"), index=True)
    deal_id: Mapped[str] = mapped_column(ForeignKey("crm_deals.id"), index=True)
    nummer: Mapped[int] = mapped_column(Integer, default=1)
    namn: Mapped[str] = mapped_column(String(255), default="")
    datum: Mapped[dt.date | None] = mapped_column(Date, nullable=True)

    # Tomt fält betyder "som kundens stående önskemål"; ifyllt är en avvikelse för just den här.
    adress: Mapped[str] = mapped_column(String(500), default="")
    mottagare: Mapped[str] = mapped_column(String(255), default="")
    markning: Mapped[str] = mapped_column(String(32), default="")
    anvisning: Mapped[str] = mapped_column(String(2000), default="")

    status: Mapped[str] = mapped_column(String(16), default="planerad")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmDeliveryLine(Base):
    """Hur mycket av en position som ligger i en viss leverans."""
    __tablename__ = "crm_delivery_lines"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    delivery_id: Mapped[str] = mapped_column(ForeignKey("crm_deliveries.id"), index=True)
    line_id: Mapped[str] = mapped_column(ForeignKey("crm_offer_lines.id"), index=True)
    antal: Mapped[float] = mapped_column(Float, default=0.0)


class CrmPriceAdjustment(Base):
    """En begärd eller given prisanpassning på en offertversion (Dahls steg 14).

    Posten är beslutsunderlaget och spåret: vem som bad, varför, vad det gjorde med
    täckningsbidraget, om det låg inom rollens gräns, och vem som avgjorde. Verkställandet
    skriver inte om offerten utan skapar en ny version - ny_version_id pekar på den.
    """
    __tablename__ = "crm_price_adjustments"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    version_id: Mapped[str] = mapped_column(ForeignKey("crm_offer_versions.id"), index=True)
    deal_id: Mapped[str] = mapped_column(ForeignKey("crm_deals.id"), index=True)

    procent: Mapped[float] = mapped_column(Float, default=0.0)
    belopp_sek: Mapped[float] = mapped_column(Float, default=0.0)
    rabatt_sek: Mapped[float] = mapped_column(Float, default=0.0)
    rabatt_procent: Mapped[float] = mapped_column(Float, default=0.0)
    tb_fore_sek: Mapped[int] = mapped_column(Integer, default=0)
    tb_efter_sek: Mapped[int] = mapped_column(Integer, default=0)

    motiv: Mapped[str] = mapped_column(String(1000), default="")
    status: Mapped[str] = mapped_column(String(16), default="vantar")   # se STATUS
    skal: Mapped[str] = mapped_column(String(500), default="")
    begard_av: Mapped[str] = mapped_column(String(255), default="")
    begard_roll: Mapped[str] = mapped_column(String(32), default="")
    beslutad_av: Mapped[str] = mapped_column(String(255), default="")
    beslutad_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    kommentar: Mapped[str] = mapped_column(String(1000), default="")
    ny_version_id: Mapped[str] = mapped_column(String(32), default="")
    kalkylgrupp: Mapped[str] = mapped_column(String(64), default="")      # 07.04: tomt = hela offerten
    ur_krigskassa: Mapped[bool] = mapped_column(Boolean, default=False)    # 07.06
    fraga: Mapped[str] = mapped_column(String(1000), default="")          # 07.09: godkännarens fråga
    svar: Mapped[str] = mapped_column(String(1000), default="")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmOfferLine(Base):
    """En position på en offertversion, som egen post.

    Raderna ligger också i versionens snapshot, men det är frusen och hashad kundtext som
    inte får ändras. Vad kunden och säljaren sedan gör med en position - kryssar i den,
    säljer den, förlorar den - hör inte hemma där. Snapshotet säger vad som erbjöds, de här
    raderna vad som hände med det.

    En alternativrad pekar med alternativ_till på den föreskrivna position den ersätter.
    """
    __tablename__ = "crm_offer_lines"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    version_id: Mapped[str] = mapped_column(ForeignKey("crm_offer_versions.id"), index=True)
    pos: Mapped[str] = mapped_column(String(32))                   # positionsnummer i offerten
    nyckel: Mapped[str] = mapped_column(String(128), default="")   # radens nyckel ur mängdningen
    rsk: Mapped[str] = mapped_column(String(32), default="")
    beskrivning: Mapped[str] = mapped_column(String(500), default="")
    antal: Mapped[float] = mapped_column(Float, default=0.0)
    enhet: Mapped[str] = mapped_column(String(16), default="")
    pris_sek: Mapped[int] = mapped_column(Integer, default=0)
    timmar: Mapped[float] = mapped_column(Float, default=0.0)      # ur normtidslistan, se normtid_api

    # Alternativ: tomt = föreskriven position, annars positionsnumret den ersätter
    alternativ_till: Mapped[str] = mapped_column(String(32), default="")
    fabrikat: Mapped[str] = mapped_column(String(120), default="")
    alternativgrupp: Mapped[str] = mapped_column(String(16), default="")   # global | prioriterad | ovrig | prefab

    # Vad som hände med positionen
    vald: Mapped[bool] = mapped_column(Boolean, default=False)
    vald_av: Mapped[str] = mapped_column(String(16), default="")           # kund | saljare
    vald_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="oppen")       # oppen | sald | forlorad
    forlust_orsak: Mapped[str] = mapped_column(String(64), default="")
    # 06.13: samma position har samma id i alla versioner av offerten
    pos_id: Mapped[str] = mapped_column(String(32), default="", index=True)
    # 06.27: märkt som ej offererad (får sakna pris vid tilldelning)
    ej_offererad: Mapped[bool] = mapped_column(Boolean, default=False)
    # 08.06: säljarens ändrade antal i beställningen (None = som offererat)
    antal_bestalld: Mapped[float | None] = mapped_column(Float, nullable=True)
    konkurrent: Mapped[str] = mapped_column(String(120), default="")                # 09.11, vem vann
    prisskillnad_sek: Mapped[int | None] = mapped_column(Integer, nullable=True)    # 09.11, mot konkurrenten
    varugrupp: Mapped[str] = mapped_column(String(64), default="")                  # kalkylgrupp, 09.05


class CrmDeliveryCost(Base):
    """Kostnad på en leverans utöver varorna: lossning, inbärning, särskild tid (08.15)."""
    __tablename__ = "crm_delivery_costs"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    delivery_id: Mapped[str] = mapped_column(ForeignKey("crm_deliveries.id"), index=True)
    typ: Mapped[str] = mapped_column(String(24), default="ovrigt")       # lossning | inbarning | sarskild_tid | ovrigt
    beskrivning: Mapped[str] = mapped_column(String(255), default="")
    belopp_sek: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmOrder(Base):
    """Beställningen som skrivs till CRM (08.04). En version kan bara bli en beställning (08.20)."""
    __tablename__ = "crm_orders"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    version_id: Mapped[str] = mapped_column(ForeignKey("crm_offer_versions.id"), unique=True, index=True)
    deal_id: Mapped[str] = mapped_column(ForeignKey("crm_deals.id"), index=True)
    skapad_av: Mapped[str] = mapped_column(String(255), default="")
    rader: Mapped[list] = mapped_column(JSON, default=list)
    summa_sek: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(16), default="ny")          # ny | till_m3 | till_webbshop (steg 21)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CrmActivity(Base):
    """En kontakt med kunden: samtal, möte, mejl, besök eller en anteckning. Kundkortets historik och
    underlaget för "senast kontaktad" och kundvården; med en affär syns den också på affärens tidslinje."""
    __tablename__ = "crm_activities"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    customer_id: Mapped[str] = mapped_column(ForeignKey("crm_customers.id"), index=True)
    deal_id: Mapped[str | None] = mapped_column(ForeignKey("crm_deals.id"), nullable=True, index=True)
    contact_id: Mapped[str | None] = mapped_column(ForeignKey("crm_contacts.id"), nullable=True)
    typ: Mapped[str] = mapped_column(String(16), default="samtal")             # samtal | mote | mejl | besok | anteckning
    text: Mapped[str] = mapped_column(Text, default="")
    utfall: Mapped[str] = mapped_column(String(255), default="")
    owner_id: Mapped[str] = mapped_column(String(32), default="")
    at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class SalesforceSync(Base):
    """En affär som ska registreras i Salesforce (salesforce.py). En rad per affär: den visar senaste försöket,
    och det som skickas läses ur affären när det skickas, så att det alltid är affärens nuvarande läge."""
    __tablename__ = "salesforce_sync"
    deal_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    offert_id: Mapped[str] = mapped_column(String(64), default="")       # offertens ID, Salesforce-postens externa id
    status: Mapped[str] = mapped_column(String(16), default="väntar")   # väntar | skickad | fel | ej_ansluten | borttagen
    sf_id: Mapped[str] = mapped_column(String(32), default="")
    fel: Mapped[str] = mapped_column(Text, default="")
    forsok: Mapped[int] = mapped_column(Integer, default=0)
    skickat: Mapped[dict] = mapped_column(JSON, default=dict)
    andrad: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    skickad_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
