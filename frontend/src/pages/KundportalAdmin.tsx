/* Kundportalen sedd från vår sida: bjud in kundens personer, dela projekt, berätta var projektet står och svara på
 * kundens meddelanden. Allt kunden ser i portalen ställs in här. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { t as tr, trf, locale } from "../i18n";
import { getToken } from "../api";

// personalens anrop: med personalens inloggning, JSON in och ut, och serverns felmeddelande när något nekas
async function agentDo(method: string, path: string, data?: any): Promise<any> {
  const r = await fetch(path, { method, body: data != null ? JSON.stringify(data) : undefined,
    headers: { Authorization: `Bearer ${getToken()}`, ...(data != null ? { "Content-Type": "application/json" } : {}) } });
  if (!r.ok) {
    let msg = `${r.status}`;
    try { const j = await r.json(); if (typeof j.detail === "string") msg = j.detail; } catch { /* ingen JSON */ }
    throw new Error(msg);
  }
  return r.json();
}

const mb = (n: number) => `${Math.max(0.1, n / 1048576).toLocaleString(locale(), { maximumFractionDigits: 1 })} MB`;

/* Byggnaden i 3D: kunden ser den i projektet och flyger in över den när offerten öppnas. Modellen görs i
 * 3D-modellen (knappen Till kunden), eller laddas upp här som en färdig .glb. */
function Modell3D({ p, onAndrad }: { p: any; onAndrad: () => void }) {
  const [busy, setBusy] = useState(false); const [fel, setFel] = useState("");
  const ladda = async (f: File | undefined) => {
    if (!f) return; setBusy(true); setFel("");
    try {
      const fd = new FormData(); fd.append("file", f, f.name);
      const r = await fetch(`/api/kundportal/projects/${p.id}/modell`, { method: "POST", body: fd, headers: { Authorization: `Bearer ${getToken()}` } });
      if (!r.ok) { let m = `${r.status}`; try { const j = await r.json(); if (typeof j.detail === "string") m = j.detail; } catch { /* */ } throw new Error(m); }
      onAndrad();
    } catch (e: any) { setFel(e.message); } finally { setBusy(false); }
  };
  const tabort = async () => {
    if (!window.confirm(tr("Ta bort 3D-modellen? Kunden ser den inte längre."))) return;
    await agentDo("DELETE", `/api/kundportal/projects/${p.id}/modell`); onAndrad();
  };
  return (
    <div className="kpa-modell">
      <div><b>{tr("Byggnaden i 3D")}</b>
        <span className="muted small">{p.modell ? trf("{0} · {1} · upplagd {2}", p.modell.namn, mb(p.modell.bytes), sedan(p.modell.at))
          : tr("Ingen modell ännu. Öppna 3D-modellen, ladda IFC-filerna, visa det kunden ska se och tryck Till kunden – eller ladda upp en .glb här.")}</span></div>
      <div className="kpa-knappar">
        <Link className="kpa-lankknapp" to="/portal#ifc3d">{tr("Öppna 3D-modellen")}</Link>
        <label className="kpa-lankknapp">{busy ? tr("Laddar upp…") : p.modell ? tr("Byt modell (.glb)") : tr("Ladda upp .glb")}
          <input type="file" accept=".glb,model/gltf-binary" hidden disabled={busy} onChange={(e) => { ladda(e.target.files?.[0]); e.target.value = ""; }} /></label>
        {p.modell && <button className="ghost small" onClick={tabort}>{tr("Ta bort modellen")}</button>}
      </div>
      {fel && <span className="kpa-st fel">{fel}</span>}
    </div>
  );
}

/* Länken till en skickad offert: kunden loggar in och kommer direkt till offerten, med byggnaden först. */
function Offertlankar({ p }: { p: any }) {
  const [kopierad, setKopierad] = useState("");
  if (!p.offerter.length) return null;
  const kopiera = async (id: string) => {
    const url = `${window.location.origin}/kund/offert/${id}`;
    try { await navigator.clipboard.writeText(url); setKopierad(id); setTimeout(() => setKopierad(""), 1800); } catch { window.prompt(tr("Kopiera länken"), url); }
  };
  return (
    <div className="kpa-offlankar">
      {p.offerter.map((o: any) => (
        <div key={o.id} className="kpa-rad"><span><b>{o.titel}</b> <span className="muted small">{tr(o.status)}</span></span>
          <button className="ghost small" onClick={() => kopiera(o.id)}>{kopierad === o.id ? tr("Kopierad") : tr("Kopiera offertlänk")}</button></div>
      ))}
    </div>
  );
}

const sedan = (s?: string | null) => (s ? new Date(s).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

export default function KundportalAdmin() {
  const [kunder, setKunder] = useState<any[] | null>(null);
  const [sok, setSok] = useState("");
  const [vald, setVald] = useState<string | null>(() => new URLSearchParams(window.location.search).get("kund"));
  const [fel, setFel] = useState("");
  const laddaKunder = useCallback(() => agentDo("GET", "/api/kundportal/customers").then((r: any) => setKunder(r.kunder), (e: any) => setFel(e.message)), []);
  useEffect(() => { laddaKunder(); }, [laddaKunder]);
  const lista = useMemo(() => (kunder || []).filter((k) => !sok || k.namn.toLowerCase().includes(sok.toLowerCase())), [kunder, sok]);
  return (
    <main className="kpa">
      <p className="crumb"><Link to="/portal#crm-kunder">CRM</Link> {tr("/ Kundportal")}</p>
      <div className="head">
        <div>
          <h1>{tr("Kundportal")}</h1>
          <p className="lead">{tr("Ge kunden en egen inloggning där de följer sina projekt: var projektet står, nästa steg, ritningar, offerter att godkänna, leveranser och meddelanden med er. Bjud in med en länk, dela projekten och håll statusen uppdaterad här.")}</p>
        </div>
        <div className="row"><a className="button" href="/kund" target="_blank" rel="noreferrer">{tr("Öppna kundportalen")} ↗</a></div>
      </div>
      {fel && <p className="error">{fel}</p>}
      <div className="kpa-grid">
        <aside className="kpa-kunder">
          <input placeholder={tr("Sök kund…")} value={sok} onChange={(e) => setSok(e.target.value)} />
          {!kunder && <p className="muted">{tr("Laddar…")}</p>}
          {kunder && lista.length === 0 && <p className="muted small">{tr("Inga kunder. Lägg upp kunden i CRM först.")}</p>}
          {lista.map((k) => (
            <button key={k.id} className={`kpa-kund${vald === k.id ? " on" : ""}`} onClick={() => setVald(k.id)}>
              <b>{k.namn}</b>
              <span className="muted small">{[k.ort, k.konton === 1 ? tr("1 inloggning") : k.konton ? trf("{0} inloggningar", k.konton) : tr("ingen inloggning"), k.projekt === 1 ? tr("1 projekt") : k.projekt ? trf("{0} projekt", k.projekt) : ""].filter(Boolean).join(" · ")}</span>
              {k.olasta > 0 && <i className="kpa-ny">{k.olasta}</i>}
            </button>
          ))}
        </aside>
        <section className="kpa-detalj">
          {!vald && <div className="kpa-tom"><b>{tr("Välj en kund")}</b><p className="muted">{tr("Till vänster finns kunderna i CRM. Välj en för att bjuda in och dela projekt.")}</p></div>}
          {vald && <Kund id={vald} onAndrad={laddaKunder} />}
        </section>
      </div>
    </main>
  );
}

function Kund({ id, onAndrad }: { id: string; onAndrad: () => void }) {
  const [k, setK] = useState<any>(null); const [fel, setFel] = useState("");
  const ladda = useCallback(() => agentDo("GET", `/api/kundportal/customers/${id}`).then(setK, (e: any) => setFel(e.message)), [id]);
  useEffect(() => { setK(null); ladda(); }, [ladda]);
  if (fel) return <p className="error">{fel}</p>;
  if (!k) return <p className="muted">{tr("Laddar…")}</p>;
  const klar = () => { ladda(); onAndrad(); };
  return (
    <>
      <h2 className="kpa-namn">{k.kund.namn}{k.kund.ort && <span className="muted"> · {k.kund.ort}</span>}</h2>
      <Inloggningar k={k} onAndrad={klar} />
      <Projekten k={k} onAndrad={klar} />
      <Samtal k={k} onAndrad={klar} />
    </>
  );
}

function Inloggningar({ k, onAndrad }: { k: any; onAndrad: () => void }) {
  const [email, setEmail] = useState(""); const [namn, setNamn] = useState(""); const [kontakt, setKontakt] = useState("");
  const [lank, setLank] = useState<{ url: string; email: string; namn: string } | null>(null);
  const [fel, setFel] = useState(""); const [kopierad, setKopierad] = useState(false);
  const visa = (r: any) => { setLank({ url: window.location.origin + r.lank, email: r.konto.email, namn: r.konto.namn }); setKopierad(false); };
  const bjud = async (e: React.FormEvent) => {
    e.preventDefault(); setFel("");
    try { visa(await agentDo("POST", `/api/kundportal/customers/${k.kund.id}/accounts`, { email, namn, contact_id: kontakt })); setEmail(""); setNamn(""); setKontakt(""); onAndrad(); }
    catch (x: any) { setFel(x.message); }
  };
  const ny = async (aid: string) => { try { visa(await agentDo("POST", `/api/kundportal/accounts/${aid}/invite`)); onAndrad(); } catch (x: any) { setFel(x.message); } };
  const sparra = async (a: any) => { try { await agentDo("PATCH", `/api/kundportal/accounts/${a.id}`, { aktiv: !a.aktiv }); onAndrad(); } catch (x: any) { setFel(x.message); } };
  const kopiera = async () => { if (!lank) return; try { await navigator.clipboard.writeText(lank.url); setKopierad(true); } catch { setKopierad(false); } };
  const mail = lank ? `mailto:${encodeURIComponent(lank.email)}?subject=${encodeURIComponent(tr("Din inloggning till kundportalen"))}&body=${encodeURIComponent(
    trf("Hej{0}!\n\nHär är din personliga länk till vår kundportal. Där ser du hur dina projekt går, nästa steg, ritningar, offerter och leveranser, och kan skriva till oss direkt.\n\n{1}\n\nLänken gäller i 14 dagar. Du väljer ett eget lösenord första gången.\n\nVänliga hälsningar", lank.namn ? " " + lank.namn.split(" ")[0] : "", lank.url))}` : "";
  return (
    <section className="kpa-sek">
      <div className="kpa-sek-huvud"><h3>{tr("Inloggningar")}</h3><span className="muted small">{tr("Varje person hos kunden får en egen inloggning.")}</span></div>
      {k.konton.length > 0 && (
        <div className="tablewrap"><table className="qty">
          <thead><tr><th>{tr("Namn")}</th><th>{tr("E-post")}</th><th>{tr("Status")}</th><th /></tr></thead>
          <tbody>{k.konton.map((a: any) => (
            <tr key={a.id}>
              <td>{a.namn || "–"}</td><td>{a.email}</td>
              <td>{!a.aktiv ? <span className="kpa-st av">{tr("Spärrad")}</span> : a.har_loggat_in
                ? <span className="kpa-st pa">{a.senast_inloggad ? trf("Aktiv · senast {0}", sedan(a.senast_inloggad)) : tr("Aktiv")}</span>
                : <span className="kpa-st vantar">{a.inbjudan_till ? trf("Inbjuden · länken gäller till {0}", sedan(a.inbjudan_till)) : tr("Inbjudan har gått ut")}</span>}</td>
              <td className="kpa-knappar">
                <button className="ghost small" onClick={() => ny(a.id)}>{a.har_loggat_in ? tr("Ny inloggningslänk") : tr("Ny länk")}</button>
                <button className="ghost small" onClick={() => sparra(a)}>{a.aktiv ? tr("Spärra") : tr("Aktivera")}</button>
              </td>
            </tr>))}</tbody>
        </table></div>
      )}
      <form className="kpa-form" onSubmit={bjud}>
        {k.kontakter.length > 0 && (
          <select value={kontakt} onChange={(e) => { const c = k.kontakter.find((x: any) => x.id === e.target.value); setKontakt(e.target.value); if (c) { setNamn(c.namn); setEmail(c.email); } }}>
            <option value="">{tr("Välj en kontakt…")}</option>
            {k.kontakter.map((c: any) => <option key={c.id} value={c.id}>{c.namn}{c.email ? ` · ${c.email}` : ""}</option>)}
          </select>
        )}
        <input placeholder={tr("Namn")} value={namn} onChange={(e) => setNamn(e.target.value)} />
        <input type="email" placeholder={tr("E-post")} value={email} onChange={(e) => setEmail(e.target.value)} required />
        <button>{tr("Skapa inbjudan")}</button>
      </form>
      {fel && <p className="error">{fel}</p>}
      {lank && (
        <div className="kpa-lank">
          <div><b>{trf("Länken till {0}", lank.email)}</b><span className="muted small">{tr("Visas bara nu. Den gäller i 14 dagar och fungerar en gång.")}</span></div>
          <code>{lank.url}</code>
          <div className="kpa-knappar">
            <button onClick={kopiera}>{kopierad ? tr("Kopierad ✓") : tr("Kopiera länken")}</button>
            <a className="button ghost" href={mail}>{tr("Öppna i e-post")}</a>
          </div>
        </div>
      )}
    </section>
  );
}

function Projekten({ k, onAndrad }: { k: any; onAndrad: () => void }) {
  const [title, setTitle] = useState(""); const [pid, setPid] = useState(""); const [did, setDid] = useState(""); const [fel, setFel] = useState("");
  const dela = async (e: React.FormEvent) => {
    e.preventDefault(); setFel("");
    try { await agentDo("POST", `/api/kundportal/customers/${k.kund.id}/projects`, { title, project_id: pid || null, deal_id: did || null }); setTitle(""); setPid(""); setDid(""); onAndrad(); }
    catch (x: any) { setFel(x.message); }
  };
  return (
    <section className="kpa-sek">
      <div className="kpa-sek-huvud"><h3>{tr("Projekt i portalen")}</h3><span className="muted small">{tr("Koppla projektet för ritningarna och affären för offerter och leveranser.")}</span></div>
      {k.projekt.map((p: any) => <ProjektRad key={p.id} p={p} faser={k.faser} onAndrad={onAndrad} />)}
      <form className="kpa-form" onSubmit={dela}>
        <input placeholder={tr("Namn som kunden ser")} value={title} onChange={(e) => setTitle(e.target.value)} required />
        <select value={pid} onChange={(e) => { setPid(e.target.value); const p = k.mina_projekt.find((x: any) => x.id === e.target.value); if (p && !title) setTitle(p.namn); }}>
          <option value="">{tr("Projekt (ritningar)…")}</option>
          {k.mina_projekt.map((p: any) => <option key={p.id} value={p.id}>{p.namn}</option>)}
        </select>
        <select value={did} onChange={(e) => { setDid(e.target.value); const d = k.affarer.find((x: any) => x.id === e.target.value); if (d && !title) setTitle(d.titel); }}>
          <option value="">{tr("Affär (offerter, leveranser)…")}</option>
          {k.affarer.map((d: any) => <option key={d.id} value={d.id}>{d.titel} · {d.steg}</option>)}
        </select>
        <button>{tr("Dela med kunden")}</button>
      </form>
      {fel && <p className="error">{fel}</p>}
    </section>
  );
}

function ProjektRad({ p, faser, onAndrad }: { p: any; faser: string[]; onAndrad: () => void }) {
  const [f, setF] = useState({ phase: p.phase, progress: p.progress, next_step: p.next_step || "", eta: p.eta || "", show_drawings: p.show_drawings });
  const [upd, setUpd] = useState(""); const [kind, setKind] = useState("uppdatering"); const [msg, setMsg] = useState(""); const [open, setOpen] = useState(false);
  const spara = async () => {
    await agentDo("PATCH", `/api/kundportal/projects/${p.id}`, { ...f, eta: f.eta || null, clear_eta: !f.eta });
    setMsg(tr("Sparat")); setTimeout(() => setMsg(""), 1800); onAndrad();
  };
  const posta = async () => {
    if (!upd.trim()) return;
    await agentDo("POST", `/api/kundportal/projects/${p.id}/updates`, { text: upd, kind }); setUpd(""); onAndrad();
  };
  const tabort = async () => {
    if (!window.confirm(trf("Ta bort {0} ur kundportalen? Kunden ser det inte längre.", p.title))) return;
    await agentDo("DELETE", `/api/kundportal/projects/${p.id}`); onAndrad();
  };
  return (
    <div className="kpa-proj">
      <div className="kpa-proj-huvud" onClick={() => setOpen(!open)}>
        <div><b>{p.title}</b><span className="muted small">{[tr(p.fas), `${p.progress} %`, p.offerter.length === 1 ? tr("1 offert") : p.offerter.length ? trf("{0} offerter", p.offerter.length) : "", p.ritningslista.length === 1 ? tr("1 ritning") : p.ritningslista.length ? trf("{0} ritningar", p.ritningslista.length) : "", p.modell ? tr("3D") : ""].filter(Boolean).join(" · ")}</span></div>
        <div className="kpa-mini"><i style={{ width: `${p.progress}%` }} /></div>
        <span className="muted">{open ? "▴" : "▾"}</span>
      </div>
      {open && (
        <div className="kpa-proj-in">
          <div className="kpa-faser">{faser.map((x, i) => (
            <button key={x} type="button" className={i === f.phase ? "on" : i < f.phase ? "klar" : ""} onClick={() => setF({ ...f, phase: i })}>{i + 1}. {tr(x)}</button>
          ))}</div>
          <label className="kpa-rad">{tr("Hur långt")} <input type="range" min={0} max={100} step={5} value={f.progress} onChange={(e) => setF({ ...f, progress: +e.target.value })} /> <b>{f.progress} %</b></label>
          <label className="kpa-rad">{tr("Nästa steg")} <input value={f.next_step} maxLength={500} onChange={(e) => setF({ ...f, next_step: e.target.value })} placeholder={tr("Till exempel: Vi skickar offerten på fredag")} /></label>
          <label className="kpa-rad">{tr("Beräknas klart")} <input type="date" value={f.eta} onChange={(e) => setF({ ...f, eta: e.target.value })} />
            <span className="kpa-check"><input type="checkbox" checked={f.show_drawings} onChange={(e) => setF({ ...f, show_drawings: e.target.checked })} /> {tr("Visa ritningarna")}</span></label>
          <div className="kpa-knappar"><button onClick={spara}>{tr("Spara status")}</button>{msg && <span className="kpa-st pa">{msg}</span>}
            <button className="ghost small" onClick={tabort} style={{ marginLeft: "auto" }}>{tr("Ta bort ur portalen")}</button></div>
          <div className="kpa-upd">
            <textarea rows={2} value={upd} onChange={(e) => setUpd(e.target.value)} placeholder={tr("Skriv en uppdatering som kunden ser i tidslinjen…")} />
            <select value={kind} onChange={(e) => setKind(e.target.value)}><option value="uppdatering">{tr("Uppdatering")}</option><option value="milstolpe">{tr("Milstolpe")}</option></select>
            <button onClick={posta} disabled={!upd.trim()}>{tr("Publicera")}</button>
          </div>
          <Modell3D p={p} onAndrad={onAndrad} />
          <Offertlankar p={p} />
          {p.uppdateringar.length > 0 && (
            <ol className="kpa-tl">{p.uppdateringar.slice(0, 6).map((u: any) => <li key={u.id} className={u.kind}><span className="muted small">{sedan(u.at)} · {u.av}</span> {u.text}</li>)}</ol>
          )}
        </div>
      )}
    </div>
  );
}

function Samtal({ k, onAndrad }: { k: any; onAndrad: () => void }) {
  const [text, setText] = useState("");
  const skicka = async (e: React.FormEvent) => {
    e.preventDefault(); if (!text.trim()) return;
    await agentDo("POST", `/api/kundportal/customers/${k.kund.id}/messages`, { text }); setText(""); onAndrad();
  };
  const namn = (id: string | null) => k.projekt.find((p: any) => p.id === id)?.title;
  return (
    <section className="kpa-sek">
      <div className="kpa-sek-huvud"><h3>{tr("Meddelanden")}</h3><span className="muted small">{tr("Det kunden skriver i portalen hamnar här. Ditt svar syns direkt hos kunden.")}</span></div>
      <div className="kpa-chatt">
        {k.meddelanden.length === 0 && <p className="muted small">{tr("Inga meddelanden ännu.")}</p>}
        {k.meddelanden.map((m: any) => (
          <div key={m.id} className={`kpa-bubbla ${m.fran_kund ? "kund" : "vi"}`}>
            <span className="muted small">{m.av} · {sedan(m.at)}{namn(m.kp_project_id) ? ` · ${namn(m.kp_project_id)}` : ""}</span>
            <p>{m.text}</p>
          </div>
        ))}
      </div>
      <form className="kpa-form" onSubmit={skicka}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={tr("Svara kunden…")} style={{ flex: 1 }} />
        <button disabled={!text.trim()}>{tr("Skicka")}</button>
      </form>
    </section>
  );
}

