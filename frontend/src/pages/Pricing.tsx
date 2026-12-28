import { t as tr } from "../i18n";
import { Link } from "react-router-dom";
import PublicFrame from "../components/PublicFrame";

/* Priser: ingenting att köpa.
 *
 * AI-användningen är obegränsad; det som faktiskt kostar pengar - anropen till
 * AI-modellerna. Ingen köper credits och ingen läsning dras från ett eget saldo; den som loggar in ser under
 * Credits hur mycket som är kvar, vad som använts, till vad och av vem. */

export default function PricingPage() {
  return (
    <PublicFrame kicker={tr("Priser")} title={<>{tr("Ingenting att köpa.")}<br />{tr("Obegränsad AI för alla.")}</>}
      lede={tr("AI-användningen är obegränsad för alla konton. Ingen köper credits, och ingen läsning dras från ett eget saldo.")}
      aside={
        <div className="pub-keys">
          <div className="pub-key"><div className="n">{tr("Obegränsat")}</div><div className="l">{tr("AI för alla konton")}</div></div>
          <div className="pub-key"><div className="n">0 kr</div><div className="l">{tr("för att läsa en ritning")}</div></div>
        </div>
      }>
      <section className="pub-sec">
        <div className="lp-kicker">{tr("Så fungerar det")}</div>
        <h2>{tr("Allt ingår – och AI-anropen bokförs öppet")}</h2>
        <div className="pub-grid pub-three">
          <div className="pub-card flat"><h3>{tr("Ingår")}</h3><p>{tr("Läsningen av ritningar och tekniska beskrivningar, projektanalysen, kalkylen och anbudet, mängdningsverktyget, CAD-rummet, materialet, exporter och akademin.")}</p></div>
          <div className="pub-card flat"><h3>{tr("AI-anropen")}</h3><p>{tr("Anropen till AI-modellerna: agenten, röstsamtalet, andra blicken, AI-tilldelningen i analysen och AI-kontrollen av tekniska beskrivningar. Inget tak stoppar dem; kostnaden bokförs under Credits.")}</p></div>
          <div className="pub-card flat"><h3>{tr("Synligt för alla")}</h3><p>{tr("Under Credits ser alla som loggar in vad som använts, till vad och av vem.")}</p></div>
        </div>
        <p className="pub-cta">
          <Link className="lp-btn primary lg" to="/login">{tr("Logga in")}</Link>
          <Link className="lp-btn ghost lg" to="/kontakt">{tr("Prata med oss")}</Link>
        </p>
      </section>
    </PublicFrame>
  );
}
