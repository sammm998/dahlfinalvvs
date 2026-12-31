import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { num, t as tr, trf } from "../i18n";

/* Offertverktyget: offerten som rader, i en arbetsvy som ersätter Excel och Prixel.
 *
 * Raderna redigeras direkt i tabellen och sparas av sig själva en sekund efter sista ändringen - med kvitto, så att
 * ingen behöver undra om antalet kom med. Servern räknar allt (kundens rabattmatris, extra rabatt, paket,
 * alternativ, valgrupper och tillval); vyn visar det den räknade. Stegraden överst säger var offerten är och vad
 * som är nästa steg. */

type Row = Record<string, any>;
type Quote = Record<string, any>;
const TYPER = ["artikel", "rubrik", "notering", "paket", "komponent", "kalkylpost"];
const ROLLER = ["ordinarie", "alternativ", "tillval"];
const GRUPPER: [string, string][] = [["system", "System"], ["plan", "Plan"], ["rum", "Rum"], ["kalkylgrupp", "Kalkylgrupp"], ["ama", "AMA-kod"]];
const HUVUD: [string, string][] = [
  ["kund_namn", "Kundens namn"], ["kund_adress", "Adress"], ["kund_referens", "Er referens"], ["kund_epost", "E-post"],
  ["projekt", "Projekt"], ["projekt_ort", "Ort"], ["underlag_typ", "Underlag"], ["underlag_datum", "Underlagets datum"],
  ["underlag_upprattat_av", "Upprättat av"], ["giltig_till", "Giltig till"], ["leveransbestammelse", "Leveransbestämmelse"],
  ["betalningsvillkor", "Betalningsvillkor"], ["leveranstid", "Leveranstid"], ["handlaggare", "Handläggare"],
  ["saljare", "Säljare"], ["filial", "Filial"], ["egen_text", "Egen text på försättsbladet"],
];
const kr = (v: any) => (v == null || v === "" ? "–" : num(Number(v), 2));
const nyId = () => "n" + Math.random().toString(36).slice(2, 11);

async function ladda(path: string, name: string) {
  const b: Blob = await (api as any).fetchBlob(path);
  const u = URL.createObjectURL(b);
  const a = document.createElement("a");
  a.href = u; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
}

/* ------------------------------------------------------------------ listan och starten */
export function QuoteListPage() {
  const nav = useNavigate();
  const [list, setList] = useState<any[] | null>(null);
  const [projects, setProjects] = useState<any[]>([]);
  const [titel, setTitel] = useState("");
  const [pid, setPid] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.quoteList().then((r: any) => setList(r.offerter)).catch((e: Error) => setErr(e.message));
    api.projects().then((r: any) => setProjects(Array.isArray(r) ? r : r.projects || [])).catch(() => setProjects([]));
  }, []);
  const start = async (body: Record<string, any>) => {
    setBusy(true); setErr("");
    try { const o = await api.quoteStart(body); nav(`/offert/${o.id}`); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <main className="wide qt">
      <h1>{tr("Offertverktyget")}</h1>
      <p className="muted" style={{ maxWidth: 820 }}>
        {tr("En offert får ett offert-ID när den startas och följer med hela vägen: rader, versioner, godkännande, PDF/Excel/webblänk och affären i CRM. Starta ur ett projekt (raderna importeras ur analysen) eller direkt (bygg raderna för hand).")}
      </p>
      {err && <p className="error">{err}</p>}
      <div className="row" style={{ alignItems: "stretch", gap: 14 }}>
        <section className="card" id="ur-projekt" style={{ flex: "1 1 340px" }}>
          <h3>{tr("Ur ett projekt")}</h3>
          <p className="muted small">{tr("Beskrivningen, ritningarnas rörmeter per plan och radiatorerna blir rader med AMA-kod och sida.")}</p>
          <div className="row">
            <select value={pid} onChange={(e) => setPid(e.target.value)} style={{ minWidth: 240 }}>
              <option value="">{tr("Välj projekt")}</option>
              {projects.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <button disabled={!pid || busy} onClick={() => start({ project_id: pid })}>{tr("Starta offert ur projektet")}</button>
          </div>
          <p className="small"><Link to="/projekt">{tr("Nytt projekt: ladda upp beskrivning och ritningar")} →</Link></p>
        </section>
        <section className="card" style={{ flex: "1 1 340px" }}>
          <h3>{tr("Direkt offert")}</h3>
          <p className="muted small">{tr("D1 starta, D2 välj kund, D3 bygg raderna, D4 simulera rabatter. Allt kan skrivas in för hand.")}</p>
          <div className="row">
            <input placeholder={tr("Offertens namn")} value={titel} onChange={(e) => setTitel(e.target.value)} style={{ minWidth: 240 }} />
            <button disabled={!titel.trim() || busy} onClick={() => start({ titel })}>{tr("Starta direkt offert")}</button>
          </div>
        </section>
      </div>
      <section className="card" style={{ marginTop: 16 }}>
        <h3>{tr("Offerter")}</h3>
        {list == null ? <p className="muted">{tr("Laddar…")}</p> : list.length === 0 ? <p className="muted">{tr("Inga offerter ännu.")}</p> : (
          <div className="tablewrap"><table className="qty">
            <thead><tr><th>{tr("Offert-ID")}</th><th>{tr("Namn")}</th><th>{tr("Kund")}</th><th>{tr("Projekt")}</th><th className="num">{tr("Summa")}</th><th>{tr("Status")}</th></tr></thead>
            <tbody>{list.map((o) => (
              <tr key={o.id}>
                <td className="lf-mono"><Link to={`/offert/${o.id}`}>{o.nummer}</Link></td>
                <td><Link to={`/offert/${o.id}`}>{o.titel}</Link></td>
                <td>{o.kundnamn || o.kundnr || "–"}</td><td>{o.projekt}</td><td className="num">{kr(o.total)}</td>
                <td>{o.i_crm ? <span className="badge ok">{tr("i CRM")}</span> : o.godkand ? <span className="badge ok">{tr("godkänd")}</span> : <span className="badge">{tr("utkast")}</span>}</td>
              </tr>))}</tbody>
          </table></div>)}
      </section>
    </main>
  );
}

/* ------------------------------------------------------------------ kundvalet */
function KundVal({ q, onPick }: { q: Quote; onPick: (k: any) => void }) {
  const [s, setS] = useState("");
  const [hits, setHits] = useState<any[] | null>(null);
  useEffect(() => {
    if (hits == null && !s) return;
    const h = setTimeout(() => api.quoteCustomers(s).then((r: any) => setHits(r.kunder)).catch(() => setHits([])), 250);
    return () => clearTimeout(h);
  }, [s]);
  return (
    <div style={{ position: "relative" }}>
      <label className="small">{tr("Kund")}<br />
        <input value={s} placeholder={q.kundnamn || q.kundnr || tr("Sök kund (namn eller kundnummer)")} onFocus={() => hits == null && api.quoteCustomers("").then((r: any) => setHits(r.kunder))}
          onChange={(e) => setS(e.target.value)} style={{ minWidth: 280 }} />
      </label>
      {hits && hits.length > 0 && (
        <div className="card" style={{ position: "absolute", zIndex: 20, padding: 6, minWidth: 360, maxHeight: 320, overflow: "auto" }}>
          {hits.map((k) => (
            <button key={(k.kundnr || "") + k.namn} className="chip" style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 4 }}
              onClick={() => { onPick(k); setHits(null); setS(""); }}>
              <b>{k.kundnr || "–"}</b> {k.namn} <i>{k.kalla}</i>{" "}
              {k.rabattmatris ? <span className="badge ok small">{tr("rabattmatris")}</span> : <span className="badge small">{tr("ingen matris")}</span>}
              {k.sparr ? <span className="badge bad small">{tr("spärrad i M3")}</span> : null}
            </button>))}
          <button className="chip" onClick={() => setHits(null)}>{tr("Stäng")}</button>
        </div>)}
    </div>
  );
}

/* ------------------------------------------------------------------ arbetsvyn */
export function QuotePage() {
  const { id = "" } = useParams();
  const [q, setQ] = useState<Quote | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState<"" | "sparar" | "sparat" | "ändrat">("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [intern, setIntern] = useState(false);
  const [filter, setFilter] = useState<"alla" | "flaggade" | "ej">("alla");
  const [panel, setPanel] = useState<"" | "import" | "huvud" | "versioner" | "rabatt">("");
  const [open, setOpen] = useState<string>("");
  const [visaSum, setVisaSum] = useState(true);   // summeringen bär Godkänn, PDF, Excel och CRM: den ska synas
  const timer = useRef<any>(null);
  const latest = useRef<Row[]>([]);

  const apply = (o: Quote) => { setQ(o); setRows(o.rows); latest.current = o.rows; };
  useEffect(() => { api.quoteGet(id).then(apply).catch((e: Error) => setErr(e.message)); }, [id]);

  const run = async (f: () => Promise<any>) => {
    setErr("");
    try { const o = await f(); if (o && o.rows) apply(o); return o; } catch (e: any) { setErr(e.message); }
  };
  const flush = async () => {
    clearTimeout(timer.current);
    setSaved("sparar");
    try { apply(await api.quoteRows(id, latest.current)); setSaved("sparat"); } catch (e: any) { setErr(e.message); setSaved("ändrat"); }
  };
  const edit = (next: Row[]) => {
    setRows(next); latest.current = next; setSaved("ändrat");
    clearTimeout(timer.current); timer.current = setTimeout(flush, 1000);
  };
  const setCell = (rid: string, k: string, v: any) => edit(rows.map((r) => (r.id === rid ? { ...r, [k]: v } : r)));
  const setGrupp = (rid: string, k: string, v: string) => edit(rows.map((r) => (r.id === rid ? { ...r, grupp: { ...(r.grupp || {}), [k]: v } } : r)));
  const add = (typ: string, after?: string) => {
    const r: Row = { id: nyId(), typ, text: "", antal: typ === "rubrik" || typ === "notering" ? null : 1, enhet: typ === "rubrik" || typ === "notering" ? "" : "st", status: "ny", roll: "ordinarie", grupp: {} };
    if (typ === "komponent" && after) r.parent = rows.find((x) => x.id === after)?.typ === "paket" ? after : rows.find((x) => x.id === after)?.parent || "";
    const i = after ? rows.findIndex((x) => x.id === after) : rows.length - 1;
    const next = [...rows]; next.splice(i + 1, 0, r); edit(next); setOpen(r.id);
  };
  const move = (rid: string, d: number) => {
    const i = rows.findIndex((r) => r.id === rid); const j = i + d;
    if (i < 0 || j < 0 || j >= rows.length) return;
    const next = [...rows]; [next[i], next[j]] = [next[j], next[i]]; edit(next);
  };
  const del = (ids: string[]) => { edit(rows.filter((r) => !ids.includes(r.id) && !ids.includes(r.parent))); setSel(new Set()); };

  const T = q?.totals || {};
  const grupp = q?.settings?.gruppering || "system";
  const vis = useMemo(() => rows.filter((r) => filter === "alla" ? true : filter === "flaggade" ? (r.flaggor || []).length > 0 : r.typ !== "rubrik" && r.typ !== "notering" && r.status !== "kontrollerad"), [rows, filter]);
  const nyckel = (r: Row) => grupp === "kalkylgrupp" ? (r.kalkylgrupp || r.rabattgrupp || "") : grupp === "ama" ? (r.ama || "") : ((r.grupp || {})[grupp] || "");
  const andra = rows.filter((r) => r.typ !== "rubrik" && r.typ !== "notering");
  if (!q) return <main className="wide">{err ? <p className="error">{err}</p> : <p className="muted">{tr("Laddar…")}</p>}</main>;

  let senast = "\u0000";
  const kropp: JSX.Element[] = [];
  vis.forEach((r) => {
    const g = nyckel(r);
    if (grupp !== "ama" && r.typ !== "rubrik" && g !== senast && (g || senast !== "\u0000")) {
      senast = g;
      const pg = (T.per_grupp || {})[g || "(ingen)"];
      kropp.push(<tr key={"g-" + r.id} className="qt-grupp"><td colSpan={intern ? 14 : 12}>{GRUPPER.find((x) => x[0] === grupp)?.[1]}: <b>{g || tr("(ingen)")}</b>{pg ? <span style={{ float: "right" }}>{tr("Delsumma")} {kr(pg.total)}</span> : null}</td></tr>);
    }
    kropp.push(<RadVy key={r.id} r={r} rows={rows} intern={intern} sel={sel.has(r.id)} open={open === r.id}
      onSel={(v) => { const n = new Set(sel); if (v) n.add(r.id); else n.delete(r.id); setSel(n); }}
      onOpen={() => setOpen(open === r.id ? "" : r.id)} set={(k, v) => setCell(r.id, k, v)} setG={(k, v) => setGrupp(r.id, k, v)}
      move={(d) => move(r.id, d)} del={() => del([r.id])} add={(typ) => add(typ, r.id)} />);
  });

  const steg = q.steg || [];
  return (
    <main className="wide qt">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <div className="muted small"><Link to="/offert">{tr("Offertverktyget")}</Link> · <Link to={`/projects/${q.project_id}`}>{q.projekt}</Link></div>
          <h1 style={{ margin: "4px 0" }}><span className="lf-mono">{q.nummer}</span>{" "}
            <input className="qt-titel" defaultValue={q.titel} onBlur={(e) => e.target.value !== q.titel && run(() => api.quotePatch(id, { titel: e.target.value }))} /></h1>
        </div>
        <div className="qt-spar small">{saved === "sparar" ? tr("Sparar…") : saved === "sparat" ? "✓ " + tr("Sparat") : saved === "ändrat" ? tr("Ändrat – sparas strax") : ""}</div>
      </div>

      <ol className="qt-steg">{steg.map((s: any, i: number) => <li key={s.id} className={s.klart ? "klar" : s.text === q.nasta_steg ? "nasta" : ""}><span>{s.klart ? "✓" : i + 1}</span>{tr(s.text)}</li>)}</ol>
      <p className="small"><b>{tr("Nästa steg")}:</b> {tr(q.nasta_steg)}</p>
      {err && <p className="error">{err}</p>}

      <section className="card qt-huvud">
        <div className="row" style={{ alignItems: "flex-end", gap: 14 }}>
          <KundVal q={q} onPick={(k) => run(() => api.quotePatch(id, { kundnr: k.kundnr, kundnamn: k.namn }))} />
          <div className="small">{q.kundnr ? <><b>{q.kundnr}</b> {q.kundnamn}<br /></> : null}
            {q.villkor ? <span className="badge ok small">{trf("{0} rabattgrupper", q.villkor.rabattgrupper)} · {tr(q.villkor.kalla)}</span> : <span className="badge warn small">{tr("ingen rabattmatris – bruttopris")}</span>}</div>
          <label className="small">{tr("Sort")}<br />
            <select value={q.kind} onChange={(e) => run(() => api.quotePatch(id, { kind: e.target.value }))}>
              <option value="materialoffert">{tr("Materialoffert")}</option><option value="kalkyloffert">{tr("Entreprenadkalkyl")}</option>
            </select></label>
          <label className="check small"><input type="checkbox" checked={!!q.settings.normtider} onChange={(e) => run(() => api.quotePatch(id, { normtider: e.target.checked }))} />{tr("Räkna normtider")}</label>
          {q.settings.normtider && <label className="small">{tr("Timpris (kr)")}<br /><input type="number" defaultValue={q.settings.timpris || ""} style={{ width: 90 }} onBlur={(e) => run(() => api.quotePatch(id, { timpris: Number(e.target.value || 0) }))} /></label>}
          <label className="small">{tr("Gruppera")}<br />
            <select value={grupp} onChange={(e) => run(() => api.quotePatch(id, { gruppering: e.target.value }))}>{GRUPPER.map(([k, l]) => <option key={k} value={k}>{tr(l)}</option>)}</select></label>
        </div>
      </section>

      <div className="row qt-verktyg">
        <button className="secondary small" onClick={() => setPanel(panel === "import" ? "" : "import")}>{tr("Importera ur projektet")}</button>
        <button className="secondary small" onClick={() => add("artikel")}>+ {tr("Artikel")}</button>
        <button className="secondary small" onClick={() => add("rubrik")}>+ {tr("Rubrik")}</button>
        <button className="secondary small" onClick={() => add("notering")}>+ {tr("Notering")}</button>
        <button className="secondary small" onClick={() => add("paket")}>+ {tr("Paket")}</button>
        <button className="secondary small" onClick={() => add("kalkylpost")}>+ {tr("Kalkylpost")}</button>
        <span className="qt-sep" />
        <button className="secondary small" disabled={!sel.size} onClick={() => run(() => api.quoteCheck(id, { ids: [...sel] }))}>{trf("Kontrollera valda ({0})", sel.size)}</button>
        <button className="secondary small" onClick={() => run(() => api.quoteCheck(id, { alla: true }))}>{tr("Kontrollera alla")}</button>
        <button className="secondary small" disabled={!sel.size} onClick={() => del([...sel])}>{tr("Ta bort valda")}</button>
        <span className="qt-sep" />
        <select className="small" value={filter} onChange={(e) => setFilter(e.target.value as any)}>
          <option value="alla">{tr("Alla rader")}</option><option value="flaggade">{tr("Bara flaggade")}</option><option value="ej">{tr("Inte kontrollerade")}</option>
        </select>
        <label className="check small"><input type="checkbox" checked={intern} onChange={(e) => setIntern(e.target.checked)} />{tr("Internt (inköp, marginal)")}</label>
        <span className="qt-sep" />
        <button className="secondary small" onClick={() => setPanel(panel === "rabatt" ? "" : "rabatt")}>{tr("Extra rabatt och val")}</button>
        <button className="secondary small" onClick={() => setPanel(panel === "huvud" ? "" : "huvud")}>{tr("Försättsblad")}</button>
        <button className="secondary small" onClick={() => setPanel(panel === "versioner" ? "" : "versioner")}>{trf("Versioner ({0})", (q.versioner || []).length)}</button>
        <button className="secondary small" onClick={() => setVisaSum(!visaSum)}>{visaSum ? tr("Dölj summeringen") : trf("Visa summeringen ({0})", kr(T.ordinarie?.total))}</button>
      </div>

      {panel === "import" && <ImportPanel id={id} onDone={(o) => { apply(o); setPanel(""); }} onErr={setErr} />}
      {panel === "huvud" && <HuvudPanel q={q} save={(h) => run(() => api.quotePatch(id, { huvud: h }))} />}
      {panel === "versioner" && <VersionPanel q={q} id={id} reload={() => run(() => api.quoteGet(id))} onErr={setErr} />}
      {panel === "rabatt" && <RabattPanel q={q} id={id} save={(b) => run(() => api.quotePatch(id, b))} onErr={setErr} />}

      <div className={`qt-yta${visaSum ? "" : " utan"}`}>
        <div className="tablewrap qt-tabell">
          <table className="qty">
            <colgroup><col style={{ width: 28 }} /><col style={{ width: 84 }} /><col style={{ width: 90 }} /><col /><col style={{ width: 88 }} />
              <col style={{ width: 190 }} /><col style={{ width: 86 }} /><col style={{ width: 74 }} /><col style={{ width: 50 }} /><col style={{ width: 84 }} />
              <col style={{ width: 94 }} />{intern && <><col style={{ width: 68 }} /><col style={{ width: 44 }} /></>}<col style={{ width: 70 }} /></colgroup>
            <thead><tr>
              <th><input type="checkbox" checked={sel.size > 0 && sel.size === andra.length} onChange={(e) => setSel(e.target.checked ? new Set(andra.map((r) => r.id)) : new Set())} /></th>
              <th>{tr("Status")}</th><th>{tr("Pos / AMA")}</th><th>{tr("Benämning")}</th><th>{tr("RSK")}</th>
              <th>{tr("Artikel")}</th><th className="num">{tr("Antal")}</th><th className="num">{tr("Brutto")}</th>
              <th className="num">{tr("Rabatt %")}</th><th className="num">{tr("À-pris")}</th><th className="num">{tr("Summa")}</th>
              {intern && <><th className="num">{tr("Inköp")}</th><th className="num">{tr("TG %")}</th></>}
              <th />
            </tr></thead>
            <tbody>{kropp}</tbody>
          </table>
          {rows.length === 0 && <p className="muted" style={{ padding: 16 }}>{tr("Inga rader ännu. Importera ur projektet eller lägg till rader för hand.")}</p>}
        </div>
        {visaSum && <Summering q={q} intern={intern} id={id} run={run} />}
      </div>
    </main>
  );
}

function RadVy({ r, rows, intern, sel, open, onSel, onOpen, set, setG, move, del, add }: {
  r: Row; rows: Row[]; intern: boolean; sel: boolean; open: boolean; onSel: (v: boolean) => void; onOpen: () => void;
  set: (k: string, v: any) => void; setG: (k: string, v: string) => void; move: (d: number) => void; del: () => void; add: (typ: string) => void;
}) {
  const txt = r.typ === "rubrik" || r.typ === "notering";
  const numIn = (k: string, w = 70) => <input className="qt-in num" style={{ width: w }} value={r[k] ?? ""} onChange={(e) => set(k, e.target.value === "" ? null : e.target.value)} />;
  const cls = ["qt-rad", "qt-" + r.typ, r.raknas === false && !txt ? "qt-ej" : "", r.typ === "komponent" ? "qt-komp" : ""].join(" ");
  const roll = r.roll !== "ordinarie" ? (r.roll === "alternativ" ? tr("alternativ") : r.vald ? tr("tillval, valt") : tr("tillval")) : "";
  return (<>
    <tr className={cls}>
      <td>{!txt && <input type="checkbox" checked={sel} onChange={(e) => onSel(e.target.checked)} />}</td>
      <td>{!txt && <button className={`qt-status ${r.status}`} title={tr("Klicka för kontrollerad")} onClick={() => set("status", r.status === "kontrollerad" ? "ändrad" : "kontrollerad")}>{tr(r.status || "ny")}</button>}</td>
      <td><input className="qt-in" style={{ width: 84 }} value={r.pos || ""} onChange={(e) => set("pos", e.target.value)} />
        <div className="small muted">{r.ama}{r.sida ? ` · s. ${r.sida}` : ""}</div></td>
      <td colSpan={txt ? 8 : 1}>
        <input className={`qt-in${r.typ === "rubrik" ? " qt-rub" : ""}`} style={{ width: "100%" }} value={r.text || ""} placeholder={tr(r.typ)} onChange={(e) => set("text", e.target.value)} />
        {!txt && (roll || r.valgrupp || (r.flaggor || []).length > 0) && <div className="small">
          {roll && <span className="badge small">{roll}</span>}{r.valgrupp && <span className="badge small">{r.valgrupp}: {r.variant}{r.raknas ? "" : " (" + tr("ej vald") + ")"}</span>}
          {(r.flaggor || []).map((f: string) => <span key={f} className="badge warn small" title={f}>{tr(f)}</span>)}</div>}
        {!txt && r.val && <div className="muted small">{tr("Artikelval")}: {r.val}</div>}
      </td>
      {!txt && <>
        <td><input className="qt-in lf-mono" style={{ width: 82 }} value={r.rsk || ""} disabled={r.typ === "kalkylpost"} onChange={(e) => set("rsk", e.target.value.trim())} /></td>
        <td className="small">{r.artikel}{r.pris_enligt ? <div className="muted">{tr(r.pris_enligt)}</div> : null}</td>
        <td className="num" style={{ whiteSpace: "nowrap" }}>{numIn("antal", 52)}<input className="qt-in" style={{ width: 30 }} value={r.enhet || ""} onChange={(e) => set("enhet", e.target.value)} /></td>
        <td className="num">{numIn("brutto", 66)}</td>
        <td className="num">{numIn("rabatt_pct", 40)}</td>
        <td className="num">{r.typ === "paket" && r.pris_enligt?.startsWith("summan") ? kr(r.pris) : numIn("netto", 70)}
          {r.extra_tillampad ? <div className="muted small">{trf("extra {0} %", r.extra_tillampad)}</div> : null}</td>
        <td className="num"><b>{r.typ === "komponent" ? "" : kr(r.summa)}</b></td>
        {intern && <><td className="num">{numIn("inkop", 64)}</td><td className="num">{r.marginal_pct == null ? "–" : num(r.marginal_pct, 1)}</td></>}
      </>}
      {txt && intern && <td colSpan={2} />}
      <td className="qt-akt">
        <button title={tr("Mer")} onClick={onOpen}>⋯</button><button title={tr("Upp")} onClick={() => move(-1)}>↑</button>
        <button title={tr("Ned")} onClick={() => move(1)}>↓</button><button title={tr("Ta bort")} onClick={del}>✕</button>
      </td>
    </tr>
    {open && <tr className="qt-mer"><td colSpan={intern ? 14 : 12}>
      <div className="row" style={{ gap: 10, alignItems: "flex-end" }}>
        <label className="small">{tr("Radtyp")}<br /><select value={r.typ} onChange={(e) => set("typ", e.target.value)}>{TYPER.map((x) => <option key={x} value={x}>{tr(x)}</option>)}</select></label>
        {r.typ === "komponent" && <label className="small">{tr("Ingår i paket")}<br /><select value={r.parent || ""} onChange={(e) => set("parent", e.target.value)}>
          <option value="">–</option>{rows.filter((x) => x.typ === "paket").map((x) => <option key={x.id} value={x.id}>{x.text || x.artikel || x.id}</option>)}</select></label>}
        <label className="small">{tr("Roll")}<br /><select value={r.roll} onChange={(e) => set("roll", e.target.value)}>{ROLLER.map((x) => <option key={x} value={x}>{tr(x)}</option>)}</select></label>
        {r.roll === "alternativ" && <label className="small">{tr("Ersätter raden")}<br /><select value={r.alt_for || ""} onChange={(e) => set("alt_for", e.target.value)}>
          <option value="">–</option>{rows.filter((x) => x.id !== r.id && x.roll === "ordinarie" && !["rubrik", "notering", "komponent"].includes(x.typ)).map((x) => <option key={x.id} value={x.id}>{(x.text || x.artikel || x.id).slice(0, 60)}</option>)}</select></label>}
        {r.roll === "tillval" && <label className="check small"><input type="checkbox" checked={!!r.vald} onChange={(e) => set("vald", e.target.checked)} />{tr("Valt av kunden")}</label>}
        <label className="small">{tr("Valgrupp")}<br /><input className="qt-in" value={r.valgrupp || ""} onChange={(e) => set("valgrupp", e.target.value)} /></label>
        <label className="small">{tr("Variant")}<br /><input className="qt-in" value={r.variant || ""} onChange={(e) => set("variant", e.target.value)} /></label>
        <label className="small">{tr("Extra rabatt %")}<br /><input className="qt-in num" style={{ width: 60 }} value={r.extra_pct ?? ""} onChange={(e) => set("extra_pct", e.target.value === "" ? null : e.target.value)} /></label>
        {(["system", "plan", "rum"] as const).map((k) => <label key={k} className="small">{tr(k === "system" ? "System" : k === "plan" ? "Plan" : "Rum")}<br />
          <input className="qt-in" style={{ width: 90 }} value={(r.grupp || {})[k] || ""} onChange={(e) => setG(k, e.target.value)} /></label>)}
        <label className="small" style={{ flex: "1 1 220px" }}>{tr("Föreskrift")}<br /><input className="qt-in" style={{ width: "100%" }} value={r.foreskrift || ""} onChange={(e) => set("foreskrift", e.target.value)} /></label>
        <button className="secondary small" onClick={() => add("komponent")}>+ {tr("Komponent")}</button>
        <button className="secondary small" onClick={() => add("artikel")}>+ {tr("Rad under")}</button>
      </div>
      {r.kalla && <div className="muted small" style={{ marginTop: 4 }}>{tr("Källa")}: {r.kalla}</div>}
    </td></tr>}
  </>);
}

function Summering({ q, intern, id, run }: { q: Quote; intern: boolean; id: string; run: (f: () => Promise<any>) => Promise<any> }) {
  const T = q.totals || {};
  const o = T.ordinarie || {};
  const a = T.antal || {};
  return (
    <aside className="card qt-sum">
      <div className="qt-sum-rad"><span>{tr("Summa ordinarie")}</span><b>{kr(o.total)}</b></div>
      {(T.alternativ || []).length > 0 && <>
        <div className="qt-sum-rad"><span>{tr("Summa inkl. alternativ")}</span><b>{kr(T.inkl_alternativ?.total)}</b></div>
        <div className="qt-sum-rad muted"><span>{tr("Skillnad")}</span><span>{kr(T.skillnad)}</span></div></>}
      {o.timmar ? <div className="qt-sum-rad muted"><span>{trf("Arbete {0} h", num(o.timmar, 1))}</span><span>{kr(o.arbete)}</span></div> : null}
      {intern && o.marginal_kr != null && <div className="qt-sum-rad muted"><span>{tr("Täckningsbidrag")}</span><span>{kr(o.marginal_kr)} ({num(o.marginal_pct || 0, 1)} %)</span></div>}
      <div className="qt-sum-rad muted"><span>{tr("Moms 25 %")}</span><span>{kr(T.moms)}</span></div>
      <div className="qt-sum-rad"><span>{tr("Totalt inkl. moms")}</span><b>{kr(T.total_inkl_moms)}</b></div>
      <hr />
      <div className="small">{trf("{0} rader · {1} kontrollerade · {2} flaggade · {3} utan pris", a.rader || 0, a.kontrollerade || 0, a.flaggade || 0, a.utan_pris || 0)}</div>
      {Object.entries(T.valgrupper || {}).map(([g, v]: any) => (
        <div key={g} className="small" style={{ marginTop: 8 }}><b>{g}</b>
          {Object.entries(v.varianter).map(([vn, s]: any) => (
            <label key={vn} className="check" style={{ display: "block" }}>
              <input type="radio" name={"vg-" + g} checked={v.vald === vn} onChange={() => run(() => api.quotePatch(id, { valgrupper: { ...(q.settings.valgrupper || {}), [g]: vn } }))} />{vn} – {kr(s)}</label>))}
        </div>))}
      {(T.tillval || []).length > 0 && <div className="small" style={{ marginTop: 8 }}><b>{tr("Tillval")}</b>
        {T.tillval.map((x: any) => <div key={x.id}>{x.vald ? "✓ " : ""}{x.text} – {kr(x.summa)}</div>)}</div>}
      {intern && Object.keys(T.per_produktomrade || {}).length > 0 && <details className="small" style={{ marginTop: 8 }}><summary>{tr("Analys per produktområde")}</summary>
        <table className="qty"><tbody>{Object.entries(T.per_produktomrade).map(([k, v]: any) => <tr key={k}><td>{k}</td><td className="num">{kr(v.summa)}</td><td className="num">{v.marginal_pct == null ? "–" : num(v.marginal_pct, 1) + " %"}</td></tr>)}</tbody></table></details>}
      <hr />
      <div className="qt-knappar">
        <button disabled={!T.klar_for_godkannande || !!q.settings.godkand} onClick={() => run(() => api.quoteApprove(id))}>{q.settings.godkand ? "✓ " + tr("Godkänd") : tr("Godkänn offerten")}</button>
        {!T.klar_for_godkannande && !q.settings.godkand && <span className="small muted">
          {(a.rader || 0) - (a.kontrollerade || 0) > 0 ? trf("{0} rader är inte kontrollerade.", (a.rader || 0) - (a.kontrollerade || 0)) + " " : ""}
          {a.utan_pris ? trf("{0} rader som räknas saknar pris – ange pris, byt artikel eller gör raden till notering.", a.utan_pris) : ""}</span>}
        <button className="secondary" onClick={() => ladda(`/api/offert/${id}/export.pdf`, `Offert-${q.nummer}.pdf`)}>{tr("PDF till kund")}</button>
        <button className="secondary" onClick={() => ladda(`/api/offert/${id}/export.xlsx`, `Offert-${q.nummer}.xlsx`)}>{tr("Excel till kund")}</button>
        <button className="secondary" onClick={() => ladda(`/api/offert/${id}/export.xlsx?intern=1`, `Offert-${q.nummer}-internt.xlsx`)}>{tr("Internt underlag (Excel)")}</button>
        <button className="secondary" onClick={async () => { const r = await run(() => api.quoteCrm(id)); if (r) { await run(() => api.quoteGet(id)); alert(trf("Offertversion {0} ligger på affären i CRM. Skicka den som webblänk därifrån.", r.version)); } }}>{tr("Lämna via CRM (webblänk)")}</button>
        <a className="small" href="/portal#crm-pipeline">{tr("Öppna CRM-pipelinen")}</a>
      </div>
    </aside>
  );
}

function ImportPanel({ id, onDone, onErr }: { id: string; onDone: (o: Quote) => void; onErr: (e: string) => void }) {
  const [k, setK] = useState<any>(null);
  const [delar, setDelar] = useState<Set<string>>(new Set(["beskrivning", "ritningar", "radiatorer"]));
  const [specs, setSpecs] = useState<Set<string>>(new Set());
  const [perPlan, setPerPlan] = useState(true);
  const [perRum, setPerRum] = useState(false);
  const [busy, setBusy] = useState(false);
  const [diff, setDiff] = useState<any>(null);
  useEffect(() => { api.quoteSources(id).then((r: any) => { setK(r); setSpecs(new Set(r.beskrivningar.map((s: any) => s.id))); }).catch((e: Error) => onErr(e.message)); }, [id]);
  const tog = (s: Set<string>, v: string) => { const n = new Set(s); if (n.has(v)) n.delete(v); else n.add(v); return n; };
  if (!k) return <section className="card"><p className="muted">{tr("Laddar…")}</p></section>;
  return (
    <section className="card">
      <h3>{tr("Importera ur projektet")}</h3>
      <p className="muted small">{tr("Rader du ändrat eller kontrollerat står kvar. Offerten sparas som en version före importen, så att ändringarna går att jämföra.")}</p>
      <div className="row" style={{ alignItems: "flex-start", gap: 24 }}>
        <div><label className="check"><input type="checkbox" checked={delar.has("beskrivning")} onChange={() => setDelar(tog(delar, "beskrivning"))} />{tr("Teknisk beskrivning")}</label>
          {k.beskrivningar.map((s: any) => <label key={s.id} className="check small" style={{ display: "block", marginLeft: 22 }}>
            <input type="checkbox" checked={specs.has(s.id)} onChange={() => setSpecs(tog(specs, s.id))} />{s.filnamn} ({trf("{0} poster", s.poster)})</label>)}
          {k.beskrivningar.length === 0 && <div className="muted small" style={{ marginLeft: 22 }}>{tr("Ingen beskrivning i projektet")}</div>}</div>
        <div><label className="check"><input type="checkbox" checked={delar.has("ritningar")} onChange={() => setDelar(tog(delar, "ritningar"))} />{tr("Rörmeter ur ritningarna")}</label>
          <label className="check small" style={{ display: "block", marginLeft: 22 }}><input type="checkbox" checked={perPlan} onChange={(e) => setPerPlan(e.target.checked)} />{tr("Dela upp per plan (ur ritningens namn)")}</label>
          <label className="check small" style={{ display: "block", marginLeft: 22 }} title={tr("Rören fördelas på närmaste rumsetikett på bladet. Bladet har inga rumsgränser, så brytpunkten mellan två rum hamnar mitt emellan etiketterna - kontrollera den.")}>
            <input type="checkbox" checked={perRum} onChange={(e) => setPerRum(e.target.checked)} />{tr("Dela upp per rum (ur rumsetiketterna)")}</label>
          {k.ritningar.map((d: any) => <div key={d.id} className="small muted" style={{ marginLeft: 22 }}>{d.filnamn} {d.analyserad ? "✓" : "– " + tr("inte analyserad")}{d.plan ? ` · ${d.plan}` : ""}</div>)}</div>
        <div><label className="check"><input type="checkbox" checked={delar.has("radiatorer")} onChange={() => setDelar(tog(delar, "radiatorer"))} />{tr("Radiatorer (korsade till Altech)")}</label></div>
      </div>
      <button disabled={busy || delar.size === 0} style={{ marginTop: 10 }} onClick={async () => {
        setBusy(true);
        try { const r = await api.quoteImport(id, { delar: [...delar], spec_ids: [...specs], per_plan: perPlan, per_rum: perRum }); setDiff(r.andringar); onDone(r.offert); }
        catch (e: any) { onErr(e.message); } finally { setBusy(false); }
      }}>{busy ? tr("Importerar…") : tr("Importera")}</button>
      {diff && <p className="small">{trf("{0} tillagda, {1} borttagna, {2} ändrade", diff.tillagda.length, diff.borttagna.length, diff.andrade.length)}</p>}
    </section>
  );
}

function HuvudPanel({ q, save }: { q: Quote; save: (h: Record<string, string>) => void }) {
  const [h, setH] = useState<Record<string, string>>({ ...(q.settings.huvud || {}) });
  return (
    <section className="card">
      <h3>{tr("Försättsblad")}</h3>
      <div className="qt-huvudgrid">
        {HUVUD.map(([k, l]) => <label key={k} className="small">{tr(l)}<br />
          {k === "underlag_typ" ? <select value={h[k] || ""} onChange={(e) => setH({ ...h, [k]: e.target.value })}>
            {["förfrågningsunderlag", "bygghandling", "granskningshandling"].map((x) => <option key={x} value={x}>{tr(x)}</option>)}</select>
            : k === "egen_text" ? <textarea rows={3} value={h[k] || ""} onChange={(e) => setH({ ...h, [k]: e.target.value })} style={{ width: "100%" }} />
            : <input value={h[k] || ""} type={k === "giltig_till" || k === "underlag_datum" ? "date" : "text"} onChange={(e) => setH({ ...h, [k]: e.target.value })} style={{ width: "100%" }} />}
        </label>)}
      </div>
      <button style={{ marginTop: 8 }} onClick={() => save(h)}>{tr("Spara försättsbladet")}</button>
    </section>
  );
}

function VersionPanel({ q, id, reload, onErr }: { q: Quote; id: string; reload: () => void; onErr: (e: string) => void }) {
  const [note, setNote] = useState("");
  const [diff, setDiff] = useState<any>(null);
  return (
    <section className="card">
      <h3>{tr("Versioner")}</h3>
      <div className="row"><input placeholder={tr("Vad versionen gäller")} value={note} onChange={(e) => setNote(e.target.value)} style={{ minWidth: 280 }} />
        <button className="secondary small" onClick={async () => { try { await api.quoteSaveVersion(id, note); setNote(""); reload(); } catch (e: any) { onErr(e.message); } }}>{tr("Spara version")}</button></div>
      <table className="qty" style={{ marginTop: 8 }}><tbody>
        {(q.versioner || []).map((v: any) => <tr key={v.id}><td className="lf-mono">{q.nummer}-{String(v.version).padStart(2, "0")}</td><td>{v.note}</td>
          <td className="small muted">{String(v.created_at).slice(0, 16).replace("T", " ")} · {v.created_by}</td><td className="num">{kr(v.total)}</td>
          <td><button className="secondary small" onClick={async () => { try { setDiff(await api.quoteDiff(id, v.id)); } catch (e: any) { onErr(e.message); } }}>{tr("Jämför med nu")}</button></td></tr>)}
      </tbody></table>
      {diff && <div className="small" style={{ marginTop: 8 }}>
        <b>{trf("{0} ändringar", diff.antal)}</b>
        {diff.tillagda.map((x: any) => <div key={"t" + x.id} style={{ color: "var(--ok)" }}>+ {x.text || x.id}</div>)}
        {diff.borttagna.map((x: any) => <div key={"b" + x.id} style={{ color: "var(--bad)" }}>− {x.text || x.id}</div>)}
        {diff.andrade.map((x: any) => <div key={"a" + x.id}>~ {x.text || x.id}: {Object.entries(x.falt).map(([f, [a, b]]: any) => `${f} ${a ?? "–"} → ${b ?? "–"}`).join(", ")}</div>)}
      </div>}
    </section>
  );
}

function RabattPanel({ q, id, save, onErr }: { q: Quote; id: string; save: (b: Record<string, any>) => void; onErr: (e: string) => void }) {
  const ex = q.settings.extra || {};
  const [offert, setOffert] = useState<string>(ex.offert ?? "");
  const [grupper, setGrupper] = useState<Record<string, any>>({ ...(ex.grupper || {}) });
  const [kg, setKg] = useState<Record<string, any>>({ ...(ex.kalkylgrupper || {}) });
  const [nyKg, setNyKg] = useState("");
  const [sim, setSim] = useState<any>(null);
  const body = () => ({ extra: { offert: offert === "" ? null : Number(offert), grupper, kalkylgrupper: kg } });
  const T = q.totals || {};
  return (
    <section className="card">
      <h3>{tr("Extra rabatt (D4 simulera)")}</h3>
      <p className="muted small">{tr("Gäller ovanpå kundens rabattmatris. Den mest specifika gäller: raden, kalkylgruppen, gruppen, hela offerten. Ett negativt tal är ett påslag.")}</p>
      <div className="row" style={{ alignItems: "flex-start", gap: 24 }}>
        <label className="small">{tr("Hela offerten %")}<br /><input className="num" style={{ width: 70 }} value={offert} onChange={(e) => setOffert(e.target.value)} /></label>
        <div className="small"><b>{trf("Per {0}", tr(GRUPPER.find((x) => x[0] === T.gruppering)?.[1] || "grupp"))}</b>
          {Object.keys(T.per_grupp || {}).map((g) => <div key={g}>{g} <input className="num" style={{ width: 60 }} value={grupper[g] ?? ""} onChange={(e) => setGrupper({ ...grupper, [g]: e.target.value === "" ? undefined : e.target.value })} /> %</div>)}</div>
        <div className="small"><b>{tr("Per kalkylgrupp (prefix)")}</b>
          {Object.keys(kg).map((g) => <div key={g}>{g} <input className="num" style={{ width: 60 }} value={kg[g] ?? ""} onChange={(e) => setKg({ ...kg, [g]: e.target.value })} /> %</div>)}
          <div><input placeholder="t.ex. DD12" value={nyKg} onChange={(e) => setNyKg(e.target.value.toUpperCase())} style={{ width: 90 }} />
            <button className="secondary small" disabled={!nyKg} onClick={() => { setKg({ ...kg, [nyKg]: "" }); setNyKg(""); }}>+</button></div></div>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="secondary" onClick={async () => { try { setSim((await api.quoteSimulate(id, body())).totals); } catch (e: any) { onErr(e.message); } }}>{tr("Simulera")}</button>
        <button onClick={() => { save(body()); setSim(null); }}>{tr("Tillämpa")}</button>
        {sim && <span className="small">{tr("Simulerat")}: <b>{kr(sim.ordinarie.total)}</b> ({tr("nu")} {kr(T.ordinarie?.total)}, {tr("skillnad")} {kr(sim.ordinarie.total - (T.ordinarie?.total || 0))})
          {sim.ordinarie.marginal_pct != null ? ` · TG ${num(sim.ordinarie.marginal_pct, 1)} %` : ""}</span>}
      </div>
    </section>
  );
}
