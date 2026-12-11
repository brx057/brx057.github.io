#!/usr/bin/env node
'use strict';
/* Cambia la contraseña 1 (y migra esa bóveda al formato v2).  Uso: quemadas-clave [carpeta de la página] */
const q = require('./quemadas-lib');
q.changePassword(false).catch((e) => q.fail('no se pudo actualizar: ' + e.message));
