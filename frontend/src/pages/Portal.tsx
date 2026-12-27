import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { getToken } from "../api";
import { t as tr } from "../i18n";

/** Kalkylportalens och CRM:ets vyer inne i plattformen.
 *
 * Portalen (motor/artifact) serveras under /api/motor/app och läser inloggningen ur ?t=. Här bäddas den in med
 * ?embed=1: då ritar den bara innehållet, i plattformens formspråk, och plattformens meny är den enda menyn.
 * Sidan laddas en gång. Att byta vy i menyn byter bara portalens hash, och när portalen själv byter vy (en
 * affär öppnas, en länk i guiden följs) följer adressen här med, så att rätt rad i menyn är markerad och
 * vyn går att länka till.
 */
export default function PortalPage() {
  const loc = useLocation();
  const nav = useNavigate();
  const frame = useRef<HTMLIFrameElement>(null);
  const hash = loc.hash && loc.hash.length > 1 ? loc.hash : "#crm-dag";
  const [src] = useState(() => `/api/motor/app/index.html?embed=1&t=${encodeURIComponent(getToken() || "")}${hash}`);
  const [klar, setKlar] = useState(false);

  // menyn -> portalen
  useEffect(() => {
    const w = frame.current?.contentWindow;
    if (w && klar && w.location.hash !== hash) w.location.hash = hash;
  }, [hash, klar]);

  // portalen -> adressen
  useEffect(() => {
    const f = frame.current;
    if (!f) return;
    let w: Window | null = null;
    const sync = () => {
      const h = w?.location.hash || "";
      if (h && h !== window.location.hash) nav({ pathname: "/portal", hash: h }, { replace: true });
    };
    const onLoad = () => {
      w = f.contentWindow;
      w?.addEventListener("hashchange", sync);
      setKlar(true);
    };
    f.addEventListener("load", onLoad);
    return () => { f.removeEventListener("load", onLoad); w?.removeEventListener("hashchange", sync); };
  }, [nav]);

  return (
    <div className="portal-page" style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      {!klar && <p className="muted" style={{ padding: "40px 48px" }}>{tr("Laddar kalkylportalen …")}</p>}
      <iframe ref={frame} title="Dahl Kalkylportal" src={src}
              style={{ flex: 1, width: "100%", border: 0, background: "transparent", display: klar ? "block" : "none" }}
              allow="clipboard-write; fullscreen" />
    </div>
  );
}
