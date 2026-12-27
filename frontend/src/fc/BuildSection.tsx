/* Bygget: en hög sektion där en fäst 3D-byggplats bygger huset från grund till tak medan besökaren skrollar. */
import { useEffect, useRef, useState } from "react";
import { t as tr, locale } from "../i18n";
import { STAGES, clamp01, stageIndex } from "./bygget/timeline";
import type { BuildScene } from "./bygget/scene";

const EN_NAMN: Record<string, string> = { "01": "Groundwork", "02": "Foundation", "03": "Walls", "04": "Trusses", "05": "Roof", "06": "Finished house" };

export default function BuildSection() {
  const section = useRef<HTMLElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const progress = useRef(0);
  const scene = useRef<BuildScene | null>(null);
  const [stage, setStage] = useState(0);
  const [near, setNear] = useState(false);
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);

  // Förloppet ur skrollningen, och om sektionen är nära nog att scenen ska laddas och spelas.
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const p = clamp01(-r.top / Math.max(1, r.height - window.innerHeight));
      progress.current = p;
      bar.current?.style.setProperty("transform", `scaleX(${p.toFixed(4)})`);
      setStage(stageIndex(p));
    };
    const io = new IntersectionObserver((es) => {
      const vis = es.some((e) => e.isIntersecting);
      scene.current?.setActive(vis);
      if (vis) setNear(true);
    }, { rootMargin: "60% 0px" });
    io.observe(el);
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => { io.disconnect(); window.removeEventListener("scroll", measure); window.removeEventListener("resize", measure); };
  }, []);

  // Scenen laddas först när sektionen närmar sig, så startsidan öppnar lika snabbt som förut.
  useEffect(() => {
    if (!near || !host.current) return;
    let gone = false;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const prefer = () => scene.current?.setStill(motion.matches);
    import("./bygget/scene").then(({ createBuildScene }) => {
      if (gone || !host.current) return;
      try {
        scene.current = createBuildScene(host.current, { progress: () => progress.current, still: motion.matches, onReady: () => setReady(true) });
        scene.current.setActive(true);
      } catch { setBroken(true); }
    }, () => setBroken(true));
    motion.addEventListener("change", prefer);
    return () => { gone = true; motion.removeEventListener("change", prefer); scene.current?.dispose(); scene.current = null; };
  }, [near]);

  const cur = STAGES[stage];
  // "Grund" och "Tak" har redan andra engelska betydelser i ordboken, så stegens namn översätts här.
  const en = locale().startsWith("en");
  const namn = (nr: string, sv: string) => (en ? EN_NAMN[nr] ?? sv : sv);
  return (
    <section ref={section} className="fc-bygg" id="bygget" aria-label={tr("Bygget steg för steg")}>
      <div className="fc-bygg-pin">
        <div ref={host} className="fc-bygg-canvas" role="img" data-ready={ready ? "" : undefined}
          aria-label={tr("3D-animation av en byggplats där ett hus byggs från grund till tak medan du skrollar")} />
        <div className="fc-bygg-shade" />
        {!ready && <p className="fc-label fc-bygg-laddar">{broken ? tr("3D-vyn kan inte visas i den här webbläsaren.") : tr("Laddar byggplatsen …")}</p>}
        <div className="fc-bygg-in">
          <div className="fc-bygg-top">
            <p className="fc-label fc-bygg-kicker"><span />{tr("Bygget / Skrolla för att bygga")}</p>
            <h2 className="fc-bygg-h">{tr("Från grund")}<br /><span className="fc-italic">{tr("till tak.")}</span></h2>
          </div>
          <div className="fc-bygg-bottom">
            <div className="fc-bygg-steg" key={cur.nr}>
              <p className="fc-label fc-bygg-nr">{cur.nr} / {String(STAGES.length).padStart(2, "0")}</p>
              <p className="fc-bygg-namn">{namn(cur.nr, cur.name)}</p>
              <p className="fc-bygg-text">{tr(cur.text)}</p>
            </div>
            <ol className="fc-bygg-lista">
              {STAGES.map((s, i) => (
                <li key={s.nr} aria-current={i === stage ? "step" : undefined} className={`fc-label${i === stage ? " on" : ""}`}>
                  <span>{s.nr}</span>{namn(s.nr, s.name)}
                </li>
              ))}
            </ol>
          </div>
        </div>
        <div className="fc-bygg-bar"><div ref={bar} /></div>
      </div>
    </section>
  );
}
