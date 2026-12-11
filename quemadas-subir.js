#!/usr/bin/env node
'use strict';
/*
  quemadas-subir — cifra las carpetas de fotos/videos y arma la carpeta quemadas/ de la página.
  Uso:  quemadas-subir [origen] [destino]
    origen   carpeta con subcarpetas (cada subcarpeta = un botón). Por defecto:
             /storage/emulated/0/Download/miperfil/memes2.1
    destino  por defecto, la carpeta "quemadas" junto a la carpeta de origen.
  Si una carpeta trae SUBCARPETAS adentro, esa carpeta sale dorada y primero en la lista,
  y para ver lo de adentro pide una SEGUNDA contraseña (se guarda en quemadas/oro/).
  Contraseña 1: quemadas-clave   |   Contraseña 2: quemadas-clave2
  Lo que no cambió no se vuelve a cifrar. Necesita quemadas-lib.js al lado. Sin dependencias: solo Node.
*/
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const q = require('./quemadas-lib');
const { fail, ask, FILE_RE } = q;

const DEF_SRC = '/storage/emulated/0/Download/miperfil/memes2.1';
const GOLD_DIR = 'oro';
const TYPES = {
  '.jpg': ['img', 'image/jpeg'], '.jpeg': ['img', 'image/jpeg'], '.png': ['img', 'image/png'],
  '.webp': ['img', 'image/webp'], '.avif': ['img', 'image/avif'],
  '.mp4': ['vid', 'video/mp4'], '.m4v': ['vid', 'video/mp4'], '.webm': ['vid', 'video/webm'],
  '.mov': ['vid', 'video/quicktime'],
};
const col = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

/* ---------- leer el origen: cada subcarpeta es un botón ---------- */
const clip = (n) => Array.from(n).slice(0, 80).join('');
const visible = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((x) => !x.name.startsWith('.'));
const byName = (a, b) => col.compare(a.name, b.name);

function filesOf(dir, label, skipped) {
  const files = [];
  const inner = visible(dir);
  for (const f of inner.filter((x) => x.isFile()).sort(byName)) {
    const t = TYPES[path.extname(f.name).toLowerCase()];
    if (t) files.push({ p: path.join(dir, f.name), t: t[0], m: t[1] });
    else skipped.push(label + '/' + f.name);
  }
  return { files, inner };
}

function scan(src) {
  const folders = []; /* carpetas normales: contraseña 1 */
  const golds = []; /* carpetas con subcarpetas: contraseña 2 */
  const skipped = [];
  const entries = visible(src);
  for (const e of entries.filter((x) => x.isDirectory()).sort(byName)) {
    const dir = path.join(src, e.name);
    const subs = [];
    for (const s of visible(dir).filter((x) => x.isDirectory()).sort(byName)) {
      const label = e.name + '/' + s.name;
      const { files, inner } = filesOf(path.join(dir, s.name), label, skipped);
      for (const d of inner.filter((x) => x.isDirectory())) skipped.push(label + '/' + d.name + ' (más de dos niveles no se usa)');
      if (files.length) subs.push({ name: clip(s.name), files });
    }
    if (subs.length) {
      golds.push({ name: clip(e.name), subs });
      for (const f of visible(dir).filter((x) => x.isFile())) skipped.push(e.name + '/' + f.name + ' (suelto en una carpeta con subcarpetas: métele una subcarpeta)');
      continue;
    }
    const { files } = filesOf(dir, e.name, skipped);
    if (files.length) folders.push({ name: clip(e.name), files });
  }
  for (const e of entries.filter((x) => x.isFile())) skipped.push(e.name);
  return { folders, golds, skipped };
}

/* ---------- que los originales sin cifrar nunca puedan acabar en GitHub ---------- */
function repoOf(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return null;
  }
}
function guardGit(src, dest) {
  const dr = repoOf(path.dirname(dest));
  if (dr) {
    const ig = path.join(dr, '.gitignore');
    const cur = fs.existsSync(ig) ? fs.readFileSync(ig, 'utf8') : '';
    const add = ['*.nuevo/', '*.viejo/', '*.tmp'].filter((l) => !cur.split(/\r?\n/).includes(l));
    if (add.length) fs.appendFileSync(ig, (cur && !cur.endsWith('\n') ? '\n' : '') + add.join('\n') + '\n');
  }
  const root = repoOf(src);
  if (!root) return;
  const git = (...a) => execFileSync('git', ['-c', 'safe.directory=*', '-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const rel = path.relative(root, src) || '.';
  let tracked;
  try { tracked = git('ls-files', '--', rel).trim(); } catch (e) { fail('el origen está dentro de un repositorio git y no pude comprobarlo; sácalo de ahí'); }
  if (tracked) fail('PELIGRO: hay originales SIN CIFRAR registrados en git (' + rel + '). Mira la sección C1 del informe.');
  try { git('check-ignore', '-q', '--', rel); } catch (e) {
    fail('PELIGRO: "' + rel + '" está dentro del repositorio y no está en .gitignore. Muévela fuera o añade esa línea a .gitignore.');
  }
}

/* ---------- una bóveda = meta.json + index.bin + archivos .bin, con su propia contraseña ---------- */
async function openVault(dir, vault, askOld, askNew, hint) {
  const hasMeta = fs.existsSync(path.join(dir, 'meta.json'));
  const hasIndex = fs.existsSync(path.join(dir, 'index.bin'));
  if (hasMeta !== hasIndex) fail('bóveda incompleta en ' + dir + ' (falta meta.json o index.bin): restáurala; no se tocó nada');
  if (hasMeta) {
    if (q.readMeta(dir).legacy) fail('esta bóveda es del formato antiguo: migra primero con ' + hint);
    const pw = (await ask(askOld)).normalize('NFC');
    const v = q.openIndex(dir, vault, pw);
    if (!v) fail('contraseña incorrecta o índice alterado (' + hint + ')');
    return { dir, vault, meta: v.meta, key: v.key, prev: v.data, pw };
  }
  const pw = await q.newPassword(askNew);
  const meta = { v: 2, kdf: q.KDF, i: q.ITER, s: crypto.randomBytes(16).toString('base64') };
  return { dir, vault, meta, key: q.derive(pw, meta.s, meta.i), prev: [], pw, fresh: true };
}

/* groups: [{ d: carpeta, g: subcarpeta (solo bóveda 2), files }] — lo que ya está cifrado y no cambió se reutiliza */
function syncVault(v, groups) {
  fs.mkdirSync(v.dir, { recursive: true });
  const prev = Array.isArray(v.prev) ? v.prev : v.prev.items || [];
  const known = new Map();
  for (const it of prev) {
    if (it && it.h && FILE_RE.test(it.f) && fs.existsSync(path.join(v.dir, it.f))) known.set(it.h + '|' + it.t + '|' + it.m, it.f);
  }
  const items = [];
  let fresh = 0;
  for (const gr of groups) {
    for (const f of gr.files) {
      const data = fs.readFileSync(f.p);
      const h = q.sha256(data);
      let name = known.get(h + '|' + f.t + '|' + f.m);
      if (!name) {
        name = crypto.randomBytes(16).toString('hex') + '.bin';
        const aad = q.aadFile(v.vault, { f: name, t: f.t, m: f.m });
        const out = q.seal(v.key, data, aad);
        if (!q.open(v.key, out, aad).equals(data)) fail('falló la verificación');
        q.writeAtomic(path.join(v.dir, name), out);
        fresh++;
      }
      const it = { f: name, t: f.t, m: f.m, d: gr.d };
      if (gr.g !== undefined) it.g = gr.g;
      it.h = h;
      items.push(it);
    }
  }
  return { items, fresh };
}

/* el índice se escribe al final; después se borran los cifrados que ya no usa nadie */
function commitVault(v, payload, items) {
  q.writeAtomic(path.join(v.dir, 'index.bin'), q.seal(v.key, Buffer.from(JSON.stringify(payload), 'utf8'), q.aadIndex(v.vault, v.meta)));
  if (v.fresh) q.writeAtomic(path.join(v.dir, 'meta.json'), JSON.stringify({ v: 2, kdf: v.meta.kdf, i: v.meta.i, s: v.meta.s }));
  const used = new Set(items.map((x) => x.f));
  for (const n of fs.readdirSync(v.dir)) {
    if ((FILE_RE.test(n) && !used.has(n)) || n.endsWith('.tmp')) fs.rmSync(path.join(v.dir, n), { force: true });
  }
}

async function main() {
  const src = path.resolve(process.argv[2] || DEF_SRC);
  const dest = path.resolve(process.argv[3] || path.join(path.dirname(src), 'quemadas'));
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) fail('no encuentro la carpeta de origen');
  guardGit(src, dest);

  const { folders, golds, skipped } = scan(src);
  if (!folders.length && !golds.length) fail('no hay carpetas con fotos o videos');

  const goldDir = path.join(dest, GOLD_DIR);
  q.recover(dest);
  q.recover(goldDir);
  const v1 = await openVault(dest, 'main', 'contraseña: ', 'contraseña nueva', 'quemadas-clave');

  const wasGold = new Set(Array.isArray(v1.prev) ? [] : v1.prev.locked || []);
  const downgraded = folders.filter((f) => wasGold.has(f.name)).map((f) => f.name);
  if (downgraded.length && (await ask('Estas carpetas doradas pasarían a la contraseña 1: ' + downgraded.join(', ') + '. Escribe MOVER para seguir: ')) !== 'MOVER') fail('cancelado; no se cambió nada');

  let v2 = null;
  if (golds.length) {
    v2 = await openVault(goldDir, 'gold', 'contraseña de las carpetas doradas: ', 'contraseña NUEVA para las doradas (distinta a la otra)', 'quemadas-clave2');
    if (v2.pw === v1.pw) fail('las dos contraseñas tienen que ser distintas (cambia una)');
  } else if (fs.existsSync(goldDir)) {
    if ((await ask('Ya no hay carpetas doradas en el origen. Escribe BORRAR para eliminar esa bóveda: ')) !== 'BORRAR') fail('cancelado; no se cambió nada');
  }

  const r1 = syncVault(v1, folders.map((fo) => ({ d: fo.name, files: fo.files })));
  const groups2 = [];
  for (const go of golds) for (const su of go.subs) groups2.push({ d: go.name, g: su.name, files: su.files });
  const r2 = v2 ? syncVault(v2, groups2) : { items: [], fresh: 0 };

  commitVault(v1, golds.length ? { v: 2, items: r1.items, locked: golds.map((g) => g.name) } : r1.items, r1.items);
  if (v2) commitVault(v2, r2.items, r2.items);
  else if (fs.existsSync(goldDir)) fs.rmSync(goldDir, { recursive: true, force: true });

  const n = (k, a, b) => k + (k === 1 ? a : b);
  console.log('listo: ' + n(folders.length, ' carpeta', ' carpetas') + ', ' + r1.items.length + ' archivos (' + r1.fresh + ' nuevos)');
  if (golds.length) {
    const subs = groups2.length;
    console.log('doradas: ' + n(golds.length, ' carpeta', ' carpetas') + ' con ' + n(subs, ' subcarpeta', ' subcarpetas') + ', ' + r2.items.length + ' archivos (' + r2.fresh + ' nuevos)');
  }
  if (skipped.length) console.log('omitidos (formato no admitido, sueltos o demasiado adentro): ' + skipped.join(', '));
}

main().catch((e) => fail('no se pudo completar: ' + (e && e.message)));
