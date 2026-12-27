import { useEffect, useState } from "react";
import { getToken } from "../api";
import { locale } from "../i18n";

/** Dahls datapaket till kalkylportalen (motor-data.zip): artikelregister, rabatter, prisgrund, KAM-underlag,
 * Knappens stycklistor för Prefab Avlopp, besparingskalkylen och projekteringen. Datan hör inte hemma i det
 * publika repot, så den laddas upp här och sparas på tjänstens volym. Bara admin kan ladda upp. */
export function MotorData() {
  const [meta, setMeta] = useState<{ artiklar?: number; moduler?: string[] } | null>(null);
  const [fel, setFel] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [svar, setSvar] = useState<string>("");
  const auth = { Authorization: `Bearer ${getToken() || ""}` };
  const las = async () => {
    try {
      const r = await fetch("/api/motor/meta", { headers: auth });
      if (r.ok) { setMeta(await r.json()); setFel(""); }
      else { setMeta(null); setFel(r.status === 503 ? "Datapaketet saknas – portalen kör utan Dahls data." : `Motorn svarade ${r.status}.`); }
    } catch { setFel("Kunde inte nå motorn."); }
  };
  useEffect(() => { void las(); }, []);
  const ladda = async (f: File) => {
    setBusy(true); setSvar("");
    try {
      const fd = new FormData(); fd.append("fil", f, f.name);
      const r = await fetch("/api/motor/admin/data", { method: "POST", headers: auth, body: fd });
      const j = await r.json().catch(() => ({}));
      setSvar(r.ok ? `Inläst: ${j.filer ?? "?"} filer.` : `Fel ${r.status}: ${j.detail || j.error || "uppladdningen avvisades"}`);
      await las();
    } finally { setBusy(false); }
  };
  return (
    <section className="card" style={{ marginTop: 16 }}>
      <h3>Dahls datapaket till kalkylportalen</h3>
      <p className="muted small">
        motor-data.zip med Dahls artikelregister, rabatter, prisgrund och KAM-underlag, Knappens stycklistor för Prefab
        Avlopp (data/avlopp_typer.json) samt de privata delarna prefab/ och projektering/. Filerna sparas på tjänstens
        volym och checkas aldrig in i koden.
      </p>
      {meta && <p className="small">Inläst nu: {(meta.artiklar ?? 0).toLocaleString(locale())} artiklar · moduler: {(meta.moduler || []).join(", ")}</p>}
      {fel && <p className="small" style={{ color: "var(--warn, #b45309)" }}>{fel}</p>}
      <label className="btn">
        {busy ? "Laddar upp…" : "Ladda upp motor-data.zip"}
        <input type="file" accept=".zip" hidden disabled={busy}
               onChange={(e) => { const f = e.target.files?.[0]; if (f) void ladda(f); e.target.value = ""; }} />
      </label>
      {svar && <p className="small" style={{ marginTop: 8 }}>{svar}</p>}
    </section>
  );
}
