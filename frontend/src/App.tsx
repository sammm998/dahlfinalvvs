import AiModelDialog from "./components/AiModelDialog";
import { useEffect, useRef, useState } from "react";
import { t as tr, trf, locale } from "./i18n";
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { api, getToken, setToken, currentEmail, flushEvents, track } from "./api";
import Landing from "./pages/Landing";
import Home from "./fc/Home";
import { PlatformPage, VprPage } from "./fc/Platform";
import { AcademyCourse, AcademyHome, AcademyLesson } from "./academy/Academy";
import { ExamPage, QuizPage } from "./academy/Exam";
import { CertificatePage, VerifyPage } from "./academy/Certificate";
import Login from "./pages/Login";
import Docs from "./pages/Docs";
import Projects from "./pages/Projects";
import ProjectPage from "./pages/Project";
import DrawingPage from "./pages/Drawing";
import StartPage from "./pages/Start";
import AnalysisPage from "./pages/Analysis";
import { LangSwitch } from "./components/SiteHeader";
import Boundary from "./components/Boundary";
import PageCurtain from "./components/PageCurtain";
import LearnPage, { LearnCoursePage, LearnLessonPage } from "./pages/LearnPage";
import MaterialPage from "./pages/Material";
import KamPage from "./pages/Kam";
import KamHomePage from "./pages/KamHome";
import PortalPage from "./pages/Portal";
import KamNegotiationPage from "./pages/KamNegotiation";
import RadiatorListPage from "./pages/RadiatorList";
import CreditsPage from "./pages/Credits";
import PricingPage from "./pages/Pricing";
import AboutPage from "./pages/About";
import HowItWorksPage from "./pages/HowItWorks";
import ArchitecturePage from "./pages/Architecture";
import EducationPage, { EducationCoursePage, EducationLessonPage } from "./pages/Education";
import FeaturePage from "./pages/Feature";
import ContactPage from "./pages/Contact";
import AdminPage from "./pages/Admin";
import ProjectAnalysisPage from "./pages/ProjectAnalysis";
import CalcPage from "./pages/CalcPage";
import TakeoffPage from "./pages/Takeoff";
import TakeoffPickPage from "./pages/TakeoffPick";
import BuildingCadPage from "./pages/BuildingCad";
import AgentPage from "./pages/Agent";
import CadPickPage from "./pages/CadPick";
import HangerPage from "./pages/Hanger";
import GuideFlowPage from "./pages/GuideFlow";
import { KundApp, KundLogin, KundWelcome } from "./pages/KundPortal";
import KundportalAdmin from "./pages/KundportalAdmin";
import { QuoteListPage, QuotePage } from "./pages/Quote";
import { DahlLogo, DahlMark } from "./components/DahlLogo";
// sidan visas inne i en annan av våra sidor (agentens livevy): utan sidopanel
const INBADDAD = (() => {
  try { return window.self !== window.top || new URLSearchParams(window.location.search).get("rec") === "1"; } catch { return true; }
})();

/* En länk till en förhandling eller ett projekt ska leda dit efter inloggningen, inte till projektlistan. */
function Guard({ children }: { children: JSX.Element }) {
  const loc = useLocation();
  return getToken() ? children : <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
}

/* Kalkylportalens och CRM:ets vyer i plattformens egen meny, grupperade efter arbetsuppgift. Det plattformen
 * redan har (Mängda, KAM, radiatorlistan) finns bara i sin plattformsversion, så att
 * ingenting står två gånger. Vyerna under /portal ritas inbäddade utan portalens egen meny. */
type NavItem = { to: string; label: string };
function navGroups(): { key: string; label: string; title: string; icon: JSX.Element; items: NavItem[] }[] {
  return [
    { key: "kalkyl", label: tr("Kalkyl"), title: tr("Kalkyl, offert, badrum och krav"), icon: <IconMaterial />, items: [
      { to: "/offert", label: tr("Offertverktyget") },
      { to: "/offert#ur-projekt", label: tr("Offert ur handlingar") },
      { to: "/portal#mangd", label: tr("Snabbmängdning i webbläsaren") },
      { to: "/radiatorer", label: tr("Radiatorlista → Altech") },
      { to: "/portal#badrum", label: tr("Badrum → Alterna") },
      { to: "/portal#krav", label: tr("Kravspårning") },
      { to: "/portal#data", label: tr("Data & antaganden") },
    ] },
    { key: "prefab", label: tr("Prefab"), title: tr("Smart Hangers, Prefab Avlopp och besparing"), icon: <IconPrefab />, items: [
      { to: "/portal#hangers", label: tr("Smart Hangers") },
      { to: "/portal#avlopp", label: tr("Prefab Avlopp") },
      { to: "/portal#besparing", label: tr("Besparingskalkyl") },
    ] },
    // Projektering (rum, effekt, radiatorer, rör ur IFC) är dold tills vidare; IFC-filen visas som 3D-modell.
    { key: "3d", label: tr("3D-modell"), title: tr("Ladda upp IFC och se byggnaden i 3D med verkliga material"), icon: <IconIfc />, items: [
      { to: "/portal#ifc3d", label: tr("3D-modell") },
    ] },
    { key: "crm", label: "CRM", title: tr("Förfrågningar, pipeline, kunder och hitrate"), icon: <IconAgent />, items: [
      { to: "/portal#crm-dag", label: tr("Min dag") },
      { to: "/portal#crm-forfragningar", label: tr("Förfrågningar") },
      { to: "/portal#crm-leads", label: tr("Leads") },
      { to: "/portal#crm-pipeline", label: tr("Pipeline") },
      { to: "/portal#crm-kunder", label: tr("Kunder") },
      { to: "/portal#order", label: tr("Orderläggning") },
      { to: "/portal#crm-m3", label: tr("M3-flödet") },
      { to: "/portal#crm-kundvard", label: tr("Kundvård") },
      { to: "/kundportal", label: tr("Kundportal") },
      { to: "/portal#crm-uppgifter", label: tr("Att göra") },
      { to: "/portal#crm-rapporter", label: tr("Rapporter") },
      { to: "/portal#chatt", label: tr("Chatt & agenter") },
      { to: "/portal#crm-admin", label: tr("Inställningar") },
    ] },
  ];
}

/* Var man är. En portalvy hör till sin grupp också när den öppnats inifrån (crm-affar hör till CRM, proj-*
 * till projekteringen); exakt=true är för att markera den enskilda raden. */
function isHere(to: string, path: string, hash: string, exakt = false): boolean {
  const [p, h = ""] = to.split("#");
  if (!h) return path.startsWith(p);
  if (!path.startsWith("/portal")) return false;
  const vy = (hash || "").replace(/^#/, "").split("?")[0];
  if (vy === h) return true;
  if (exakt) return false;
  const fam = (x: string) => x.startsWith("crm-") || x === "chatt" || x === "order" ? "crm" : x.startsWith("proj-") ? "proj" : x;
  return fam(vy) === fam(h) && fam(h) !== h;
}

function IconFlow() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="1.8" y="2.5" width="5" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="11.2" y="2.5" width="5" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <rect x="6.5" y="11.5" width="5" height="4" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6.8 4.5h4.4M13.7 6.5v2.5H9v2.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function IconPrefab() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M5 2.5v5a4 4 0 0 0 8 0v-5M9 11.5v4M6 15.5h6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}
function IconIfc() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M9 2 2.5 5.5v7L9 16l6.5-3.5v-7L9 2Z M2.5 5.5 9 9l6.5-3.5M9 9v7" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function IconStart() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="9" cy="9" r="6.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M7.4 6.2 12 9l-4.6 2.8V6.2Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function IconProjects() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.5" y="4.5" width="10" height="11" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.5 2.5h10v11" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function IconRail() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2.5" y="3.5" width="13" height="11" stroke="currentColor" strokeWidth="1.3" />
      <path d="M7 3.5v11" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function IconCredits() {
  return (
    <svg width="18" height="18" viewBox="0 0 22 22" aria-hidden="true">
      <circle cx="11" cy="11" r="7.5" stroke="currentColor" strokeWidth="1.8" fill="none" />
      <path d="M8.5 13.2c.6.9 1.5 1.3 2.6 1.3 1.6 0 2.6-.8 2.6-2 0-2.6-5-1.3-5-3.9 0-1.1.9-1.9 2.4-1.9 1 0 1.8.4 2.3 1.1" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" />
      <path d="M11 5.8v1.6M11 14.6v1.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
function IconMaterial() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M2.4 5.6 9 2.4l6.6 3.2v6.8L9 15.6 2.4 12.4V5.6Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M2.4 5.6 9 8.9l6.6-3.3M9 8.9v6.7" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

function IconKam() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M3 14.5V9.5M7 14.5V6.5M11 14.5V8.5M15 14.5V3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M2.5 15.5h13" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

function IconLearn() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M2.5 5.2 9 2.5l6.5 2.7L9 8 2.5 5.2Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M5 6.7v4.1c0 1.2 1.8 2.2 4 2.2s4-1 4-2.2V6.7" stroke="currentColor" strokeWidth="1.3" />
      <path d="M15.5 5.4v4.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function IconRuler() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="8" width="20" height="8" rx="1.5" />
      <path d="M6 8v3M10 8v4M14 8v3M18 8v4" />
    </svg>
  );
}

/** Rummet hette Granska innan det blev CAD. En sparad länk ska öppna samma blad, inte en tom sida. */
function GranskaRedirect() {
  const { id } = useParams();
  return <Navigate to={id ? `/mangda/${id}` : "/mangda"} replace />;
}

function IconCad() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 3.5h11l5 5V20a.5.5 0 0 1-.5.5h-15A.5.5 0 0 1 4 20V3.5Z" />
      <path d="M14.5 3.6V9h5.2" />
      <path d="m8 14.2 2.3 2.3 4.4-4.6" />
    </svg>
  );
}

function IconAgent() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M3 4.5h12v8H8l-3.5 3v-3H3z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <circle cx="6.5" cy="8.5" r="0.9" fill="currentColor" /><circle cx="9" cy="8.5" r="0.9" fill="currentColor" /><circle cx="11.5" cy="8.5" r="0.9" fill="currentColor" />
    </svg>
  );
}
function IconAdmin() {
  return (
    <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M9 1.8 15.2 4v4.6c0 3.6-2.5 6.6-6.2 7.6-3.7-1-6.2-4-6.2-7.6V4L9 1.8Z"
        stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M6.6 9 8.4 10.8 11.6 7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconOut() {
  return (
    <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M11 3.5H4.5v11H11M8 9h7m0 0-2.5-2.5M15 9l-2.5 2.5" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

const ROUTES = (
  <Boundary what="sidan">
  <Routes>
    <Route path="/" element={<Home />} />
    {/* Den förra startsidan ligger kvar under eget namn tills varje avsnitt som är värt att
        behålla flyttat in i den nya. Ingen länk pekar hit; den är för jämförelse. */}
    <Route path="/klassisk" element={<Landing />} />
    <Route path="/login" element={<Login />} />
    <Route path="/kund" element={<KundLogin />} />
    <Route path="/kund/valkommen/:token" element={<KundWelcome />} />
    <Route path="/kund/*" element={<KundApp />} />
    <Route path="/kundportal" element={<Guard><KundportalAdmin /></Guard>} />
    <Route path="/dokumentation" element={<Docs />} />
    {/* Plattformen och VPR stod i menyn men hade ingen rutt: den som klickade föll igenom till startsidan
        igen. Nu finns rummen de pekade på. */}
    <Route path="/plattformen" element={<PlatformPage />} />
    <Route path="/vpr" element={<VprPage />} />
    <Route path="/priser" element={<PricingPage />} />
    <Route path="/om-oss" element={<AboutPage />} />
    <Route path="/hur-det-funkar" element={<HowItWorksPage />} />
    <Route path="/architecture" element={<ArchitecturePage />} />
    <Route path="/funktioner/:slug" element={<FeaturePage />} />
    <Route path="/utbildning" element={<EducationPage />} />
    <Route path="/utbildning/:modul" element={<EducationCoursePage />} />
    <Route path="/utbildning/:modul/:lektion" element={<EducationLessonPage />} />
    <Route path="/kontakt" element={<ContactPage />} />
    {/* Dahl Academy. Verifieringen är öppen med flit: ett certifikat som bara innehavaren kan visa
        bevisar ingenting. Allt annat kräver konto. */}
    <Route path="/verifiera" element={<VerifyPage />} />
    <Route path="/academy" element={<Guard><AcademyHome /></Guard>} />
    <Route path="/academy/lektion/:id" element={<Guard><AcademyLesson /></Guard>} />
    <Route path="/academy/tenta/:slug" element={<Guard><ExamPage /></Guard>} />
    <Route path="/academy/:kurs" element={<Guard><AcademyCourse /></Guard>} />
    <Route path="/academy/:kurs/:modul/quiz" element={<Guard><QuizPage /></Guard>} />
    <Route path="/certifikat/:code" element={<Guard><CertificatePage /></Guard>} />
    <Route path="/start" element={<Guard><StartPage /></Guard>} />
    <Route path="/guide" element={<Guard><GuideFlowPage /></Guard>} />
    <Route path="/projekt" element={<Guard><Projects /></Guard>} />
    <Route path="/projects/:id" element={<Guard><ProjectPage /></Guard>} />
    <Route path="/projects/:id/analys" element={<Guard><ProjectAnalysisPage /></Guard>} />
    <Route path="/drawings/:id" element={<Guard><DrawingPage /></Guard>} />
    <Route path="/jobs/:id" element={<Guard><AnalysisPage /></Guard>} />
    <Route path="/montage/:setId/:hid" element={<Guard><HangerPage /></Guard>} />
    <Route path="/jobs/:id/kalkyl" element={<Guard><CalcPage /></Guard>} />
    <Route path="/mangda" element={<Guard><TakeoffPickPage /></Guard>} />
    <Route path="/mangda/:id" element={<Guard><TakeoffPage /></Guard>} />
    <Route path="/cad" element={<Guard><CadPickPage /></Guard>} />
    <Route path="/cad/:id" element={<Guard><BuildingCadPage /></Guard>} />
    {/* Granskningen av någon annans ritning bor i Mängda - CAD är ritbordet. Gamla länkar till båda rummen
        pekar dit markeringarna faktiskt ligger. */}
    <Route path="/granska" element={<Navigate to="/mangda" replace />} />
    <Route path="/granska/:id" element={<GranskaRedirect />} />
    <Route path="/lar" element={<Guard><LearnPage /></Guard>} />
    <Route path="/lar/:modul" element={<Guard><LearnCoursePage /></Guard>} />
    <Route path="/lar/:modul/:lektion" element={<Guard><LearnLessonPage /></Guard>} />
    <Route path="/agent" element={<Guard><AgentPage /></Guard>} />
    <Route path="/material" element={<Guard><MaterialPage /></Guard>} />
    {/* Kalkylportalen: offert, CRM, säljportal, Prefab Avlopp och Smart Hangers i en och samma sida. */}
    <Route path="/portal" element={<Guard><PortalPage /></Guard>} />
    <Route path="/kam" element={<Guard><KamHomePage /></Guard>} />
    <Route path="/kam/enkel" element={<Guard><KamPage /></Guard>} />
    <Route path="/kam/:id" element={<Guard><KamNegotiationPage /></Guard>} />
    <Route path="/radiatorer" element={<Guard><RadiatorListPage /></Guard>} />
    <Route path="/offert" element={<Guard><QuoteListPage /></Guard>} />
    <Route path="/offert/:id" element={<Guard><QuotePage /></Guard>} />
    <Route path="/credits" element={<Guard><CreditsPage /></Guard>} />
    <Route path="/installningar" element={<Navigate to="/admin" replace />} />
    <Route path="/admin" element={<Guard><AdminPage /></Guard>} />
  </Routes>
  </Boundary>
);

export default function App() {
  const nav = useNavigate();
  // Admin-länken visas bara för den som är admin, och rollen kommer från servern och inte från något
  // webbläsaren kan hitta på. Att dölja länken är ingen spärr - spärren sitter på varje route i tjänsten -
  // men en länk som leder till ett nej är ett dåligt gränssnitt.
  const [role, setRole] = useState<string | null>(null);
  const { pathname, hash: locHash } = useLocation();
  // En ny version efter en driftsättning: en flik som stått öppen kör annars den gamla koden tills någon laddar
  // om (ny meny och nya sidor syns inte). Sidan frågar efter index.html då och då och när fliken blir synlig;
  // har skriptet bytt namn laddas sidan om vid nästa sidbyte, så att inget som pågår på sidan går förlorat.
  const stale = useRef(false);
  useEffect(() => {
    const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.getAttribute("src");
    if (!mine) return;
    const check = () => {
      fetch("/index.html", { cache: "no-store" }).then(r => r.ok ? r.text() : "").then(t => {
        const m = /\/assets\/index-[^"']+\.js/.exec(t);
        if (m && !mine.endsWith(m[0])) stale.current = true;
      }).catch(() => { /* offline */ });
    };
    const onVis = () => { if (document.visibilityState === "visible") check(); };
    const iv = window.setInterval(check, 5 * 60 * 1000);
    document.addEventListener("visibilitychange", onVis);
    check();
    return () => { window.clearInterval(iv); document.removeEventListener("visibilitychange", onVis); };
  }, []);
  useEffect(() => { if (stale.current) window.location.reload(); }, [pathname]);
  useEffect(() => {
    if (!getToken()) { setRole(""); return; }
    api.myRole().then((r) => setRole(r.role)).catch(() => setRole(""));
  }, [pathname]);
  // den gemensamma budgeten: alla som är inloggade ser vad som är kvar, direkt i sidopanelen
  const [budget, setBudget] = useState<any>(null);
  useEffect(() => {
    if (!getToken()) { setBudget(null); return; }
    api.credits().then((r) => setBudget(r.budget ?? null)).catch(() => setBudget(null));
  }, [pathname]);
  const left: number | null = budget ? budget.remaining_kr : null;

  // Vad besökaren gjorde. En klick sparas som en ruta i fönstret och inte som en punkt på en skärm: andelar
  // av bredden och höjden, så att bilden gäller alla skärmstorlekar på en gång. Det som skickas med är vad
  // som klickades - knappens text eller dess roll - och aldrig vad som stod i ett fält.
  useEffect(() => { track({ name: "sidvisning", path: pathname }); }, [pathname]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el = (e.target as HTMLElement)?.closest?.("button, a, input, select, textarea, [role]");
      const tag = el ? el.tagName.toLowerCase() : "";
      // ett fälts innehåll är användarens, inte tjänstens: bara sorten sparas
      const what = !el ? "" : tag === "input" || tag === "textarea" || tag === "select"
        ? `${tag}:${(el as HTMLInputElement).type || tag}`
        : `${tag}:${(el.textContent || "").trim().slice(0, 60)}`;
      track({
        name: "klick",
        x: e.clientX / Math.max(window.innerWidth, 1),
        y: e.clientY / Math.max(window.innerHeight, 1),
        target: what,
      });
    };
    // en flik som stängs mitt i en hink tar hinken med sig; sendBeacon hinner före
    const onHide = () => { if (document.visibilityState === "hidden") flushEvents(true); };
    window.addEventListener("click", onClick, { capture: true });
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("click", onClick, { capture: true } as any);
      document.removeEventListener("visibilitychange", onHide);
      flushEvents();
    };
  }, []);
  const [rail, setRail] = useState<boolean>(() => {
    try { return localStorage.getItem("vvs.rail") === "1"; } catch { return false; }
  });
  const toggleRail = () => setRail((v) => {
    try { localStorage.setItem("vvs.rail", v ? "0" : "1"); } catch { /* private window */ }
    return !v;
  });
  // the landing page and the login screen bring their own layout
  // a trailing slash is the same page: without this, /dokumentation/ fell through and got the app's sidebar
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const PUBLIC = ["", "/", "/login", "/dokumentation", "/priser", "/om-oss", "/hur-det-funkar", "/utbildning",
                  "/kontakt", "/plattformen", "/vpr", "/architecture",
                  // certifikatkontrollen är för den som inte har konto, och den förra startsidan har egen meny
                  "/verifiera", "/klassisk"];
  // Akademins kurser och föreläsningar ligger under /utbildning och bär sin egen ram, precis som katalogen.
  // kundportalen är kundens egen sida: ingen sidopanel, ingen ridå, egen inloggning
  if (path === "/kund" || path.startsWith("/kund/")) return ROUTES;
  if (PUBLIC.includes(path) || path.startsWith("/utbildning/") || path.startsWith("/funktioner/"))
    return <><PageCurtain />{ROUTES}</>;
  const email = currentEmail();
  // On a reading, the drawing is the page. The sidebar carries one link and a sign-out; on a wide sheet those
  // 244 px are the difference between seeing the whole drawing and hunting across it, so this route opens with
  // the sidebar folded to its rail. It is still one click away, and a reader who unfolds it keeps it unfolded.
  const chosen = (() => { try { return localStorage.getItem("vvs.rail") !== null; } catch { return false; } })();
  const railed = rail || (!chosen && (path.startsWith("/jobs/") || (path.startsWith("/cad/") && path !== "/cad")));
  const renderGroup = (g: ReturnType<typeof navGroups>[number]) => {
    const open = g.items.some(i => isHere(i.to, path, locHash));
    return (
      <div key={g.key} className={`navgroup${open ? " open" : ""}`}>
        <Link to={g.items[0].to} className={open ? "on" : ""} title={g.title}>
          {g.icon} <span className="wide">{g.label}</span>
        </Link>
        {open && g.items.length > 1 && (
          <div className="navsub wide">
            {g.items.map(i => (
              <Link key={i.to} to={i.to} className={isHere(i.to, path, locHash, true) ? "here" : ""}>{i.label}</Link>
            ))}
          </div>
        )}
      </div>
    );
  };
  return (
    <div className={`app${railed ? " railed" : ""}${INBADDAD ? " inbaddad" : ""}`}>
      <AiModelDialog />
      <aside className="side">
        <button className="ghost small railbtn" onClick={toggleRail}
          title={rail ? tr("Visa sidopanelen") : tr("Fäll ihop sidopanelen")}
          aria-label={rail ? tr("Visa sidopanelen") : tr("Fäll ihop sidopanelen")}><IconRail /></button>
        <div>
          <Link to="/projekt" className="brand" aria-label="Dahl"><span className="rail-only"><DahlMark size={22} /></span><span className="wide"><DahlLogo height={20} /></span></Link>
          <div className="org wide" style={{ marginTop: 10 }}>{tr("Mängdning ur ren vektor")}</div>
        </div>
        <nav>
          <Link to="/start" className={path.startsWith("/start") ? "on" : ""} title={tr("Allt du kan göra, och var det finns")}>
            <IconStart /> <span className="wide">{tr("Kom igång")}</span>
          </Link>
          <Link to="/guide" className={path.startsWith("/guide") ? "on" : ""} title={tr("Hela flödet från förfrågan till hitrate, med exempel")}>
            <IconFlow /> <span className="wide">{tr("Guide: hela flödet")}</span>
          </Link>
          <div className="navlabel wide">{tr("Projektkontoret")}</div>
          <Link to="/projekt" className={path.startsWith("/projekt") || path.startsWith("/projects") ? "on" : ""}>
            <IconProjects /> <span className="wide">{tr("Projekt")}</span>
          </Link>
          <Link to="/mangda" className={path.startsWith("/mangda") ? "on" : ""}>
            <IconRuler /> <span className="wide">{tr("Mängda")}</span>
          </Link>
          <Link to="/cad" className={path.startsWith("/cad") || path.startsWith("/granska") ? "on" : ""}>
            <IconCad /> <span className="wide">CAD</span>
          </Link>
          {navGroups().filter(g => g.key !== "crm").map(renderGroup)}
          <Link to="/kam" className={path.startsWith("/kam") ? "on" : ""} title={tr("Prisjustering för KAM-kund")}>
            <IconKam /> <span className="wide">KAM</span>
          </Link>
          <div className="navlabel wide">{tr("Sälj och uppföljning")}</div>
          {navGroups().filter(g => g.key === "crm").map(renderGroup)}
          <div className="navlabel wide">{tr("Verktyg")}</div>
          <Link to="/agent" className={path.startsWith("/agent") ? "on" : ""}>
            <IconAgent /> <span className="wide">Agent</span>
          </Link>
          <Link to="/material" className={path.startsWith("/material") ? "on" : ""}>
            <IconMaterial /> <span className="wide">{tr("Material")}</span>
          </Link>
          <Link to="/lar" className={path.startsWith("/lar") ? "on" : ""}>
            <IconLearn /> <span className="wide">{tr("Lär dig VVS")}</span>
          </Link>
          <Link to="/credits" className={path.startsWith("/credits") ? "on" : ""}>
            <IconCredits /> <span className="wide">Credits{budget?.unlimited ? (
              <span className="muted small" style={{ marginLeft: 6 }} title={tr("Inget tak på AI-användningen")}>{tr("obegränsat")}</span>
            ) : left !== null && (
              <span className="muted small" style={{ marginLeft: 6 }} title={tr("Kvar av den gemensamma budgeten")}>
                {trf("{0} kr kvar", Math.round(left).toLocaleString(locale()))}
              </span>)}</span>
          </Link>
          {(role === "admin" || role === "partner") && (
            <Link to="/admin" className={path.startsWith("/admin") ? "on" : ""}>
              <IconAdmin /> <span className="wide">{tr(role === "admin" ? "Administration" : "Min provision")}</span>
            </Link>
          )}
        </nav>
        <div className="foot">
          <LangSwitch className="app-language" />
          {email && <div className="who wide">{email}</div>}
          <button className="secondary small" style={{ alignSelf: "flex-start", display: "inline-flex", alignItems: "center", gap: 8 }}
            onClick={() => { setToken(null); nav("/"); }}>
            <IconOut /> <span className="wide">{tr("Logga ut")}</span>
          </button>
        </div>
      </aside>
      <div className="main">
        {(() => {
          // På en telefon är sidolisten bara ikoner, och undersidorna fick inte plats i den: de står här i stället,
          // som en rad att svepa i, ovanför sidan.
          const g = navGroups().find(x => x.items.length > 1 && x.items.some(i => isHere(i.to, path, locHash)));
          return g ? (
            <nav className="mobsub" aria-label={g.label} ref={el => { const h = el?.querySelector<HTMLElement>(".here"); if (el && h) el.scrollLeft = h.offsetLeft - 12; }}>
              {g.items.map(i => (
                <Link key={i.to} to={i.to} className={isHere(i.to, path, locHash, true) ? "here" : ""}>{i.label}</Link>
              ))}
            </nav>
          ) : null;
        })()}
        {budget && budget.warning >= 80 && (
          // alla inloggade ser samma varning: från 80 %, starkare från 95 %, och när budgeten är slut
          <div role="alert" style={{
            margin: "12px 16px 0", padding: "10px 14px", borderRadius: 8, fontSize: 14,
            background: budget.exhausted ? "#fdecea" : budget.warning >= 95 ? "#fde8d7" : "#fff6d6",
            border: `1px solid ${budget.exhausted ? "#e6a09a" : budget.warning >= 95 ? "#ebb48a" : "#ecd27a"}`,
            color: "#3a2a00" }}>
            <b>{budget.exhausted ? tr("AI-budgeten är slut.") : trf("AI-budgeten är till {0} % använd.", Math.floor(budget.used_pct))}</b>{" "}
            {budget.exhausted
              ? tr("AI-funktionerna är pausade för alla tills administratören höjer taket eller nollställer räkningen.")
              : trf("{0} kr kvar av {1} kr, gemensamt för alla.", Math.round(budget.remaining_kr).toLocaleString(locale()), Math.round(budget.limit_kr).toLocaleString(locale()))}{" "}
            <Link to="/credits">{tr("Se vad som använts")}</Link>
          </div>
        )}
        {ROUTES}
      </div>
    </div>
  );
}
