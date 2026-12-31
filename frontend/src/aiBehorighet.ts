import { useEffect, useState } from "react";
import { api } from "./api";

/* Vilka AI-moduler den inloggade får använda (backend/app/ai_access.py). Läses en gång per sidladdning.
 * null medan svaret inte kommit: då visas knapparna som vanligt, och servern svarar ändå med orsaken. */
let svar: Promise<string[] | null> | null = null;

export function aiModuler(): Promise<string[] | null> {
  if (!svar) svar = api.me().then((m: any) => (Array.isArray(m?.ai?.moduler) ? m.ai.moduler : null)).catch(() => null);
  return svar;
}

export function useAiModul(modul: "beskrivning" | "ritning" | "agent"): boolean {
  const [ok, setOk] = useState(true);
  useEffect(() => { let alive = true; aiModuler().then((m) => { if (alive && m) setOk(m.includes(modul)); }); return () => { alive = false; }; }, [modul]);
  return ok;
}
