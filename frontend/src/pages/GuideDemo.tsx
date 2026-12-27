import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { t as tr } from "../i18n";
import { DEMO, KANTER, KOLUMNER, NODER } from "./guideDemo";

/* Guidens demo: hela flödet som uppspelning i den riktiga plattformen, och kartan över hur delarna hänger ihop.
 *
 * Uppspelningen öppnar varje kapitel som en riktig sida med exemplet i den, i en ram utan sidopanel. Den går vidare
 * av sig själv efter kapitlets tid, men du kan pausa när som helst och prova själv i ramen: allt i den fungerar som
 * vanligt. Finns en inspelad video av samma tur visas den under Video. */

const VIDEO = "/guide/demo.mp4";

export function DemoPlayer({ start, onChapter }: { start?: string | null; onChapter?: (id: string) => void }) {
  const q = new URLSearchParams(window.location.search);
  const first = Math.max(0, DEMO.findIndex(k => k.id === (start || q.get("kap"))));
  const [i, setI] = useState(first);
  const [play, setPlay] = useState(q.get("demo") === "1");
  const [started, setStarted] = useState(q.get("demo") === "1");
  const [ms, setMs] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [lage, setLage] = useState<"live" | "video">("live");
  const [harVideo, setHarVideo] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const k = DEMO[i];
  const total = DEMO.reduce((s, x) => s + x.sek, 0);
  const before = DEMO.slice(0, i).reduce((s, x) => s + x.sek, 0);

  useEffect(() => { fetch(VIDEO, { headers: { Range: "bytes=0-0" } }).then(r => setHarVideo(r.ok && (r.headers.get("content-type") || "").startsWith("video"))).catch(() => {}); }, []);
  useEffect(() => { if (start == null) return; const n = DEMO.findIndex(x => x.id === start); if (n >= 0) { setI(n); setStarted(true); setPlay(true); } }, [start]);
  useEffect(() => { setMs(0); setLoaded(false); onChapter?.(k.id); }, [i, k.id, onChapter]);

  // kapitlets klocka går när sidan i ramen har laddats och uppspelningen inte är pausad. Den räknar bara tid då
  // sidan svarar: bygger ramen en tung 3D-scen och står stilla en stund, står klockan också stilla.
  useEffect(() => {
    if (!play || !loaded || lage !== "live") return;
    let el = ms, last = performance.now();
    const id = window.setInterval(() => {
      const nu = performance.now(); el += Math.min(250, nu - last); last = nu;
      if (el >= k.sek * 1000) {
        if (i < DEMO.length - 1) setI(i + 1); else { setPlay(false); setMs(k.sek * 1000); }
      } else setMs(el);
    }, 100);
    return () => window.clearInterval(id);
    // ms är avsiktligt utelämnad: klockan startar om från där den stod när den pausades
  }, [play, loaded, i, lage]);

  const go = useCallback((n: number) => { setI(Math.max(0, Math.min(DEMO.length - 1, n))); setStarted(true); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!root.current || !root.current.matches(":hover, :focus-within")) return;
      if (e.key === "ArrowRight") { go(i + 1); e.preventDefault(); }
      else if (e.key === "ArrowLeft") { go(i - 1); e.preventDefault(); }
      else if (e.key === " ") { setPlay(p => !p); setStarted(true); e.preventDefault(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, i]);

  const andel = Math.min(1, ms / (k.sek * 1000));
  const helt = (before + andel * k.sek) / total;
  const full = () => { const el = root.current; if (!el) return; if (document.fullscreenElement) document.exitFullscreen(); else el.requestFullscreen?.(); };

  return (
    <div className={`gd${started ? " on" : ""}`} ref={root} tabIndex={-1}>
      <div className="gd-top">
        <div className="gd-tabs" role="tablist">
          <button role="tab" aria-selected={lage === "live"} className={lage === "live" ? "here" : ""} onClick={() => setLage("live")}>{tr("Interaktiv demo")}</button>
          {harVideo && <button role="tab" aria-selected={lage === "video"} className={lage === "video" ? "here" : ""} onClick={() => { setLage("video"); setPlay(false); }}>{tr("Video")}</button>}
        </div>
        <span className="gd-count">{i + 1} / {DEMO.length} · {tr(k.del)}</span>
        <div className="sp" />
        <Link className="gd-open" to={k.to}>{tr("Öppna på riktigt")} →</Link>
        <button className="gd-ic" onClick={full} title={tr("Helskärm")} aria-label={tr("Helskärm")}>⛶</button>
      </div>

      <div className="gd-body">
        <ol className="gd-chap">
          {DEMO.map((x, n) => (
            <li key={x.id} className={n === i ? "here" : n < i ? "seen" : ""}>
              <button onClick={() => { go(n); setPlay(true); setLage("live"); }}>
                <span className="gd-n">{n + 1}</span>
                <span className="gd-t"><b>{tr(x.title)}</b><small>{tr(x.del)}</small></span>
                {n === i && <span className="gd-bar"><i style={{ width: `${andel * 100}%` }} /></span>}
              </button>
            </li>
          ))}
        </ol>

        <div className="gd-screen">
          {lage === "video" ? (
            <video className="gd-video" src={VIDEO} controls autoPlay playsInline />
          ) : (
            <>
              <div className="gd-chrome"><i /><i /><i /><code>{k.to}</code></div>
              <iframe key={`${i}:${k.to}`} className={`gd-frame${loaded ? " in" : ""}`} src={k.to} title={tr(k.title)}
                onLoad={() => window.setTimeout(() => setLoaded(true), 900)} />
              {!loaded && <div className="gd-loading"><span className="dots"><i /><i /><i /></span>{tr("Öppnar exemplet…")}</div>}
              {started ? (
                <div key={`c${i}`} className={`gd-cap${andel > 0.6 ? " liten" : ""}`}>
                  <div className="gd-capn">{i + 1}</div>
                  <div>
                    <b>{tr(k.title)}</b>
                    <p>{tr(k.text)}</p>
                    <ul>{k.titta.map(t => <li key={t}>{tr(t)}</li>)}</ul>
                  </div>
                </div>
              ) : (
                <button className="gd-poster" onClick={() => { setStarted(true); setPlay(true); }}>
                  <span className="gd-play">▶</span>
                  <b>{tr("Spela upp hela flödet")}</b>
                  <small>{DEMO.length} {tr("kapitel")} · {Math.round(total / 60)} min · {tr("med exempelprojektet")}</small>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {lage === "live" && (
        <div className="gd-ctl">
          <button onClick={() => go(i - 1)} disabled={i === 0} title={tr("Föregående (←)")}>⏮</button>
          <button className="gd-pp" onClick={() => { setPlay(p => !p); setStarted(true); }} title={tr("Spela/pausa (mellanslag)")}>{play ? "❚❚" : "▶"}</button>
          <button onClick={() => go(i + 1)} disabled={i === DEMO.length - 1} title={tr("Nästa (→)")}>⏭</button>
          <div className="gd-prog" onClick={e => {
            const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect(); const at = ((e.clientX - r.left) / r.width) * total;
            let acc = 0; for (let n = 0; n < DEMO.length; n++) { if (at < acc + DEMO[n].sek) { go(n); return; } acc += DEMO[n].sek; }
          }}>
            {DEMO.map((x, n) => <span key={x.id} style={{ flex: x.sek }} className={n < i ? "seen" : n === i ? "here" : ""} />)}
            <i style={{ left: `${helt * 100}%` }} />
          </div>
          <span className="gd-time">{play ? tr("Spelar") : tr("Pausad")} · {tr("pausa och prova själv i rutan")}</span>
        </div>
      )}
    </div>
  );
}

/* Kartan över hela systemet: underlagen till vänster, vad de blir på vägen och vart det tar vägen till höger.
 * Pilarna ritas mellan rutorna där de faktiskt står, och flödar åt det håll datan går. Håll över en ruta för att
 * se vad den hänger ihop med; klicka för att spela upp den delen i demon. */
export function SystemMap({ onPick, aktiv }: { onPick: (demo: string) => void; aktiv?: string | null }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<{ d: string; a: string; b: string }[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hov, setHov] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const draw = () => {
      const base = el.getBoundingClientRect();
      const box = (id: string) => el.querySelector<HTMLElement>(`[data-nod="${id}"]`)?.getBoundingClientRect();
      const out: { d: string; a: string; b: string }[] = [];
      for (const [a, b] of KANTER) {
        const A = box(a), B = box(b);
        if (!A || !B) continue;
        const x1 = A.right - base.left, y1 = A.top + A.height / 2 - base.top;
        const x2 = B.left - base.left, y2 = B.top + B.height / 2 - base.top;
        if (Math.abs(A.left - B.left) < 4) {           // samma kolumn: en båge vid sidan om
          const xs = A.right - base.left, ya = A.bottom - base.top, yb = B.top - base.top;
          const up = ya > yb;
          out.push({ a, b, d: `M ${xs - 14} ${up ? A.top - base.top : ya} C ${xs + 26} ${up ? A.top - base.top - 10 : ya + 10}, ${xs + 26} ${up ? B.bottom - base.top + 10 : yb - 10}, ${xs - 14} ${up ? B.bottom - base.top : yb}` });
        } else {
          const mx = (x1 + x2) / 2;
          out.push({ a, b, d: `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2 - 6} ${y2}` });
        }
      }
      setPaths(out); setSize({ w: base.width, h: base.height });
    };
    draw();
    const ro = new ResizeObserver(draw); ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const nara = (id: string) => KANTER.some(([a, b]) => (a === hov && b === id) || (b === hov && a === id));
  return (
    <div className="smap" ref={wrap} onMouseLeave={() => setHov(null)}>
      <svg className="smap-svg" width={size.w} height={size.h} aria-hidden="true">
        <defs>
          <marker id="smap-pil" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" /></marker>
        </defs>
        {paths.map(p => (
          <path key={p.a + p.b} d={p.d} markerEnd="url(#smap-pil)"
            className={`smap-edge${hov ? (p.a === hov || p.b === hov ? " hot" : " dim") : ""}`} />
        ))}
      </svg>
      {KOLUMNER.map((kol, c) => (
        <div key={kol} className="smap-col">
          <div className="smap-colh"><span>{c + 1}</span>{tr(kol)}</div>
          {NODER.filter(n => n.kol === c).map(n => (
            <button key={n.id} data-nod={n.id} type="button"
              className={`smap-nod ${n.ton || ""}${hov === n.id ? " hov" : ""}${hov && hov !== n.id && !nara(n.id) ? " dim" : ""}${aktiv && aktiv === n.demo ? " akt" : ""}`}
              onMouseEnter={() => setHov(n.id)} onFocus={() => setHov(n.id)} onClick={() => n.demo && onPick(n.demo)}>
              <b>{tr(n.title)}</b><small>{tr(n.sub)}</small>
            </button>
          ))}
        </div>
      ))}
      <div className="smap-band">
        <button type="button" className="smap-nod ai" onClick={() => onPick("agent")}><b>{tr("Agenten")}</b><small>{tr("kan göra allt ovan åt dig, och visar det live")}</small></button>
        <button type="button" className="smap-nod ai" onClick={() => onPick("lar")}><b>{tr("Lär dig VVS")}</b><small>{tr("kurser om VVS, mängdning och plattformen")}</small></button>
      </div>
    </div>
  );
}
