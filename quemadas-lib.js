'use strict';
/* quemadas-lib: formato v2 y utilidades comunes de quemadas-subir / quemadas-clave / quemadas-clave2.
   Debe estar en la misma carpeta que esos scripts. Sin dependencias: solo Node. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const KDF = 'PBKDF2-SHA256';
const ITER = 1000000;
const MIN_ITER = 600000;
const MAX_ITER = 5000000;
const MIN_LEN = 16;
const FILE_RE = /^[0-9a-f]{32}\.bin$/;

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

/* ---------- entrada de texto (oculta en terminal) ---------- */
let piped = null;
function ask(q) {
  if (!process.stdin.isTTY) {
    if (!piped) piped = fs.readFileSync(0, 'utf8').split(/\r?\n/);
    return Promise.resolve(piped.shift() || '');
  }
  return new Promise((resolve) => {
    const si = process.stdin;
    let s = '';
    process.stdout.write(q);
    si.setRawMode(true);
    si.resume();
    si.setEncoding('utf8');
    const on = (ch) => {
      if (ch[0] === '\u001b') return;
      for (const c of ch) {
        if (c === '\r' || c === '\n' || c === '\u0004') {
          si.setRawMode(false);
          si.pause();
          si.removeListener('data', on);
          process.stdout.write('\n');
          return resolve(s);
        }
        if (c === '\u0003') {
          process.stdout.write('\n');
          process.exit(130);
        }
        if (c === '\u007f' || c === '\b') s = Array.from(s).slice(0, -1).join('');
        else if (c >= ' ') s += c;
      }
    };
    si.on('data', on);
  });
}

/* ---------- contraseñas ---------- */
function generate() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789'; /* sin i, l, o, 0, 1 */
  const g = () => Array.from({ length: 4 }, () => abc[crypto.randomInt(abc.length)]).join('');
  return [g(), g(), g(), g(), g()].join('-'); /* ~99 bits */
}
async function newPassword(label) {
  let pw = (await ask(label + ' (Enter = generar una segura): ')).normalize('NFC');
  if (!pw) {
    pw = generate();
    console.log('\n  ' + pw + '\n  Guárdala AHORA en un gestor de contraseñas. No se puede recuperar.\n');
  }
  if (Array.from(pw).length < MIN_LEN || new Set(pw).size < 8) fail('demasiado débil (mínimo ' + MIN_LEN + ' caracteres y 8 distintos)');
  if ((await ask('repítela: ')).normalize('NFC') !== pw) fail('no coinciden');
  return pw;
}

/* ---------- cripto ---------- */
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const derive = (pw, saltB64, iter) => crypto.pbkdf2Sync(Buffer.from(pw, 'utf8'), Buffer.from(saltB64, 'base64'), iter, 32, 'sha256');
const aadIndex = (vault, m) => Buffer.from(JSON.stringify(['quemadas', 2, vault, 'index', m.kdf, m.i, m.s]));
const aadFile = (vault, it) => Buffer.from(JSON.stringify(['quemadas', 2, vault, 'file', it.f, it.t, it.m]));

/* relleno Padmé: oculta el tamaño exacto con un costo máximo aproximado del 12 % */
function paddedLength(n) {
  n = Math.max(n, 4096);
  const e = Math.floor(Math.log2(n));
  const step = 2 ** (e - (Math.floor(Math.log2(e)) + 1));
  return Math.ceil(n / step) * step;
}

function gcmOpen(key, buf, aad) {
  if (buf.length < 28) throw new Error('bad');
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12), { authTagLength: 16 });
  if (aad) d.setAAD(aad);
  d.setAuthTag(buf.subarray(buf.length - 16));
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
}
function seal(key, data, aad) {
  const plain = Buffer.alloc(paddedLength(4 + data.length));
  plain.writeUInt32BE(data.length, 0);
  data.copy(plain, 4);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  c.setAAD(aad);
  const out = Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
  plain.fill(0);
  return out;
}
function open(key, buf, aad) {
  const plain = gcmOpen(key, buf, aad);
  const n = plain.readUInt32BE(0);
  if (n > plain.length - 4) throw new Error('bad');
  return plain.subarray(4, 4 + n);
}

/* ---------- bóveda ---------- */
const exists = (dir) => fs.existsSync(path.join(dir, 'meta.json')) && fs.existsSync(path.join(dir, 'index.bin'));

function readMeta(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const legacy = m.v === undefined;
  if (!legacy && (m.v !== 2 || m.kdf !== KDF)) throw new Error('formato desconocido');
  if (!Number.isInteger(m.i) || m.i < MIN_ITER || m.i > MAX_ITER) throw new Error('meta.json alterado (iteraciones)');
  if (typeof m.s !== 'string' || Buffer.from(m.s, 'base64').length !== 16) throw new Error('meta.json alterado (sal)');
  return Object.assign(m, { legacy });
}

/* devuelve null si la contraseña no abre la bóveda (o el índice fue alterado) */
function openIndex(dir, vault, pw) {
  const meta = readMeta(dir);
  const raw = fs.readFileSync(path.join(dir, 'index.bin'));
  const key = derive(meta.legacy ? pw : pw.normalize('NFC'), meta.s, meta.i);
  try {
    const pt = meta.legacy ? gcmOpen(key, raw) : open(key, raw, aadIndex(vault, meta));
    return { meta, key, data: JSON.parse(pt.toString('utf8')) };
  } catch (e) {
    return null;
  }
}

function readEntry(dir, vault, v, it) {
  const buf = fs.readFileSync(path.join(dir, it.f));
  const pt = v.meta.legacy ? gcmOpen(v.key, buf) : open(v.key, buf, aadFile(vault, it));
  if (it.h && sha256(pt) !== it.h) throw new Error('el archivo ' + it.f + ' no coincide con el índice');
  return pt;
}

const writeAtomic = (file, data) => {
  fs.writeFileSync(file + '.tmp', data);
  fs.renameSync(file + '.tmp', file);
};

/* deja la bóveda en un estado coherente si un cambio de contraseña se interrumpió */
function recover(dir) {
  const stage = dir + '.nuevo';
  const old = dir + '.viejo';
  if (!fs.existsSync(dir) && exists(old)) {
    fs.renameSync(old, dir);
    console.log('se recuperó la bóveda anterior (el cambio no llegó a terminar)');
  }
  if (exists(dir)) {
    fs.rmSync(stage, { recursive: true, force: true });
    fs.rmSync(old, { recursive: true, force: true });
  }
}

function backup(root) {
  const dest = path.join(process.env.QUEMADAS_RESPALDOS || path.join(os.homedir(), 'quemadas-respaldos'), new Date().toISOString().replace(/[:.]/g, '-'));
  fs.cpSync(root, dest, { recursive: true });
  return dest;
}

/* ---------- cambio de contraseña (y migración de v1 a v2) ---------- */
async function changePassword(gold) {
  const base = path.resolve(process.argv[2] || process.cwd());
  let root = null;
  for (const c of [base, path.join(base, 'quemadas'), path.basename(base) === 'oro' ? path.dirname(base) : base]) {
    recover(c);
    if (exists(c) && path.basename(c) !== 'oro') { root = c; break; }
  }
  if (!root) fail('no encuentro la carpeta quemadas (usa: quemadas-clave /ruta/de/la/pagina)');
  const goldDir = path.join(root, 'oro');
  recover(goldDir);
  const dir = gold ? goldDir : root;
  const vault = gold ? 'gold' : 'main';
  if (!exists(dir)) fail('esa bóveda todavía no existe');

  const oldPw = await ask('contraseña actual' + (gold ? ' de las doradas' : '') + ': ');
  const v = openIndex(dir, vault, oldPw);
  if (!v) fail('contraseña incorrecta (o índice alterado)');
  const list = Array.isArray(v.data) ? v.data : v.data.items;
  if (!Array.isArray(list)) fail('el índice no es válido');
  for (const it of list) if (!it || !FILE_RE.test(it.f) || !fs.existsSync(path.join(dir, it.f))) fail('falta un archivo del índice');

  const pw = await newPassword('contraseña nueva' + (gold ? ' de las doradas' : ''));
  if (pw === oldPw.normalize('NFC')) fail('es igual a la actual');
  const otherDir = gold ? root : goldDir;
  if (exists(otherDir) && openIndex(otherDir, gold ? 'main' : 'gold', pw)) fail('tiene que ser distinta a la de la otra bóveda');

  console.log('respaldo en: ' + backup(root));
  const stage = dir + '.nuevo';
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage);
  const meta = { v: 2, kdf: KDF, i: ITER, s: crypto.randomBytes(16).toString('base64') };
  const key = derive(pw, meta.s, meta.i);
  try {
    const renamed = new Map();
    for (const it of list) {
      const id = it.f + '|' + it.t + '|' + it.m;
      if (renamed.has(id)) { it.f = renamed.get(id); continue; }
      const pt = readEntry(dir, vault, v, it);
      const next = Object.assign({}, it, { f: crypto.randomBytes(16).toString('hex') + '.bin', h: sha256(pt) });
      const out = seal(key, pt, aadFile(vault, next));
      if (!open(key, out, aadFile(vault, next)).equals(pt)) throw new Error('falló la verificación');
      fs.writeFileSync(path.join(stage, next.f), out);
      renamed.set(id, next.f);
      Object.assign(it, next);
    }
    writeAtomic(path.join(stage, 'index.bin'), seal(key, Buffer.from(JSON.stringify(v.data)), aadIndex(vault, meta)));
    writeAtomic(path.join(stage, 'meta.json'), JSON.stringify(meta));
    for (const n of fs.readdirSync(dir)) {
      if (n === 'meta.json' || n === 'index.bin' || n.endsWith('.tmp') || FILE_RE.test(n)) continue;
      fs.cpSync(path.join(dir, n), path.join(stage, n), { recursive: true });
    }
    const check = openIndex(stage, vault, pw);
    if (!check) throw new Error('falló la verificación del índice');
    for (const it of list) readEntry(stage, vault, check, it);
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true });
    fail('no se pudo actualizar; no se cambió nada: ' + e.message);
  }
  fs.renameSync(dir, dir + '.viejo');
  fs.renameSync(stage, dir);
  fs.rmSync(dir + '.viejo', { recursive: true, force: true });
  console.log('listo (formato v2)');
}

module.exports = {
  KDF, ITER, FILE_RE, fail, ask, newPassword, generate, sha256, derive, aadIndex, aadFile, paddedLength,
  seal, open, exists, readMeta, openIndex, readEntry, writeAtomic, recover, changePassword,
};
