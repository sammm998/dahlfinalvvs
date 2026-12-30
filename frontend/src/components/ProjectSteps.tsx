import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { t as tr } from "../i18n";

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
  const steg = [
    { id: "underlag", text: tr("Ladda upp beskrivning och ritningar"), klart: drawings.length > 0 || (specs || []).length > 0, href: "#material" },
    ...(specOnly ? [] : [{ id: "las", text: tr("Analysera ritningarna"), klart: drawings.length > 0 ? read === drawings.length : (specs || []).length > 0, href: "#ritningar" }]),
    { id: "offert", text: tr("Starta offerten i Offertverktyget"), klart: !!q, href: q ? `/offert/${q.id}` : "#offert" },
    { id: "kontroll", text: tr("Kontrollera och godkänn raderna"), klart: !!q?.godkand, href: q ? `/offert/${q.id}` : "" },
    { id: "crm", text: tr("Lämna offerten via CRM"), klart: !!q?.i_crm, href: q ? `/offert/${q.id}` : "" },
  ];
  const nasta = steg.find((s) => !s.klart);
  if (specs == null || quotes == null) return null;
  return (
    <div className="card qt-projsteg" style={{ marginTop: 14 }}>
      <ol className="qt-steg" style={{ margin: 0 }}>
        {steg.map((s, i) => <li key={s.id} className={s.klart ? "klar" : s === nasta ? "nasta" : ""}><span>{s.klart ? "✓" : i + 1}</span>{s.text}</li>)}
      </ol>
      <p className="small" style={{ margin: "8px 0 0" }}>
        {nasta ? <><b>{tr("Nästa steg")}:</b> {nasta.href.startsWith("/") ? <Link to={nasta.href}>{nasta.text} →</Link> : nasta.href ? <a href={nasta.href}>{nasta.text} →</a> : nasta.text}</>
          : <><b>{tr("Klart")}:</b> {tr("offerten är lämnad. Följ affären i CRM.")} <a href="/portal#crm-pipeline">{tr("Öppna CRM-pipelinen")} →</a></>}
        {q && <> · <Link to={`/offert/${q.id}`}>{tr("Offert")} {q.nummer}</Link></>}
      </p>
    </div>
  );
}
