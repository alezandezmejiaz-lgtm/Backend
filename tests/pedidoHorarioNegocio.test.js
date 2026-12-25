// TSK-087 / TSK-094 (E1, M13, 13.2.2). Pruebas de la interpretación de configuracion_negocio con CIERRE POR DEFECTO y horario oficial. Sin base de datos.
// Horario oficial (decisión del propietario 2026-12-25; DERCAS 3 y 7.6.5 sin modificar): lunes a sábado de 00:00 a 24:00 en America/Guayaquil, domingo cerrado; la configuración solo puede estrecharlo.
// El formato JSON es PROVISIONAL (DP-12 pendiente); los horarios de estas pruebas son ficticios.

// Ejecución de procesos hijos para comprobar la independencia de la zona del equipo.
import { spawnSync } from 'node:child_process';
// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Funciones bajo prueba.
import { estaAbierto, interpretarConfiguracionNegocio, interpretarHorario } from '../src/utils/horarioNegocio.js';
// Configuración abierta de referencia.
import { configuracionAbierta } from './dobles/pedidoDobles.js';

// Zona del negocio como cadena, para construir horarios.
const ZONA = 'America/Guayaquil';
// Instante del viernes 2027-01-15 a las 14:00 en Guayaquil (19:00 UTC).
const VIERNES_14 = Date.UTC(2027, 0, 15, 19, 0, 0) / 1000;
// Construye el instante UTC (segundos) de una hora local de Guayaquil (UTC−5) del mes de enero de 2027.
const local = (dia, hora, minuto = 0, segundo = 0) => Date.UTC(2027, 0, dia, hora + 5, minuto, segundo) / 1000;
// Horario oficial completo como lo interpretaría la configuración: lunes a sábado de 00:00 a 24:00.
const OFICIAL = interpretarHorario({ zona: ZONA, dias: [1, 2, 3, 4, 5, 6].map((dia) => ({ dia, abre: '00:00', cierra: '24:00' })) });

// Caso de prueba: interpretarHorario acepta un horario válido y devuelve un intervalo por día en segundos.
test('interpretarHorario acepta un horario válido y devuelve un intervalo por día en segundos', () => {
  // Interpreta lunes de 14:00 a 24:00.
  const horario = interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '14:00', cierra: '24:00' }] });
  // El mapa tiene el intervalo esperado.
  assert.deepEqual([...horario.entries()], [[1, [50400, 86400]]]);
  // También acepta el JSON como texto, como lo entregan algunos controladores.
  assert.equal(interpretarHorario(JSON.stringify({ zona: ZONA, dias: [{ dia: 6, abre: '14:00', cierra: '23:00' }] })).size, 1);
  // La configuración puede estrechar el horario oficial.
  assert.deepEqual([...interpretarHorario({ zona: ZONA, dias: [{ dia: 2, abre: '15:30', cierra: '22:00' }] }).entries()], [[2, [55800, 79200]]]);
  // El domingo (0) no es un día válido.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 0, abre: '00:00', cierra: '24:00' }] }), null);
  // El horario oficial completo contiene seis días.
  assert.equal(OFICIAL.size, 6);
});

// Caso de prueba: interpretarHorario rechaza ampliar la ventana oficial o usar días fuera de 0 a 6.
test('interpretarHorario rechaza ampliar la ventana 00:00–24:00 y los días fuera de 1 a 6', () => {
  // Cierre un minuto posterior a las 24:00.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '08:00', cierra: '24:01' }] }), null);
  // Cierre a las 25:00.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '08:00', cierra: '25:00' }] }), null);
  // Apertura anterior a las 00:00 (valor negativo sin cero inicial).
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '-1:00', cierra: '20:00' }] }), null);
  // Apertura anterior a las 00:00 (valor negativo con cero inicial).
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '-01:00', cierra: '20:00' }] }), null);
  // El día 7 no existe.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 7, abre: '00:00', cierra: '24:00' }] }), null);
  // El día -1 no existe.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: -1, abre: '00:00', cierra: '24:00' }] }), null);
  // Un día inválido invalida toda la configuración aunque los demás sean correctos.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '08:00', cierra: '20:00' }, { dia: 7, abre: '08:00', cierra: '20:00' }] }), null);
  // Más de siete días implica repetir alguno.
  assert.equal(interpretarHorario({ zona: ZONA, dias: Array.from({ length: 8 }, (_, i) => ({ dia: i % 7, abre: '08:00', cierra: '20:00' })) }), null);
  // Horario de 24 horas: igual a la ventana oficial, no la amplía y por tanto es válido.
  assert.notEqual(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '00:00', cierra: '24:00' }] }), null);
  assert.notEqual(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '13:59', cierra: '24:00' }] }), null);
  assert.notEqual(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '14:00', cierra: '24:00' }] }), null);
  assert.equal(interpretarHorario({ zona: ZONA, dias: [0, 1, 2, 3, 4, 5, 6].map((dia) => ({ dia, abre: '14:00', cierra: '24:00' })) }), null);
});

// Caso de prueba: interpretarHorario rechaza cualquier forma inválida (cierre por defecto).
test('interpretarHorario rechaza cualquier forma inválida (cierre por defecto)', () => {
  // Día de ejemplo válido.
  const d = { dia: 1, abre: '14:00', cierra: '20:00' };
  // Formas inválidas.
  const invalidos = [
    // Ausente, nulo o texto ilegible.
    undefined, null, 'no-json', '{no-json', 5, [],
    // Zona distinta o ausente.
    { zona: 'UTC', dias: [d] }, { dias: [d] },
    // Claves adicionales en la raíz.
    { zona: ZONA, dias: [d], extra: 1 },
    // Lista de días vacía o con más de siete elementos.
    { zona: ZONA, dias: [] }, { zona: ZONA, dias: Array.from({ length: 8 }, (_, i) => ({ dia: i % 7, abre: '14:00', cierra: '15:00' })) },
    // Día repetido, fuera de rango o no entero.
    { zona: ZONA, dias: [d, d] }, { zona: ZONA, dias: [{ ...d, dia: 7 }] }, { zona: ZONA, dias: [{ ...d, dia: -1 }] }, { zona: ZONA, dias: [{ ...d, dia: 1.5 }] }, { zona: ZONA, dias: [{ ...d, dia: '1' }] },
    // Horas mal formadas.
    { zona: ZONA, dias: [{ ...d, abre: '25:00' }] }, { zona: ZONA, dias: [{ ...d, abre: '9:00' }] }, { zona: ZONA, dias: [{ ...d, cierra: '24:30' }] }, { zona: ZONA, dias: [{ ...d, abre: '24:00' }] },
    // Apertura no anterior al cierre.
    { zona: ZONA, dias: [{ ...d, abre: '20:00', cierra: '20:00' }] }, { zona: ZONA, dias: [{ ...d, abre: '21:00', cierra: '20:00' }] },
    // Día con claves adicionales o faltantes.
    { zona: ZONA, dias: [{ ...d, extra: 1 }] }, { zona: ZONA, dias: [{ dia: 1, abre: '14:00' }] }
  ];
  // Cada uno devuelve null.
  for (const valor of invalidos) assert.equal(interpretarHorario(valor), null);
});

// Caso de prueba: interpretarConfiguracionNegocio exige las tres columnas válidas y entrega horario, modalidades y métodos.
test('interpretarConfiguracionNegocio exige las tres columnas válidas y entrega horario, modalidades y métodos', () => {
  // Configuración válida.
  const negocio = interpretarConfiguracionNegocio(configuracionAbierta());
  // Trae las tres partes.
  assert.deepEqual([negocio.modalidades, negocio.metodos, negocio.horario instanceof Map], [{ retiro: true, domicilio: false }, { efectivo: true, banca_movil: false }, true]);
  // La configuración de referencia cubre los siete días.
  assert.equal(negocio.horario.size, 6);
  // Sin fila, el resultado es null y significa cierre.
  assert.equal(interpretarConfiguracionNegocio(null), null);
  // Sin fila definida, también.
  assert.equal(interpretarConfiguracionNegocio(undefined), null);
  // Una sola columna inválida invalida toda la configuración (JSON ilegible, día 7, valores no booleanos, claves de más).
  for (const cambios of [{ horarios_json: null }, { horarios_json: '{no-json' }, { horarios_json: { zona: ZONA, dias: [{ dia: 7, abre: '14:00', cierra: '24:00' }] } }, { modalidades_json: { domicilio: true } }, { modalidades_json: { retiro: true, domicilio: 'si' } }, { modalidades_json: { retiro: true, domicilio: null } }, { modalidades_json: { retiro: true, domicilio: true, otra: true } }, { modalidades_json: { retiro: 1, domicilio: 0 } }, { metodos_pago_json: { efectivo: true, banca_movil: false, otro: true } }, { metodos_pago_json: 'x' }]) assert.equal(interpretarConfiguracionNegocio(configuracionAbierta(cambios)), null);
  assert.deepEqual(interpretarConfiguracionNegocio(configuracionAbierta({ modalidades_json: { retiro: true } })).modalidades, { retiro: true, domicilio: null });
  assert.deepEqual(interpretarConfiguracionNegocio(configuracionAbierta({ modalidades_json: '{"retiro":false,"domicilio":true}' })).modalidades, { retiro: false, domicilio: true });
  // Una fila con horarios_json ausente (propiedad inexistente) también cierra.
  assert.equal(interpretarConfiguracionNegocio({ modalidades_json: { retiro: true, domicilio: false }, metodos_pago_json: { efectivo: true, banca_movil: false } }), null);
});

// Caso de prueba: estaAbierto: a las 00:00 abre, a las 23:59:59 sigue abierto y a las 24:00 (00:00 del día siguiente) el intervalo semiabierto excluye el cierre.
test('estaAbierto: 00:00 abre, 14:00 sigue abierto, 23:59:59 sigue abierto y 24:00 excluye el cierre del día (semiabierto)', () => {
  // A las 00:00:00 del viernes el límite de apertura está incluido.
  assert.equal(estaAbierto(OFICIAL, local(15, 0)), true);
  // A las 14:00:00 del viernes sigue abierto.
  assert.equal(estaAbierto(OFICIAL, VIERNES_14), true);
  // A las 23:59:59 del viernes sigue abierto.
  assert.equal(estaAbierto(OFICIAL, local(15, 23, 59, 59)), true);
  // A las 24:00 del viernes (00:00 del sábado) el sábado abre porque también es día comercial.
  assert.equal(estaAbierto(OFICIAL, local(16, 0)), true);
  // Un horario solo del viernes de 00:00 a 24:00: a las 23:59:59 abierto y a las 24:00 cerrado (el cierre se excluye y el sábado no figura).
  const soloViernes = interpretarHorario({ zona: ZONA, dias: [{ dia: 5, abre: '00:00', cierra: '24:00' }] });
  // Abierto hasta el último segundo.
  assert.equal(estaAbierto(soloViernes, local(15, 23, 59, 59)), true);
  // Cerrado a las 24:00 en punto.
  assert.equal(estaAbierto(soloViernes, local(16, 0)), false);
  // El cambio de día UTC no altera el resultado: viernes 21:00 local ya es sábado 02:00 UTC.
  assert.equal(estaAbierto(OFICIAL, Date.UTC(2027, 0, 16, 2, 0, 0) / 1000), true);
});

// Caso de prueba: estaAbierto: el domingo está cerrado todo el día y un día ausente de la configuración está cerrado.
test('estaAbierto: el domingo está cerrado todo el día y un día ausente está cerrado', () => {
  // Domingo a las 00:00:00 locales (05:00 UTC).
  assert.equal(estaAbierto(OFICIAL, local(17, 0)), false);
  // Domingo a las 15:00 locales (20:00 UTC).
  assert.equal(estaAbierto(OFICIAL, Date.UTC(2027, 0, 17, 20, 0, 0) / 1000), false);
  // Domingo a las 23:59:59 locales.
  assert.equal(estaAbierto(OFICIAL, local(17, 23, 59, 59)), false);
  // Lunes a las 00:00 locales abre otra vez.
  assert.equal(estaAbierto(OFICIAL, local(18, 0)), true);
  // Un horario solo del viernes deja cerrado el sábado.
  const soloViernes = interpretarHorario({ zona: ZONA, dias: [{ dia: 5, abre: '14:00', cierra: '24:00' }] });
  // Sábado a las 15:00 locales.
  assert.equal(estaAbierto(soloViernes, Date.UTC(2027, 0, 16, 20, 0, 0) / 1000), false);
  // Una configuración sin el domingo lo deja cerrado.
  assert.equal(estaAbierto(soloViernes, local(17, 15)), false);
  // Cierre exacto de un intervalo parcial: excluido.
  const parcial = interpretarHorario({ zona: ZONA, dias: [{ dia: 5, abre: '14:00', cierra: '15:00' }] });
  // A las 15:00 en punto está cerrado.
  assert.equal(estaAbierto(parcial, VIERNES_14 + 3600), false);
});

// Caso de prueba: una configuración que estrecha el horario deja cerrado todo lo que queda fuera de ella.
test('estaAbierto: una configuración que estrecha (lunes 08:00–20:00) cierra fuera de ella', () => {
  // Solo los lunes de 08:00 a 20:00.
  const lunes = interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '14:30', cierra: '20:00' }] });
  // Lunes 2027-01-18 a las 07:59:59: cerrado.
  assert.equal(estaAbierto(lunes, local(18, 14, 29, 59)), false);
  // A las 08:00:00: abre (límite incluido).
  assert.equal(estaAbierto(lunes, local(18, 14, 30)), true);
  // A las 19:59:59: abierto.
  assert.equal(estaAbierto(lunes, local(18, 19, 59, 59)), true);
  // A las 20:00:00: cierra (límite excluido).
  assert.equal(estaAbierto(lunes, local(18, 20)), false);
  // A las 00:00 del lunes: cerrado aunque la ventana oficial lo permita.
  assert.equal(estaAbierto(lunes, local(18, 0)), false);
  // El martes, que no figura: cerrado.
  assert.equal(estaAbierto(lunes, local(19, 10)), false);
  // Domingo a mediodía, que no figura: cerrado.
  assert.equal(estaAbierto(lunes, local(17, 12)), false);
});

// Caso de prueba: estaAbierto intersecta siempre con la ventana oficial aunque reciba un mapa que la amplía.
test('estaAbierto intersecta siempre con la ventana oficial aunque reciba un mapa que la amplía', () => {
  // Mapa construido sin pasar por la interpretación: domingo y viernes con apertura negativa y cierre posterior a las 24:00.
  const ampliado = new Map([[0, [-3600, 100000]], [5, [-3600, 100000]]]);
  // Viernes a las 00:00:00 locales: abre.
  assert.equal(estaAbierto(ampliado, local(15, 0)), true);
  // Viernes a las 23:59:59 locales: abierto.
  assert.equal(estaAbierto(ampliado, local(15, 23, 59, 59)), true);
  // El sábado no figura en el mapa: cerrado; un cierre declarado más allá de las 24:00 no se extiende al día siguiente.
  assert.equal(estaAbierto(ampliado, local(16, 0)), false);
  // El domingo figura en el mapa y aun así está cerrado.
  assert.equal(estaAbierto(ampliado, local(17, 15)), false);
  // Un día que no existe en la semana (7) nunca se consulta: el lunes sin entrada está cerrado.
  assert.equal(estaAbierto(new Map([[7, [0, 86400]]]), local(18, 10)), false);
});

// Caso de prueba: estaAbierto falla cerrado ante horario o instante inválidos.
test('estaAbierto falla cerrado ante horario o instante inválidos', () => {
  // Horario ausente (fila ausente o JSON inválido producen null al interpretar).
  assert.equal(estaAbierto(null, VIERNES_14), false);
  // Horario que no es un mapa.
  assert.equal(estaAbierto({}, VIERNES_14), false);
  // Un horario inválido interpretado produce null y, por tanto, cerrado.
  assert.equal(estaAbierto(interpretarHorario('{no-json'), VIERNES_14), false);
  // Instantes no enteros o no numéricos.
  for (const instante of [1.5, '1', NaN, undefined, null]) assert.equal(estaAbierto(new Map([[5, [50400, 86400]]]), instante), false);
});

// Caso de prueba: un instante fuera del rango de Date nunca lanza y se trata como cerrado.
test('estaAbierto no lanza ante instantes fuera del rango de Date: cierre por defecto', () => {
  // Horario completo sobre el que se prueban los extremos.
  const horario = new Map([[0, [0, 86400]], [1, [0, 86400]], [2, [0, 86400]], [3, [0, 86400]], [4, [0, 86400]], [5, [0, 86400]], [6, [0, 86400]]]);
  // Valores límite y fuera de rango: justo más allá de ambos extremos de Date, el mayor entero seguro y su opuesto, infinitos y no numéricos.
  const extremos = [8.64e12 + 1, -8.64e12 - 1, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, Infinity, -Infinity, NaN, undefined];
  // Cada uno devuelve false y no lanza RangeError.
  for (const instante of extremos) assert.doesNotThrow(() => assert.equal(estaAbierto(horario, instante), false));
  // Los extremos representables de Date siguen evaluándose sin lanzar y devuelven un booleano.
  for (const instante of [8.64e12, -8.64e12]) assert.equal(typeof estaAbierto(horario, instante), 'boolean');
  // Un instante negativo ordinario (antes de 1970) con el horario completo está abierto.
  assert.equal(estaAbierto(horario, -86400 * 365), true);
});

// Caso de prueba: el resultado no depende de la zona horaria del equipo que ejecuta el proceso.
test('estaAbierto no depende de la zona horaria del equipo (America/Guayaquil fija)', () => {
  // URL del módulo bajo prueba, importable desde un proceso hijo.
  const modulo = new URL('../src/utils/horarioNegocio.js', import.meta.url).href;
  // Programa del hijo: evalúa instantes de frontera con un horario estrecho de lunes 08:00–20:00 y con el oficial.
  const programa = [
    // Importa las funciones bajo prueba desde la URL del módulo.
    `import { estaAbierto, interpretarHorario } from ${JSON.stringify(modulo)};`,
    // Zona del negocio dentro del programa del hijo.
    "const z = 'America/Guayaquil';",
    // Horario estrecho: solo los lunes de 08:00 a 20:00.
    "const lunes = interpretarHorario({ zona: z, dias: [{ dia: 1, abre: '14:30', cierra: '20:00' }] });",
    // Horario completo: de lunes a sábado de 00:00 a 24:00.
    "const total = interpretarHorario({ zona: z, dias: [1, 2, 3, 4, 5, 6].map((dia) => ({ dia, abre: '00:00', cierra: '24:00' })) });",
    // Construye el instante UTC (segundos) de una hora local de Guayaquil (UTC−5) de enero de 2027.
    'const u = (d, h, m = 0, s = 0) => Date.UTC(2027, 0, d, h + 5, m, s) / 1000;',
    // Imprime como JSON los seis resultados de frontera para que el proceso padre los compare.
    'console.log(JSON.stringify([estaAbierto(lunes, u(18, 14, 29, 59)), estaAbierto(lunes, u(18, 14, 30)), estaAbierto(lunes, u(18, 19, 59, 59)), estaAbierto(lunes, u(18, 20)), estaAbierto(total, u(15, 14)), estaAbierto(total, u(17, 23, 59, 59))]));'
  ].join('\n');
  // Resultado esperado en Guayaquil, independiente de la zona del equipo.
  const esperado = JSON.stringify([false, true, true, false, true, false]);
  // Zonas del equipo muy distintas entre sí.
  for (const tz of ['UTC', 'Asia/Tokyo', 'Pacific/Auckland', 'America/Los_Angeles']) {
    // Ejecuta el programa con esa zona en el entorno del hijo.
    const hijo = spawnSync(process.execPath, ['--input-type=module', '-e', programa], { env: { ...process.env, TZ: tz }, encoding: 'utf8' });
    // El hijo termina sin errores.
    assert.equal(hijo.status, 0, hijo.stderr);
    // El resultado es idéntico en todas las zonas.
    assert.equal(hijo.stdout.trim(), esperado, `zona del equipo ${tz}`);
  }
});

test('horario oficial vigente desde el 25-12-2026: lunes a sábado de 00:00 a 24:00 y domingo cerrado; la configuración solo puede estrechar la ventana', () => {
  for (const dia of [1, 2, 3, 4, 5, 6]) {
    assert.notEqual(interpretarHorario({ zona: ZONA, dias: [{ dia, abre: '00:00', cierra: '24:00' }] }), null, `día ${dia}`);
    assert.notEqual(interpretarHorario({ zona: ZONA, dias: [{ dia, abre: '13:59', cierra: '24:00' }] }), null, `día ${dia} desde las 13:59`);
    assert.notEqual(interpretarHorario({ zona: ZONA, dias: [{ dia, abre: '00:00', cierra: '12:00' }] }), null, `día ${dia} de madrugada`);
    assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia, abre: '-0:01', cierra: '12:00' }] }), null, `día ${dia} antes de las 00:00`);
    assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia, abre: '00:00', cierra: '24:01' }] }), null, `día ${dia} después de las 24:00`);
  }
  for (const [abre, cierra] of [['14:00', '24:00'], ['00:00', '24:00'], ['14:00', '23:00'], ['08:00', '20:00']]) assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 0, abre, cierra }] }), null, `domingo ${abre}-${cierra}`);
  assert.equal(interpretarHorario({ zona: ZONA, dias: [0, 1, 2, 3, 4, 5, 6].map((dia) => ({ dia, abre: '00:00', cierra: '24:00' })) }), null);
  assert.deepEqual([...OFICIAL.keys()], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...OFICIAL.values()].map(([abre, cierra]) => [abre, cierra]), Array.from({ length: 6 }, () => [0, 86400]));
  const referencia = interpretarConfiguracionNegocio(configuracionAbierta());
  assert.deepEqual([[...referencia.horario.keys()], referencia.horario.get(1)], [[1, 2, 3, 4, 5, 6], [0, 86400]]);
  for (const dia of [18, 19, 20, 21, 22, 23]) {
    assert.equal(estaAbierto(OFICIAL, local(dia, 0)), true, `día ${dia} 00:00`);
    assert.equal(estaAbierto(OFICIAL, local(dia, 13, 59, 59)), true, `día ${dia} 13:59:59`);
    assert.equal(estaAbierto(OFICIAL, local(dia, 14)), true, `día ${dia} 14:00`);
    assert.equal(estaAbierto(OFICIAL, local(dia, 23, 59, 59)), true, `día ${dia} 23:59:59`);
  }
  assert.equal(estaAbierto(OFICIAL, local(17, 23, 59, 59)), false);
  assert.equal(estaAbierto(OFICIAL, local(24, 0)), false);
  assert.equal(estaAbierto(OFICIAL, local(24, 14)), false);
  assert.equal(estaAbierto(OFICIAL, local(24, 23, 59, 59)), false);
  assert.equal(estaAbierto(OFICIAL, local(25, 0)), true);
  const sabado = interpretarHorario({ zona: ZONA, dias: [{ dia: 6, abre: '00:00', cierra: '24:00' }] });
  assert.equal(estaAbierto(sabado, local(23, 0)), true);
  assert.equal(estaAbierto(sabado, local(23, 23, 59, 59)), true);
  assert.equal(estaAbierto(sabado, local(24, 0)), false);
  const lunesEstrecho = interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '08:00', cierra: '20:00' }] });
  assert.deepEqual([estaAbierto(lunesEstrecho, local(18, 7, 59, 59)), estaAbierto(lunesEstrecho, local(18, 8)), estaAbierto(lunesEstrecho, local(18, 19, 59, 59)), estaAbierto(lunesEstrecho, local(18, 20)), estaAbierto(lunesEstrecho, local(19, 10))], [false, true, true, false, false]);
  const ampliado = new Map([[0, [0, 86400]], [1, [0, 86400]], [6, [-3600, 100000]]]);
  assert.deepEqual([estaAbierto(ampliado, local(24, 15)), estaAbierto(ampliado, local(18, 13, 59, 59)), estaAbierto(ampliado, local(18, 14)), estaAbierto(ampliado, local(23, 0)), estaAbierto(ampliado, local(23, 23, 59, 59)), estaAbierto(ampliado, local(24, 0))], [false, true, true, true, true, false]);
});
