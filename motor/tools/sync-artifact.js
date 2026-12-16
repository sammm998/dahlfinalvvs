// Kopierar artefakten (Dahl Kalkylportal) till motor/artifact – motorn kör exakt samma filer.
// Användning: node tools/sync-artifact.js <sökväg till artefaktens filer>
const fs = require('fs'), path = require('path');
const src = path.resolve(process.argv[2] || '../../app'), dst = path.join(__dirname, '..', 'artifact');
const skip = new Set(['lib/tess', 'projektering', 'mod_projektering.js', 'prefab']);
fs.rmSync(dst, { recursive: true, force: true });
(function cp(rel) {
  const s = path.join(src, rel), d = path.join(dst, rel);
  if (skip.has(rel.replace(/\\/g, '/'))) return;
  if (fs.statSync(s).isDirectory()) { fs.mkdirSync(d, { recursive: true }); for (const f of fs.readdirSync(s)) cp(path.join(rel, f)); }
  else fs.copyFileSync(s, d);
})('');
console.log('artefakten kopierad till', dst);
