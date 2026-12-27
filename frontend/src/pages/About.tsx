import { Link } from "react-router-dom";
import { t as tr, lang } from "../i18n";
import PublicFrame, { Prose, usePublished } from "../components/PublicFrame";

/* Om oss: varför tjänsten finns, vad den lovar och vad den vägrar. Texten kan skrivas om av en administratör
 * i innehållsverktyget (sidan "om-oss"); tills dess står den inbyggda. */

const BUILT_IN = `Vi bygger ett system som mängdar rör ur VVS-ritningar - och som hellre säger "vet inte" än gissar.

Det började med en enkel iakttagelse: en handmängdning tar timmar, och det mesta av tiden går inte åt till att mäta utan till att leta. Vilken beteckning hör till vilket rör? Var slutar den här ledningen egentligen? Är det där en avgrening eller bara två linjer som korsar varandra? En ritning svarar på de frågorna med sin egen geometri - ledarlinjer, penndrag, lager, förklaringslistor - och det är den geometrin vi läser.

## Vad vi lovar

Varje meter i en mängd har ett belägg. Beteckningen som lästes, ledaren som gick från den, röret ledaren pekade på, hur långt röret följdes och varför det slutade där, och skalan som gjorde punkter till meter. Allt det går att öppna, för varje rad, i webbläsaren.

Det som inte gick att avgöra står som tvetydigt. Ett rör utan ledare får inget namn av att det råkar ligga nära en etikett. Två linjer som korsar varandra blir inte en koppling för att de rör vid varandra. Vi tycker att en mängd som ser komplett ut men är gissad är värre än en som säger var den inte räcker till.

## Vad vi vägrar

Vi mäter aldrig på bildpunkter. En skannad ritning avvisas med besked, för där finns ingen geometri att läsa - bara en bild att gissa på. Vi låter aldrig en språkmodell hitta på geometri, koordinater eller meter; den får bara välja bland kandidater ritningen själv erbjuder, och en deterministisk kontroll måste godkänna valet. Och vi låter aldrig ett pris, en rabatt eller en kundrelation påverka hur en ritning läses.

## Hur vi arbetar

Systemet mäts mot riktiga, uppmätta ritningar - blint. Motorn körs först, resultatet fryses, och först därefter öppnas facit. Varje ändring i läsningen går genom samma grind: reproducera felet, hitta orsaken i ritningens egna vektorer, rätta generellt, testa, kör hela korpusen, jämför. Det som gör läsningen sämre på något blad backas. Det är långsamt, och det är det enda sättet vi vet att bygga något man kan lita på.

## Vem det är för

Rörentreprenörer som lämnar anbud. Kalkylatorer som mängdar handlingar. Konsulter som vill kontrollera sin egen ritning innan den går ut. Och den som lär sig yrket: akademin i tjänsten finns för att förstå ritningen, inte bara mängda den.`;

const BUILT_IN_EN = `We build a system that takes off pipes from HVAC drawings - and that would rather say "don't know" than guess.

It started with a simple observation: a take-off by hand takes hours, and most of that time is not spent measuring but searching. Which designation belongs to which pipe? Where does this line actually end? Is that a branch, or just two lines crossing each other? A drawing answers those questions with its own geometry - leaders, pen strokes, layers, legends - and that geometry is what we read.

## What we promise

Every metre in a quantity has evidence. The designation that was read, the leader that ran from it, the pipe the leader pointed at, how far the pipe was followed and why it ended there, and the scale that turned points into metres. All of it can be opened, for every row, in the browser.

What could not be decided stands as ambiguous. A pipe without a leader gets no name just because it happens to lie close to a label. Two lines that cross do not become a connection because they touch. We think a quantity that looks complete but is guessed is worse than one that says where it falls short.

## What we refuse

We never measure on pixels. A scanned drawing is rejected with a message, because there is no geometry to read there - only a picture to guess at. We never let a language model invent geometry, coordinates or metres; it may only choose among candidates the drawing itself offers, and a deterministic check must approve the choice. And we never let a price, a discount or a customer relationship affect how a drawing is read.

## How we work

The system is measured against real, measured drawings - blind. The engine runs first, the result is frozen, and only then is the reference opened. Every change to the reading goes through the same gate: reproduce the error, find the cause in the drawing's own vectors, fix it generally, test, run the whole corpus, compare. Anything that makes the reading worse on any sheet is rolled back. It is slow, and it is the only way we know to build something you can trust.

## Who it is for

Pipework contractors who submit tenders. Estimators who take off document sets. Consultants who want to check their own drawing before it goes out. And whoever is learning the trade: the academy in the service is there to understand the drawing, not just take it off.`;

export default function AboutPage() {
  const c = usePublished("om-oss");
  return (
    <PublicFrame kicker={tr("Om oss")} title={c?.title || tr("Vi läser ritningen som den är ritad")}
      lede={tr("Ett system byggt kring en princip: tvetydigt är ett giltigt svar, fel säkerhet är det inte.")}>
      <section className="pub-sec pub-prose">
        <Prose text={c?.body || (lang === "en" ? BUILT_IN_EN : BUILT_IN)} />
      </section>
      <section className="pub-sec">
        <div className="pub-grid pub-three">
          <div className="pub-card flat"><h3>{tr("Evidens först")}</h3><p>{tr("Ingen meter utan belägg. Varje rad i mängden går att spåra till bladet.")}</p></div>
          <div className="pub-card flat"><h3>{tr("Blint mätt")}</h3><p>{tr("Motorn körs innan facit öppnas. Varje ändring grindas mot hela korpusen.")}</p></div>
          <div className="pub-card flat"><h3>{tr("Kontraktsneutralt")}</h3><p>{tr("Samma ritning ger samma rör oavsett avtalsform. Avtalsformen bor i kalkylen, aldrig i geometrin.")}</p></div>
        </div>
        <p className="pub-cta">
          <Link className="lp-btn primary lg" to="/hur-det-funkar">{tr("Se hur läsningen går till")}</Link>
          <Link className="lp-btn ghost lg" to="/kontakt">{tr("Kontakta oss")}</Link>
        </p>
      </section>
    </PublicFrame>
  );
}
