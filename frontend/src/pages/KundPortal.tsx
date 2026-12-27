/* Kundportalen: kundens egen sida, där kunden följer sina projekt.
 *
 * Den har ingen sidopanel och ingen av plattformens vyer. Kunden loggar in med ett eget konto, som teamet bjudit
 * in med en länk, och ser bara det som delats: projekten med fas och nästa steg, ritningsbladen, offerterna
 * (som går att godkänna här), leveranserna och meddelanden med teamet. Beviset ligger under en egen nyckel i
 * webbläsaren och gäller bara här. */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { t as tr, trf, locale } from "../i18n";
import { DahlLogo } from "../components/DahlLogo";
import "../kundportal.css";

const KundModell3D = lazy(() => import("../components/KundModell3D"));

const KEY = "vvs_kund_token";
const kTok = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const setKTok = (t: string | null) => { try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch { /* privat fönster */ } };

class Utloggad extends Error {}

async function kp(path: string, init: RequestInit = {}): Promise<any> {
  const headers: Record<string, string> = { ...(init.headers as any) };
  const t = kTok();
  if (t) headers.Authorization = `Bearer ${t}`;
  if (init.body && typeof init.body === "string") headers["Content-Type"] = "application/json";
  let res: Response;
  try { res = await fetch(`/api/kund${path}`, { ...init, headers }); }
  catch { throw new Error(tr("Kunde inte nå tjänsten. Kontrollera anslutningen och försök igen.")); }
  if (res.status === 401 && t) { setKTok(null); throw new Utloggad(); }
  if (!res.ok) {
    let msg = res.statusText;
    try { const j = await res.json(); msg = typeof j.detail === "string" ? j.detail : msg; } catch { /* inte json */ }
    throw new Error(msg);
  }
  const ct = res.headers.get("content-type") || "";
  return ct.includes("json") ? res.json() : res.blob();
}

const kr = (n: number) => `${Math.round(n || 0).toLocaleString(locale())} kr`;
const datum = (s?: string | null, opt: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) =>
  s ? new Date(s).toLocaleDateString(locale(), opt) : "";
function sedan(s: string) {
  const m = (Date.now() - new Date(s).getTime()) / 60000;
  if (m < 1) return tr("nyss");
  if (m < 60) return trf("{0} min sedan", Math.round(m));
  if (m < 60 * 24) return trf("{0} tim sedan", Math.round(m / 60));
  if (m < 60 * 24 * 7) return trf("{0} d sedan", Math.round(m / 1440));
  return datum(s);
}
function halsning() {
  const h = new Date().getHours();
  return h < 5 ? tr("God natt") : h < 10 ? tr("God morgon") : h < 17 ? tr("Hej") : tr("God kväll");
}

/* ett tal som räknas upp till sitt värde när det visas */
function useCount(target: number, ms = 1100) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf = 0; const t0 = performance.now();
    const step = (nu: number) => {
      const k = Math.min(1, (nu - t0) / ms);
      setV(target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

function Ring({ value, size = 92, stroke = 8, label }: { value: number; size?: number; stroke?: number; label?: string }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const [shown, setShown] = useState(0);
  useEffect(() => { const t = setTimeout(() => setShown(value), 60); return () => clearTimeout(t); }, [value]);
  const n = useCount(value);
  return (
    <div className="kp-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <defs>
          <linearGradient id="kpRingG" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#00B5E2" /><stop offset="100%" stopColor="#6c5ce7" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="url(#kpRingG)" strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - shown / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: "stroke-dashoffset 1.3s cubic-bezier(.2,.8,.2,1)" }} />
      </svg>
      <div className="kp-ring-v"><b>{Math.round(n)}<small>%</small></b>{label && <span>{label}</span>}</div>
    </div>
  );
}

function Faser({ faser, aktiv, stor }: { faser: string[]; aktiv: number; stor?: boolean }) {
  const [fyll, setFyll] = useState(0);
  useEffect(() => { const t = setTimeout(() => setFyll(aktiv), 120); return () => clearTimeout(t); }, [aktiv]);
  const pct = faser.length > 1 ? (fyll / (faser.length - 1)) * 100 : 0;
  return (
    <div className={`kp-faser${stor ? " stor" : ""}`}>
      <div className="kp-faser-spar"><i style={{ width: `${pct}%` }} /></div>
      {faser.map((f, i) => (
        <div key={f} className={`kp-fas${i < aktiv ? " klar" : i === aktiv ? " nu" : ""}`} style={{ left: `${faser.length > 1 ? (i / (faser.length - 1)) * 100 : 0}%` }}>
          <span className="kp-fas-dot">{i < aktiv ? "✓" : i + 1}</span>
          {stor && <span className="kp-fas-namn">{tr(f)}</span>}
        </div>
      ))}
    </div>
  );
}

const FASER = ["Förfrågan", "Underlag och mängdning", "Offert", "Order", "Leverans", "Klart"];

/* ------------------------------------------------------------------ inloggning */
function Byggnad() {
  // ett hus som ritas fram som en ritning och sedan tänds: det kunden kommer hit för att följa
  return (
    <svg className="kp-hus" viewBox="0 0 420 320" aria-hidden>
      <defs>
        <linearGradient id="kpHusG" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#00B5E2" stopOpacity=".35" /><stop offset="100%" stopColor="#00B5E2" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g className="kp-hus-rut">{Array.from({ length: 11 }, (_, i) => <line key={i} x1={i * 42} y1="0" x2={i * 42} y2="320" />)}
        {Array.from({ length: 8 }, (_, i) => <line key={`h${i}`} x1="0" y1={i * 42 + 12} x2="420" y2={i * 42 + 12} />)}</g>
      <path className="kp-hus-fyll" d="M70 290 V150 L210 60 L350 150 V290 Z" fill="url(#kpHusG)" />
      <path className="kp-hus-linje" pathLength={1} d="M40 290 H380 M70 290 V150 L210 60 L350 150 V290 M60 156 L210 52 L360 156" />
      <path className="kp-hus-linje l2" pathLength={1} d="M110 290 V170 H170 V290 M250 175 H310 V225 H250 Z M280 175 V225 M250 200 H310 M190 118 H230 V146 H190 Z" />
      <path className="kp-hus-ror" pathLength={1} d="M95 270 H300 V240 M130 270 V200 M300 240 H330 V180" />
      {[[262, 188], [292, 188], [262, 212], [292, 212], [200, 126], [220, 126]].map(([x, y], i) => (
        <rect key={i} className="kp-hus-ljus" x={x - 9} y={y - 8} width="18" height="16" rx="1" style={{ animationDelay: `${2.3 + i * 0.12}s` }} />
      ))}
    </svg>
  );
}

function Ram({ children }: { children: React.ReactNode }) {
  return (
    <div className="kp kp-in">
      <div className="kp-aurora"><i /><i /><i /></div>
      <section className="kp-in-vanster">
        <DahlLogo height={26} />
        <div className="kp-in-text">
          <span className="kp-chip">{tr("Kundportal")}</span>
          <h1>{tr("Följ ditt projekt.")}<br /><em>{tr("Från ritning till leverans.")}</em></h1>
          <p>{tr("Se var projektet står, godkänn offerter, följ leveranserna och prata direkt med ditt team – samlat på ett ställe.")}</p>
        </div>
        <Byggnad />
      </section>
      <section className="kp-in-hoger">{children}</section>
    </div>
  );
}

// dit kunden var på väg innan inloggningen, t.ex. en offertlänk; bara sidor i portalen
function tillEfter(): string {
  const t = new URLSearchParams(window.location.search).get("till") || "";
  return /^\/kund\/[\w\-/]+$/.test(t) ? t : "/kund/oversikt";
}

export function KundLogin() {
  const nav = useNavigate();
  const [email, setEmail] = useState(""); const [pw, setPw] = useState("");
  const [fel, setFel] = useState(""); const [busy, setBusy] = useState(false);
  if (kTok()) return <Navigate to={tillEfter()} replace />;
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setFel("");
    try {
      const r = await kp("/login", { method: "POST", body: JSON.stringify({ email, password: pw }) });
      setKTok(r.access_token); nav(tillEfter());
    } catch (x: any) { setFel(x.message); } finally { setBusy(false); }
  };
  return (
    <Ram>
      <form className="kp-kort kp-form" onSubmit={go}>
        <h2>{tr("Logga in")}</h2>
        <p className="kp-mut">{tr("Använd e-postadressen som din kontakt bjöd in.")}</p>
        <label>{tr("E-post")}<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label>{tr("Lösenord")}<input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></label>
        {fel && <div className="kp-fel">{fel}</div>}
        <button className="kp-knapp" disabled={busy}>{busy ? tr("Loggar in…") : tr("Logga in")}<span>→</span></button>
        <p className="kp-mut liten">{tr("Har du inget konto? Be din kontakt hos oss skicka en inbjudan.")}</p>
      </form>
    </Ram>
  );
}

function styrka(p: string) {
  let s = 0;
  if (p.length >= 10) s++; if (p.length >= 14) s++;
  if (/[A-ZÅÄÖ]/.test(p) && /[a-zåäö]/.test(p)) s++; if (/\d/.test(p)) s++; if (/[^\wåäöÅÄÖ]/.test(p)) s++;
  return Math.min(4, s);
}

export function KundWelcome() {
  const { token = "" } = useParams(); const nav = useNavigate();
  const [inv, setInv] = useState<any>(null); const [fel, setFel] = useState("");
  const [pw, setPw] = useState(""); const [pw2, setPw2] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { kp(`/invite/${encodeURIComponent(token)}`).then(setInv, (e) => setFel(e.message)); }, [token]);
  const s = styrka(pw);
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); setFel("");
    if (pw.length < 10) { setFel(tr("Lösenordet behöver minst 10 tecken.")); return; }
    if (pw !== pw2) { setFel(tr("Lösenorden är inte lika.")); return; }
    setBusy(true);
    try {
      const r = await kp(`/invite/${encodeURIComponent(token)}`, { method: "POST", body: JSON.stringify({ password: pw }) });
      setKTok(r.access_token); nav("/kund/oversikt?valkommen=1");
    } catch (x: any) { setFel(x.message); } finally { setBusy(false); }
  };
  return (
    <Ram>
      {!inv && !fel && <div className="kp-kort kp-form"><div className="kp-laddar" /></div>}
      {!inv && fel && (
        <div className="kp-kort kp-form"><h2>{tr("Länken gäller inte")}</h2><p className="kp-mut">{fel}</p>
          <Link className="kp-knapp ghost" to="/kund">{tr("Till inloggningen")}</Link></div>
      )}
      {inv && (
        <form className="kp-kort kp-form" onSubmit={go}>
          <span className="kp-chip ljus">{inv.kund}</span>
          <h2>{inv.namn ? trf("Välkommen, {0}", inv.namn.split(" ")[0]) : tr("Välkommen")}</h2>
          <p className="kp-mut">{trf("Välj ett lösenord för {0}. Sedan kommer du direkt till dina projekt.", inv.email)}</p>
          <label>{tr("Nytt lösenord")}<input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></label>
          <div className={`kp-styrka s${s}`}><i /><i /><i /><i /><span>{[tr("För kort"), tr("Svagt"), tr("Okej"), tr("Bra"), tr("Starkt")][s]}</span></div>
          <label>{tr("Upprepa lösenordet")}<input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></label>
          {fel && <div className="kp-fel">{fel}</div>}
          <button className="kp-knapp" disabled={busy}>{busy ? tr("Sparar…") : tr("Kom igång")}<span>→</span></button>
        </form>
      )}
    </Ram>
  );
}

/* ------------------------------------------------------------------ inloggad */
type Me = { namn: string; email: string; kund: string; team: { namn: string; email: string } | null };

export function KundApp() {
  const nav = useNavigate(); const plats = useLocation();
  const [me, setMe] = useState<Me | null>(null);
  const [olasta, setOlasta] = useState(0);
  const ut = useCallback(() => { setKTok(null); nav("/kund", { replace: true }); }, [nav]);
  const kall = useCallback(async (p: string, init?: RequestInit) => {
    try { return await kp(p, init); } catch (e) { if (e instanceof Utloggad) ut(); throw e; }
  }, [ut]);
  useEffect(() => { if (kTok()) kall("/me").then(setMe, () => undefined); }, [kall]);
  useEffect(() => {
    const t = setInterval(() => { if (kTok()) kall("/overview").then((o) => setOlasta(o.olasta), () => undefined); }, 30000);
    return () => clearInterval(t);
  }, [kall]);
  if (!kTok()) return <Navigate to={`/kund?till=${encodeURIComponent(plats.pathname)}`} replace />;
  const initialer = (me?.namn || me?.email || "?").split(/[\s@.]/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase()).join("");
  return (
    <div className="kp kp-app">
      <div className="kp-aurora dim"><i /><i /><i /></div>
      <header className="kp-top">
        <Link to="/kund/oversikt" className="kp-top-logo"><DahlLogo height={20} /><span>{tr("Kundportal")}</span></Link>
        <nav>
          <NavLink to="/kund/oversikt">{tr("Översikt")}</NavLink>
          <NavLink to="/kund/offerter">{tr("Offerter")}</NavLink>
          <NavLink to="/kund/meddelanden">{tr("Meddelanden")}{olasta > 0 && <b className="kp-badge">{olasta}</b>}</NavLink>
        </nav>
        <div className="kp-top-hoger">
          {me && <span className="kp-top-kund">{me.kund}</span>}
          <NavLink to="/kund/konto" className="kp-avatar" title={me?.email}>{initialer}</NavLink>
        </div>
      </header>
      <main className="kp-main">
        <Routes>
          <Route path="oversikt" element={<Oversikt me={me} kall={kall} onOlasta={setOlasta} />} />
          <Route path="projekt/:id" element={<Projekt kall={kall} me={me} />} />
          <Route path="offerter" element={<Offerter kall={kall} />} />
          <Route path="offert/:vid" element={<OffertDirekt kall={kall} me={me} />} />
          <Route path="meddelanden" element={<Meddelanden kall={kall} me={me} onRead={() => setOlasta(0)} />} />
          <Route path="konto" element={<Konto kall={kall} me={me} onUt={ut} />} />
          <Route path="*" element={<Navigate to="/kund/oversikt" replace />} />
        </Routes>
      </main>
    </div>
  );
}

type Kall = (p: string, init?: RequestInit) => Promise<any>;

function Stat({ v, l, i, suffix, to }: { v: number; l: string; i: number; suffix?: string; to?: string }) {
  const n = useCount(v);
  const inner = <><b>{Math.round(n)}{suffix}</b><span>{l}</span></>;
  return to ? <Link to={to} className="kp-stat" style={{ ["--i" as any]: i }}>{inner}</Link>
    : <div className="kp-stat" style={{ ["--i" as any]: i }}>{inner}</div>;
}

function Oversikt({ me, kall, onOlasta }: { me: Me | null; kall: Kall; onOlasta: (n: number) => void }) {
  const [o, setO] = useState<any>(null); const [fel, setFel] = useState("");
  const valkommen = new URLSearchParams(window.location.search).get("valkommen") === "1";
  useEffect(() => { kall("/overview").then((x) => { setO(x); onOlasta(x.olasta); }, (e) => setFel(e.message)); }, [kall, onOlasta]);
  if (fel) return <div className="kp-tom">{fel}</div>;
  if (!o) return <div className="kp-laddar stor" />;
  const nasta = o.leveranser[0];
  return (
    <>
      <section className="kp-hero">
        <div>
          <span className="kp-chip">{valkommen ? tr("Ditt konto är klart") : new Date().toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" })}</span>
          <h1>{halsning()}{me?.namn ? `, ${me.namn.split(" ")[0]}` : ""}<span className="kp-vink">👋</span></h1>
          <p>{o.projekt.length ? trf("Här är läget i dina {0} projekt hos oss.", o.projekt.length) : tr("Ditt team lägger upp dina projekt här. Du får se allt så snart de är på plats.")}</p>
        </div>
        <div className="kp-stats">
          <Stat v={o.projekt.length} l={tr("aktiva projekt")} i={0} />
          <Stat v={o.offerter.length} l={tr("offerter att besvara")} i={1} to="/kund/offerter" />
          <Stat v={o.leveranser.length} l={tr("kommande leveranser")} i={2} />
          <Stat v={o.olasta} l={tr("olästa meddelanden")} i={3} to="/kund/meddelanden" />
        </div>
      </section>

      {o.offerter.length > 0 && (
        <Link to="/kund/offerter" className="kp-banner">
          <span className="kp-banner-ikon">✦</span>
          <div><b>{o.offerter.length === 1 ? tr("En offert väntar på ditt svar") : trf("{0} offerter väntar på ditt svar", o.offerter.length)}</b>
            <span>{o.offerter.map((x: any) => `${x.titel} · ${kr(x.total_sek)}`).join("  ·  ")}</span></div>
          <span className="kp-pil">→</span>
        </Link>
      )}

      <div className="kp-rutnat">
        <section className="kp-projekt">
          <div className="kp-rubrik"><h2>{tr("Dina projekt")}</h2></div>
          {o.projekt.length === 0 && (
            <div className="kp-kort kp-tomkort"><div className="kp-tom-ikon">◇</div><b>{tr("Inga projekt ännu")}</b>
              <p className="kp-mut">{tr("När ditt team delar ett projekt dyker det upp här med status, ritningar och offerter.")}</p></div>
          )}
          {o.projekt.map((p: any, i: number) => (
            <Link key={p.id} to={`/kund/projekt/${p.id}`} className="kp-kort kp-pkort" style={{ ["--i" as any]: i }}>
              <div className="kp-pkort-top">
                <div>
                  <span className="kp-fas-chip">{tr(p.fas)}</span>
                  <h3>{p.title}</h3>
                  <span className="kp-mut">{[p.ort, p.eta && trf("Klart {0}", datum(p.eta, { day: "numeric", month: "long" }))].filter(Boolean).join(" · ")}</span>
                </div>
                <Ring value={p.progress} size={76} stroke={7} />
              </div>
              <Faser faser={FASER} aktiv={p.phase} />
              {p.next_step && <div className="kp-nasta"><span>{tr("Nästa steg")}</span>{p.next_step}</div>}
              <div className="kp-pkort-fot">
                {p.offerter_att_besvara > 0 && <span className="kp-tagg varm">{p.offerter_att_besvara === 1 ? tr("1 offert att besvara") : trf("{0} offerter att besvara", p.offerter_att_besvara)}</span>}
                {p.ritningar > 0 && <span className="kp-tagg">{p.ritningar === 1 ? tr("1 ritning") : trf("{0} ritningar", p.ritningar)}</span>}
                <span className="kp-mut liten">{trf("Uppdaterad {0}", sedan(p.updated_at))}</span>
              </div>
            </Link>
          ))}
        </section>

        <aside className="kp-sido">
          {me?.team && (
            <div className="kp-kort kp-team">
              <span className="kp-overrub">{tr("Din kontakt")}</span>
              <div className="kp-team-rad">
                <span className="kp-avatar stor">{me.team.namn.split(/\s/).map((s) => s[0]).slice(0, 2).join("").toUpperCase()}</span>
                <div><b>{me.team.namn}</b><a href={`mailto:${me.team.email}`}>{me.team.email}</a></div>
              </div>
              <Link to="/kund/meddelanden" className="kp-knapp ghost liten">{tr("Skicka ett meddelande")}</Link>
            </div>
          )}
          {nasta && (
            <div className="kp-kort kp-lev">
              <span className="kp-overrub">{tr("Nästa leverans")}</span>
              <div className="kp-lev-datum"><b>{nasta.datum ? new Date(nasta.datum).getDate() : "–"}</b>
                <span>{nasta.datum ? datum(nasta.datum, { month: "short" }) : tr("datum kommer")}</span></div>
              <div><b>{nasta.namn}</b><span className="kp-mut">{nasta.projekt}</span></div>
            </div>
          )}
          <div className="kp-kort kp-flode">
            <span className="kp-overrub">{tr("Senaste händelserna")}</span>
            {o.flode.length === 0 && <p className="kp-mut">{tr("Här syns allt som händer i dina projekt.")}</p>}
            <ol>
              {o.flode.map((u: any, i: number) => (
                <li key={u.id} className={u.kind} style={{ ["--i" as any]: i }}>
                  <i />
                  <div><p>{u.text}</p><span className="kp-mut liten">{u.projekt} · {sedan(u.at)}</span></div>
                </li>
              ))}
            </ol>
          </div>
        </aside>
      </div>
    </>
  );
}

function Bild({ kall, src, alt, onClick }: { kall: Kall; src: string; alt: string; onClick?: () => void }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let u = ""; let live = true;
    kall(src).then((b: Blob) => { u = URL.createObjectURL(b); if (live) setUrl(u); else URL.revokeObjectURL(u); }, () => undefined);
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [kall, src]);
  return url ? <img src={url} alt={alt} onClick={onClick} /> : <div className="kp-bild-laddar" />;
}

function Projekt({ kall, me }: { kall: Kall; me: Me | null }) {
  const { id = "" } = useParams();
  const [p, setP] = useState<any>(null); const [fel, setFel] = useState("");
  const [flik, setFlik] = useState("tidslinje"); const [stor, setStor] = useState<any>(null);
  const [offert, setOffert] = useState<string | null>(null);
  const forsta = useRef(true);
  const ladda = useCallback(() => kall(`/projects/${id}`).then((x) => {
    setP(x); if (forsta.current && x.modell) setFlik("byggnad"); forsta.current = false;
  }, (e) => setFel(e.message)), [kall, id]);
  useEffect(() => { ladda(); }, [ladda]);
  const hamtaModell = useCallback(() => kall(`/projects/${id}/modell`) as Promise<Blob>, [kall, id]);
  if (fel) return <div className="kp-tom">{fel}<br /><Link to="/kund/oversikt">{tr("Tillbaka")}</Link></div>;
  if (!p) return <div className="kp-laddar stor" />;
  const flikar = [...(p.modell ? [["byggnad", tr("Byggnaden i 3D")]] : []), ["tidslinje", tr("Tidslinje")], ["ritningar", trf("Ritningar ({0})", p.ritningslista.length)],
                  ["offerter", trf("Offerter ({0})", p.offerter.length)], ["leveranser", trf("Leveranser ({0})", p.leveranser.length)],
                  ["meddelanden", tr("Meddelanden")]];
  return (
    <>
      <Link to="/kund/oversikt" className="kp-tillbaka">← {tr("Alla projekt")}</Link>
      <section className="kp-phero">
        <div className="kp-phero-text">
          <span className="kp-fas-chip stor">{tr(p.fas)}</span>
          <h1>{p.title}</h1>
          <p className="kp-mut">{[p.ort, p.eta && trf("Beräknas klart {0}", datum(p.eta, { day: "numeric", month: "long", year: "numeric" })), trf("Uppdaterad {0}", sedan(p.updated_at))].filter(Boolean).join(" · ")}</p>
          {p.next_step && <div className="kp-nasta stor"><span>{tr("Nästa steg")}</span>{p.next_step}</div>}
        </div>
        <Ring value={p.progress} size={150} stroke={12} label={tr("klart")} />
        <div className="kp-phero-faser"><Faser faser={p.faser} aktiv={p.phase} stor /></div>
      </section>

      <div className="kp-flikar">
        {flikar.map(([k, l]) => <button key={k} className={flik === k ? "on" : ""} onClick={() => setFlik(k)}>{l}</button>)}
      </div>

      {flik === "byggnad" && p.modell && (
        <div className="kp-kort kp-3dkort">
          <Suspense fallback={<div className="kp-3d"><div className="kp-3d-status"><span className="kp-laddar" /></div></div>}>
            <KundModell3D hamta={hamtaModell} intro introMs={5200} />
          </Suspense>
          <div className="kp-3d-text"><b>{p.title}</b><span className="kp-mut">{tr("Byggnaden som den ser ut i projekteringen. Dra för att snurra, scrolla för att zooma.")}</span></div>
        </div>
      )}

      {flik === "tidslinje" && (
        <div className="kp-kort kp-tidslinje">
          {p.uppdateringar.length === 0 && <p className="kp-mut">{tr("Inga uppdateringar ännu.")}</p>}
          <ol>
            {p.uppdateringar.map((u: any, i: number) => (
              <li key={u.id} className={u.kind} style={{ ["--i" as any]: i }}>
                <span className="kp-tl-dot" />
                <div className="kp-tl-kort">
                  <div className="kp-tl-huvud"><b>{u.kind === "milstolpe" ? tr("Milstolpe") : u.kind === "fas" ? tr("Status") : tr("Uppdatering")}</b>
                    <span className="kp-mut liten">{datum(u.at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></div>
                  <p>{u.text}</p>
                  {u.av && <span className="kp-mut liten">— {u.av}</span>}
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}

      {flik === "ritningar" && (
        p.ritningslista.length === 0 ? <div className="kp-kort kp-tomkort"><b>{tr("Inga ritningar delade")}</b></div> :
          <div className="kp-galleri">
            {p.ritningslista.map((d: any, i: number) => (
              <figure key={d.id} className="kp-kort" style={{ ["--i" as any]: i }}>
                <Bild kall={kall} src={`/projects/${p.id}/drawings/${d.id}/image?px=900`} alt={d.namn} onClick={() => setStor(d)} />
                <figcaption>{d.namn}</figcaption>
              </figure>
            ))}
          </div>
      )}

      {flik === "offerter" && <OffertLista lista={p.offerter} onOpen={setOffert} />}

      {flik === "leveranser" && (
        p.leveranser.length === 0 ? <div className="kp-kort kp-tomkort"><b>{tr("Inga leveranser planerade ännu")}</b></div> :
          <div className="kp-leveranser">
            {p.leveranser.map((d: any, i: number) => (
              <div key={d.id} className={`kp-kort kp-levkort ${d.status}`} style={{ ["--i" as any]: i }}>
                <div className="kp-lev-datum"><b>{d.datum ? new Date(d.datum).getDate() : "–"}</b><span>{d.datum ? datum(d.datum, { month: "short" }) : ""}</span></div>
                <div><b>{d.namn}</b><span className="kp-mut">{d.markning ? trf("Märkning {0}", d.markning) : trf("Etapp {0}", d.nummer)}</span></div>
                <span className={`kp-tagg ${d.status === "levererad" ? "gron" : ""}`}>{tr(d.status)}</span>
              </div>
            ))}
          </div>
      )}

      {flik === "meddelanden" && <Meddelanden kall={kall} me={me} projekt={p.id} inbaddad />}

      {stor && (
        <div className="kp-lightbox" onClick={() => setStor(null)}>
          <div className="kp-lightbox-in" onClick={(e) => e.stopPropagation()}>
            <div className="kp-lightbox-bar"><b>{stor.namn}</b><button onClick={() => setStor(null)}>×</button></div>
            <div className="kp-lightbox-bild"><Bild kall={kall} src={`/projects/${p.id}/drawings/${stor.id}/image?px=2200`} alt={stor.namn} /></div>
          </div>
        </div>
      )}
      {offert && <OffertModal kall={kall} id={offert} namn={me?.namn} onClose={(andrad) => { setOffert(null); if (andrad) ladda(); }} />}
    </>
  );
}

/* En offertlänk som teamet skickat: offerten öppnas direkt, med byggnaden först om den finns. */
function OffertDirekt({ kall, me }: { kall: Kall; me: Me | null }) {
  const { vid = "" } = useParams(); const nav = useNavigate();
  return <OffertModal kall={kall} id={vid} namn={me?.namn} onClose={() => nav("/kund/offerter")} />;
}

/* Öppningen av en offert med byggnad: kameran flyger in över huset, sedan kommer summan. */
function OffertIntro({ kall, o, namn, onVidare }: { kall: Kall; o: any; namn?: string; onVidare: () => void }) {
  const [klar, setKlar] = useState(false);
  const hamta = useCallback(() => kall(`/projects/${o.kp_project_id}/modell`) as Promise<Blob>, [kall, o.kp_project_id]);
  const s = o.snapshot || {};
  const summa = useCount(klar ? s.total_sek || o.total_sek || 0 : 0, 1600);
  const fornamn = (namn || "").split(" ")[0];
  return (
    <div className={`kp-ointro${klar ? " klar" : ""}`}>
      <Suspense fallback={<div className="kp-3d" />}>
        <KundModell3D hamta={hamta} intro introMs={7000} hoppa={klar} onIntroKlar={() => setKlar(true)} />
      </Suspense>
      <div className="kp-ointro-text">
        <span className="kp-ointro-chip">{tr("Offert från Dahl")}</span>
        <h2>{fornamn ? trf("Välkommen, {0}", fornamn) : tr("Välkommen")}</h2>
        <p>{trf("Det här är vår offert för {0}.", [o.projekt, o.ort].filter(Boolean).join(", "))}</p>
        <div className="kp-ointro-summa"><b>{kr(summa)}</b><span>{tr("exkl. moms")}</span></div>
        <button className="kp-knapp" onClick={onVidare}>{tr("Se hela offerten")}<span>↓</span></button>
      </div>
      {!klar && <button className="kp-ointro-hoppa" onClick={() => setKlar(true)}>{tr("Hoppa över")}</button>}
    </div>
  );
}

const STATUS: Record<string, string> = { skickad: "Väntar på ditt svar", godkand: "Godkänd", nekad: "Avböjd" };

function OffertLista({ lista, onOpen }: { lista: any[]; onOpen: (id: string) => void }) {
  if (!lista.length) return <div className="kp-kort kp-tomkort"><b>{tr("Inga offerter ännu")}</b><p className="kp-mut">{tr("När en offert skickas till dig syns den här.")}</p></div>;
  return (
    <div className="kp-offerter">
      {lista.map((o: any, i: number) => (
        <button key={o.id} className={`kp-kort kp-okort ${o.status}`} onClick={() => onOpen(o.id)} style={{ ["--i" as any]: i }}>
          <div className="kp-okort-top"><span className={`kp-tagg ${o.status === "skickad" ? "varm" : o.status === "godkand" ? "gron" : ""}`}>{tr(STATUS[o.status] || o.status)}</span>
            <span className="kp-mut liten">{o.sent_at ? trf("Skickad {0}", datum(o.sent_at)) : ""}</span></div>
          <h3>{o.titel}</h3>
          {o.projekt && <span className="kp-mut">{o.projekt}</span>}
          <div className="kp-okort-summa"><b>{kr(o.total_sek)}</b><span>{tr("exkl. moms")}</span></div>
          <span className="kp-okort-visa">{o.status === "skickad" ? tr("Granska och svara") : tr("Visa offerten")} →</span>
        </button>
      ))}
    </div>
  );
}

function OffertModal({ kall, id, namn, onClose }: { kall: Kall; id: string; namn?: string; onClose: (andrad: boolean) => void }) {
  const detaljer = useRef<HTMLDivElement>(null);
  const [o, setO] = useState<any>(null); const [fel, setFel] = useState("");
  const [lage, setLage] = useState<"" | "ja" | "nej" | "klar">(""); const [orsak, setOrsak] = useState("");
  const [busy, setBusy] = useState(false); const andrad = useRef(false);
  useEffect(() => { kall(`/offers/${id}`).then(setO, (e) => setFel(e.message)); }, [kall, id]);
  const svara = async (vad: "approve" | "decline") => {
    setBusy(true); setFel("");
    try {
      const r = await kall(`/offers/${id}/${vad}`, { method: "POST", body: JSON.stringify({ snapshot_sha256: o.snapshot_sha256, reason: orsak }) });
      andrad.current = true; setO({ ...o, status: r.status }); setLage("klar");
    } catch (e: any) { setFel(e.message); } finally { setBusy(false); }
  };
  const pdf = async () => {
    const b: Blob = await kall(`/offers/${id}/pdf`);
    const u = URL.createObjectURL(b); const a = document.createElement("a"); a.href = u; a.download = `offert-${o.number}.pdf`; a.click();
    setTimeout(() => URL.revokeObjectURL(u), 2000);
  };
  const s = o?.snapshot || {};
  return (
    <div className="kp-lightbox" onClick={() => onClose(andrad.current)}>
      <div className={`kp-modal${o?.modell ? " med3d" : ""}`} onClick={(e) => e.stopPropagation()}>
        <button className="kp-modal-x" onClick={() => onClose(andrad.current)} aria-label={tr("Stäng")}>×</button>
        {!o && !fel && <div className="kp-laddar" />}
        {fel && !o && <p className="kp-fel">{fel}</p>}
        {o?.modell && <OffertIntro kall={kall} o={o} namn={namn} onVidare={() => detaljer.current?.scrollIntoView({ behavior: "smooth", block: "start" })} />}
        {o && (
          <>
            <div ref={detaljer} />
            <span className={`kp-tagg ${o.status === "skickad" ? "varm" : o.status === "godkand" ? "gron" : ""}`}>{tr(STATUS[o.status] || o.status)}</span>
            <h2>{o.titel}</h2>
            <p className="kp-mut">{[o.projekt, s.giltig_till && trf("Giltig till {0}", s.giltig_till)].filter(Boolean).join(" · ")}</p>
            <div className="kp-otabell">
              <div className="kp-otabell-huvud"><span>{tr("Beskrivning")}</span><span>{tr("Antal")}</span><span>{tr("Pris")}</span></div>
              {(s.rader || []).map((r: any) => (
                <div key={r.post} className="kp-otabell-rad"><span>{r.beskrivning || r.rsk}</span><span>{num(r.antal)} {r.enhet}</span><span>{kr(r.pris_sek)}</span></div>
              ))}
              {(s.optioner || []).map((r: any) => (
                <div key={`o${r.id}`} className="kp-otabell-rad option"><span>{tr("Option")}: {r.namn}</span><span /><span>{kr(r.pris_sek)}</span></div>
              ))}
            </div>
            <div className="kp-osumma">
              <div><span>{tr("Summa exkl. moms")}</span><b>{kr(s.total_sek)}</b></div>
              <div><span>{tr("Moms")}</span><b>{kr(s.moms_sek)}</b></div>
              <div className="tot"><span>{tr("Att betala")}</span><b>{kr(s.totalt_inkl_moms_sek)}</b></div>
            </div>
            {s.villkor && <p className="kp-mut liten kp-villkor">{s.villkor}</p>}
            {fel && <p className="kp-fel">{fel}</p>}
            {lage === "klar" && (
              <div className={`kp-kvitto ${o.status}`}><span>{o.status === "godkand" ? "✓" : "○"}</span>
                {o.status === "godkand" ? tr("Tack! Offerten är godkänd och ditt team har fått beskedet.") : tr("Tack för ditt svar. Ditt team hör av sig.")}</div>
            )}
            {o.status === "skickad" && lage === "" && (
              <div className="kp-oknappar">
                <button className="kp-knapp" onClick={() => setLage("ja")}>{tr("Godkänn offerten")}</button>
                <button className="kp-knapp ghost" onClick={() => setLage("nej")}>{tr("Tacka nej")}</button>
                <button className="kp-knapp ghost" onClick={pdf}>{tr("Ladda ner PDF")}</button>
              </div>
            )}
            {lage === "ja" && (
              <div className="kp-bekrafta">
                <p>{trf("Du godkänner {0} på {1} exkl. moms.", o.titel, kr(s.total_sek))}</p>
                <div className="kp-oknappar"><button className="kp-knapp" disabled={busy} onClick={() => svara("approve")}>{busy ? tr("Skickar…") : tr("Ja, jag godkänner")}</button>
                  <button className="kp-knapp ghost" onClick={() => setLage("")}>{tr("Avbryt")}</button></div>
              </div>
            )}
            {lage === "nej" && (
              <div className="kp-bekrafta">
                <label>{tr("Vill du berätta varför? (valfritt)")}<input value={orsak} onChange={(e) => setOrsak(e.target.value)} maxLength={200} /></label>
                <div className="kp-oknappar"><button className="kp-knapp" disabled={busy} onClick={() => svara("decline")}>{busy ? tr("Skickar…") : tr("Skicka svaret")}</button>
                  <button className="kp-knapp ghost" onClick={() => setLage("")}>{tr("Avbryt")}</button></div>
              </div>
            )}
            {o.status !== "skickad" && lage !== "klar" && <div className="kp-oknappar"><button className="kp-knapp ghost" onClick={pdf}>{tr("Ladda ner PDF")}</button></div>}
          </>
        )}
      </div>
    </div>
  );
}

function num(n: number) { return Number.isInteger(n) ? String(n) : n.toLocaleString(locale(), { maximumFractionDigits: 2 }); }

function Offerter({ kall }: { kall: Kall }) {
  const [lista, setLista] = useState<any[] | null>(null); const [offert, setOffert] = useState<string | null>(null);
  const ladda = useCallback(async () => {
    const o = await kall("/overview");
    const alla = await Promise.all(o.projekt.map((p: any) => kall(`/projects/${p.id}`)));
    setLista(alla.flatMap((p: any) => p.offerter.map((x: any) => ({ ...x, projekt: p.title }))));
  }, [kall]);
  useEffect(() => { ladda().catch(() => setLista([])); }, [ladda]);
  if (!lista) return <div className="kp-laddar stor" />;
  const att = lista.filter((o) => o.status === "skickad");
  return (
    <>
      <section className="kp-sidhuvud"><h1>{tr("Offerter")}</h1>
        <p className="kp-mut">{att.length ? trf("{0} väntar på ditt svar.", att.length) : tr("Alla offerter är besvarade.")}</p></section>
      <OffertLista lista={[...att, ...lista.filter((o) => o.status !== "skickad")]} onOpen={setOffert} />
      {offert && <OffertModal kall={kall} id={offert} onClose={(a) => { setOffert(null); if (a) ladda(); }} />}
    </>
  );
}

function Meddelanden({ kall, me, projekt, inbaddad, onRead }: { kall: Kall; me: Me | null; projekt?: string; inbaddad?: boolean; onRead?: () => void }) {
  const [m, setM] = useState<any[] | null>(null); const [text, setText] = useState(""); const [busy, setBusy] = useState(false);
  const slut = useRef<HTMLDivElement>(null);
  const ladda = useCallback(() => kall("/messages").then((r) => { setM(r.meddelanden); onRead?.(); }, () => undefined), [kall, onRead]);
  useEffect(() => { ladda(); const t = setInterval(ladda, 15000); return () => clearInterval(t); }, [ladda]);
  const visa = useMemo(() => (m || []).filter((x) => !projekt || x.kp_project_id === projekt || !x.kp_project_id), [m, projekt]);
  useEffect(() => { slut.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [visa.length]);
  const skicka = async (e: React.FormEvent) => {
    e.preventDefault(); if (!text.trim()) return; setBusy(true);
    try { await kall("/messages", { method: "POST", body: JSON.stringify({ text, kp_project_id: projekt || null }) }); setText(""); await ladda(); }
    finally { setBusy(false); }
  };
  return (
    <>
      {!inbaddad && <section className="kp-sidhuvud"><h1>{tr("Meddelanden")}</h1>
        <p className="kp-mut">{me?.team ? trf("Du pratar med {0} och teamet.", me.team.namn) : tr("Du pratar direkt med ditt team.")}</p></section>}
      <div className="kp-kort kp-chatt">
        <div className="kp-chatt-lista">
          {m && visa.length === 0 && <div className="kp-chatt-tom"><span>💬</span><b>{tr("Inga meddelanden ännu")}</b><p className="kp-mut">{tr("Skriv en fråga så svarar teamet här.")}</p></div>}
          {visa.map((x, i) => (
            <div key={x.id} className={`kp-bubbla ${x.fran_kund ? "egen" : "team"}`} style={{ ["--i" as any]: Math.min(i, 8) }}>
              {!x.fran_kund && <span className="kp-bubbla-av">{x.av}</span>}
              <p>{x.text}</p>
              <span className="kp-bubbla-tid">{datum(x.at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{x.fran_kund && x.last ? " · " + tr("läst") : ""}</span>
            </div>
          ))}
          <div ref={slut} />
        </div>
        <form className="kp-chatt-in" onSubmit={skicka}>
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={tr("Skriv ett meddelande…")} rows={1}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); skicka(e as any); } }} />
          <button className="kp-knapp" disabled={busy || !text.trim()} aria-label={tr("Skicka")}>↑</button>
        </form>
      </div>
    </>
  );
}

function Konto({ kall, me, onUt }: { kall: Kall; me: Me | null; onUt: () => void }) {
  const [cur, setCur] = useState(""); const [pw, setPw] = useState(""); const [msg, setMsg] = useState(""); const [fel, setFel] = useState("");
  const spara = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(""); setFel("");
    try { await kall("/password", { method: "POST", body: JSON.stringify({ current: cur, password: pw }) }); setMsg(tr("Lösenordet är bytt.")); setCur(""); setPw(""); }
    catch (x: any) { setFel(x.message); }
  };
  return (
    <>
      <section className="kp-sidhuvud"><h1>{tr("Ditt konto")}</h1><p className="kp-mut">{me?.email} · {me?.kund}</p></section>
      <div className="kp-konto">
        <form className="kp-kort kp-form" onSubmit={spara}>
          <h3>{tr("Byt lösenord")}</h3>
          <label>{tr("Nuvarande lösenord")}<input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required /></label>
          <label>{tr("Nytt lösenord (minst 10 tecken)")}<input type="password" autoComplete="new-password" minLength={10} value={pw} onChange={(e) => setPw(e.target.value)} required /></label>
          {fel && <div className="kp-fel">{fel}</div>}{msg && <div className="kp-ok">{msg}</div>}
          <button className="kp-knapp">{tr("Spara")}</button>
        </form>
        <div className="kp-kort kp-form">
          <h3>{tr("Logga ut")}</h3>
          <p className="kp-mut">{tr("Du loggas ut från kundportalen på den här enheten.")}</p>
          <button className="kp-knapp ghost" onClick={onUt}>{tr("Logga ut")}</button>
        </div>
      </div>
    </>
  );
}
