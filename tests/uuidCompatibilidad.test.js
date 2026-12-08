// TSK-045. Compatibilidad de uuid 11.1.1 forzado bajo sequelize 6.37.8, fuera del rango que Sequelize declara.
// Aceptación temporal para desarrollo y pruebas controladas; no aprueba su uso en producción. Ninguna prueba solicita conectar a una base de datos.

// Importa las aserciones estrictas de Node para comparar resultados sin conversiones implícitas.
import assert from 'node:assert/strict';
// Importa la lectura síncrona de archivos y carpetas para inspeccionar manifiestos y librerías instaladas.
import { readFileSync, readdirSync } from 'node:fs';
// Importa createRequire para cargar módulos CommonJS desde un punto concreto.
import { createRequire } from 'node:module';
// Importa utilidades de rutas independientes del sistema operativo.
import { dirname, join } from 'node:path';
// Importa el ejecutor de pruebas de Node.
import test from 'node:test';

// Crea una función require que resuelve paquetes desde la ubicación de este archivo.
const require = createRequire(import.meta.url);
// Localiza el módulo de utilidades de Sequelize, que requiere uuid.
const rutaUtilidades = require.resolve('sequelize/lib/utils');
// Crea un require que resuelve exactamente como lo haría ese archivo de Sequelize.
const requireDeSequelize = createRequire(rutaUtilidades);
// Carga uuid tal como lo recibe Sequelize, por la vía CommonJS.
const uuid = requireDeSequelize('uuid');
// Carga las piezas reales de Sequelize que generan o declaran identificadores.
const { Sequelize, DataTypes, Transaction } = require('sequelize');

// Indica si un texto es un UUID válido de la versión pedida.
function esVersion(valor, version) {
  // Valida primero el formato y después compara el número de versión.
  return uuid.validate(valor) && uuid.version(valor) === version;
}

// Lee un archivo JSON situado en una ruta relativa a este archivo de pruebas.
function leerJson(relativa) {
  // Resuelve la ruta sin depender de la carpeta desde la que se ejecute y convierte el texto en objeto.
  return JSON.parse(readFileSync(new URL(relativa, import.meta.url), 'utf8'));
}

// Verifica por qué archivo entra Sequelize a uuid.
test('uuid: Sequelize resuelve la compilación CommonJS de 11.1.1', () => {
  // Obtiene la ruta que se cargaría desde Sequelize.
  const ruta = requireDeSequelize.resolve('uuid');
  // Comprueba que sea el punto de entrada CommonJS, normalizando los separadores de Windows.
  assert.match(ruta.replaceAll('\\', '/'), /node_modules\/uuid\/dist\/cjs\/index\.js$/);
  // Comprueba que esa carpeta se declare CommonJS, de modo que require no dependa de cargar módulos ES.
  assert.equal(JSON.parse(readFileSync(join(dirname(ruta), 'package.json'), 'utf8')).type, 'commonjs');
  // Comprueba que la versión resuelta sea la forzada.
  assert.equal(JSON.parse(readFileSync(join(dirname(ruta), '..', '..', 'package.json'), 'utf8')).version, '11.1.1');
});

// Verifica la vía de módulos ES; depende de que npm ubique uuid en la raíz de node_modules, como fija el lockfile.
test('uuid: la importación ESM resuelve su compilación y genera v1 y v4 válidos', async () => {
  // Obtiene la dirección que resolvería una importación.
  const ruta = import.meta.resolve('uuid');
  // Comprueba que apunte a la compilación de módulos ES.
  assert.match(ruta, /node_modules\/uuid\/dist\/esm\/index\.js$/);
  // Carga el módulo de forma asíncrona.
  const modulo = await import('uuid');
  // Genera y valida un identificador de versión 1.
  assert.equal(esVersion(modulo.v1(), 1), true);
  // Genera y valida un identificador de versión 4.
  assert.equal(esVersion(modulo.v4(), 4), true);
});

// Verifica las dos funciones que Sequelize usa, llamadas sin argumentos como hace la librería.
test('uuid: v1 y v4 por require generan formatos válidos sin repeticiones en la muestra', () => {
  // Reúne cada función con su número de versión.
  const generadores = [[uuid.v1, 1], [uuid.v4, 4]];
  // Recorre ambas funciones.
  for (const [generar, version] of generadores) {
    // Genera una muestra de dos mil identificadores.
    const muestra = Array.from({ length: 2000 }, () => generar());
    // Comprueba que todos tengan el formato y la versión correctos.
    assert.equal(muestra.every((valor) => esVersion(valor, version)), true);
    // Comprueba que ninguno se repita dentro de la muestra.
    assert.equal(new Set(muestra).size, muestra.length);
  }
});

// Verifica los valores por defecto UUIDV1 y UUIDV4 mediante la API pública, sin guardar nada.
test('Sequelize: los valores por defecto UUIDV1 y UUIDV4 funcionan con uuid 11', () => {
  // Crea una instancia sin credenciales; construir registros en memoria no requiere conexión.
  const sequelize = new Sequelize({ dialect: 'mysql', logging: false });
  // Define un modelo ficticio que no pertenece al esquema del proyecto.
  const Ejemplo = sequelize.define('Ejemplo', {
    // Declara una columna cuyo valor por defecto es un UUID de versión 1.
    uno: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV1 },
    // Declara una columna cuyo valor por defecto es un UUID de versión 4.
    cuatro: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4 }
  });
  // Construye el primer registro en memoria.
  const primero = Ejemplo.build();
  // Construye el segundo registro en memoria.
  const segundo = Ejemplo.build();
  // Comprueba que el primer campo sea de versión 1.
  assert.equal(esVersion(primero.uno, 1), true);
  // Comprueba que el segundo campo sea de versión 4.
  assert.equal(esVersion(primero.cuatro, 4), true);
  // Comprueba que cada registro reciba un valor distinto de versión 1.
  assert.notEqual(primero.uno, segundo.uno);
  // Comprueba que cada registro reciba un valor distinto de versión 4.
  assert.notEqual(primero.cuatro, segundo.cuatro);
});

// Verifica los identificadores internos de transacción sin iniciar ninguna.
test('Sequelize: los identificadores de transacción son UUID v4', () => {
  // Crea una instancia sin credenciales.
  const sequelize = new Sequelize({ dialect: 'mysql', logging: false });
  // Construye el objeto, que genera su identificador sin ejecutar operaciones de base de datos.
  const transaccion = new Transaction(sequelize, {});
  // Comprueba que el identificador sea de versión 4.
  assert.equal(esVersion(transaccion.id, 4), true);
});

// Revisa el texto de la librería; solo detecta llamadas literales a require de uuid.
test('Sequelize: sus require literales de uuid solo obtienen v1 o v4', () => {
  // Obtiene la carpeta del código compilado de Sequelize.
  const carpeta = dirname(rutaUtilidades);
  // Recorre esa carpeta y conserva únicamente los archivos JavaScript.
  const archivos = readdirSync(carpeta, { recursive: true }).filter((nombre) => nombre.endsWith('.js'));
  // Define el patrón que captura la propiedad tomada después de cada require de uuid.
  const patron = /require\(["']uuid["']\)(\.\w+)?/g;
  // Reúne, de todos los archivos, la propiedad que sigue a cada require de uuid.
  const usos = archivos.flatMap((nombre) => [...readFileSync(join(carpeta, nombre), 'utf8').matchAll(patron)].map((hallazgo) => hallazgo[1]));
  // Comprueba que exista al menos un uso, para que la verificación no sea vacía.
  assert.ok(usos.length > 0);
  // Comprueba que ninguno tome v3, v5, v6 ni el módulo completo.
  assert.equal(usos.every((uso) => uso === '.v1' || uso === '.v4'), true);
});

// Relacionada con el aviso GHSA-w5hq-g745-h8pq: prueba solo un caso de búfer insuficiente (8 bytes, desplazamiento 4) en v3, v5 y v6; no acredita la corrección completa del aviso.
test('aviso: 11.1.1 rechaza un búfer insuficiente en v3, v5 y v6 sin modificarlo', () => {
  // Reúne las tres llamadas, que escriben en el búfer recibido a partir del desplazamiento cuatro.
  const llamadas = {
    // Genera la versión 3 con un nombre ficticio y el espacio de nombres DNS.
    v3: (bufer) => uuid.v3('ejemplo', uuid.v3.DNS, bufer, 4),
    // Genera la versión 5 con los mismos datos.
    v5: (bufer) => uuid.v5('ejemplo', uuid.v5.DNS, bufer, 4),
    // Genera la versión 6 sin opciones.
    v6: (bufer) => uuid.v6({}, bufer, 4)
  };
  // Recorre cada función con su nombre.
  for (const [nombre, llamar] of Object.entries(llamadas)) {
    // Prepara un búfer de ocho bytes, demasiado pequeño, relleno con un patrón reconocible.
    const bufer = new Uint8Array(8).fill(170);
    // Comprueba que la llamada se rechace con un error de rango.
    assert.throws(() => llamar(bufer), RangeError, nombre);
    // Comprueba que no se haya escrito parcialmente.
    assert.equal(bufer.every((byte) => byte === 170), true, nombre);
  }
});

// Control positivo: con espacio suficiente las mismas funciones sí escriben, y solo dentro de los 16 bytes previstos.
test('aviso: con búfer suficiente, v3, v5 y v6 escriben solo en su intervalo', () => {
  // Reúne cada llamada con el número de versión que debe producir.
  const llamadas = [
    // Prueba la versión 3 con datos ficticios.
    [3, (bufer) => uuid.v3('ejemplo', uuid.v3.DNS, bufer, 4)],
    // Prueba la versión 5 con los mismos datos.
    [5, (bufer) => uuid.v5('ejemplo', uuid.v5.DNS, bufer, 4)],
    // Prueba la versión 6 sin opciones.
    [6, (bufer) => uuid.v6({}, bufer, 4)]
  ];
  // Recorre las tres funciones.
  for (const [version, llamar] of llamadas) {
    // Prepara un búfer de veinticuatro bytes con margen antes y después del identificador.
    const bufer = new Uint8Array(24).fill(170);
    // Genera el identificador dentro del búfer.
    llamar(bufer);
    // Comprueba que los bytes 4 a 19 formen un UUID de la versión esperada.
    assert.equal(esVersion(uuid.stringify(bufer.slice(4, 20)), version), true);
    // Comprueba que los cuatro bytes anteriores no se modificaran.
    assert.equal(bufer.slice(0, 4).every((byte) => byte === 170), true);
    // Comprueba que los cuatro bytes posteriores tampoco se modificaran.
    assert.equal(bufer.slice(20).every((byte) => byte === 170), true);
  }
});

// Vigila la decisión autorizada: versiones exactas, sequelize solo de desarrollo y una única copia de uuid.
test('dependencias: sequelize es solo de desarrollo y su uuid está sustituido por 11.1.1', () => {
  // Lee el manifiesto del Backend.
  const manifiesto = leerJson('../package.json');
  // Lee el árbol fijado en el lockfile.
  const { packages } = leerJson('../package-lock.json');
  // Comprueba la versión exacta de sequelize como dependencia de desarrollo.
  assert.equal(manifiesto.devDependencies.sequelize, '6.37.8');
  // Comprueba que sequelize no figure entre las dependencias de producción.
  assert.equal(manifiesto.dependencies.sequelize, undefined);
  // Comprueba la versión exacta del controlador MySQL.
  assert.equal(manifiesto.dependencies.mysql2, '3.24.6');
  // Comprueba que la sustitución se limite a uuid bajo sequelize.
  assert.deepEqual(manifiesto.overrides, { sequelize: { uuid: '11.1.1' } });
  // Comprueba que el lockfile marque sequelize como paquete de desarrollo.
  assert.equal(packages['node_modules/sequelize'].dev, true);
  // Documenta el rango declarado por sequelize; si cambia, hay que revisar la sustitución.
  assert.equal(packages['node_modules/sequelize'].dependencies.uuid, '^8.3.2');
  // Busca todas las copias de uuid fijadas en cualquier nivel del árbol.
  const copias = Object.keys(packages).filter((ruta) => ruta.endsWith('node_modules/uuid'));
  // Comprueba que exista una sola copia, sin ninguna anidada con otra versión.
  assert.deepEqual(copias, ['node_modules/uuid']);
  // Comprueba que esa copia sea la versión autorizada.
  assert.equal(packages['node_modules/uuid'].version, '11.1.1');
  // Comprueba que el sequelize instalado coincida con la versión autorizada.
  assert.equal(leerJson('../node_modules/sequelize/package.json').version, '6.37.8');
  // Comprueba que el mysql2 instalado coincida con la versión autorizada.
  assert.equal(leerJson('../node_modules/mysql2/package.json').version, '3.24.6');
});
