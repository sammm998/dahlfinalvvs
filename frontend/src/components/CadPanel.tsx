import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { t as tr, trf, num } from "../i18n";
import { api } from "../api";

/** En ritning som kom som DXF eller DWG: vad filen själv sa (lager, block, enhet, plotskala) och vad som
 *  antogs. Metern på sidan är exakt i den skala som står här, så en fel skala är det enda som kan ge fel
 *  meter - därför går samma fil att lägga ut i en annan skala, som en ny ritning bredvid den här. */
export default function CadPanel({ drawingId, summary }: { drawingId: string; summary: any }) {
  const nav = useNavigate();
  const [full, setFull] = useState<any>(null);
  const [scale, setScale] = useState<string>(String(summary.ratio ?? ""));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.drawingCad(drawingId).then(setFull).catch((e) => setErr(e.message)); }, [drawingId]);

  const relayout = async () => {
    const n = parseInt(scale, 10);
    if (!n || n === summary.ratio) return;
    setBusy(true); setErr("");
    try { const d = await api.drawingCadRelayout(drawingId, n); nav(`/drawings/${d.id}`); }
    catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };
  const excel = async () => {
    setErr("");
    try {
      const b = await api.fetchBlob(api.drawingCadXlsxUrl(drawingId));
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = `${(summary.filename || "ritning").replace(/\.(dxf|dwg)$/i, "")}-cad.xlsx`;
      a.click();
    } catch (e: any) { setErr(e.message); }
  };

  const layers: any[] = (full?.layers ?? []).filter((l: any) => !l.hidden);
  const blocks: any[] = full?.blocks ?? [];
  return (
    <section className="card" style={{ marginTop: 18 }}>
      <h3 style={{ marginTop: 0 }}>{trf("Från CAD-filen ({0})", String(summary.format || "dxf").toUpperCase())}</h3>
      <p className="small" style={{ marginTop: -4 }}>
        {trf("Skala 1:{0}", summary.ratio)} · {summary.units}{summary.unit_assumed ? ` (${tr("antagen")})` : ""} · {trf("{0} lager, {1} block", summary.n_layers, summary.n_blocks)}
        <br /><span className="muted">{summary.ratio_reason}</span>
      </p>
      {summary.ratio_estimated && (
        <p className="error small">{tr("Plotskalan stod inte i filen och är uppskattad. Metern stämmer bara i rätt skala – kontrollera mot ritningsbladet och lägg ut i rätt skala nedan om den inte stämmer.")}</p>
      )}
      {(summary.notes ?? []).length > 0 && (
        <ul className="small muted" style={{ marginTop: 6 }}>
          {summary.notes.map((n: string, i: number) => <li key={i}>{n}</li>)}
        </ul>
      )}
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <label className="small">{tr("Lägg ut i skala 1:")}
          <input type="number" min={1} max={5000} value={scale} onChange={(e) => setScale(e.target.value)} style={{ width: 80, marginLeft: 4 }} />
        </label>
        <button className="secondary" disabled={busy || !parseInt(scale, 10) || parseInt(scale, 10) === summary.ratio} onClick={relayout}>
          {busy ? tr("Lägger ut…") : tr("Ny ritning i den skalan")}
        </button>
        <button className="secondary" onClick={excel}>{tr("Lager och block som Excel")}</button>
      </div>
      {err && <p className="error small">{err}</p>}
      {full && (
        <details style={{ marginTop: 12 }}>
          <summary>{tr("Lager och block")}</summary>
          <div style={{ overflowX: "auto" }}>
            <table className="small" style={{ marginTop: 8 }}>
              <thead><tr><th>{tr("Lager")}</th><th>{tr("Objekt")}</th><th>{tr("Linjer (m)")}</th><th>{tr("Texter")}</th><th>{tr("Block")}</th></tr></thead>
              <tbody>
                {layers.slice(0, 40).map((l) => (
                  <tr key={l.layer}><td>{l.layer}</td><td>{l.objects}</td><td>{num(l.length_m, 1)}</td><td>{l.texts}</td><td>{l.blocks}</td></tr>
                ))}
              </tbody>
            </table>
            {layers.length > 40 && <p className="muted small">{trf("… och {0} lager till i Excel-filen.", layers.length - 40)}</p>}
            {blocks.length > 0 && (
              <table className="small" style={{ marginTop: 12 }}>
                <thead><tr><th>{tr("Block")}</th><th>{tr("Antal")}</th><th>{tr("Attribut")}</th></tr></thead>
                <tbody>
                  {blocks.slice(0, 40).map((b) => (
                    <tr key={b.name}>
                      <td>{b.name}</td><td>{b.count}</td>
                      <td>{Object.entries(b.attribs ?? {}).map(([tag, vals]: [string, any]) =>
                        `${tag}: ${Object.entries(vals).map(([v, c]) => `${v} ×${c}`).join(", ")}`).join(" · ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {blocks.length > 40 && <p className="muted small">{trf("… och {0} block till i Excel-filen.", blocks.length - 40)}</p>}
          </div>
        </details>
      )}
    </section>
  );
}
