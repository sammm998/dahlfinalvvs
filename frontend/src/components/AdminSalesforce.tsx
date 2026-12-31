import { useEffect, useState } from "react";
import { t as tr, trf, locale } from "../i18n";
import { api } from "../api";

/* Registreringen i Salesforce (backend/app/salesforce.py): anslutningen, kön och stegkartan.
 * CRM-modulen är källan. Varje affär köas när den skapas eller ändras och skickas som en affärsmöjlighet. */
const when = (s: string | null) => (s ? new Date(s).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) : "–");
const STATUS: Record<string, string> = { "väntar": "warn", "skickad": "ok", "fel": "bad", "ej_ansluten": "warn", "borttagen": "" };

export default function AdminSalesforce() {
  const [d, setD] = useState<any>(null);
  const [steg, setSteg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const ta = (x: any) => { setD(x); setSteg(x.steg || {}); };
  const load = () => api.adm("salesforce").then(ta).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const kor = async (f: () => Promise<any>, text: (r: any) => string) => {
    setBusy(true); setErr(""); setMsg("");
    try { const r = await f(); ta(r); setMsg(text(r)); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  if (!d) return err ? <p className="error">{err}</p> : <p className="muted">{tr("Laddar…")}</p>;
  const per = d.per_status || {};
  return (
    <>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>{tr("Anslutningen")}</h3>
        {d.ansluten
          ? <p><span className="badge ok">{tr("ansluten")}</span> {d.login_url} · API {d.api_version}</p>
          : <>
            <p><span className="badge warn">{tr("inte ansluten")}</span> {trf("Saknas i tjänstens miljövariabler: {0}.", d.saknas.join(", "))}</p>
            <p className="muted small">{tr("Skapa en Connected App i Salesforce med OAuth 2.0 client credentials och sätt organisationens adress, klient-id och hemlighet som miljövariabler i Railway. Affärerna köas ändå och skickas när anslutningen är på plats.")}</p>
          </>}
        <p className="muted small">{trf("Offertens ID skrivs i fältet {0} på affärsmöjligheten, och kontot slås upp på {1} när kunden inte importerats från Salesforce.", d.externt_id_falt, d.kundnr_falt)}</p>
        <div className="row" style={{ gap: 8 }}>
          <button disabled={busy} onClick={() => kor(() => api.admPost("salesforce/skicka", {}),
            (r) => trf("{0} skickade, {1} fel, {2} väntar på anslutning", r.skickade, r.fel, r.ej_ansluten))}>{busy ? tr("Skickar…") : tr("Skicka kön nu")}</button>
          <button className="secondary" disabled={busy} onClick={() => kor(() => api.admPost("salesforce/alla", {}),
            (r) => trf("{0} affärer köade", r.koade))}>{tr("Köa alla affärer")}</button>
        </div>
        {msg && <p className="small">{msg}</p>}
        {err && <p className="error">{err}</p>}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>{tr("Kön")}</h3>
        <p className="small">{Object.keys(per).length ? Object.entries(per).map(([k, n]) => `${tr(k)}: ${n}`).join(" · ") : tr("Inga affärer köade än.")}</p>
        <div className="tablewrap">
          <table className="qty">
            <thead><tr><th>{tr("Affär")}</th><th>{tr("Offert-ID")}</th><th>{tr("Läge")}</th><th>{tr("Salesforce-id")}</th><th>{tr("Ändrad")}</th><th>{tr("Skickad")}</th><th></th></tr></thead>
            <tbody>
              {d.rader.map((r: any) => (
                <tr key={r.deal_id}>
                  <td>{r.titel || r.deal_id}{r.fel && <div className="muted small">{r.fel}</div>}</td>
                  <td className="lf-mono">{r.offert_id}</td>
                  <td><span className={`badge small ${STATUS[r.status] || ""}`}>{tr(r.status)}</span>{r.forsok > 1 && <span className="muted small"> · {trf("{0} försök", r.forsok)}</span>}</td>
                  <td className="lf-mono">{r.sf_id || "–"}</td>
                  <td className="muted small">{when(r.andrad)}</td>
                  <td className="muted small">{when(r.skickad_at)}</td>
                  <td>{(r.status === "fel" || r.status === "ej_ansluten") && <button className="ghost small" disabled={busy}
                    onClick={() => kor(() => api.admPost(`salesforce/${r.deal_id}/igen`, {}), () => tr("Köad igen"))}>{tr("Skicka igen")}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>{tr("Steg i CRM och i Salesforce")}</h3>
        <p className="muted small">{tr("Vilket steg (StageName) affärsmöjligheten får i Salesforce för varje steg i CRM:et. Namnen måste finnas i organisationens säljprocess.")}</p>
        <table className="qty"><tbody>
          {Object.keys(d.standard_steg).map((k) => (
            <tr key={k}><td>{k}</td><td><input value={steg[k] ?? ""} placeholder={d.standard_steg[k]} onChange={(e) => setSteg({ ...steg, [k]: e.target.value })} /></td></tr>
          ))}
        </tbody></table>
        <button style={{ marginTop: 8 }} disabled={busy} onClick={() => kor(() => api.admPut("salesforce/steg", { steg }), () => tr("Stegen sparade"))}>{tr("Spara stegen")}</button>
      </div>
    </>
  );
}
