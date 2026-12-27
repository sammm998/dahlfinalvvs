/* mod_guide.js – Fullständig guide: vad plattformen gör och hur varje modul används.
   Byggd på portalens egna designklasser (.head/.card/.grid/.review/.flag/.note/.ok/.tag).
   Innehållet speglar modulernas faktiska knappar och flöden (korrekt, inte påhittat). */
(function () {
  const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

  // En modul-sektion: nummer, titel, route, vad den gör, steg, ev. not/flagga, ev. demoknapp-text.
  function section(n, id, title, route, badge, lead, steps, extra) {
    extra = extra || {};
    const stepHtml = steps.map((s, i) =>
      `<li><span class="gstep">${i + 1}</span><div><b>${esc(s.t)}</b>${s.d ? ' — ' + esc(s.d) : ''}</div></li>`).join('');
    const demo = extra.demo ? `<div class="ok"><div>Testa direkt: klicka <b>${esc(extra.demo)}</b> för att se ett färdigt exempel — inget uppladdat material behövs.</div></div>` : '';
    const note = extra.note ? `<div class="note"><div>${esc(extra.note)}</div></div>` : '';
    const flag = extra.flag ? `<div class="flag"><div>${esc(extra.flag)}</div></div>` : '';
    const out = extra.out ? `<div class="gout"><span class="gout-l">Du får ut</span> ${esc(extra.out)}</div>` : '';
    return `<div class="card lift" id="g-${id}">
      <div class="ghead">
        <span class="gnum">${n}</span>
        <div class="gtitle"><h3>${esc(title)}</h3><div class="gsub">${esc(lead)}</div></div>
        ${badge ? `<span class="badge">${esc(badge)}</span>` : ''}
        <a class="gopen" href="#${route}">Öppna modulen →</a>
      </div>
      <ol class="gsteps">${stepHtml}</ol>
      ${out}${demo}${note}${flag}
    </div>`;
  }

  APP.mods.guide = {
    render(el) {
      const toc = [
        ['mangd', 'Mängdning & offert'], ['ritning', 'Mängdning från ritning'], ['radiator', 'Radiatorkors → Altech'],
        ['badrum', 'Badrum → Alterna'], ['hangers', 'Smart Hangers'], ['besparing', 'Besparingskalkyl'],
        ['proj-ritning', 'Projektering (IFC)'], ['kam', 'KAM – prisförhandling'], ['krav', 'Kravspårning'], ['data', 'Data & antaganden'], ['crm', 'CRM efter offerten'], ['kundsida', 'Kundsidan & 3D'], ['stora', 'Stora filer'], ['saljfunk', 'Säljfunktioner'], ['leads', 'Leads'], ['chatt', 'Chatt & agenter'], ['roller', 'Roller & notiser'], ['admin', 'Regler & admin'], ['gdpr', 'Säkerhet & GDPR']
      ].map(([r, t]) => `<a class="gtoc" href="#g-${r}">${esc(t)}</a>`).join('');

      el.innerHTML = `
      <style id="guideCss">
        #g-wrap .gcards{display:grid;gap:16px}
        #g-wrap .ghead{display:flex;align-items:center;gap:13px;flex-wrap:wrap;margin-bottom:12px}
        #g-wrap .gnum{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:11px;
          font:800 15px/1 var(--num);color:#042636;background:linear-gradient(180deg,var(--dahl2),var(--dahl));
          box-shadow:0 6px 16px -6px rgb(0 174 239/.8)}
        #g-wrap .gtitle{flex:1 1 auto;min-width:160px}
        #g-wrap .gtitle h3{font-size:17px}
        #g-wrap .gsub{color:var(--mute);font-size:13px;margin-top:3px}
        #g-wrap .gopen{margin-left:auto;font-weight:600;font-size:13px;white-space:nowrap;text-decoration:none;
          padding:7px 13px;border-radius:99px;color:var(--acc);background:color-mix(in srgb,var(--dahl) 10%,transparent);
          box-shadow:inset 0 0 0 1px rgb(0 174 239/.3);transition:background .18s var(--ease),transform .18s var(--ease)}
        #g-wrap .gopen:hover{background:color-mix(in srgb,var(--dahl) 18%,transparent);transform:translateX(2px)}
        #g-wrap ol.gsteps{list-style:none;margin:0;padding:0;display:grid;gap:9px}
        #g-wrap ol.gsteps li{display:flex;gap:11px;align-items:flex-start;font-size:13.8px;line-height:1.5}
        #g-wrap .gstep{flex:none;display:grid;place-items:center;width:21px;height:21px;border-radius:50%;margin-top:1px;
          font:700 11px/1 var(--num);color:var(--acc);background:color-mix(in srgb,var(--dahl) 13%,var(--card));
          box-shadow:inset 0 0 0 1px rgb(0 174 239/.35)}
        #g-wrap .gout{margin-top:12px;font-size:13px;color:var(--ink);background:color-mix(in srgb,var(--dahl) 5%,var(--card));
          border:1px solid var(--hair);border-radius:10px;padding:9px 12px}
        #g-wrap .gout-l{font-weight:700;color:var(--acc);text-transform:uppercase;letter-spacing:.05em;font-size:11px;margin-right:6px}
        #g-wrap .gtocwrap{display:flex;flex-wrap:wrap;gap:8px;margin:2px 0 4px}
        #g-wrap a.gtoc{font-size:12.5px;font-weight:600;padding:7px 13px;border-radius:99px;text-decoration:none;color:var(--ink);
          background:var(--card);border:1px solid var(--line);box-shadow:var(--sh-1);transition:border-color .18s var(--ease),transform .18s var(--ease),color .18s var(--ease)}
        #g-wrap a.gtoc:hover{border-color:var(--dahl);color:var(--acc);transform:translateY(-2px)}
        #g-wrap .gflow{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
        #g-wrap .gflow .card{animation:floatIn .5s var(--ease) both}
        #g-wrap .gflow .fnum{font:700 13px var(--num);color:var(--dahl);letter-spacing:.04em}
        #g-wrap .gflow h4{margin:6px 0 6px}
        #g-wrap .gflow p{margin:0;color:var(--mute);font-size:13px}
        @media(max-width:820px){#g-wrap .gflow{grid-template-columns:1fr}}
      </style>
      <div id="g-wrap">
        <div class="head">
          <div>
            <h1>Guide – så använder du Dahl Kalkylportal</h1>
            <p>Portalen tar dig från <b>förfrågan</b> (ritningar, handlingar, IFC) till <b>färdig offert och underlag</b> – med
            källhänvisning, granskning och flaggor i varje steg. Nedan går vi igenom varje modul: vad den gör, hur du använder den
            och vad du får ut. Varje modul startar <b>tom</b> – ladda upp ditt eget material eller klicka en exempel-knapp för att se ett färdigt fall.</p>
          </div>
        </div>

        <div class="card">
          <h3>Så funkar det – tre steg</h3>
          <div class="gflow">
            <div class="card hover"><div class="fnum">STEG 1</div><h4>Lägg in underlag</h4><p>Släpp in PDF-ritningar, teknisk beskrivning, radiatorlistor eller en IFC-modell. Portalen läser och kopplar ihop handlingarna.</p></div>
            <div class="card hover"><div class="fnum">STEG 2</div><h4>Granska & rätta</h4><p>Allt som läses in visas med källa, flaggor och granskningspunkter. Du kan korrigera direkt – t.ex. klicka bort felmarkerade rör.</p></div>
            <div class="card hover"><div class="fnum">STEG 3</div><h4>Exportera</h4><p>Dahl-offert (Excel), kundoffert, intern kalkyl, DXF med mängd, Prixel-underlag eller prefab-paket – klart att skicka.</p></div>
          </div>
        </div>

        <div class="card">
          <h3>Innehåll – hoppa direkt</h3>
          <div class="gtocwrap">${toc}</div>
        </div>

        <div class="gcards">

        ${section(1, 'mangd', 'Mängdning & materialoffert', 'mangd', 'VVS',
          'Läs teknisk beskrivning och ritningar tillsammans och få en prissatt mängdlista och offert med källa per rad.',
          [
            { t: 'Skapa projekt', d: 'klicka “Nytt projekt” och släpp in PDF/CSV (teknisk beskrivning + ritningar) under “Lägg till handlingar”.' },
            { t: 'Låt portalen analysera', d: 'positioner, tillbehör och rör läses ut; varje mängd visar vilken handling den kommer från.' },
            { t: 'Granska flaggor', d: 'fliken “Flaggor” visar motsägelser och poster under 100 % säkerhet som behöver ditt beslut.' },
            { t: 'Sätt pris & villkor', d: 'nettopris, rabattsteg (R1/R2) och kalkylgrupp räknas mot kundens prisfil.' },
            { t: 'Exportera', d: '“Dahl-offert (Excel)”, “Kundoffert (CSV)” eller “Intern kalkyl (CSV)”.' }
          ],
          { out: 'Dahl-offert i Excel (försättsblad, offert och analys per produktområde) + mängdlista.', demo: 'Visa demoprojektet', note: 'Två dokumenttyper (TB och ritning) hålls isär men analyseras tillsammans och korsrefereras.' })}

        ${section(2, 'ritning', 'Mängdning från ritning', 'ritning', 'rör',
          'Markera rör automatiskt i en PDF-ritning, rätta för hand, och exportera DXF med mängd.',
          [
            { t: 'Ladda upp ritning', d: 'släpp in en eller flera PDF-blad; rören färgmarkeras per dimension/system.' },
            { t: 'Kalibrera skala', d: 'klicka “Kalibrera med två punkter” och ange ett känt mått så längderna blir korrekta.' },
            { t: 'Rätta rör', d: 'klicka på ett rör för att ta bort felmarkering eller byta kategori; zooma för detalj.' },
            { t: 'Läs etiketter (valfritt)', d: '“Läs SHX/etiketter med OCR” hämtar textetiketter från ritningen.' },
            { t: 'Exportera', d: '“DXF med mängd”, “Rörmängd (CSV)” eller markerade PDF:er för alla blad.' }
          ],
          { out: 'DXF med mängd per rör + rörmängd (CSV).', note: 'Skrafferade ytor och väggar ska inte räknas som rör – felmarkeringar där tar du bort med ett klick.' })}

        ${section(3, 'radiator', 'Radiatorkors → Altech', 'radiator', 'T01–T15',
          'Konvertera en radiatorlista (t.ex. Purmo/Prixel) till Altech enligt Dahls regler och få Excel-underlag.',
          [
            { t: 'Lägg in listan', d: 'klistra in med “Klistra in lista”, eller ladda upp en ritning/TPv4-underlag.' },
            { t: 'Kör korsningen', d: 'klicka “Kör T01–T15” så matchas varje rad mot Altech-sortimentet.' },
            { t: 'Granska träffar', d: 'kontrollera förslag och ev. avvikelser innan export.' },
            { t: 'Exportera', d: '“Excel + Prixel” ger färdigt beställnings- och kalkylunderlag.' }
          ],
          { out: 'Altech-radiatorer med Excel/Prixel-underlag.', demo: 'Exempel: Explora (G40, 46 rader)' })}

        ${section(4, 'badrum', 'Badrum → Alterna', 'badrum', '',
          'Omvandla badrumskrav till Alterna-produkter med mängd och export.',
          [
            { t: 'Lägg in krav', d: 'släpp in badrumsunderlaget; kraven läses in rad för rad.' },
            { t: 'Matcha mot Alterna', d: 'portalen föreslår Alterna-produkter per krav.' },
            { t: 'Exportera', d: '“Exportera (CSV)” för vidare bearbetning.' }
          ],
          { out: 'Alterna-produktlista (CSV).', demo: 'Visa exempel (Ryttargården)' })}

        ${section(5, 'hangers', 'Smart Hangers', 'hangers', 'v0.2',
          'Prefabricerade rörupphängningar ur IFC: Novipro takjärn i taket och en pendel per rör, kapad i unik längd.',
          [
            { t: 'Ladda upp IFC', d: 'släpp in modellerna (A, K, KP, VS); rören läses ut automatiskt.' },
            { t: 'Rören delas i gator', d: 'per systemfamilj (VS, KB m.fl.); samordning mellan familjer föreslås bara där det sparar pengar och tid.' },
            { t: 'Du beslutar', d: 'godkänn eller avvisa varje samordningsförslag – du har sista ordet.' },
            { t: 'Kalkyl- eller produktionsläge', d: 'växla mellan “Kalkylläge” och “Produktionsläge”; frisläpp för konstruktion/produktion.' },
            { t: 'Underlag ut', d: 'pendellängder, takjärn och monteringsunderlag per gata.' }
          ],
          { out: 'Prefab-paket: takjärn, pendlar (unika längder) och gator per systemfamilj.', demo: 'Visa testmodellen', note: 'Gränsvärden och priser är fiktiva startvärden och kalibreras i piloten (kravspec v0.2).' })}

        ${section(6, 'besparing', 'Besparingskalkyl', 'besparing', '',
          'Visa vad ett projekt sparar med färdiga upphängningar jämfört med att kapa och montera på plats.',
          [
            { t: 'Välj underlag', d: 'ange antal upphängningar eller meter stråk med reglaget.' },
            { t: 'Läs jämförelsen', d: 'kalkylen visar besparing i tid och material mot montage på plats.' },
            { t: 'Använd brytpunkten', d: 'se från vilket antal prefab lönar sig.' }
          ],
          { out: 'Besparing i kronor och tid, med brytpunkt.', flag: 'Inköpsfaktor och timpris är portalens startvärden tills Dahls egna läggs in under Data & antaganden.' })}

        ${section(7, 'proj-ritning', 'Projektering ur IFC (2D · 3D)', 'proj-ritning', '2D · 3D',
          'Ta fram rumsförteckning, effektbehov, radiatorer, värmerör och genomföringar direkt ur arkitekt-IFC – även utan rör i modellen.',
          [
            { t: 'Ladda upp IFC', d: 'arkitektmodellen läses in och visas i 2D och 3D.' },
            { t: 'Gå igenom delvyerna', d: 'Rumsförteckning, Effektbehov, Radiatorer, Värmerör, Genomföringar, Ventilation, Kyla, Tappvatten, Sanitet.' },
            { t: 'Korsa vidare', d: '“Radiatorer → Altech” och “Rör → Mängdning & offert” tar resultatet vidare till kalkyl.' },
            { t: 'Exportera', d: 'under “Export” hämtar du underlagen; “Inställningar” styr regler och antaganden.' }
          ],
          { out: 'Rumsförteckning, effektbehov och VVS-underlag ur modellen.', note: '3D-vyn är avskalad till det relevanta – rum, mängd och system – för att hålla fokus.' })}

        ${section(8, 'kam', 'KAM – prisförhandling', 'kam', '',
          'Analysera rabatter och varukorg per kund och ta fram presentations- och justeringsunderlag.',
          [
            { t: 'Utgå från arbetsboken', d: 'portalen laddar prisgrund och rabatter; “Återställ till arbetsboken” nollställer.' },
            { t: 'Analysera', d: 'se marginal och utfall per produktområde och kund; “Varukorgsanalys kund” fördjupar.' },
            { t: 'Exportera', d: '“Exportera presentation (Excel)”, “Justeringsvy (Excel)” eller “Rabattbrev NY (txt)”.' }
          ],
          { out: 'Rabatt- och varukorgsanalys + presentation i Excel.', flag: 'Artikelpriser och rabatter kommer ur Dahls filer. Inköpsfaktor och timpris är startvärden tills Dahls egna läggs in.' })}

        ${section(9, 'krav', 'Kravspårning', 'krav', '',
          'Följ att projektets krav och handlingar är avbockade – med status och täckningsgrad.',
          [
            { t: 'Se status', d: 'badgen i menyn visar hur många krav som är uppfyllda av totalen.' },
            { t: 'Gå igenom kraven', d: 'varje krav visar källa och vad som återstår.' },
            { t: 'Agera på luckor', d: 'öppna relevant modul för att komplettera underlaget.' }
          ],
          { out: 'En tydlig kravlista med täckningsgrad.' })}

        ${section(10, 'data', 'Data & antaganden', 'data', '',
          'En öppen översikt över datakällor, priser och antaganden som kalkylerna vilar på.',
          [
            { t: 'Granska källorna', d: 'se artikelregister, prisgrund, rabatter och konverteringstabeller.' },
            { t: 'Förstå antagandena', d: 'varje modul pekar tillbaka hit för sina gränsvärden.' }
          ],
          { out: 'Full insyn i vad kalkylerna bygger på.', note: 'Alla ekonomiska startvärden är fiktiva under utvecklingen och ersätts med verkliga värden senare.' })}

        ${section(11, 'crm', 'CRM efter offerten', 'crm-dag', 'CRM',
          'Hela säljflödet från uppladdat underlag till vunnen affär, i sex vyer.',
          [
            { t: 'Min dag', d: 'dina öppna affärer, viktad pipeline, heta offerter, förfallna uppgifter och olästa kommentarer.' },
            { t: 'Pipeline', d: 'kanban med sju steg och sannolikheter. Dra ett kort mellan steg, eller byt till listvy.' },
            { t: 'Affär', d: 'steg, värde, boka genomgång och flikar för tidslinje, offertversioner, engagemang, kommentarer, uppgifter och filer.' },
            { t: 'Kunder och uppgifter', d: 'kundregister med kontakter och kundkort. Uppgifter bockas av när de är klara.' },
            { t: 'Rapporter', d: 'vinstandel, dagar till beslut, pipeline per steg och förlustorsaker. Egen rapport per säljare och månad går att exportera till Excel.' }
          ],
          { out: 'Full överblick över vad som händer efter att offerten skickats.',
            note: 'Automatiska stegbyten går aldrig bakåt. "Förlorad" kräver en orsak. Portalens CRM-vyer läser och skriver mot serverns CRM-API med din inloggning. Affären har flikarna Tidslinje, Offerter (med jämförelse rad för rad), Engagemang (lästid och värmekarta), Kommentarer, Uppgifter och Filer. Skicka-dialogen visar mejlet innan det går iväg, och en utskickad länk går att återkalla. Under Inställningar sätter säljchefen sannolikhet per steg och ändrar reglerna. Visar en vy ett fel står felet kvar, och tomma listor betyder att ingen data finns ännu.' })}

        ${section(12, 'kundsida', 'Kundsidan: offert, 3D och beslut', 'crm-affar', '',
          'Kunden får en personlig länk till varje kontakt, med offerten, en 3D-modell och PDF:en.',
          [
            { t: 'Skicka offerten', d: 'skapa en offertversion i Affär och klicka Skicka. Varje kontakt med e-post får en egen länk, som gäller i 30 dagar.' },
            { t: 'Kunden öppnar länken', d: 'sidan visar 3D-modellen, rader grupperade per system och sammanfattningen. Varje rörsträcka är en egen del i 3D. Klick på en del i 3D markerar offertraden med samma system, material och dimension, och klick på en rad scrollar till delen. Offertraderna måste bära nyckeln (system|material|dn) från projekteringen för att kopplingen ska fungera.' },
            { t: 'Kunden väljer optioner', d: 'kryssrutor räknar om totalen direkt. Valda optioner följer med vid godkännandet.' },
            { t: 'Kunden beslutar', d: 'godkänn med namn, titel, e-post och villkor, tacka nej med orsak, eller kommentera en rad eller hela offerten.' },
            { t: 'Du ser vad som händer', d: 'affären flyttas automatiskt, och du får en notis när kunden öppnar, kommenterar eller godkänner.' }
          ],
          { out: 'Kunden kan granska och besluta själv, och du ser när det sker.',
            note: 'Kunden ser bara kundsäkra fält. Inköp, marginal och timmar lämnar aldrig sidan, och det testas automatiskt. Sidan är inte indexerad av sökmotorer och går att skriva ut.',
            flag: 'Godkännandet är bundet till exakt den version kunden öppnade. Ändras offerten efter att kunden öppnat den måste kunden ladda om sidan.' })}

        ${section(13, 'stora', 'Stora filer (IFC och ritningar)', 'proj-ritning', '',
          'Filer upp till flera hundra MB läses i webbläsaren utan att fastna.',
          [
            { t: 'Släpp filen i rutan', d: 'stora IFC-filer läses strömmande, så hela filen inte behöver hållas i minnet.' },
            { t: 'Följ analysen', d: 'rutan visar att den läser och tolkar, med en skanningslinje i stället för att se tom ut.' },
            { t: 'Nästa steg', d: 'modellen öppnas i Projektering och rör och hängare kan mängdas.' }
          ],
          { out: 'Stora underlag går att läsa in utan att webbläsaren fryser.',
            note: 'Uppladdning i delar för filer över cirka 1 GB är byggd i backend, men lagringen är Render-disken och portalen använder den inte än. Exportera en lättare IFC (per våning) om en fil inte går att läsa.' })}

        ${section(14, 'saljfunk', 'Säljfunktioner: poäng, prognos och uppföljning', 'crm-pipeline', '',
          'Hjälpmedel som visar vilka affärer som behöver din uppmärksamhet.',
          [
            { t: 'Affärspoäng', d: 'poäng 0–100 från värme, steg, värde, aktualitet och engagemang. Vikterna är synliga i koden.' },
            { t: 'Prognos', d: 'viktat värde för öppna affärer, per månad efter förväntat avslut, samt bästa fall och redan vunnet.' },
            { t: 'Pipelinegranskning', d: 'inaktiva affärer, stora kalla affärer och heta affärer som stått still.' },
            { t: 'Kundplan', d: 'sex fält per kund och en lista över vad som saknas. Kunden kopplas till KAM med motorns kundnummer.' },
            { t: 'Uppföljningsserier', d: 'fyra steg (samtal och mejl) som förfaller över tid.' },
            { t: 'Kvot och förlustanalys', d: 'vunnet mot mål per månad, och förlorade affärer grupperade på orsak och område.' }
          ],
          { out: 'Du vet var du ska lägga tiden och vad som kan missas.',
            note: 'Poängen är enkla regler, inte en statistisk modell. AI-sammanfattningar och AI-prognos kräver en AI-nyckel respektive historik och är inte byggda.' })}

        ${section(15, 'leads', 'Leads: ärendet innan det är en affär', 'crm-leads', 'ny',
          'Allt som hör av sig är inte en affär. Räknas allt med i pipelinen blir prognosen värdelös, så leads hålls för sig tills de bär.',
          [
            { t: 'Lägg upp leadet', d: 'fyll i det du vet. Namn räcker för att börja; resten fyller du på efter hand.' },
            { t: 'Poängen räknas åt dig', d: 'e-post 20, telefon 10, känd omfattning 20, värde 5 per 100 tkr upp till 30, och källan: rekommendation 20, webb 10, mässa 5, kall 0.' },
            { t: 'Arbeta ned listan', d: 'den sorterar hetast först. Status går ny → kontaktad → kvalificerad.' },
            { t: 'Omvandla', d: 'skapar kund, kontaktperson och affär på steget Förfrågan i ett steg. Leadet pekar sedan på affären, så spåret finns kvar.' },
            { t: 'Avfärda', d: 'det som inte bär markeras avfärdat i stället för att ligga kvar och störa bilden.' }
          ],
          { out: 'Pipelinen innehåller bara riktiga affärer, och inget ärende tappas på vägen.' })}

        ${section(16, 'chatt', 'Chatt och agenterna', 'chatt', 'ny',
          'En intern chatt där både kollegor och agenter är medlemmar i samma kanal. Agenterna utför saker i portalen — de beskriver inte vad du borde göra.',
          [
            { t: 'Skapa en kanal', d: 'välj vilka kollegor och vilka agenter som ska vara med. Fler kan bjudas in senare.' },
            { t: 'Tagga med @', d: '@kund, @pris, @ritning, @projektering, @offert — eller en kollegas namn. Är en agent ensam med dig svarar den utan att taggas.' },
            { t: 'Be om något konkret', d: '"@kund lägg upp Exempel Rör AB med orgnr 556677-8899" skapar kunden på riktigt.' },
            { t: 'Granska underlaget', d: 'varje agentsvar visar vilka verktyg den körde och vad de svarade. Fäll ut och kontrollera.' },
            { t: 'Agenterna säger ifrån', d: 'frågar du Prisagenten om ett pris den inte har underlag för säger den det, i stället för att gissa.' }
          ],
          { out: 'Du får saker gjorda genom att be om dem, och ser alltid på vilket underlag svaret gavs.',
            note: 'Mängdning och IFC-läsning körs i din webbläsare, inte hos agenten. De agenterna öppnar rätt vy åt dig i stället för att påstå att de läst din fil.' })}

        ${section(17, 'roller', 'Roller och realtidsnotiser', 'crm-dag', '',
          'Vem som ser och ändrar vad, och hur du får besked direkt.',
          [
            { t: 'Säljare', d: 'ser och arbetar med sina egna affärer.' },
            { t: 'Säljchef och admin', d: 'ser alla affärer. Admin kan dessutom ändra regler och tilldela roller.' },
            { t: 'Kalkylator', d: 'läser alla affärer och bygger offerter, men ändrar inte steg, skickar inte och kommenterar inte.' },
            { t: 'Notiser', d: 'säljaren får en notis direkt i portalen när kunden öppnar, när affären blir Het, vid kommentar, godkännande eller nej.' }
          ],
          { out: 'Rätt person ser rätt saker, och du behöver inte ladda om för att veta att något hänt.',
            note: 'Notiser når bara affärens ägare. Teams-notiser kräver en webhook-adress från Dahl och är inte aktiverade ännu.' })}

        ${section(18, 'admin', 'Regler och admin', 'crm-dag', 'admin',
          'Admin ställer in de automatiska reglerna och påminnelserna.',
          [
            { t: 'Fyra fasta regler', d: 'ej öppnad efter 3 arbetsdagar, Het utan beslut, kundkommentar och 5 dagar kvar av giltigheten. Varje regel kan stängas av och ändras i dagar och titel.' },
            { t: 'Påminnelse till kund', d: 'av som standard. När den är på skickas ett mejl till kontakten om offerten inte öppnats efter valt antal dagar.' },
            { t: 'Schemalagda jobb', d: 'reglerna och påminnelserna körs var 5:e minut, och händelser äldre än 24 månader rensas.' }
          ],
          { out: 'Du styr själv hur mycket uppföljning som sker automatiskt.',
            note: 'Mejl skickas inte ännu, de köas i utkorgen tills en e-postleverantör är vald.' })}

        ${section(19, 'gdpr', 'Säkerhet och GDPR', 'crm-kunder', '',
          'Kundsidan är skyddad mot skanning och missbruk, och kontaktuppgifter går att exportera och radera.',
          [
            { t: 'Skydd på kundsidan', d: 'sidan är inte sökbar, kan inte bäddas in i andra sidor, och anrop per IP begränsas.' },
            { t: 'Export och radering', d: 'för en kontakt kan du exportera alla uppgifter och radera dem. Godkännanden anonymiseras men beloppet står kvar.' },
            { t: 'Spårning', d: 'sidfoten säger att Dahl ser när offerten öppnas och vilka delar som läses. Skannrar räknas inte som öppningar.' }
          ],
          { out: 'Dahl följer GDPR i sitt kundarbete.',
            note: 'Rensningen efter 24 månader är ett förslag som Dahls dataskyddsansvarige ska bekräfta.' })}
        </div>

        <div class="review" style="margin-top:18px">
          <div class="rhead">Utvecklingsstatus</div>
          <div class="ok"><div>Funktion & flöden är på plats: inläsning, granskning, flaggor, export och projektering ur IFC.</div></div>
          <div class="note"><div>Artikelpriser, rabatter och prisgrund kommer ur Dahls egna filer. Två värden är portalens startvärden tills Dahl lagt in sina: inköpsfaktor och timpris. Så länge de står kvar visas en rad högst upp i portalen. Ändra dem under Data &amp; antaganden och kryssa i att värdena är Dahls, så försvinner raden.</div></div>
          <div class="note"><div>Smart Hangers kalibreras i piloten (kravspec v0.2). PDF-markeringen förfinas löpande för skrafferade ytor och väggar.</div></div>
          <div class="note"><div>CRM: backend är byggd och testad (88 tester). Portalens sex vyer och affärens sex flikar är kopplade till API:t. Kedjan kalkyl → offertversion → utskick → kundsida → beslut går att köra hela vägen. Kundsidan och de nya vyerna är testade i kod, inte i webbläsare.</div></div>
          <div class="note"><div>Inte byggt: e-postleverans, Microsoft Graph, BankID, Teams-notiser, Salesforce-synk, Postgres, AI-funktioner och e2e-test. Dessa väntar på externa kopplingar eller beslut.</div></div>
        </div>
      </div>`;
    }
  };
})();
