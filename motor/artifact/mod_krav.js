/* mod_krav.js – kravspårning mot Dahls underlag + data/antaganden */
{
const { esc, nf0, $ } = APP;
const KR = [
  ['2026-11-01', 'Kalkyl', 'Läsa teknisk beskrivning, plocka ut sakvaror, RSK-lagervaror till offert (ersätta manuell inknappning i Prixel)', 'mangd', 'Klart', 'TB läses som PDF, positioner + Härtill-tillbehör, RSK slås upp i 104 089 artiklar'],
  ['2026-11-01', 'Kalkyl', 'Produkter som inte finns i lager → prisförfrågan till leverantör med tekniska data (t.ex. Furhoffs)', 'mangd', 'Klart', 'Flik Leverantörsförfrågan, grupperad per fabrikat, hela positionstexten + förutsättningar'],
  ['2026-11-01', 'Kalkyl', 'Regel: allt under 100 % säkert ska granskas innan det läggs in (justerbart t.ex. 80 %)', 'mangd', 'Klart', 'Granskningsgräns per rad med Godkänn-knapp'],
  ['2026-11-10', 'Teknisk beskrivning läs', 'RSK med mellanslag/punkt/bindestreck ("573 24 87", "573 2487") normaliseras och valideras till 7 siffror', 'mangd', 'Klart', 'Testat på alla varianter'],
  ['2026-11-10', 'Teknisk beskrivning läs', 'Läs hela positionstexten (fabrikat/RSK i brödtexten), även underlag via mejl', 'mangd', 'Klart', 'Hela blocket under positionen kopplas till raden'],
  ['2026-11-10', 'Teknisk beskrivning läs', 'Förskrivet går före egna förslag; förslag i separat kolumn för teknisk granskning', 'mangd', 'Klart', 'Exakt RSK → 100 %, förslag visas separat och prissätts aldrig automatiskt'],
  ['2026-11-10', 'Teknisk beskrivning läs', 'Rörlängder och antal komponenter från ritning när den finns', 'mangd', 'Delvis', 'Antal: etiketter (text, SHX, OCR). Rörlängd: varje rör följs från sin beteckning via hänvisningslinjen och mäts längs röret (PDF→DWG). Rör ingen beteckning når flaggas. Stammar (vertikalt) ingår inte än'],
  ['2026-11-10', 'Teknisk beskrivning läs', 'Valregel rör: a) exakt fabrikat+dim, b) korsreferens material+dim, c) flagga – aldrig gissa tyst', 'mangd', 'Klart', 'Korsreferenslistan är ett utkast tills Dahls lista finns'],
  ['2026-11-10', 'Teknisk beskrivning läs', 'Storlek inom modellserie enligt ritning, annars flagga', 'radiator', 'Klart', 'Radiatorer: storlek ur ritningsbeteckning'],
  ['2026-11-10', 'Teknisk beskrivning läs', 'Matchning → offert, kundens rabattavtal automatiskt, bonus med en knapp, inköp och marginal internt per rad och totalt', 'mangd', 'Klart', 'Rabattmatris ur prisfil 261120. Inköpspris saknas i underlaget – antagande tills M3'],
  ['2026-11-10', 'Teknisk beskrivning läs', 'Skilja materialoffert och kalkyloffert (montörstimmar)', 'mangd', 'Klart', 'Normtid per rad redigerbar, timpris under Data'],
  ['2026-11-10', 'Error analysera ritningar', 'Analys får inte stängas av efter 1 800 s', 'ritning', 'Klart', 'Allt körs lokalt i webbläsaren utan servergräns'],
  ['2026-11-12', 'Byggbeskrivningar badrum', 'Matcha kravspec (mått, miljökrav, material) mot Alterna utan namn/artikelnummer i handlingen', 'badrum', 'Klart', 'Kategori + bredd + funktion (belysning/eluttag) + finish; AI-granskning per rad; avvikelser mot facit visas'],
  ['2026-11-13', 'Materialoffert', 'Ersätta Prixel/Dahlmenyn: kund via kundnummer → rabattmatris, priser, bonusar', 'mangd', 'Delvis', 'Flödesfilerna för Prixel/Dahlmenyn finns på SharePoint och kunde inte läsas'],
  ['2026-11-17', 'Test mängdning AB04', 'Teknisk beskrivning måste kunna laddas upp som PDF; separata dokumenttyper', 'mangd', 'Klart', 'TB, Ritningar, BOM, IFC, Övrigt'],
  ['2026-11-17', 'Test mängdning AB04', 'Läs TB före och tillsammans med ritning, korsreferera, undvik dubbelräkning, flagga motstridigheter', 'mangd', 'Klart', 'Samma objekt på flera blad för samma plan räknas en gång; TB ≠ ritning flaggas, systemet väljer inte'],
  ['2026-11-17', 'Test mängdning AB04', 'Spårbarhet: varje mängd visar källa (TB, ritning, vilket blad, härledd)', 'mangd', 'Klart', ''],
  ['2026-11-17', 'Test mängdning AB04', 'Projektförutsättningar separat (tryck, temperatur, min 21 °C …)', 'mangd', 'Klart', 'Flik Projektförutsättningar'],
  ['2026-11-17', 'Test mängdning AB04', '"Antal enligt ritning" → räkna objekten på ritningen', 'mangd', 'Klart', ''],
  ['2026-11-17', 'Test mängdning AB04', 'Optioner särredovisas, reglerbara mängder (R20) tolkas och markeras', 'mangd', 'Klart', ''],
  ['2026-11-17', 'Test mängdning AB04', 'Gränsdragningslista: levereras / monteras / ansluts av, med källa', 'mangd', 'Klart', 'Genereras ur ansvarsmeningar i TB'],
  ['2026-11-17', 'Test mängdning AB04', 'Funktion utan exakt artikel (toppavluftare + minikulventil) → markeras, förslag tydligt som förslag', 'mangd', 'Klart', 'AI-förslag ur Dahls kandidater, märkt "Förslag – inte förskrivet"'],
  ['2026-11-17', 'Test mängdning AB04', 'Avgöra AB 04 / ABT 06 automatiskt', 'mangd', 'Delvis', 'Läses om det står i handlingen, annars antagande + uppmaning att kontrollera AF'],
  ['2026-11-24', 'Mängdning radiatorer', 'Mängda radiatorer från ritning', 'radiator', 'Klart', '62/62 på VS-500-1-014, exakt samma fördelning per hus som er Excel'],
  ['2026-11-24', 'Mängdning radiatorer', 'Korsa mot Altech, regler för närmsta modell vid lucka, redovisa skillnad i effekt/längd', 'radiator', 'Klart', 'Ersatt av radiatoragenten: verifierat Altech Typ D-register (55/45, 60/45), konvektorer H200 och konsoler; närmast KORTARE enligt Golden Standard'],
  ['2026-11-05', 'Prefab upphängning', 'IFC → stråk → hängare, BOM, etiketter, packlista, montageguide, kalkyl (SmartHangers-spec)', 'hangers', 'Delvis', 'IFC-läsning, stråk, hängare, BOM, CSV, planvy och kalkyl klart; etiketter/QR och montageguide nästa steg'],
  ['2026-11-26', 'Prefab Hangers', 'V2-fel i A ska inte blockera; felaktig modell exkluderas och flaggas; K/KP primär stödgeometri; manuellt UK när stöd saknas', 'hangers', 'Klart', 'V2 sänkt till VARNING'],
  ['2026-11-26', 'Prefab Hangers', 'Overifierade V1-regler: tillåt test men spärra produktion; märk EJ PRODUKTIONSGODKÄND; "0 hangers" ska förklaras', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Grundprincip: Novipro-takjärn i taket, en pendel per rör i unik längd, klammer/svep nertill – inte trapets (fynd #1)', 'hangers', 'Klart', 'Takjärn U 30×30×3, nitmutter M8, gängstång per rör'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Systemfamiljer (BSABe, prefix, spärrlista) i tabell Dahl förvaltar; okänt system mappas manuellt och sparas', 'hangers', 'Klart', 'Fliken Parametrar och System'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Gator: fri lucka kant–kant > max lucka ger ny gata; gata bredare än längsta kapmått delas vid största luckan; höjd delar aldrig', 'hangers', 'Klart', 'Startvärde 300 mm / 1 500 mm'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Hangers per familj och gata (fynd #2); grövre rörets stödavstånd för delade, extra enkla hangers på klenare rör', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Förslag mellan familjer med besparing (material + montage) i kr och min per förslag, stråk och projekt; grönt/gult; godkänn/avvisa ett och ett, per stråk eller i klump; beslutslogg', 'hangers', 'Klart', 'Fliken Förslag'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Entreprenad och etapp per system – olika samordnas aldrig', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', "Pendellängd = UK (K) − (CenterElevation + Ø/2) − klammerns och takjärnets bygghöjd; fall på spillvatten följs längs röret; min/max ger 'annan lösning'", 'hangers', 'Klart', 'Min/max att fastställa'],
  ['2026-12-16', 'Smart Hangers v0.2', 'UK söks rakt uppåt från varje rör efter närmaste bärande element i alla filer via gemensam nollpunkt, källan redovisas; bjälklag i A används inte (fynd #3)', 'hangers', 'Klart', 'Manuellt UK per stråk/plan, installatörens godkända mått gäller'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Svepval per system (traditionellt, kyl, isoler), regeltabell Ø × svep → artikel, inlägg, bygghöjd; kylsvep föreslås vid kyla/kondensisolering utan automatik; undantag per stråk/hanger', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Takjärn: kaplängd multipel av 50 mm, fast hålbild 25 mm, pendelpositioner som hålnummer från indexhålet; infästningar efter längd; lastkontroll', 'hangers', 'Klart', 'Hålbild/slitsmått och nitmutterns utdrag: öppna frågor till Novipro'],
  ['2026-12-16', 'Smart Hangers v0.2', "Redovisning per system: egna delar fullt, delade efter antal rör; 'delas med'; export Excel och PDF", 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Systemlista med synlighet (öga) och omfattning; bortval räknar om, takjärn kvar, påverkade hangers visas; sparade urval', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Flaggor grupperade efter orsak med kod i klartext och åtgärd (fynd #4)', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Filter system, plan, stråk som gäller i alla vyer, etiketter och exporter (fynd #5)', 'hangers', 'Klart', 'Zon saknas i IFC-underlaget – läggs till när fältet finns'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Checklista per steg med vad som saknas och vem som verifierar; Godkänn konstruktion/produktion fungerar (fynd #6)', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', "Etiketter som PDF med vattenstämpel 'ej godkänd' före produktionsgodkännande (fynd #7)", 'hangers', 'Klart', 'QR-kod läggs till när etikettskrivaren är vald'],
  ['2026-12-16', 'Smart Hangers v0.2', 'ID-sökning och förklarat ID-format Plan-Stråk-Löpnummer (fynd #8)', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Isolerad hanger: takjärn, pendel, nitmutter, klammer i olika färger med c/c, pendellängder och hålnummer (fynd #9)', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Montageläge: hela planet, valda system, zoom till vald hanger, mått mot axel och c/c, klar-kvittering, avvikelse med foto, framdrift (fynd #10)', 'hangers', 'Klart', 'Planblad PDF kalibreras med två punkter; offline-montagefil per stråk'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Kaplista per material i pallordning (CSV), pallar à 60, plockordning längs stråket', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Revisionskontroll ritning–modell (kontrollager) och revisionsklassning oförändrad/ändrad/ny/borttagen; frisläppta hangers låses', 'hangers', 'Klart', 'Dalux-integration kräver företagsnyckel – hanger-IFC exporteras'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Besparingskalkylator: 20 min/hanger vid 30 st → 7,5 vid 250, mål 3,5; 60 per pall, pallbyte 17 min, order 15 min', 'hangers', 'Klart', 'Fiktiva startvärden, kalibreras med tidsstudie'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Montagelänk utan inloggning med utgångsdatum per stråk', 'hangers', 'Delvis', 'Fristående offline-montagefil per stråk; riktig länk kräver motorn/servern'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Fältkarta MagiCAD_Pset_*/BIP: SystemID, SystemCode (båda förekomsterna), SystemName, ProductType, BSABe, ConnectionSize (DN), PipeSeries, isolering, CenterElevation', 'hangers', 'Klart', 'DN → ytterdiameter per rörserie (t.ex. DN200 stål 219,1 mm)'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Motstridiga systemdata avgörs i ordningen SystemID, SystemCode, ProductType och flaggas; dubblerade GUID flaggas och gissas aldrig', 'hangers', 'Klart', 'V15, V16'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Kalkylläge och produktionsläge med leveranskontroll (systemkod, K-bjälklag med typ, samma våningsnivåer, inga proxies, ventilation/El/Sprinkler)', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Smart Hangers v0.2', 'Redan modellerade stöd (MagiCAD Supports) upptäcks – inga egna stöd läggs ovanpå', 'hangers', 'Klart', 'V18; läsa in eller ersätta stöden görs manuellt i piloten'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Fri väg: takjärnet får inte skära balk, kanal eller kabelstege; plats för isolering mellan grannrör; HD/F-bjälklag flaggas för spännlinor', 'hangers', 'Klart', 'V17, V19, V20'],
  ['2026-12-16', 'Smart Hangers v0.2', 'Släckt system visas nedtonat på delade hangers, bortvalt räknas om', 'hangers', 'Klart', ''],
  ['2026-12-16', 'Dahl Prefab Kalkyl', 'Besparingskalkylen (Dahl Prefab – Besparing) inläst oförändrad, egen sida och förifylld med projektets antal upphängningar i Smart Hangers', 'hangers', 'Klart', 'prefab/besparing.html'],
  ['2026-12-16', 'Projektering', 'Vid uppladdning av IFC visas en animering där den riktiga byggnaden byggs upp nivå för nivå', 'projektering', 'Klart', 'Bygger på modellens egen geometri'],
  ['2026-11-26', 'Underlag KAM', 'Modul KAM: bättre gränssnitt för prisjustering, inläsning av filer, på sikt M3', 'kam', 'Klart', 'Räknar som Dahls arbetsbok för årlig prisförhandling (30 528 artiklar, exakt samma summor); läser korg, rabattbrev, Dahlpris och prisgrund'],
  ['2026-11-26', 'Underlag KAM', 'Intelligens: identifiera kalkylgrupper/produkter där vi tappar försäljning', 'kam', 'Klart', 'Signaler + AI-sammanfattning'],
  ['2026-11-26', 'Underlag KAM', 'Visualisera avvikelser, dela upp data; presentera effekterna för kunden', 'kam', 'Klart', 'Flik Kundpresentation: varukorg idag → nya villkor per produktområde, rabattgrupp och artikel, export till Excel utan prisgrund/inpris/BRV'],
  ['2026-11-30', 'Underlag VVS', 'Kunna öppna en förhandling med laddad data', 'kam', 'Klart', 'Förhandlingen öppnas förifylld'],
  ['–', 'Remanis uppdrag', 'Läsa ritningar korrekt för mängdning', 'ritning', 'Klart', '98 blad levererade som DWG, verifierade; skala kontrollerad mot skalstock/objekt; konverterare i portalen'],
  ['–', 'Remanis uppdrag', 'Uppladdad PDF: först DWG, sedan mängda, markera och kategorisera alla rör', 'ritning', 'Klart', 'Rören på egna lager MÄNGD_<kategori>_<beteckning> i samma DXF/DWG, längd vid röret, mängdtabell bredvid bladet; samma i plattformen (dahlfinalvvs) med LibreDWG'],
  ['2026-11-24', 'Utvecklarunderlag radiatoragent v1.0', 'Deterministisk korsning, H/V, effekt per temperaturprogram, H200-konvektor + konsol, Prixel, QA A–I, avvikelsekoder E001–E010', 'radiator', 'Klart', 'T01–T15 passerar 15/15 i appen; Explora-exemplet ger samma 44 Prixel-rader + 13 konsolrader enligt den nyare regeln'],
  ['2026-11-24', 'Utvecklarunderlag radiatoragent v1.0', 'Excel med 9 obligatoriska blad, filnamnsstandard, fasta värden, versionsmanifest, auditlogg för override', 'radiator', 'Klart', 'Filen läses tillbaka efter export: 0 formler, 0 felvärden, RSK som text'],
  ['2026-12-03', 'Underlag KAM-filer', 'Justeringsvy per kalkylgrupp: kund mot riksare, BRV nu/NY, prisdiff mot inprisdiff, stöttning, bonus, kundunika priser, månadspris', 'kam', 'Klart', 'Håll BRV / Följ inpris räknar fram rabatten; export Justeringsvy (Excel) och Rabattbrev NY i Dahlmenyns format'],
  ['2026-12-03', 'Flöde idag förfrågan → offert (exempel-TB)', 'Materialoffert i Dahls offertformat: Försättsblad, Offert (Artnr…Cp, HBRV%, LK, Alternativ), Analys per produktområde lager/direkt', 'mangd', 'Klart', 'Cp = prisgrund ur prisgrundsfilen, LK ur Dahlpris; kundrabatt ur rabattbrev (Kund X)'],
  ['2026-12-04', 'Remanis (test i portalen)', 'Markerad PDF av ritningen: rören färgade per kategori med beteckning och meter, mängdförteckning efter varje blad', 'ritning', 'Klart', 'PDF → DWG → mängd och Mängdning (Ritningar): knappen Markerad PDF'],
  ['2026-12-04', 'Remanis (test i portalen)', 'Nedladdning av DXF avbröts i portalen', 'ritning', 'Klart', 'CAD-filer levereras som zip (plattformen sparar inte .dxf direkt); flera blad = en zip med CSV'],
  ['2026-12-04', 'Remanis (test i portalen)', 'Beteckningar och rör missades (Vätterviken, sektioner 1:20)', 'ritning', 'Pågår', 'Hänvisningslinjer följs via rutornas kanter och sneda linjer, parallella rör på samma linje fördelas; rör utan läsbar beteckning visas svart streckat att granska. SHX-text som bara är streck kräver OCR-knappen'],
  ['2026-12-04', 'OneDrive_11 (1 GB, Drive)', 'Resterande KAM-underlag', 'kam', 'Väntar', 'Filen är för stor för att hämtas – behöver laddas upp uppdelad (≤ 250 MB per zip)'],
];
APP.mods.krav = { rows: KR, render(el) {
  const st = s => s === 'Klart' ? 't-ok' : s === 'Delvis' ? 't-warn' : 't-bad';
  const n = KR.filter(k => k[4] === 'Klart').length;
  el.innerHTML = `<div class="head"><div><h1>Kravspårning</h1><p>Varje krav ur Dahls underlag, var det är löst i portalen och vad som återstår.</p></div></div>
  <div class="grid g3"><div class="card kpi"><div class="v">${n} / ${KR.length}</div><div class="l">krav klara i prototypen</div></div><div class="card kpi"><div class="v">${KR.filter(k => k[4] === 'Delvis').length}</div><div class="l">delvis – väntar på data eller nästa steg</div></div><div class="card kpi"><div class="v">6</div><div class="l">underlag att få från Dahl (se nedan)</div></div></div>
  <div class="card scroll" style="padding:0;margin-top:12px"><table class="stack"><thead><tr><th>Datum</th><th>Mail</th><th>Krav</th><th>Modul</th><th>Status</th><th>Kommentar</th></tr></thead><tbody>${KR.map(k => `<tr><td class="small">${esc(k[0])}</td><td class="small">${esc(k[1])}</td><td>${esc(k[2])}</td><td><a href="#${k[3]}">${esc(k[3])}</a></td><td><span class="tag ${st(k[4])}">${esc(k[4])}</span></td><td class="small mute">${esc(k[5])}</td></tr>`).join('')}</tbody></table></div>
  <div class="card" style="margin-top:12px"><h3>Underlag som behövs från Dahl</h3><ol class="small"><li>Verifierade masterregister för Altech Konvektor 55/45-effekt (bara 75/65 finns) samt fullständigt WR4-register (H200 och 60/45).</li><li>Korsreferenslista rör (fabrikat/material/dimension → Dahl-artikel), inkl. MA-press och Cupori.</li><li>Inköpspriser/M3-åtkomst, kundregister, rabattmatriser och bonusstrukturer per kund.</li><li>Prixel- och Dahlmenyn-flödena (SharePoint-länkarna kräver Saint-Gobain-inloggning).</li><li>Resten av KAM-underlaget (OneDrive_11, 1 GB) uppdelat i zip-filer på högst 250 MB, eller M3-utdrag.</li><li>Riktiga IFC (A, K, KP, VS) för 4075 samt verifierade hängarregler från tekniskt ansvarig (Bevego/Novipro).</li></ol></div>`;
  const b = document.getElementById('kravBadge'); if (b) b.textContent = n + '/' + KR.length;
} };
document.addEventListener('DOMContentLoaded', () => { const b = document.getElementById('kravBadge'); if (b) b.textContent = KR.filter(k => k[4] === 'Klart').length + '/' + KR.length; });
setTimeout(() => { const b = document.getElementById('kravBadge'); if (b) b.textContent = KR.filter(k => k[4] === 'Klart').length + '/' + KR.length; }, 0);

APP.mods.data = { render(el) {
  const s = APP.settings; const d = APP.data;
  el.innerHTML = `<div class="head"><div><h1>Data &amp; antaganden</h1><p>Vad portalen bygger på, och vilka värden som är antaganden tills riktiga kopplingar finns.</p></div></div>
  <div class="grid g2"><div class="card"><h3>Inlästa källor</h3><table><tbody>
   <tr><td>Artikelregister + bruttopris</td><td class="n">${d.arts ? nf0.format(d.arts.length) : '…'} artiklar</td><td class="small mute">Prisfil för test 261120</td></tr>
   <tr><td>Rabattmatris per kalkylgrupp</td><td class="n">${d.rabatter ? nf0.format(d.rabatter.length) : '…'}</td><td class="small mute">Samma fil, flik Grupper_rabatter</td></tr>
   <tr><td>Altech panelradiatorer</td><td class="n">${d.altech ? d.altech.length : '…'}</td><td class="small mute">ur artikelregistret</td></tr>
   <tr><td>Alterna badrum</td><td class="n">${d.alterna ? nf0.format(d.alterna.length) : '…'}</td><td class="small mute">ur artikelregistret (CA-grupper)</td></tr>
   <tr><td>Demoprojekt</td><td colspan="2" class="small">Årjäng tvätthall (TB 11.5 + ritningar 12.4), Najaden VS-500-1-014, Ryttargården 2A</td></tr></tbody></table></div>
  <div class="card"><h3>Antaganden (redigerbara)</h3>
   <div class="row" style="justify-content:space-between"><span>Inköpsfaktor (inköp = brutto × faktor)</span><input type="number" step="0.01" id="ink" value="${s.inkopsfaktor}"></div>
   <div class="row" style="justify-content:space-between;margin-top:6px"><span>Timpris montör, kalkyloffert (kr/h)</span><input type="number" id="tim" value="${s.timpris}"></div>
   <div class="row" style="justify-content:space-between;margin-top:6px"><span>Granskningsgräns (%)</span><input type="number" id="thr" value="${s.reviewThreshold}"></div>
   <label class="row" style="justify-content:flex-start;gap:8px;margin-top:10px"><input type="checkbox" id="verk" ${s.verkligaVarden ? 'checked' : ''}><span>Värdena ovan är Dahls verkliga värden</span></label>
   <p class="small mute">Sparas i den här webbläsaren. Så länge startvärdena står kvar visas en rad högst upp i portalen om att siffrorna inte är Dahls.</p></div></div>
  <div class="card" style="margin-top:12px"><h3>Korsreferens rör (utkast)</h3><p class="small mute">Används i valregel b). Sökmönster mot artikelbenämningen, {d} = dimension. Ersätts av Dahls korsreferenslista.</p><table><thead><tr><th>Kod</th><th>Material</th><th>Sökmönster</th></tr></thead><tbody>${APP.korsref.map((k, i) => `<tr><td class="mono">${esc(k.kod)}</td><td>${esc(k.mat)}</td><td><input data-k="${i}" value="${esc(k.sok)}" style="width:100%"></td></tr>`).join('')}</tbody></table></div>`;
  const sv = () => { APP.settings.inkopsfaktor = +$('#ink', el).value; APP.settings.timpris = +$('#tim', el).value; APP.settings.reviewThreshold = +$('#thr', el).value;
    APP.settings.verkligaVarden = $('#verk', el).checked; APP.save('settings', APP.settings); if (APP.devbar) APP.devbar(); APP.toast('Sparat'); };
  ['#ink', '#tim', '#thr', '#verk'].forEach(id => $(id, el).onchange = sv);
  el.querySelectorAll('[data-k]').forEach(i => i.onchange = () => { APP.korsref[+i.dataset.k].sok = i.value; APP.save('korsref', APP.korsref); APP.toast('Sparat'); });
}, onData() { this.render($('#main')); } };
}
