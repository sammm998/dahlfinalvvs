import { useLocation } from "react-router-dom";
import { getToken } from "../api";

/** Dahl Kalkylportalen på samma server: mängdning, offert, CRM, säljportal, Prefab Avlopp, Smart Hangers.
 *
 * Portalen är en egen sida (motor/artifact) som serveras under /api/motor/app och läser inloggningen ur ?t=. Den
 * bäddas in här så att den syns i plattformens meny med samma konto. /portal#crm-dag öppnar direkt i en vy:
 * hashen skickas vidare till portalen, som själv väljer modul efter den.
 */
export default function PortalPage() {
  const loc = useLocation();
  const token = getToken() || "";
  const hash = loc.hash && loc.hash.length > 1 ? loc.hash : "#guide";
  const src = `/api/motor/app/index.html?t=${encodeURIComponent(token)}${hash}`;
  return (
    <div className="portal-page" style={{ height: "calc(100vh - 24px)", display: "flex", flexDirection: "column" }}>
      <iframe key={hash} title="Dahl Kalkylportal" src={src}
              style={{ flex: 1, width: "100%", border: 0, background: "transparent" }}
              allow="clipboard-write; fullscreen" />
    </div>
  );
}
