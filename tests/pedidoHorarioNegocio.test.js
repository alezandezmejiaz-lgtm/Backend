// TSK-087 (E1, M13). Pruebas de la interpretación de configuracion_negocio con CIERRE POR DEFECTO y horario oficial. Sin base de datos.
// Horario oficial (DERCAS 3 y 7.6.5): lunes a sábado de 14:00 a 24:00 en America/Guayaquil; domingo cerrado; la configuración solo puede estrecharlo.
// El formato JSON es PROVISIONAL (DP-12 pendiente); los horarios de estas pruebas son ficticios.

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
// Horario oficial completo como lo interpretaría la configuración: lunes a sábado de 14:00 a 24:00.
const OFICIAL = interpretarHorario({ zona: ZONA, dias: [1, 2, 3, 4, 5, 6].map((dia) => ({ dia, abre: '14:00', cierra: '24:00' })) });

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
  // El horario oficial completo contiene seis días.
  assert.equal(OFICIAL.size, 6);
});

// Caso de prueba: interpretarHorario rechaza el domingo y cualquier apertura antes de las 14:00 (no amplía el horario oficial).
test('interpretarHorario rechaza el domingo y cualquier apertura antes de las 14:00 (no amplía el horario oficial)', () => {
  // Domingo como único día.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 0, abre: '14:00', cierra: '24:00' }] }), null);
  // Domingo junto con días válidos: invalida toda la configuración.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 0, abre: '14:00', cierra: '20:00' }, { dia: 1, abre: '14:00', cierra: '24:00' }] }), null);
  // Apertura un minuto antes de las 14:00.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '13:59', cierra: '24:00' }] }), null);
  // Horario de las 24 horas.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '00:00', cierra: '24:00' }] }), null);
  // Apertura de madrugada con cierre temprano.
  assert.equal(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '08:00', cierra: '12:00' }] }), null);
  // La apertura exacta de las 14:00 sí es válida.
  assert.notEqual(interpretarHorario({ zona: ZONA, dias: [{ dia: 1, abre: '14:00', cierra: '14:01' }] }), null);
});

// Caso de prueba: interpretarHorario rechaza cualquier forma inválida (cierre por defecto).
test('interpretarHorario rechaza cualquier forma inválida (cierre por defecto)', () => {
  // Día de ejemplo válido.
  const d = { dia: 1, abre: '14:00', cierra: '20:00' };
  // Formas inválidas.
  const invalidos = [
    // Ausente, nulo o texto ilegible.
    undefined, null, 'no-json', 5, [],
    // Zona distinta o ausente.
    { zona: 'UTC', dias: [d] }, { dias: [d] },
    // Claves adicionales en la raíz.
    { zona: ZONA, dias: [d], extra: 1 },
    // Lista de días vacía o con más de seis elementos.
    { zona: ZONA, dias: [] }, { zona: ZONA, dias: Array.from({ length: 7 }, (_, i) => ({ dia: (i % 6) + 1, abre: '14:00', cierra: '15:00' })) },
    // Día repetido, fuera de rango o no entero.
    { zona: ZONA, dias: [d, d] }, { zona: ZONA, dias: [{ ...d, dia: 7 }] }, { zona: ZONA, dias: [{ ...d, dia: 1.5 }] }, { zona: ZONA, dias: [{ ...d, dia: '1' }] },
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
  // Sin fila, el resultado es null y significa cierre.
  assert.equal(interpretarConfiguracionNegocio(null), null);
  // Sin fila definida, también.
  assert.equal(interpretarConfiguracionNegocio(undefined), null);
  // Una sola columna inválida invalida toda la configuración.
  for (const cambios of [{ horarios_json: null }, { horarios_json: { zona: ZONA, dias: [{ dia: 0, abre: '14:00', cierra: '24:00' }] } }, { modalidades_json: { retiro: true } }, { modalidades_json: { retiro: 1, domicilio: 0 } }, { metodos_pago_json: { efectivo: true, banca_movil: false, otro: true } }, { metodos_pago_json: 'x' }]) assert.equal(interpretarConfiguracionNegocio(configuracionAbierta(cambios)), null);
});

// Caso de prueba: estaAbierto: justo a las 14:00 abre, a las 23:59:59 sigue abierto y a las 00:00 cierra.
test('estaAbierto: justo a las 14:00 abre, a las 23:59:59 sigue abierto y a las 00:00 cierra', () => {
  // A las 14:00:00 del viernes el límite de apertura está incluido.
  assert.equal(estaAbierto(OFICIAL, VIERNES_14), true);
  // Un segundo antes de las 14:00 está cerrado.
  assert.equal(estaAbierto(OFICIAL, VIERNES_14 - 1), false);
  // A las 23:59:59 sigue abierto.
  assert.equal(estaAbierto(OFICIAL, VIERNES_14 + 10 * 3600 - 1), true);
  // A las 00:00:00 del sábado el cierre del viernes está excluido y el sábado aún no abre.
  assert.equal(estaAbierto(OFICIAL, VIERNES_14 + 10 * 3600), false);
  // El mismo instante en UTC sería otro día: la conversión de zona es la correcta (viernes 21:00 local).
  assert.equal(estaAbierto(OFICIAL, Date.UTC(2027, 0, 16, 2, 0, 0) / 1000), true);
  // El sábado a las 23:59:59 sigue abierto.
  assert.equal(estaAbierto(OFICIAL, Date.UTC(2027, 0, 17, 4, 59, 59) / 1000), true);
  // El sábado termina a las 00:00 del domingo: cerrado, sin nueva jornada.
  assert.equal(estaAbierto(OFICIAL, Date.UTC(2027, 0, 17, 5, 0, 0) / 1000), false);
});

// Caso de prueba: estaAbierto: el domingo está cerrado todo el día y un día ausente también.
test('estaAbierto: el domingo está cerrado todo el día y un día ausente también', () => {
  // Domingo a las 15:00 locales (20:00 UTC).
  assert.equal(estaAbierto(OFICIAL, Date.UTC(2027, 0, 17, 20, 0, 0) / 1000), false);
  // Domingo a las 23:59:59 locales.
  assert.equal(estaAbierto(OFICIAL, Date.UTC(2027, 0, 18, 4, 59, 59) / 1000), false);
  // Lunes a las 14:00 locales abre otra vez.
  assert.equal(estaAbierto(OFICIAL, Date.UTC(2027, 0, 18, 19, 0, 0) / 1000), true);
  // Un horario solo del viernes deja cerrado el sábado.
  const soloViernes = interpretarHorario({ zona: ZONA, dias: [{ dia: 5, abre: '14:00', cierra: '24:00' }] });
  // Sábado a las 15:00 locales.
  assert.equal(estaAbierto(soloViernes, Date.UTC(2027, 0, 16, 20, 0, 0) / 1000), false);
  // Cierre exacto de un intervalo parcial: excluido.
  const parcial = interpretarHorario({ zona: ZONA, dias: [{ dia: 5, abre: '14:00', cierra: '15:00' }] });
  // A las 15:00 en punto está cerrado.
  assert.equal(estaAbierto(parcial, VIERNES_14 + 3600), false);
});

// Caso de prueba: estaAbierto intersecta siempre con el horario oficial aunque reciba un mapa que lo amplía.
test('estaAbierto intersecta siempre con el horario oficial aunque reciba un mapa que lo amplía', () => {
  // Mapa construido sin pasar por la interpretación: domingo y viernes de 00:00 a 24:00.
  const ampliado = new Map([[0, [0, 86400]], [5, [0, 86400]]]);
  // Viernes a las 13:59:59 locales: la ventana oficial aún no abre.
  assert.equal(estaAbierto(ampliado, VIERNES_14 - 1), false);
  // Viernes a las 14:00:00 locales: abre.
  assert.equal(estaAbierto(ampliado, VIERNES_14), true);
  // Viernes a las 03:00 locales: cerrado pese a lo declarado.
  assert.equal(estaAbierto(ampliado, Date.UTC(2027, 0, 15, 8, 0, 0) / 1000), false);
  // Domingo a las 15:00 locales: cerrado pese a figurar en el mapa.
  assert.equal(estaAbierto(ampliado, Date.UTC(2027, 0, 17, 20, 0, 0) / 1000), false);
  // Un cierre declarado más allá de las 24:00 no se extiende al día siguiente.
  assert.equal(estaAbierto(new Map([[5, [50400, 100000]]]), VIERNES_14 + 10 * 3600), false);
});

// Caso de prueba: estaAbierto falla cerrado ante horario o instante inválidos.
test('estaAbierto falla cerrado ante horario o instante inválidos', () => {
  // Horario ausente.
  assert.equal(estaAbierto(null, VIERNES_14), false);
  // Horario que no es un mapa.
  assert.equal(estaAbierto({}, VIERNES_14), false);
  // Instantes no enteros o no numéricos.
  for (const instante of [1.5, '1', NaN, undefined, null]) assert.equal(estaAbierto(new Map([[5, [50400, 86400]]]), instante), false);
});
