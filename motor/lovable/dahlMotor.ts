// src/lib/dahlMotor.ts – klient för Dahl-motorn (Dahl Kalkylportalen som API på plattformen).
// Allt räknas i motorn; frontenden visar bara. Inloggning med plattformens konto (samma som dahlfinalvvs).
export const API_BASE = (import.meta as any).env?.VITE_DAHL_API ?? "https://dahlfinalvvs-production.up.railway.app";
const M = `${API_BASE}/api/motor`;

const TOKEN_KEY = "dahl.token";
export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  set token(t: string | null) { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); },
  async login(email: string, password: string) {
    const body = new URLSearchParams({ username: email, password });
    const r = await fetch(`${API_BASE}/api/auth/login`, { method: "POST", body });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || "Inloggningen misslyckades");
    const j = await r.json(); auth.token = j.access_token; return j as { email: string; role: string };
  },
  async me() { const r = await fetch(`${API_BASE}/api/auth/me`, { headers: hdr() }); if (!r.ok) throw new Error("Inte inloggad"); return r.json(); },
  logout() { auth.token = null; },
};
const hdr = (extra: Record<string, string> = {}) => ({ ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}), ...extra });

async function json<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`${M}${path}`, { ...init, headers: hdr(init.headers as any) });
  if (r.status === 401) { auth.token = null; throw new Error("Inloggningen har gått ut – logga in igen"); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).fel || `Fel ${r.status}`);
  return r.json();
}
export type FileResult = { blob: Blob; filename: string };
async function file(path: string, init: RequestInit = {}): Promise<FileResult> {
  const r = await fetch(`${M}${path}`, { ...init, headers: hdr(init.headers as any) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).fel || `Fel ${r.status}`);
  const fn = decodeURIComponent(r.headers.get("x-filename") || "") || "fil";
  return { blob: await r.blob(), filename: fn };
}
export function saveFile({ blob, filename }: FileResult) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const form = (fields: Record<string, string | undefined>, files: Record<string, File[] | undefined>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v != null) fd.append(k, v);
  for (const [k, list] of Object.entries(files)) for (const f of list || []) fd.append(k, f, f.name);
  return fd;
};
const postJson = (b: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json" } });

// ---------- typer ----------
export type Kund = { nr: string; namn: string; adj: number; bonus: [number, number][]; src: string; rb?: string };
export type Artikel = { rsk: string; benamning: string; kalkylgrupp: string; enhet?: string; pris?: Pris };
export type Pris = { brutto: number; rabatt: number; rabattFinns: boolean; netto: number; inkop: number; inkopKalla: string; lager: 0 | 1 | null; marginal: number | null; summa: number; inkSumma: number };
export type RorRad = { kategori: string; beteckning: string; system: string | null; dn: number | null; meter: number; etiketter: number; status: "Uppmätt" | "Granska"; cad_lager: string; farg: [number, number, number] };
export type Blad = { namn: string; fil: string; sida: number; typ: string; ocr: boolean; skala: number | null; skalkalla: string | null; varning: string | null;
  papper_mm: [number, number]; cad_lager: number; entiteter: number; beteckningar_lasta: number; beteckningar_kopplade: number; ej_placerade: string[]; skrafferat_undantaget_m: number;
  kategorier: { kategori: string; meter: number; granska_meter: number; farg: [number, number, number] }[]; rader: RorRad[] };
export type Mangdrad = { pos: string; kod: string; text: string; antal: number | null; enhet: string; kalla: string; status: string; sakerhet: number; artikel: { rsk: string; benamning: string; kalkylgrupp: string } | null;
  forslag: { rsk: string; benamning: string }[]; kategori: string | null; option: boolean; reglerbar: boolean; granska: boolean; motivering: string | null };
export type Offertrad = { pos: string; rsk: string; benamning: string; kalkylgrupp: string; antal: number; enhet: string; brutto: number; rabatt: number; netto: number; summa: number; inkop?: number; inkop_kalla?: string; marginal_pct?: number | null; lager?: 0 | 1 | null; timmar?: number; option: boolean };
export type MangdSvar = { projekt: string; entreprenadform: { form: string; how: string }; kund: { nr: string; namn: string }; offerttyp: "material" | "kalkyl";
  mangdlista: Mangdrad[]; flaggor: { typ: string; key: string; text: string }[]; forutsattningar: { text: string; code: string; page: number; sec: string }[]; gransdragning: any[];
  offert: { rader: Offertrad[]; optioner: Offertrad[]; ej_med: { pos: string; text: string; status: string }[]; summa_netto: number; optioner_netto: number; arbete: number; totalt: number; inkop?: number; tackningsbidrag?: number; marginal_pct?: number | null; bonus_pct: number } };
export type KamTot = { pgNu: number; pgNy: number; nnNu: number; nnNy: number; antal: number; brvNu: number; brvNy: number; brvDiff: number; prisDiff: number; inprisDiff: number };
export type KamGrupp = { kalkylgrupp: string; namn: string; rabatt_nu: number; rabatt_ny: number; manadspris: string; flyttad: boolean; nyskapad: boolean; kund: KamTot; riks: KamTot };
// Andelar (brv*, prisDiff, inprisDiff, forandring_andel) är bråk: 0,035 = 3,5 %. Rabatter, säkerhet och marginal_pct är redan i procent.
export type KamOmrade = { omrade: string; namn: string; pgNu: number; pgNy: number; nnNu: number; nnNy: number; brvNu: number; brvNy: number; prisDiff: number; inprisDiff: number };
export type Kundpresentation = { idag: number; nytt: number; forandring_kr: number; forandring_andel: number;
  omraden: { omrade: string; namn: string; idag: number; nytt: number; forandring_kr: number; forandring_andel: number }[];
  rabattgrupper: { kalkylgrupp: string; namn: string; rabatt_idag: number; rabatt_ny: number; idag: number; nytt: number; effekt_kr: number; forandring_andel: number }[];
  artiklar: { artikel: string; benamning: string; antal_ar: number; nettopris_idag: number; nettopris_nytt: number; forandring_andel: number; effekt_kr: number }[] };
export type Hangare = { id: string; plan: string; x: number; y: number; z: number; uk: number; ukSrc: string; pipes: string[]; dims: number[]; tj: number; pend: number; pendL: number; sp: number; [k: string]: unknown };
export type HangerRor = { sys: string; fam: string; od: number; mat: string; pend: number | null; hole: number; holeDev: number; svep: "trad" | "kyl" | "isol"; art: string; bygg: number; bort: boolean; annan?: boolean; guid?: string };
export type Flagga = { k: string; lvl: "STOPP" | "VARNING" | "INFO"; title: string; text: string; action: string; ids: string[]; extra: string[] };
export type Forslag = { key: string; plan: string; strak: string; a: string; b: string; gap: number; width: number; kvot: number; Lc: number; Nc: number; mat: number; min: number; kr: number; farg: "grön" | "gul"; beslut: "godkänd" | "avvisad" | null };
// Smart Hangers v0.2: Plan-Stråk-Löpnummer (t.ex. 17-S02-014), takjärn i taket och en pendel per rör (rr), hålnummer från indexhålet
export type HangarSvar = { modeller: { namn: string; typ: string }[]; hangers: (Hangare & { strakKey: string; gata: number; L: number; nInf: number; infHal: number[]; rr: HangerRor[]; flags: string[]; delad: boolean; pall?: string; pallPos?: number; ukSrc: string })[];
  runs: number; skipped: unknown[]; reasons: string[]; besparing: Besparing; flags: Record<string, Flagga>; forslag: Forslag[]; lev: { k: string; ok: boolean; txt: string }[]; plans: { plan: string; namn: string; elev: number; strak: number }[] };
export type Besparing = { n: number; meter: number; trad: number; pre: number; besparing: number; andel: number; timmarTrad: number; timmarPrefab: number; material: number; "forädling": number; arbeteTrad: number; arbetePrefab: number;
  erKalkylIdag: number; overskottIdag: number; besparingMotKalkyl: number; "forädlingPerSt": number; brytpunkt: number | null; kurva: { n: number; andel: number }[]; antaganden: Record<string, number | boolean>; fiktiva: boolean };
export type BadrumRad = { nr: string | null; krav: string; antal: number; kategori: string | null; tolkat: Record<string, unknown>; forslag: { rsk: string; benamning: string; varfor: string[] } | null;
  kandidater: { rsk: string; benamning: string; varfor: string[] }[]; facit?: { rsk: string; benamning: string | null; stammer: boolean; fel: boolean; orsak: string | null } };
export type Krav = { datum: string; kalla: string; krav: string; modul: string; status: string; kommentar: string };

// ---------- API ----------
export const motor = {
  health: () => fetch(`${M}/health`).then(r => r.json()) as Promise<{ ok: boolean; artefakt: string; data: boolean }>,
  meta: () => json<{ artefakt: string; moduler: string[]; artiklar: number; kunder: Kund[]; installningar: { reviewThreshold: number; inkopsfaktor: number; timpris: number } }>("/meta"),
  kunder: () => json<Kund[]>("/kunder"),
  artiklar: (q: string, opt: { kund?: string; limit?: number } = {}) => json<Artikel[]>(`/artiklar?${new URLSearchParams({ q, ...(opt.kund ? { kund: opt.kund } : {}), limit: String(opt.limit ?? 30) })}`),

  // PDF → CAD → rör följda från beteckningarna, mängdade, markerade och kategoriserade
  ritning: (filer: File[], opt: { skala?: number; ocr?: boolean } = {}) =>
    json<{ blad: Blad[] }>(`/ritning?${new URLSearchParams({ ...(opt.skala ? { skala: String(opt.skala) } : {}), ...(opt.ocr === false ? { ocr: "0" } : {}) })}`, { method: "POST", body: form({}, { fil: filer }) }),
  ritningFil: (filer: File[], format: "markerad-pdf" | "csv" | "dxf" | "dwg", opt: { skala?: number; utanMangd?: boolean } = {}) =>
    file(`/ritning?${new URLSearchParams({ format, ...(opt.skala ? { skala: String(opt.skala) } : {}), ...(opt.utanMangd ? { mangd: "0" } : {}) })}`, { method: "POST", body: form({}, { fil: filer }) }),

  tb: (fil: File) => json<any>("/tb", { method: "POST", body: form({}, { fil: [fil] }) }),
  mangd: (in_: { tb?: File[]; ritningar?: File[]; bom?: File[]; projekt?: string; kund?: string; offerttyp?: "material" | "kalkyl"; intern?: boolean }) =>
    json<MangdSvar>(`/mangd${in_.intern === false ? "?intern=0" : ""}`, { method: "POST", body: form({ projekt: in_.projekt, kund: in_.kund, offerttyp: in_.offerttyp }, { tb: in_.tb, ritning: in_.ritningar, bom: in_.bom }) }),
  mangdOffertXlsx: (in_: { tb?: File[]; ritningar?: File[]; bom?: File[]; projekt?: string; kund?: string; offerttyp?: "material" | "kalkyl" }) =>
    file("/mangd?format=offert-xlsx", { method: "POST", body: form({ projekt: in_.projekt, kund: in_.kund, offerttyp: in_.offerttyp }, { tb: in_.tb, ritning: in_.ritningar, bom: in_.bom }) }),
  mangdDemo: () => json<MangdSvar>("/mangd/demo"),

  radiator: (in_: { filer?: File[]; rader?: string[]; projekt?: string; exempel?: "explora" }) =>
    in_.filer?.length ? json<any>("/radiator", { method: "POST", body: form({ json: JSON.stringify({ projekt: in_.projekt }) }, { fil: in_.filer }) }) : json<any>("/radiator", postJson(in_)),
  radiatorXlsx: (in_: { filer?: File[]; rader?: string[]; projekt?: string; exempel?: "explora" }) =>
    in_.filer?.length ? file("/radiator?format=xlsx", { method: "POST", body: form({ json: JSON.stringify({ projekt: in_.projekt }) }, { fil: in_.filer }) }) : file("/radiator?format=xlsx", postJson(in_)),

  badrum: (rader: { krav: string; antal?: number }[]) => json<any[]>("/badrum", postJson({ rader })),
  hangare: (ifc: File[], uk?: Record<string, number>) => json<HangarSvar>("/hangare", { method: "POST", body: form({ uk: uk ? JSON.stringify(uk) : undefined }, { fil: ifc }) }),
  hangareDemo: () => json<HangarSvar>("/hangare", postJson({ demo: true })),
  // Dahl Prefab – besparing (Sebastians formler, räknas i motorn): n = antal upphängningar, övriga fält valfria (mp, hm, hl, nt, an, am, tp i timmar, rp, df, lr)
  besparing: (n: number, opt: Partial<{ mp: number; hm: number; hl: number; nt: number; an: number; am: number; tp: number; rp: number; df: number; lr: boolean }> = {}) => json<Besparing>("/besparing", postJson({ n, ...opt })),
  // Badrum → Alterna: förslag per kravrad, med jämförelse mot manuellt facit när "facit" (RSK) skickas med
  badrum: (rader: { nr?: string; krav: string; antal?: number; facit?: string }[]) => json<BadrumRad[]>("/badrum", postJson({ rader })),
  badrumDemo: () => json<BadrumRad[]>("/badrum/demo"),

  kam: (rabattNy: Record<string, number> = {}) => json<{ kund: string; kalla: string; totalt: { kund: KamTot; riks: KamTot }; andrade_grupper: number }>("/kam/berakna", postJson({ rabattNy })),
  kamGrupper: (rabattNy: Record<string, number> = {}, q = "", limit = 300) => json<KamGrupp[]>(`/kam/grupper?${new URLSearchParams({ q, limit: String(limit) })}`, postJson({ rabattNy })),
  kamOmraden: (rabattNy: Record<string, number> = {}) => json<KamOmrade[]>("/kam/omraden", postJson({ rabattNy })),
  kamKundpresentation: (rabattNy: Record<string, number> = {}) => json<Kundpresentation>("/kam/kundpresentation", postJson({ rabattNy })),
  kamLosa: (kalkylgrupp: string, mal: "brv" | "inpris", rabattNy: Record<string, number> = {}) => json<any>("/kam/losa", postJson({ kalkylgrupp, mal, rabattNy })),
  kamFil: (vad: "justeringsvy" | "rabattbrev" | "varukorg" | "kundpresentation-xlsx", rabattNy: Record<string, number> = {}) => file(`/kam/${vad}`, postJson({ rabattNy })),

  krav: () => json<Krav[]>("/krav"),
};
