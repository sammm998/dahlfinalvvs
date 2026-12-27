import { useCallback, useEffect, useRef, useState } from "react";
import { t as tr, trf } from "../i18n";
import { Link } from "react-router-dom";
import { api } from "../api";

/* Agenten som egen plats, i hela fönstret.
 *
 * Inte analysens agent bakom en projektväljare: den här börjar tomt. Du drar in en handling i samtalet och
 * frågar. Filen blir en riktig ritning på ditt eget skrivbord - samma motor, samma credits, samma artefakter -
 * så svaret går att öppna i Analys och räkna vidare på, utan att du har lagt upp ett projekt.
 *
 * Formen är den ett samtal har: en spalt i mitten, frågan längst ned, filerna som brickor i rutan där du
 * skriver. Ingen sidopanel att sneglar åt, ingen rubrik som tar halva skärmen - det som står kvar på skärmen
 * är det som sagts.
 *
 * Samma löfte som överallt: modellen väljer vilken fråga som ställs till ritningen, verktygen svarar ur det som
 * lästs, och en siffra utan belägg blir "det står inte i handlingen".
 */

type Fil = {
  id: string; filnamn: string; sidor: number; storlek: number;
  jobb?: { id: string; status: string; steg: string; andel: number } | null;
};
type Verktyg = { namn: string; argument: any; resultat: any };
// ett steg som agenten tar, så som det strömmar in medan den arbetar
type Steg = { typ: string; namn?: string; argument?: any; kort?: string; visa?: string; bild?: string; bildnamn?: string; forslag?: any; fel?: string; ok?: boolean; status?: number; steg?: number };
type Forslag = { metod: string; sokvag: string; fragor?: any; data?: any; klar?: boolean; fel?: string };
type Msg = {
  role: "user" | "agent"; text: string; tools?: Verktyg[]; jobs?: string[]; filer?: Fil[];
  steg?: Steg[]; bilder?: { src: string; namn: string; visa?: string }[]; forslag?: Forslag[]; arbetar?: boolean;
};

// vad ett steg gör, i ord en människa läser
function stegText(s: Steg): string {
  const a = s.argument || {};
  switch (s.namn) {
    case "sok_funktion": return `${tr("Slår upp")}: ${a.ord ?? ""}`;
    case "utfor": return `${a.metod ?? ""} ${a.sokvag ?? ""}`;
    case "visa_sida": return `${tr("Visar")} ${a.sida ?? ""}`;
    case "visa_bild": return tr("Lägger in en bild av bladet");
    case "flytta_fil_till_projekt": return tr("Flyttar filen till projektet");
    case "las_ritning": return tr("Läser ritningen");
    case "mangder": return tr("Hämtar mängderna");
    case "material_pris": return tr("Slår upp i Dahls katalog");
    case "titta_i_filen": return tr("Tittar i filen");
    case "jamfor": return tr("Jämför två blad");
    case "rakna": return tr("Räknar");
    default: return s.namn || "";
  }
}

const START = [
  "Vad är det här för blad?",
  "Läs ritningen och visa mängderna",
  "Skapa ett projekt som heter Exempelhuset och visa det",
  "Lägg upp kunden Exempel Rör & Värme AB i CRM",
  "Visa mina affärer i pipelinen",
  "Vilka rör finns i Dahls katalog?",
];

function kb(n: number) {
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`;
}

function lage(f: Fil) {
  const j = f.jobb;
  if (!j) return { txt: tr("inte läst"), cls: "" };
  if (j.status === "COMPLETED") return { txt: tr("läst"), cls: "ok" };
  if (j.status === "FAILED") return { txt: tr("gick inte att läsa"), cls: "bad" };
  return { txt: trf("läser {0} %", Math.round((j.andel || 0) * 100)), cls: "run" };
}

function Papper() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" />
    </svg>
  );
}

export default function AgentPage() {
  const [files, setFiles] = useState<Fil[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState(() => new URLSearchParams(window.location.search).get("q") || "");   // guiden: /agent?q=…
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [err, setErr] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const drag = useRef(0);
  // livevyn: sidan agenten just arbetar på, öppen bredvid samtalet
  const [live, setLive] = useState<string | null>(null);
  const [liveKey, setLiveKey] = useState(0);
  const bilder = useRef<string[]>([]);
  useEffect(() => () => { bilder.current.forEach((u) => URL.revokeObjectURL(u)); }, []);

  const load = useCallback(async () => {
    try { setFiles((await api.deskFiles()).filer || []); } catch (e: any) { setErr(e.message); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs, busy]);
  useEffect(() => { box.current?.focus(); }, []);

  // en läsning tar en stund; så länge någon fil läser frågar sidan om läget, sedan slutar den
  useEffect(() => {
    const reading = files.some((f) => f.jobb && (f.jobb.status === "QUEUED" || f.jobb.status === "RUNNING"));
    if (!reading) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [files, load]);

  // rutan växer med texten, upp till en dryg halv skärm
  const grow = () => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  };
  useEffect(grow, [text]);

  const take = async (list: FileList | File[]) => {
    const arr = Array.from(list).filter((f) => f.name.toLowerCase().endsWith(".pdf"));
    if (!arr.length) { setErr(tr("Agenten läser PDF. Spara om filen som PDF och släpp den igen.")); return; }
    setErr("");
    for (const f of arr) {
      try {
        const up = await api.deskUpload(f);
        setFiles((x) => [...x, up]);
      } catch (e: any) { setErr(e?.message || tr("filen kunde inte tas emot")); }
    }
    box.current?.focus();
  };

  // ändrar det sista agentsvaret i samtalet
  const patchLast = (fn: (m: Msg) => Msg) => setMsgs((ms) => {
    const i = ms.length - 1;
    if (i < 0 || ms[i].role !== "agent") return ms;
    const c = ms.slice(); c[i] = fn(ms[i]); return c;
  });

  const showImage = async (path: string, namn: string, visa?: string) => {
    try {
      const src = await api.authedBlob(path);
      bilder.current.push(src);
      patchLast((m) => ({ ...m, bilder: [...(m.bilder || []), { src, namn, visa }] }));
    } catch { /* en bild som inte gick att hämta stoppar inte svaret */ }
  };

  const send = async (q: string) => {
    const fraga = q.trim();
    if (!fraga || busy) return;
    setText(""); setErr("");
    // vad som sagts tidigare, i modellens egna ord: roll och text. Sidan skickar det den vet; servern läser
    // bara det som går att läsa, så en tom rad fäller aldrig svaret.
    const historik = msgs.slice(-8).map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.text }));
    const bifogade = files;
    setMsgs((m) => [...m, { role: "user", text: fraga, filer: bifogade }, { role: "agent", text: "", steg: [], arbetar: true }]);
    setBusy(true);
    let klar = false;
    try {
      await api.deskAskStream({ fraga, filer: files.map((f) => f.id), historik }, (ev: any) => {
        if (ev.typ === "tanker") patchLast((m) => ({ ...m, steg: [...(m.steg || []).filter((x) => x.typ !== "tanker"), ev] }));
        else if (ev.typ === "startar") patchLast((m) => ({ ...m, steg: [...(m.steg || []).filter((x) => x.typ !== "tanker"), ev] }));
        else if (ev.typ === "verktyg") {
          patchLast((m) => {
            const st = (m.steg || []).slice();
            const k = st.map((x) => x.typ === "startar" && x.namn === ev.namn && JSON.stringify(x.argument) === JSON.stringify(ev.argument)).lastIndexOf(true);
            if (k >= 0) st[k] = ev; else st.push(ev);
            return { ...m, steg: st };
          });
          if (ev.visa) { setLive(ev.visa); setLiveKey((n) => n + 1); }
          if (ev.bild) showImage(ev.bild, ev.bildnamn || tr("ritningsblad"), ev.visa);
        } else if (ev.typ === "klart") {
          klar = true;
          patchLast((m) => ({ ...m, arbetar: false, text: ev.svar || tr("(inget svar)"), tools: ev.verktyg ?? [],
                              jobs: ev.startade_lasningar ?? [], forslag: ev.forslag ?? [],
                              steg: (m.steg || []).filter((x) => x.typ !== "tanker") }));
          if (ev.filer) setFiles(ev.filer);
        } else if (ev.typ === "fel") { setErr(ev.fel || tr("agenten kunde inte svara")); }
      });
    } catch (e: any) {
      setErr(e?.message || tr("agenten kunde inte svara"));
    } finally {
      if (!klar) patchLast((m) => ({ ...m, arbetar: false, text: m.text || tr("(inget svar)") }));
      setBusy(false); box.current?.focus();
    }
  };

  // en borttagning som agenten föreslog: användaren utför den själv, med sin egen inloggning
  const doProposal = async (mi: number, fi: number) => {
    const f = msgs[mi]?.forslag?.[fi];
    if (!f) return;
    const qs = f.fragor && Object.keys(f.fragor).length ? "?" + new URLSearchParams(f.fragor).toString() : "";
    let res: Partial<Forslag>;
    try { await api.agentDo(f.metod, f.sokvag + qs, f.metod === "DELETE" ? undefined : f.data ?? {}); res = { klar: true }; setLiveKey((n) => n + 1); }
    catch (e: any) { res = { fel: e?.message || "fel" }; }
    setMsgs((ms) => ms.map((m, i) => i !== mi ? m : { ...m, forslag: (m.forslag || []).map((x, j) => j === fi ? { ...x, ...res } : x) }));
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); }
  };

  const laste = files.filter((f) => f.jobb?.status === "COMPLETED");
  const tomt = !msgs.length;

  return (
    <div className={`desk${live ? " withlive" : ""}`}
      onDragEnter={(e) => { e.preventDefault(); drag.current++; setOver(true); }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => { drag.current = Math.max(0, drag.current - 1); if (!drag.current) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); drag.current = 0; setOver(false); take(e.dataTransfer.files); }}>

      <header className="deskbar">
        <span className="org">{tr("Agenten")}</span>
        <span className="muted small">{tr("fristående · läser med samma motor som analysen")}</span>
        <div className="sp" />
        {!live && !tomt && (
          <button className="ghost small" onClick={() => setLive("/start")}>{tr("Visa livevyn")}</button>
        )}
        {(!!files.length || !tomt) && (
          <button className="ghost small" onClick={() => { setMsgs([]); setLive(null); }} disabled={busy || tomt}>{tr("Nytt samtal")}</button>
        )}
      </header>

      {live && (
        <section className="desklive" aria-label={tr("Livevy")}>
          <div className="livebar">
            <span className={`livedot${busy ? " on" : ""}`} />
            <b>{busy ? tr("Agenten arbetar") : tr("Livevy")}</b>
            <code className="liveurl" title={live}>{live}</code>
            <div className="sp" />
            <button className="ghost small" onClick={() => setLiveKey((n) => n + 1)} title={tr("Ladda om")}>↻</button>
            <a className="ghost small btnlike" href={live} target="_blank" rel="noreferrer">{tr("Öppna")}</a>
            <button className="ghost small" onClick={() => setLive(null)} title={tr("Stäng livevyn")}>×</button>
          </div>
          <iframe key={`${live}#${liveKey}`} src={live} title={tr("Livevy")} className="liveframe" />
        </section>
      )}

      <div className="deskthread">
        <div className="deskcol">
          {tomt && (
            <div className="deskhello">
              <h1>{tr("Vad ska vi göra?")}</h1>
              <p className="lead">
                {tr("Be agenten om vad som helst du själv kan göra i systemet: läsa och mängda ritningar, skapa projekt, arbeta i CAD, lägga upp kunder och affärer i CRM, söka i Dahls katalog. Du ser varje steg medan den arbetar, och sidan den arbetar på öppnas live bredvid samtalet. Borttagningar godkänner du själv.")}
              </p>
              <div className="deskstart">
                {START.map((s) => <button key={s} className="chip" onClick={() => send(tr(s))}>{tr(s)}</button>)}
              </div>
            </div>
          )}

          {msgs.map((m, i) => (
            <div key={i} className={`turn ${m.role}`}>
              {m.role === "user" ? (
                <div className="said">
                  {!!m.filer?.length && (
                    <div className="saidfiles">
                      {m.filer.map((f) => <span key={f.id} className="filechip small"><Papper /> {f.filnamn}</span>)}
                    </div>
                  )}
                  <div className="txt">{m.text}</div>
                </div>
              ) : (
                <div className="answered">
                  {!!m.steg?.length && (
                    <ol className={`livesteps${m.arbetar ? " on" : ""}`}>
                      {m.steg.map((st, k) => (
                        <li key={k} className={st.typ === "verktyg" ? (st.forslag ? "ask" : st.fel || st.ok === false ? "bad" : "done") : "run"}>
                          <span className="ic" />
                          <span className="what">{st.typ === "tanker" ? tr("Tänker…") : stegText(st)}</span>
                          {st.typ === "verktyg" && st.fel && <span className="kort">{st.fel}</span>}
                          {st.typ === "verktyg" && st.visa && (
                            <button className="linky small" onClick={() => { setLive(st.visa!); setLiveKey((n) => n + 1); }}>{tr("visa")}</button>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                  {m.arbetar && !m.text && <span className="dots"><i /><i /><i /></span>}
                  <div className="txt">{m.text}</div>
                  {!!m.bilder?.length && (
                    <div className="deskimgs">
                      {m.bilder.map((b, k) => (
                        <figure key={k} onClick={() => b.visa && setLive(b.visa)}>
                          <img src={b.src} alt={b.namn} />
                          <figcaption className="small muted">{b.namn}</figcaption>
                        </figure>
                      ))}
                    </div>
                  )}
                  {!!m.forslag?.length && m.forslag.map((f, k) => (
                    <div key={k} className="deskconfirm">
                      <span>{f.metod === "DELETE" ? tr("Agenten föreslår att ta bort") : tr("Agenten vill göra det här, men du bestämmer:")} <code>{f.metod} {f.sokvag}</code></span>
                      {f.data && Object.keys(f.data).length > 0 && <code className="small">{JSON.stringify(f.data).slice(0, 160)}</code>}
                      {f.klar ? <b className="ok">{tr("Utfört")}</b>
                        : <button className="danger small" onClick={() => doProposal(i, k)}>{tr("Utför")}</button>}
                      {f.fel && <span className="error small">{f.fel}</span>}
                    </div>
                  ))}
                  {!!m.jobs?.length && (
                    <p className="small muted">{tr("Läsningen är startad. Filen säger till här nedanför när den är klar.")}</p>
                  )}
                  {!!m.tools?.length && (
                    <details className="tools">
                      <summary>{m.tools.length === 1 ? tr("1 verktygsanrop") : trf("{0} verktygsanrop", m.tools.length)}</summary>
                      {m.tools.map((t, k) => (
                        <pre key={k} className="tool"><b>{t.namn}</b>({JSON.stringify(t.argument)}){"\n"}
                          {JSON.stringify(t.resultat, null, 1).slice(0, 1400)}</pre>
                      ))}
                    </details>
                  )}
                </div>
              )}
            </div>
          ))}

          <div ref={end} />
        </div>
      </div>

      <div className="deskfoot">
        <div className="deskcol">
          {err && <p className="error small">{err}</p>}
          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(text); }}>
            {!!files.length && (
              <div className="attached">
                {files.map((f) => {
                  const l = lage(f);
                  return (
                    <span key={f.id} className={`filechip ${l.cls}`} title={`${trf("{0} sid", f.sidor)} · ${kb(f.storlek)}`}>
                      <Papper />
                      <span className="nm">{f.filnamn}</span>
                      <span className="st">{l.txt}</span>
                      {f.jobb?.status === "COMPLETED" && <Link to={`/jobs/${f.jobb.id}`} className="op">{tr("öppna")}</Link>}
                    </span>
                  );
                })}
              </div>
            )}
            <div className="row">
              <button type="button" className="round" title={tr("Bifoga PDF")} onClick={() => pick.current?.click()} disabled={busy}>+</button>
              <textarea ref={box} rows={1} value={text} placeholder={tr("Be agenten göra något…")}
                        onChange={(e) => setText(e.target.value)} onKeyDown={onKey} disabled={busy} />
              <button type="submit" className="round send" disabled={busy || !text.trim()} title={tr("Fråga")}>↑</button>
            </div>
          </form>
          <p className="deskhint small muted">
            {laste.length > 1
              ? <>{tr("Enter skickar, Shift+Enter ny rad. Du kan be den")} <button className="linky" onClick={() => send(trf("Jämför {0} med {1}", laste[0].filnamn, laste[1].filnamn))}>{tr("jämföra två blad")}</button>.</>
              : <>{tr("Enter skickar, Shift+Enter ny rad. Agentens svar tas ur den gemensamma AI-budgeten.")}</>}
          </p>
        </div>
      </div>

      <input ref={pick} type="file" accept="application/pdf" multiple hidden
             onChange={(e) => { if (e.target.files) take(e.target.files); e.currentTarget.value = ""; }} />

      {over && <div className="deskdrop"><div>{tr("Släpp ritningen här")}</div></div>}
    </div>
  );
}
