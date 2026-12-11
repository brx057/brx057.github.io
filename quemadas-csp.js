#!/usr/bin/env node
'use strict';
/* Recalcula la CSP de index.html. Ejecútalo SIEMPRE que edites un <script>; si no, la página no funcionará.
   Uso: node quemadas-csp.js [index.html] */
const fs = require('fs');
const crypto = require('crypto');
const file = process.argv[2] || 'index.html';
const html = fs.readFileSync(file, 'utf8');
const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((m) => "'sha256-" + crypto.createHash('sha256').update(m[1].replace(/\r\n/g, '\n')).digest('base64') + "'");
if (!hashes.length) throw new Error('no hay scripts');
fs.writeFileSync(file, html.replace(/script-src [^;]+;/, 'script-src ' + hashes.join(' ') + ';'));
console.log('CSP actualizada (' + hashes.length + ' scripts)');
