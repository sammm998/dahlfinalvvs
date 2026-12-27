import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { t as tr } from "../i18n";
import { api } from "../api";

/* "Öppna exempelritningen": ett påhittat hus med en VS-plan som vektor-PDF, så att läsning, mängdning och CAD
 * går att prova utan egna filer. Servern lägger upp exempelprojektet en gång per användare och ger tillbaka
 * ritningen, läsningen och CAD-bladet; knappen går dit sidan hör hemma. Står ?exempel=1 i adressen (guiden
 * länkar så) trycks knappen direkt. */
type Mal = "mangd" | "cad" | "lasning";

export default function ExempelRitning({ mal, text }: { mal: Mal; text?: string }) {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const auto = useRef(false);

  const open = async () => {
    setBusy(true); setErr("");
    try {
      const r = await api.exempelRitning();
      if (mal === "mangd") nav(`/mangda/${r.drawing_id}`);
      else if (mal === "cad" && r.cad_sheet_id) nav(`/cad/${r.cad_sheet_id}`);
      else nav(`/jobs/${r.job_id}`);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };

  useEffect(() => {
    if (params.get("exempel") && !auto.current) {
      auto.current = true;
      const p = new URLSearchParams(params); p.delete("exempel"); setParams(p, { replace: true });
      open();
    }
  }, []);

  return (
    <div className="card exempel-ritning" style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", margin: "0 0 18px" }}>
      <div style={{ flex: "1 1 320px" }}>
        <b>{tr("Inga egna filer? Prova med exempelritningen")}</b>
        <div className="small muted">{text ?? tr("Ett påhittat hus med en VS-plan i skala 1:50: värmeledningar med beteckningar, radiatorer och namnruta. Exemplet läggs i projektet Exempelprojekt (påhittat).")}</div>
        {err && <div className="error small">{err}</div>}
      </div>
      <button onClick={open} disabled={busy}>{busy ? tr("Öppnar…") : tr("Öppna exempelritningen")}</button>
    </div>
  );
}
