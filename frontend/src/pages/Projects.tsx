import { useEffect, useMemo, useState } from "react";
import SharedHangerSets from "../components/SharedHangerSets";
import { t as tr, trf, locale } from "../i18n";
import { Link } from "react-router-dom";
import { api } from "../api";
import Tilted from "../components/Tilted";
import ExempelRitning from "../components/ExempelRitning";
import { ContractFormChoice, DisciplineChoice, Discipline, FALLBACK_DISCIPLINES, CONTRACT_LABEL, AbtVariantChoice } from "../components/ProjectForm";

const DATE = new Intl.DateTimeFormat(locale(), { day: "2-digit", month: "short", year: "numeric" });

export default function Projects() {
  const [projects, setProjects] = useState<any[]>([]);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [contract, setContract] = useState("AB04");
  const [discipline, setDiscipline] = useState("vvs");
  const [techSpec, setTechSpec] = useState(false);
  const [variant, setVariant] = useState("ritningar");
  const [disciplines, setDisciplines] = useState<Discipline[]>(FALLBACK_DISCIPLINES);
  const load = () => api.projects().then(setProjects).catch((e) => setErr(e.message));
  useEffect(() => { load(); api.disciplines().then((d) => d?.length && setDisciplines(d)).catch(() => { /* bara VVS */ }); }, []);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createProject(name, desc, contract, discipline, contract === "ABT06" && techSpec, variant);
      setName(""); setDesc(""); setContract("AB04"); setDiscipline("vvs"); setTechSpec(false); setVariant("ritningar"); setOpen(false); setErr("");
      load();
    } catch (ex: any) { setErr(ex.message); } finally { setBusy(false); }
  };

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return projects;
    return projects.filter((p) => `${p.name} ${p.description ?? ""}`.toLowerCase().includes(needle));
  }, [projects, q]);

  return (
    <main>
      <p className="crumb">{tr("/ Projekt")}</p>
      <div className="head">
        <div>
          <h1>{tr("Projekt")}</h1>
          <p className="small muted" style={{ margin: "2px 0 0" }}>{tr("Osäker på var något finns?")} <Link to="/start">{tr("Kom igång: allt du kan göra, steg för steg")}</Link></p>
          <p className="lead">{tr("Mängder ur ritningen, med belägg för varje meter")}</p>
        </div>
        <button onClick={() => setOpen(!open)}>{open ? tr("Avbryt") : tr("+ Nytt projekt")}</button>
      </div>
      <ExempelRitning mal="lasning" text={tr("Ett påhittat hus med en VS-plan i skala 1:50. Ritningen läses som en inlämnad handling: rör per system och dimension med belägg för varje meter.")} />
      <SharedHangerSets />

      {open && (
        <form className="card" style={{ marginTop: 28, maxWidth: 560 }} onSubmit={create}>
          <div className="field">
            <label htmlFor="p-name">{tr("Projektnamn")}</label>
            <input id="p-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("Kv. Badhuset, etapp 2")} required autoFocus />
          </div>
          <div className="field">
            <label htmlFor="p-desc">{tr("Beskrivning")}</label>
            <input id="p-desc" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={tr("Valfritt")} />
          </div>
          <ContractFormChoice value={contract} onChange={setContract} />
          {contract === "ABT06" && <AbtVariantChoice variant={variant} techSpec={techSpec} onChange={(v, t) => { setVariant(v); setTechSpec(t); }} />}
          <DisciplineChoice value={discipline} onChange={setDiscipline} disciplines={disciplines} />
          <button type="submit" disabled={busy}>{busy ? tr("Skapar…") : tr("Skapa projekt")}</button>
        </form>
      )}

      {err && <p className="error" style={{ marginTop: 20 }}>{err}</p>}

      <div className="rule" />
      <div className="row" style={{ margin: "22px 0 6px" }}>
        <input style={{ flex: 1, minWidth: 260 }} placeholder={tr("Sök projekt eller beskrivning")} value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="badge">{shown.length === 1 ? tr("1 projekt") : trf("{0} projekt", shown.length)}</span>
      </div>
      <div className="rule" style={{ margin: 0 }} />

      <div className="list">
        {shown.map((p, i) => (
          <Tilted as="article" deg={2.4} lift={6} className="item" key={p.id}>
            <div className="no">{String(i + 1).padStart(2, "0")}</div>
            <div>
              <Link className="ttl" to={`/projects/${p.id}`}>{p.name}</Link>
              <div className="sub">{p.description || "—"}
                {p.contract_form === "ABT06" && <> · <span className="badge small">{CONTRACT_LABEL.ABT06}</span></>}
                {p.abt_variant === "beskrivning" ? <> · <span className="badge small">{tr("Endast teknisk beskrivning")}</span></>
                  : p.tech_spec && <> · <span className="badge small">{tr("Teknisk beskrivning")}</span></>}
                {p.discipline && p.discipline !== "vvs" && <> · <span className="badge small">{tr(disciplines.find((d) => d.id === p.discipline)?.name ?? p.discipline)}</span></>}
              </div>
            </div>
            <div className="meta">
              <button className="ghost act" onClick={async () => {
                if (confirm(trf("Ta bort {0}?", p.name))) { await api.deleteProject(p.id); load(); }
              }}>{tr("Ta bort")}</button>
              <span className="badge">{p.n_drawings === 1 ? trf("{0} ritning", p.n_drawings) : trf("{0} ritningar", p.n_drawings)}</span>
              <span className="when">{DATE.format(new Date(p.created_at))}</span>
            </div>
          </Tilted>
        ))}
        {shown.length === 0 && (
          <div className="empty">{projects.length ? tr("Inget projekt matchar sökningen.") : <>{tr("Inga projekt ännu — skapa det första, eller")} <Link to="/start">{tr("börja på Kom igång")}</Link>.</>}</div>
        )}
      </div>
    </main>
  );
}
