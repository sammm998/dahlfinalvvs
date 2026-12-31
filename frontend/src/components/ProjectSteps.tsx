import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { t as tr, trf } from "../i18n";

/* Projektets väg från förfrågan till order, med nästa steg utskrivet.
 *
 * Stegen räknas ur det som finns i projektet: underlag, lästa ritningar och beskrivningar, offerten i
 * Offertverktyget och om den är godkänd och lämnad via CRM. Ett steg som inte gäller (ritningar i ett projekt
 * med bara beskrivning) räknas inte. */
export default function ProjectSteps({ project }: { project: any }) {
  const [specs, setSpecs] = useState<any[] | null>(null);
  const [quotes, setQuotes] = useState<any[] | null>(null);
  useEffect(() => {
    const las = () => {
      api.techSpecs(project.id).then((r: any) => setSpecs(Array.isArray(r) ? r : r.specs || [])).catch(() => setSpecs([]));
      api.quoteList().then((r: any) => setQuotes((r.offerter || []).filter((o: any) => o.project_id === project.id))).catch(() => setQuotes([]));
    };
    las();
    window.addEventListener("projekt-andrat", las);
    return () => window.removeEventListener("projekt-andrat", las);
  }, [project.id, project.drawings?.length, (project.drawings || []).filter((d: any) => d.latest_job?.status === "COMPLETED").length]);
  const drawings: any[] = project.drawings || [];
  const specOnly = project.abt_variant === "beskrivning";
  const read = drawings.filter((d) => d.latest_job?.status === "COMPLETED").length;
  const q = (quotes || [])[0];
  const a = q?.antal || {};
  const running = drawings.filter((d) => d.latest_job && !["COMPLETED", "FAILED"].includes(d.latest_job.status)).length;
  const failed = drawings.filter((d) => d.latest_job?.status === "FAILED").length;
  const unread = drawings.filter((d) => !d.latest_job).length;
  const posts = (specs || []).reduce((n: number, s: any) => n + (s.stats?.items || 0), 0);
  const ejKontr = (a.rader ?? 0) - (a.kontrollerade ?? 0);
  // arbetslistan: vad som är gjort och vad som återstår i varje steg, i siffror
  const steg = [
    { id: "underlag", text: tr("Ladda upp beskrivning och ritningar"), klart: drawings.length > 0 || (specs || []).length > 0, href: "#material",
      lage: [drawings.length === 1 ? tr("1 ritning") : trf("{0} ritningar", drawings.length),
        (specs || []).length === 1 ? trf("1 beskrivning ({0} poster)", posts) : trf("{0} beskrivningar ({1} poster)", (specs || []).length, posts)].join(" · ") },
    ...(specOnly ? [] : [{ id: "las", text: tr("Analysera ritningarna"), klart: drawings.length > 0 ? read === drawings.length : (specs || []).length > 0, href: "#ritningar",
      lage: drawings.length ? [trf("{0} av {1} analyserade", read, drawings.length), running ? trf("{0} pågår", running) : "",
        unread ? trf("{0} inte startade", unread) : "", failed ? trf("{0} misslyckades", failed) : ""].filter(Boolean).join(" · ") : tr("inga ritningar") }]),
    { id: "offert", text: tr("Starta offerten i Offertverktyget"), klart: !!q, href: q ? `/offert/${q.id}` : "#offert",
      lage: !q ? tr("ingen offert än") : a.rader == null ? q.nummer : trf("{0}: {1} rader", q.nummer, a.rader) },
    { id: "kontroll", text: tr("Kontrollera och godkänn raderna"), klart: !!q?.godkand, href: q ? `/offert/${q.id}` : "",
      lage: !q || (a.rader == null && !q.godkand) ? "" : q.godkand ? tr("godkänd") : [ejKontr > 0 ? trf("{0} att kontrollera", ejKontr) : tr("alla kontrollerade"),
        a.utan_pris ? trf("{0} utan pris", a.utan_pris) : ""].filter(Boolean).join(" · ") },
    { id: "crm", text: tr("Lämna offerten via CRM"), klart: !!q?.i_crm, href: q ? `/offert/${q.id}` : "",
      lage: q?.i_crm ? tr("lämnad") : "" },
  ];
  const nasta = steg.find((s) => !s.klart);
  // det aktiva steget i fokus: dess del av sidan ramas in, de andra står kvar men utan ram
  const aktiv = nasta?.href.startsWith("#") ? nasta.href.slice(1) : "";
  useEffect(() => {
    for (const id of ["material", "ritningar", "offert"]) document.getElementById(id)?.classList.toggle("steg-aktiv", id === aktiv);
    return () => { for (const id of ["material", "ritningar", "offert"]) document.getElementById(id)?.classList.remove("steg-aktiv"); };
  }, [aktiv]);
  if (specs == null || quotes == null) return null;
  return (
    <div className="card qt-projsteg" style={{ marginTop: 14 }} aria-label={tr("Arbetslista")}>
      <ol className="qt-steg" style={{ margin: 0 }}>
        {steg.map((s, i) => <li key={s.id} className={s.klart ? "klar" : s === nasta ? "nasta" : ""}><span>{s.klart ? "✓" : i + 1}</span>
          <div>{s.text}{s.lage && <div className="muted small qt-lage">{s.lage}</div>}</div></li>)}
      </ol>
      <p className="small" style={{ margin: "8px 0 0" }}>
        {nasta ? <><b>{tr("Nästa steg")}:</b> {nasta.href.startsWith("/") ? <Link to={nasta.href}>{nasta.text} →</Link> : nasta.href ? <a href={nasta.href}>{nasta.text} →</a> : nasta.text}</>
          : <><b>{tr("Klart")}:</b> {tr("offerten är lämnad. Följ affären i CRM.")} <a href="/portal#crm-pipeline">{tr("Öppna CRM-pipelinen")} →</a></>}
        {q && <> · <Link to={`/offert/${q.id}`}>{tr("Offert")} {q.nummer}</Link></>}
      </p>
    </div>
  );
}
