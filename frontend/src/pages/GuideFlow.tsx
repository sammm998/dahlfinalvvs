import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { t as tr } from "../i18n";
import { EXAMPLE_TOUR, LANES, TOOLS, type FlowStep } from "./guideFlow";
import { DemoPlayer, SystemMap } from "./GuideDemo";

/* Guiden: hela flödet från förfrågan till hitrate, som på flödesbilden, med var varje steg görs här och ett
 * exempel att öppna. Överst en karta över alla steg i sina fyra delar; ett klick på ett steg rullar till
 * beskrivningen. Därunder exempelprojektet, en väg genom flödet med exempel som redan finns i plattformen. */

const STATUS: Record<FlowStep["status"], { label: string; cls: string }> = {
  klart: { label: "Klart i plattformen", cls: "ok" },
  simulerat: { label: "Simulerad koppling", cls: "sim" },
  delvis: { label: "Delvis", cls: "part" },
};

export default function GuideFlowPage() {
  const [hl, setHl] = useState<string>(() => window.location.hash.replace(/^#/, ""));
  useEffect(() => {
    if (!hl) return;
    const el = document.getElementById(`steg-${hl}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    const t0 = window.setTimeout(() => setHl(""), 2400);
    return () => window.clearTimeout(t0);
  }, [hl]);
  const go = (id: string) => { history.replaceState(null, "", `#${id}`); setHl(id); };
  // kartan styr demon: ett klick på en ruta spelar upp den delen
  const [kap, setKap] = useState<string | null>(null);
  const [aktiv, setAktiv] = useState<string | null>(null);
  const demoRef = useRef<HTMLElement>(null);
  const pick = (id: string) => { setKap(null); window.setTimeout(() => setKap(id), 0); demoRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); };
  const onChapter = useCallback((id: string) => setAktiv(id), []);
  const all = LANES.flatMap(l => l.steps);
  const n = (s: FlowStep["status"]) => all.filter(x => x.status === s).length;

  // inspelningsläge för guidens video: bara uppspelningen, i hela fönstret
  if (new URLSearchParams(window.location.search).get("rec") === "1") {
    return <div className="gd-rec"><DemoPlayer start={null} onChapter={onChapter} /></div>;
  }
  return (
    <main className="gf">
      <header className="gf-hero">
        <div className="gf-eyebrow">{tr("Guide")}</div>
        <h1>{tr("Från förfrågan till hitrate")}</h1>
        <p className="lead">{tr("Hela flödet i plattformen, steg för steg: vad som händer, var du gör det och ett exempel du kan öppna direkt utan egna filer. Stegen följer flödesbilden för den digitala projektplattformen.")}</p>
        <div className="gf-stats">
          <div><b>{all.length}</b><span>{tr("steg")}</span></div>
          <div><b>{LANES.length}</b><span>{tr("delar")}</span></div>
          <div><b>{n("klart")}</b><span>{tr("klara")}</span></div>
          <div><b>{n("simulerat")}</b><span>{tr("med simulerad koppling")}</span></div>
        </div>
        <div className="gf-legend">
          <span><i className="gf-dot crm" />{tr("Skriver till CRM")}</span>
          <span><i className="gf-dot ext" />{tr("Extern part agerar")}</span>
          <span><i className="gf-dot sim" />{tr("Simulerad koppling (M3, leverantör)")}</span>
        </div>
      </header>

      <section className="gf-demo" ref={demoRef} id="demo">
        <div className="gf-sechead">
          <h2>{tr("Se hur allt funkar")}</h2>
          <p className="muted">{tr("En uppspelning av hela flödet i den riktiga plattformen, med exempelprojektet. Den går vidare av sig själv; pausa när du vill och prova själv i rutan.")}</p>
        </div>
        <DemoPlayer start={kap} onChapter={onChapter} />
      </section>

      <section className="gf-sys">
        <div className="gf-sechead">
          <h2>{tr("Så hänger allt ihop")}</h2>
          <p className="muted">{tr("Underlagen till vänster, vad de blir på vägen och vart det tar vägen. Håll över en ruta för att se vad den hänger ihop med, och klicka för att se den delen i demon.")}</p>
        </div>
        <SystemMap onPick={pick} aktiv={aktiv} />
      </section>

      <section className="gf-map" aria-label={tr("Flödeskarta")}>
        {LANES.map(l => (
          <div key={l.id} className={`gf-lane ${l.tone}`}>
            <div className="gf-lanehead"><b>{tr(l.title)}</b><span>{tr(l.sub)}</span></div>
            <ol className="gf-nodes">
              {l.steps.map(s => (
                <li key={s.id}>
                  <button type="button" className={`gf-node${s.extern ? " ext" : ""}${s.status !== "klart" ? " " + STATUS[s.status].cls : ""}`}
                    onClick={() => go(s.id)} title={tr(s.bild)}>
                    <span className="gf-n">{s.n}</span>
                    <span className="gf-t">{tr(s.title)}</span>
                    {s.crm && <span className="gf-crm">CRM</span>}
                  </button>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </section>

      <section className="gf-tour">
        <div className="gf-sechead">
          <h2>{tr("Exempelprojektet")}</h2>
          <p className="muted">{tr("Gå igenom flödet med exempel som redan finns i plattformen. Varje knapp öppnar exemplet direkt.")}</p>
        </div>
        <ol className="gf-tourlist">
          {EXAMPLE_TOUR.map((e, i) => (
            <li key={i}>
              <span className="gf-tn">{e.n}</span>
              <div className="gf-tb"><b>{tr(e.title)}</b><span>{tr(e.text)}</span></div>
              <Link className="gf-btn" to={e.to}>{tr("Öppna exemplet")} →</Link>
            </li>
          ))}
        </ol>
      </section>

      <section className="gf-tools">
        <div className="gf-sechead">
          <h2>{tr("Alla delar i plattformen")}</h2>
          <p className="muted">{tr("Varje del med vad den gör och ett exempel. Exemplen är påhittade: ett hus som PDF-ritning och IFC-modell, och kunder och affärer i CRM. CRM-exemplet tas bort med Ta bort exemplet överst i CRM.")}</p>
        </div>
        {[...new Set(TOOLS.map(x => x.grupp))].map(g => (
          <div key={g} className="gf-toolgrp">
            <h3>{tr(g)}</h3>
            <div className="gf-toolgrid">
              {TOOLS.filter(x => x.grupp === g).map(x => (
                <article key={x.title} className="gf-tool">
                  <b>{tr(x.title)}</b>
                  <p>{tr(x.text)}</p>
                  <div className="gf-actions">
                    <Link className="gf-btn pri" to={x.to}>{tr("Öppna")}</Link>
                    {x.exempel && <Link className="gf-btn" to={x.exempel.to}>{tr(x.exempel.label)}</Link>}
                  </div>
                </article>
              ))}
            </div>
          </div>
        ))}
      </section>

      {LANES.map(l => (
        <section key={l.id} className={`gf-part ${l.tone}`}>
          <div className="gf-sechead">
            <div className="gf-eyebrow">{tr(l.sub)}</div>
            <h2>{tr(l.title)}</h2>
          </div>
          <div className="gf-cards">
            {l.steps.map(s => (
              <article key={s.id} id={`steg-${s.id}`} className={`gf-card${hl === s.id ? " hl" : ""}`}>
                <div className="gf-cardhead">
                  <span className="gf-num">{s.n}</span>
                  <h3>{tr(s.title)}</h3>
                  {s.crm && <span className="gf-crm">CRM</span>}
                  <span className={`gf-status ${STATUS[s.status].cls}`}>{tr(STATUS[s.status].label)}</span>
                </div>
                <p className="gf-bild">{tr(s.bild)}</p>
                <ol className="gf-steps">{s.gor.map((g, i) => <li key={i}>{tr(g)}</li>)}</ol>
                {s.not && <p className="gf-note">{tr(s.not)}</p>}
                <div className="gf-actions">
                  {s.to && <Link className="gf-btn pri" to={s.to.to}>{tr("Öppna")} {tr(s.to.label)}</Link>}
                  {s.exempel && <Link className="gf-btn" to={s.exempel.to}>{tr(s.exempel.label)}</Link>}
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}
      <p className="muted small" style={{ marginTop: 32 }}>
        {tr("Allt du kan göra i plattformen, funktion för funktion, står under")} <Link to="/start">{tr("Kom igång")}</Link>.
      </p>
    </main>
  );
}
