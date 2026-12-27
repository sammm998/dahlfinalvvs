/* Byggnaden i 3D för kunden: GLB-modellen som säljaren lagt upp på projektet, i verkliga material.
 *
 * I läget "intro" flyger kameran in över byggnaden, från högt och långt bort till nära och lågt, på ungefär sju
 * sekunder; sedan kan kunden snurra själv. Med reducerad rörelse i systemet hoppar den direkt till slutbilden.
 * Modellen hämtas med kundens eget bevis (kall), aldrig med en öppen länk. */
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { t as tr } from "../i18n";

type Props = {
  hamta: () => Promise<Blob>;
  intro?: boolean;
  introMs?: number;
  onIntroKlar?: () => void;
  hoppa?: boolean;          // hoppa direkt till slutbilden
  className?: string;
};

const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

export default function KundModell3D({ hamta, intro = false, introMs = 7000, onIntroKlar, hoppa = false, className }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [lage, setLage] = useState<"laddar" | "klar" | "fel">("laddar");
  const [interagerat, setInteragerat] = useState(false);
  const klarRef = useRef(onIntroKlar); klarRef.current = onIntroKlar;
  const hoppaRef = useRef(hoppa); hoppaRef.current = hoppa;

  useEffect(() => {
    const el = host.current; if (!el) return;
    let levande = true, raf = 0;
    const R = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    R.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    R.outputColorSpace = THREE.SRGBColorSpace; R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 1.05;
    R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap;
    el.appendChild(R.domElement);
    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(R);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; scene.environment = env;
    scene.add(new THREE.HemisphereLight(0xdfeaf5, 0x8a7f72, 0.55));
    const sol = new THREE.DirectionalLight(0xfff3e2, 2.1); sol.castShadow = true; sol.shadow.mapSize.set(2048, 2048); sol.shadow.bias = -0.0004; scene.add(sol, sol.target);
    const cam = new THREE.PerspectiveCamera(38, 1, 0.1, 5000);
    const ctl = new OrbitControls(cam, R.domElement); ctl.enableDamping = true; ctl.dampingFactor = 0.08; ctl.enabled = !intro;
    ctl.maxPolarAngle = Math.PI * 0.495; ctl.autoRotateSpeed = 0.55;
    const stopAuto = () => { ctl.autoRotate = false; setInteragerat(true); };
    R.domElement.addEventListener("pointerdown", stopAuto); R.domElement.addEventListener("wheel", stopAuto, { passive: true });

    const storlek = () => { const w = el.clientWidth || 1, h = el.clientHeight || 1; R.setSize(w, h, false); R.domElement.style.width = "100%"; R.domElement.style.height = "100%"; cam.aspect = w / h; cam.updateProjectionMatrix(); };
    const ro = new ResizeObserver(storlek); ro.observe(el); storlek();

    const ingenRorelse = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let flyg: { t0: number; r: number; c: THREE.Vector3 } | null = null;
    const vy = (k: number, r: number, c: THREE.Vector3) => {
      // från högt och långt bort (58°, 5 r) till lågt med hela huset i bild (24°, 2,6 r), med ett halvt varv runt
      const e = ease(k), az = -2.4 + 1.9 * e, pol = THREE.MathUtils.degToRad(58 - 34 * e),
        d = r * (5 - 2.4 * e) * Math.pow(Math.max(1, 1 / cam.aspect), 0.8);   // på en stående skärm längre bort, så huset ryms
      cam.position.set(c.x + d * Math.cos(pol) * Math.cos(az), c.y + d * Math.sin(pol), c.z + d * Math.cos(pol) * Math.sin(az));
      ctl.target.copy(c).add(new THREE.Vector3(0, r * 0.08 * (1 - e), 0)); cam.lookAt(ctl.target);
    };

    hamta().then((b) => b.arrayBuffer()).then((buf) => new Promise<any>((ok, nej) => new GLTFLoader().parse(buf, "", ok, nej))).then((gltf) => {
      if (!levande) return;
      const m = gltf.scene as THREE.Object3D;
      const box = new THREE.Box3().setFromObject(m); const c = box.getCenter(new THREE.Vector3()); const s = box.getSize(new THREE.Vector3());
      m.position.sub(new THREE.Vector3(c.x, box.min.y, c.z)); scene.add(m);
      m.traverse((o: any) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; const mt = o.material; if (mt && mt.transparent) { mt.depthWrite = false; o.castShadow = false; } } });
      const r = Math.max(s.x, s.y, s.z) * 0.6 || 10; const mitt = new THREE.Vector3(0, s.y * 0.38, 0);
      // mark som tar emot skugga, och solen ställd efter husets storlek
      const mark = new THREE.Mesh(new THREE.CircleGeometry(r * 4, 96), new THREE.ShadowMaterial({ opacity: 0.22 }));
      mark.rotation.x = -Math.PI / 2; mark.position.y = -0.01; mark.receiveShadow = true; scene.add(mark);
      sol.position.set(r * 1.4, r * 2.4, r * 1.1); sol.target.position.set(0, 0, 0);
      const sc = sol.shadow.camera as THREE.OrthographicCamera; sc.left = sc.bottom = -r * 1.8; sc.right = sc.top = r * 1.8; sc.near = 0.5; sc.far = r * 8; sc.updateProjectionMatrix();
      cam.near = Math.max(0.05, r / 500); cam.far = r * 40; cam.updateProjectionMatrix();
      ctl.minDistance = r * 0.25; ctl.maxDistance = r * 8;
      if (intro && !ingenRorelse) { flyg = { t0: performance.now(), r, c: mitt }; vy(0, r, mitt); }
      else { vy(1, r, mitt); ctl.enabled = true; ctl.autoRotate = !intro; klarRef.current?.(); }
      setLage("klar");
    }).catch(() => { if (levande) setLage("fel"); });

    const loop = (nu: number) => {
      raf = requestAnimationFrame(loop);
      if (flyg) {
        const k = hoppaRef.current ? 1 : Math.min(1, (nu - flyg.t0) / introMs); vy(k, flyg.r, flyg.c);
        if (k >= 1) { flyg = null; ctl.enabled = true; ctl.autoRotate = true; klarRef.current?.(); }
      } else ctl.update();
      R.render(scene, cam);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      levande = false; cancelAnimationFrame(raf); ro.disconnect(); ctl.dispose();
      R.domElement.removeEventListener("pointerdown", stopAuto);
      scene.traverse((o: any) => { o.geometry?.dispose?.(); const mt = o.material; (Array.isArray(mt) ? mt : mt ? [mt] : []).forEach((x: any) => x.dispose?.()); });
      env.dispose(); pmrem.dispose(); R.dispose(); R.forceContextLoss?.(); R.domElement.remove();
    };
  }, [hamta, intro, introMs]);

  return (
    <div className={`kp-3d ${className || ""}`} ref={host}>
      {lage === "laddar" && <div className="kp-3d-status"><span className="kp-laddar" />{tr("Bygger upp din byggnad i 3D…")}</div>}
      {lage === "fel" && <div className="kp-3d-status">{tr("3D-modellen kunde inte visas i den här webbläsaren.")}</div>}
      {lage === "klar" && !interagerat && !intro && <div className="kp-3d-tips">{tr("Dra för att snurra · scrolla för att zooma")}</div>}
    </div>
  );
}
