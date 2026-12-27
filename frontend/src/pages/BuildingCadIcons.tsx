/* Ritbordets ikoner. Samma bildspråk som i de stora CAD-programmen: en linje är en linje, en cirkel med en
 * radie är en cirkel, trimma är en sax. Ritade på 16×16 med 1,4 px streck, så att de håller i båda temana. */
import type { JSX } from "react";

const P: Record<string, JSX.Element> = {
  valj: <path d="M3 2l9 5-4 1.2L10.5 13 9 13.8 6.6 9 3.6 11.5z" fill="currentColor" stroke="none" />,
  linje: <><path d="M3 13L13 3" /><circle cx="3" cy="13" r="1.4" fill="currentColor" /><circle cx="13" cy="3" r="1.4" fill="currentColor" /></>,
  polylinje: <path d="M2 13l3-7 4 4 5-7" />,
  rektangel: <rect x="2.5" y="4" width="11" height="8" />,
  cirkel: <><circle cx="8" cy="8" r="5.5" /><path d="M8 8l4-3.5" /><circle cx="8" cy="8" r="1" fill="currentColor" /></>,
  bage: <path d="M2.5 12.5A7 7 0 0 1 13.5 6" />,
  skraffering: <><rect x="2.5" y="2.5" width="11" height="11" /><path d="M2.5 7.5l5-5M2.5 12.5l10-10M7.5 13.5l6-6" /></>,
  text: <path d="M3 4V2.5h10V4M8 2.5v11M6 13.5h4" />,
  matt: <><path d="M2 5v6M14 5v6M2 8h12" /><path d="M4 6.5L2 8l2 1.5M12 6.5L14 8l-2 1.5" /></>,
  hanvisning: <><path d="M3 13l6-6h5" /><path d="M3 13l1-3 2 2z" fill="currentColor" /></>,
  natlinje: <><path d="M8 5v9" strokeDasharray="3 1.5 1 1.5" /><circle cx="8" cy="3.2" r="2.2" /></>,
  vagg: <><path d="M2 5h12M2 11h12" /><path d="M2 5v6M14 5v6" /></>,
  glasfasad: <><path d="M2 6h12M2 10h12M5 6v4M8 6v4M11 6v4" /></>,
  dorr: <><path d="M3 13V3M3 3a10 10 0 0 1 10 10" /><path d="M3 13h10" /></>,
  fonster: <><rect x="2" y="6" width="12" height="4" /><path d="M2 8h12" /></>,
  oppning: <><path d="M2 5h4v6H2M14 5h-4v6h4" /></>,
  bjalklag: <><path d="M2 6l6-3 6 3-6 3z" /><path d="M2 6v3l6 3 6-3V6" /></>,
  tak: <path d="M1.5 9L8 3l6.5 6M3.5 7.5V13h9V7.5" />,
  undertak: <><path d="M2 4h12" /><path d="M3 6.5h10M3 9h10" strokeDasharray="2 1.5" /></>,
  rum: <><rect x="2.5" y="2.5" width="11" height="11" /><path d="M5.5 9h5M8 6.5v5" /></>,
  trappa: <path d="M2 13h3v-3h3V7h3V4h3" />,
  racke: <path d="M2 5h12M3 5v8M6 5v8M9 5v8M12 5v8" />,
  pelare: <><rect x="5" y="5" width="6" height="6" /><path d="M5 5l6 6M11 5l-6 6" /></>,
  balk: <><path d="M2 5h12M2 11h12M8 5v6" /></>,
  platta: <path d="M2 6h12v4H2zM4 10v2M12 10v2" />,
  grund: <path d="M2 4h12M5 4v4h-2v4h10v-4h-2V4" />,
  ror: <><path d="M2 6h7a3 3 0 0 1 3 3v5M2 10h7" /><path d="M14 9v5" /></>,
  kanal: <><rect x="2" y="5" width="12" height="6" /><path d="M2 5l12 6M14 5L2 11" /></>,
  kabelstege: <><path d="M2 5h12M2 11h12M4 5v6M7 5v6M10 5v6M13 5v6" /></>,
  elror: <><path d="M2 7h12M2 9h12" /><circle cx="8" cy="8" r="1.5" /></>,
  utrustning: <><rect x="3" y="3" width="10" height="10" rx="1.5" /><circle cx="8" cy="8" r="2.5" /></>,
  apparat: <><circle cx="8" cy="8" r="5" /><path d="M5 8h6M8 5v6" /></>,
  koppling: <><path d="M2 8h12" /><rect x="6" y="5" width="4" height="6" /></>,
  tomtgrans: <path d="M2 12l3-9 8 2 1 8z" strokeDasharray="3 1.5 1 1.5" />,
  terrang: <path d="M1.5 12c2-4 3-4 5-1s3-6 4-6 2 4 4 7" />,
  flytta: <><path d="M8 1.5v13M1.5 8h13" /><path d="M6 3.5l2-2 2 2M6 12.5l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2" /></>,
  kopiera: <><rect x="2" y="5" width="8" height="8" /><path d="M6 5V2.5h7.5V10H10" /></>,
  rotera: <><path d="M13 8a5 5 0 1 1-1.5-3.6" /><path d="M12 1.8v3h-3" /></>,
  spegla: <><path d="M8 1.5v13" strokeDasharray="2 1.5" /><path d="M6 4L2 12h4zM10 4l4 8h-4z" /></>,
  skala: <><rect x="2" y="7" width="7" height="7" /><path d="M7 2h7v7M14 2L9 7" /></>,
  forskjut: <><path d="M2 12C4 5 9 4 14 4" /><path d="M2 14.5C4.5 8 9 6.5 14 6.5" strokeDasharray="2 1.5" /></>,
  monster: <><rect x="2" y="2" width="4" height="4" /><rect x="10" y="2" width="4" height="4" /><rect x="2" y="10" width="4" height="4" /><rect x="10" y="10" width="4" height="4" /></>,
  trimma: <><circle cx="4" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><path d="M5.3 10.6L12 2M10.7 10.6L4 2" /></>,
  forlang: <><path d="M2 8h8" /><path d="M10 8h2.5" strokeDasharray="1.5 1.2" /><path d="M14 3v10" /></>,
  mat: <><path d="M1.5 11l9.5-9.5 3.5 3.5L5 14.5z" /><path d="M4 11.5l1.5 1.5M6 9.5l1 1M8 7.5l1.5 1.5M10 5.5l1 1" /></>,
};

export function CadIcon({ id, size = 16 }: { id: string; size?: number }) {
  const body = P[id] ?? <rect x="3" y="3" width="10" height="10" rx="2" />;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {body}
    </svg>
  );
}
