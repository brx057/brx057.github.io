#!/usr/bin/env node
'use strict';
/* Cambia la contraseña 2, la de las doradas (y migra esa bóveda a v2).  Uso: quemadas-clave2 [carpeta de la página] */
const q = require('./quemadas-lib');
q.changePassword(true).catch((e) => q.fail('no se pudo actualizar: ' + e.message));
