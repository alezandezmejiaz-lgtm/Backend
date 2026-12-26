import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { crearAsistentesService } from '../src/services/asistentesService.js';
import { MODELO_TEXTO_PREDETERMINADO, MODELO_TRANSCRIPCION_PREDETERMINADO, MODELO_VOZ_PREDETERMINADO, TARIFAS_MODELO, costoTextoMicro, costoTranscripcionMicro, crearAdaptadoresOpenAI, crearEstimadorCostoOpenAI, estimadorDeAdaptadores, microATextoUsd } from '../src/services/openaiAdaptadoresService.js';

const CLAVE = 'sk-ficticia-NO-REAL-0123456789abcdef';
const ENTORNO = Object.freeze({ LICORERIA_OPENAI_API_KEY: CLAVE });
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64, 1)]);

const respuestaJson = (cuerpo, estado = 200) => ({ ok: estado >= 200 && estado < 300, status: estado, json: async () => cuerpo, text: async () => JSON.stringify(cuerpo) });

function crearFetch(manejador) {
  const llamadas = [];
  const doble = async (url, opciones) => {
    llamadas.push({ url: String(url), opciones });
    return manejador(String(url), opciones, llamadas.length);
  };
  doble.llamadas = llamadas;
  return doble;
}

const respuestaTexto = (texto, usage = { input_tokens: 1000, output_tokens: 200 }) => respuestaJson({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: texto }] }], usage });

const entradaTexto = (signal) => ({ asistente: 'aac-001', instrucciones: 'Eres el asistente de catálogo.', mensaje: 'precio del vino tinto', contexto: { productos: [{ nombre: 'Vino tinto', precio: '12.50' }] }, signal });

function capturarSalidas(t) {
  const salidas = [];
  const originales = {};
  for (const nombre of ['log', 'info', 'warn', 'error', 'debug']) {
    originales[nombre] = console[nombre];
    console[nombre] = (...argumentos) => { salidas.push(argumentos.map(String).join(' ')); };
  }
  t.after(() => Object.assign(console, originales));
  return salidas;
}

const volcado = (error) => `${JSON.stringify(error, Object.getOwnPropertyNames(error))} ${String(error)} ${error?.stack ?? ''}`;

test('el entorno ofrece fetch, FormData, Blob y AbortSignal.any globales sin instalar dependencias', () => {
  assert.equal(Number(process.version.slice(1).split('.')[0]) >= 20, true, process.version);
  for (const nombre of ['fetch', 'FormData', 'Blob', 'AbortSignal']) assert.equal(typeof globalThis[nombre], 'function', nombre);
  assert.equal(typeof AbortSignal.any, 'function');
  assert.equal(typeof AbortSignal.timeout, 'function');
});

test('sin clave LICORERIA_OPENAI_API_KEY devuelve undefined y no toca fetch; OPENAI_API_KEY nunca se usa', () => {
  const fetchImpl = crearFetch(() => { throw new Error('sin red'); });
  for (const entorno of [undefined, {}, { OPENAI_API_KEY: CLAVE }, { LICORERIA_OPENAI_API_KEY: '' }, { LICORERIA_OPENAI_API_KEY: '   ' }, { LICORERIA_OPENAI_API_KEY: 5 }, { LICORERIA_OPENAI_API_KEY: 'con espacio' }]) {
    assert.equal(crearAdaptadoresOpenAI({ entorno, fetchImpl }), undefined, JSON.stringify(Object.keys(entorno ?? {})));
  }
  assert.equal(crearAdaptadoresOpenAI(), undefined);
  assert.equal(fetchImpl.llamadas.length, 0);
});

test('con clave devuelve los tres adaptadores congelados y valida sus dependencias', () => {
  const adaptadores = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => respuestaJson({})) });
  assert.deepEqual(Object.keys(adaptadores).sort(), ['generador', 'proveedorVozTiempoReal', 'transcriptor']);
  assert.equal(Object.isFrozen(adaptadores), true);
  assert.equal(typeof adaptadores.generador.generar, 'function');
  assert.equal(typeof adaptadores.transcriptor.transcribir, 'function');
  assert.equal(typeof adaptadores.proveedorVozTiempoReal.crearSesion, 'function');
  assert.equal(typeof adaptadores.proveedorVozTiempoReal.cerrar, 'function');
  assert.throws(() => crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: 5 }), TypeError);
  assert.throws(() => crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => null), tiempoMaximoMs: 0 }), TypeError);
  assert.equal(JSON.stringify(adaptadores).includes(CLAVE), false);
});

test('texto: llama a /v1/responses con instrucciones, mensaje y contexto como datos, límites de salida, store=false y costo real por usage', async () => {
  const fetchImpl = crearFetch(() => respuestaTexto('  El vino tinto cuesta 12.50.  '));
  const { generador } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl });
  const salida = await generador.generar(entradaTexto());
  assert.equal(salida.texto, 'El vino tinto cuesta 12.50.');
  assert.deepEqual(salida.uso, { tokens: 1200, tokens_entrada: 1000, tokens_salida: 200, costo_micro: 2000, costo_usd: '0.002000' });
  assert.equal(fetchImpl.llamadas.length, 1);
  const { url, opciones } = fetchImpl.llamadas[0];
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(opciones.method, 'POST');
  assert.equal(opciones.headers.Authorization, `Bearer ${CLAVE}`);
  assert.equal(opciones.headers['Content-Type'], 'application/json');
  assert.equal(opciones.signal instanceof AbortSignal, true);
  const cuerpo = JSON.parse(opciones.body);
  assert.equal(cuerpo.model, MODELO_TEXTO_PREDETERMINADO);
  assert.equal(cuerpo.model, 'gpt-6.1-terra');
  assert.equal(cuerpo.instructions, 'Eres el asistente de catálogo.');
  assert.equal(cuerpo.store, false);
  assert.equal(cuerpo.max_output_tokens <= 300, true);
  assert.equal('temperature' in cuerpo, false);
  assert.deepEqual(Object.keys(cuerpo).sort(), ['input', 'instructions', 'max_output_tokens', 'model', 'store']);
  const partes = cuerpo.input[0].content;
  assert.equal(cuerpo.input[0].role, 'user');
  assert.equal(partes.length, 2);
  assert.equal(partes[0].text.includes(JSON.stringify('precio del vino tinto')), true);
  assert.equal(partes[1].text.includes('Vino tinto'), true);
  assert.equal(JSON.stringify(cuerpo).includes(CLAVE), false);
  assert.equal(cuerpo.instructions.includes('precio del vino tinto'), false);
});

test('texto: acepta output_text directo, calcula el costo sin redondear a favor y omite uso si usage no es válido', async () => {
  const { generador } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch((_, __, n) => (n === 1 ? respuestaJson({ output_text: 'Hola', usage: { input_tokens: 1, output_tokens: 1 } }) : respuestaJson({ output_text: 'Hola', usage: { input_tokens: -1, output_tokens: 'x' } }))) });
  const primera = await generador.generar(entradaTexto());
  assert.equal(primera.uso.costo_micro, 6);
  assert.equal(primera.uso.costo_usd, '0.000006');
  const segunda = await generador.generar(entradaTexto());
  assert.deepEqual(segunda, { texto: 'Hola' });
  assert.equal(costoTextoMicro({ tokensEntrada: 1000000, tokensSalida: 1000000 }), 6000000);
  assert.equal(microATextoUsd(6000000), '6.000000');
  assert.equal(costoTranscripcionMicro(60000), 4500);
});

test('tarifas congeladas por modelo: texto en USD por millón de tokens y transcripción en USD por minuto', () => {
  const texto = (modelo) => [TARIFAS_MODELO[modelo].entradaUsdPorMillon, TARIFAS_MODELO[modelo].salidaUsdPorMillon];
  assert.deepEqual(texto('gpt-6.1-terra'), [1.0, 5.0]);
  assert.deepEqual(texto('gpt-6-luna'), [0.1, 0.5]);
  assert.deepEqual(texto('gpt-5.6-luna'), [0.2, 1.2]);
  assert.equal(TARIFAS_MODELO['gpt-4o-mini-transcribe'].usdPorMinuto, 0.003);
  assert.equal(TARIFAS_MODELO['gpt-transcribe'].usdPorMinuto, 0.0045);
  assert.equal(TARIFAS_MODELO['gpt-realtime-2.1-mini'].usdPorMinutoCota, 0.06);
  assert.equal(Object.isFrozen(TARIFAS_MODELO), true);
  assert.equal(Object.isFrozen(TARIFAS_MODELO['gpt-6.1-terra']), true);
  const millon = { tokensEntrada: 1000000, tokensSalida: 1000000 };
  assert.deepEqual(['gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.6-luna'].map((modelo) => costoTextoMicro(millon, modelo)), [6000000, 600000, 1400000]);
  assert.deepEqual(['gpt-4o-mini-transcribe', 'gpt-transcribe'].map((modelo) => costoTranscripcionMicro(60000, modelo)), [3000, 4500]);
  assert.equal(costoTextoMicro({ tokensEntrada: 0, tokensSalida: 1 }, 'gpt-6.1-terra'), 5);
  assert.equal(costoTextoMicro({ tokensEntrada: 1, tokensSalida: 0 }, 'gpt-6.1-terra'), 1);
});

test('modelo desconocido o de otro tipo: costo y estimador lo rechazan en lugar de asumir una tarifa', () => {
  for (const modelo of ['modelo-x', null, 'constructor', '__proto__', 'gpt-transcribe', 'gpt-realtime-2.1-mini']) {
    assert.throws(() => costoTextoMicro({ tokensEntrada: 1, tokensSalida: 1 }, modelo), TypeError, String(modelo));
  }
  for (const modelo of ['modelo-x', 'gpt-6.1-terra', 'toString']) assert.throws(() => costoTranscripcionMicro(1000, modelo), TypeError, modelo);
  assert.throws(() => crearEstimadorCostoOpenAI({ modeloTexto: 'modelo-x' }), TypeError);
  assert.throws(() => crearEstimadorCostoOpenAI({ modeloTranscripcion: 'gpt-6.1-terra' }), TypeError);
  assert.throws(() => crearEstimadorCostoOpenAI({ modeloVoz: 'gpt-transcribe' }), TypeError);
});

test('crearAdaptadoresOpenAI rechaza un modelo configurado sin tarifa, con un error claro que no incluye la clave y sin llamar a la red', () => {
  const fetchImpl = crearFetch(() => { throw new Error('sin red'); });
  for (const variable of ['LICORERIA_OPENAI_MODELO_TEXTO', 'LICORERIA_OPENAI_MODELO_TRANSCRIPCION', 'LICORERIA_OPENAI_MODELO_VOZ']) {
    assert.throws(() => crearAdaptadoresOpenAI({ entorno: { ...ENTORNO, [variable]: 'modelo-sin-tarifa' }, fetchImpl }), (error) => error instanceof TypeError && error.message.includes('modelo-sin-tarifa') && !volcado(error).includes(CLAVE), variable);
  }
  assert.equal(crearAdaptadoresOpenAI({ entorno: { LICORERIA_OPENAI_MODELO_TEXTO: 'modelo-sin-tarifa' }, fetchImpl }), undefined);
  assert.equal(fetchImpl.llamadas.length, 0);
});

test('el estimador de los adaptadores usa la tarifa de salida del modelo seleccionado: con terra 5 micro-USD por token', () => {
  const terra = estimadorDeAdaptadores(crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => respuestaJson({})) }));
  assert.equal(typeof terra, 'function');
  assert.deepEqual([terra('texto', 1), terra('texto', 1000), terra('texto', 1000000)], [5, 5000, 5000000]);
  assert.deepEqual([terra('transcripcion', 60000), terra('transcripcion', 1), terra('transcripcion', 4000)], [4500, 1, 300]);
  assert.deepEqual([terra('transcripcion', 60000, { tiempoReal: true }), terra('transcripcion', 120000, { tiempoReal: true })], [60000, 120000]);
  const luna = estimadorDeAdaptadores(crearAdaptadoresOpenAI({ entorno: { ...ENTORNO, LICORERIA_OPENAI_MODELO_TEXTO: 'gpt-6-luna', LICORERIA_OPENAI_MODELO_TRANSCRIPCION: 'gpt-4o-mini-transcribe' }, fetchImpl: crearFetch(() => respuestaJson({})) }));
  assert.deepEqual([luna('texto', 1000), luna('texto', 1000000), luna('transcripcion', 60000)], [500, 500000, 3000]);
  const cinco = estimadorDeAdaptadores(crearAdaptadoresOpenAI({ entorno: { ...ENTORNO, LICORERIA_OPENAI_MODELO_TEXTO: 'gpt-5.6-luna' }, fetchImpl: crearFetch(() => respuestaJson({})) }));
  assert.equal(cinco('texto', 1000000), 1200000);
  assert.equal(estimadorDeAdaptadores(undefined), undefined);
  assert.equal(estimadorDeAdaptadores({}), undefined);
});

test('costo real con el modelo seleccionado: gpt-6-luna configurado por variable usa su propia tarifa', async () => {
  const fetchImpl = crearFetch(() => respuestaTexto('ok', { input_tokens: 1000000, output_tokens: 1000000 }));
  const { generador } = crearAdaptadoresOpenAI({ entorno: { ...ENTORNO, LICORERIA_OPENAI_MODELO_TEXTO: 'gpt-6-luna' }, fetchImpl });
  const salida = await generador.generar(entradaTexto());
  assert.equal(JSON.parse(fetchImpl.llamadas[0].opciones.body).model, 'gpt-6-luna');
  assert.deepEqual([salida.uso.costo_micro, salida.uso.costo_usd], [600000, '0.600000']);
  const terra = crearFetch(() => respuestaTexto('ok', { input_tokens: 1000000, output_tokens: 1000000 }));
  const conTerra = await crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: terra }).generador.generar(entradaTexto());
  assert.deepEqual([conTerra.uso.costo_micro, conTerra.uso.costo_usd], [6000000, '6.000000']);
});

test('texto: los modelos se toman de las variables de entorno y un valor inválido vuelve al predeterminado', async () => {
  const fetchImpl = crearFetch(() => respuestaTexto('ok'));
  const { generador } = crearAdaptadoresOpenAI({ entorno: { ...ENTORNO, LICORERIA_OPENAI_MODELO_TEXTO: 'gpt-5.6-luna' }, fetchImpl });
  await generador.generar(entradaTexto());
  assert.equal(JSON.parse(fetchImpl.llamadas[0].opciones.body).model, 'gpt-5.6-luna');
  const otro = crearFetch(() => respuestaTexto('ok'));
  await crearAdaptadoresOpenAI({ entorno: { ...ENTORNO, LICORERIA_OPENAI_MODELO_TEXTO: 'mal modelo/../x' }, fetchImpl: otro }).generador.generar(entradaTexto());
  assert.equal(JSON.parse(otro.llamadas[0].opciones.body).model, 'gpt-6.1-terra');
  assert.equal(MODELO_TEXTO_PREDETERMINADO, 'gpt-6.1-terra');
  assert.equal(MODELO_TRANSCRIPCION_PREDETERMINADO, 'gpt-transcribe');
  assert.equal(MODELO_VOZ_PREDETERMINADO, 'gpt-realtime-2.1-mini');
});

test('texto: respuesta vacía, excesiva, incompleta, sin salida o con error controlado se rechaza con 503 respuesta_no_valida', async (t) => {
  const salidas = capturarSalidas(t);
  const casos = [respuestaTexto(''), respuestaTexto('   '), respuestaTexto('a'.repeat(501)), respuestaJson({ output: [] }), respuestaJson({}), respuestaJson({ status: 'incomplete', output_text: 'parcial' }), respuestaJson({ error: { message: CLAVE }, output_text: 'x' }), respuestaJson([]), respuestaJson(null), respuestaJson({ output_text: 5 })];
  for (const [indice, caso] of casos.entries()) {
    const { generador } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => caso) });
    await assert.rejects(generador.generar(entradaTexto()), (error) => error instanceof ErrorAdministracion && error.estado === 503 && error.codigo === 'respuesta_no_valida' && !volcado(error).includes(CLAVE), String(indice));
  }
  const exacta = await crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => respuestaTexto('a'.repeat(500))) }).generador.generar(entradaTexto());
  assert.equal(exacta.texto.length, 500);
  assert.equal(salidas.some((linea) => linea.includes(CLAVE)), false);
});

test('texto: el cuerpo enviado nunca contiene temperature, con ningún modelo configurado', async () => {
  for (const modelo of [undefined, 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.6-luna']) {
    const fetchImpl = crearFetch(() => respuestaTexto('ok'));
    const entorno = modelo === undefined ? ENTORNO : { ...ENTORNO, LICORERIA_OPENAI_MODELO_TEXTO: modelo };
    await crearAdaptadoresOpenAI({ entorno, fetchImpl }).generador.generar(entradaTexto());
    const cuerpo = JSON.parse(fetchImpl.llamadas[0].opciones.body);
    assert.equal(Object.hasOwn(cuerpo, 'temperature'), false, String(modelo));
    assert.equal(fetchImpl.llamadas[0].opciones.body.includes('temperature'), false, String(modelo));
  }
});

test('texto: parsea usage.input_tokens/output_tokens y output[].content[].text; status incomplete con uso se rechaza como no conforme y contabilizado', async () => {
  const real = respuestaJson({ id: 'resp_x', status: 'completed', output: [{ type: 'reasoning', content: [{ type: 'output_text', text: 'no' }] }, { type: 'message', content: [{ type: 'output_text', text: 'Hola ' }, { type: 'output_text', text: 'mundo' }] }], usage: { input_tokens: 500, output_tokens: 100, total_tokens: 600 } });
  const salida = await crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => real) }).generador.generar(entradaTexto());
  assert.equal(salida.texto, 'Hola mundo');
  assert.deepEqual(salida.uso, { tokens: 600, tokens_entrada: 500, tokens_salida: 100, costo_micro: 1000, costo_usd: '0.001000' });
  const incompleta = respuestaJson({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'message', content: [{ type: 'output_text', text: 'parcial' }] }], usage: { input_tokens: 400, output_tokens: 300 } });
  await assert.rejects(crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => incompleta) }).generador.generar(entradaTexto()), (error) => error instanceof ErrorAdministracion && error.estado === 503 && error.codigo === 'respuesta_no_valida' && error.respondio === true && error.uso.tokens === 700 && error.uso.tokens_entrada === 400 && error.uso.tokens_salida === 300 && error.uso.costo_micro === 1900);
});

test('texto: entradas inválidas se rechazan antes de llamar a la red', async () => {
  const fetchImpl = crearFetch(() => respuestaTexto('ok'));
  const { generador } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl });
  for (const cambio of [{ mensaje: '' }, { mensaje: 5 }, { instrucciones: '' }, { contexto: null }, { contexto: 'texto' }, { asistente: 5 }]) {
    await assert.rejects(generador.generar({ ...entradaTexto(), ...cambio }), { estado: 503, codigo: 'entrada_no_valida' }, JSON.stringify(Object.keys(cambio)));
  }
  await assert.rejects(generador.generar(), { estado: 503 });
  assert.equal(fetchImpl.llamadas.length, 0);
});

test('errores del proveedor 401, 403, 429, 5xx, red, timeout y AbortError se mapean sin texto del proveedor ni la clave', async (t) => {
  const salidas = capturarSalidas(t);
  const casos = [
    [() => respuestaJson({ error: { message: `clave ${CLAVE} inválida` } }, 401), 'proveedor_no_autorizado'],
    [() => respuestaJson({ error: { message: CLAVE } }, 403), 'proveedor_no_autorizado'],
    [() => respuestaJson({ error: { message: `Rate limit ${CLAVE}` } }, 429), 'proveedor_limitado'],
    [() => respuestaJson({ error: { message: CLAVE } }, 500), 'proveedor_no_disponible'],
    [() => respuestaJson({ error: { message: CLAVE } }, 503), 'proveedor_no_disponible'],
    [() => respuestaJson({ error: { message: CLAVE } }, 400), 'proveedor_no_disponible'],
    [() => { throw new TypeError(`fetch failed ${CLAVE}`); }, 'proveedor_no_disponible'],
    [() => { throw new DOMException(`tiempo ${CLAVE}`, 'TimeoutError'); }, 'proveedor_tiempo_agotado'],
    [() => { throw new DOMException(`abortado ${CLAVE}`, 'AbortError'); }, 'proveedor_cancelado'],
    [() => ({ ok: true, status: 200, json: async () => { throw new SyntaxError(CLAVE); } }), 'proveedor_no_disponible'],
    [() => null, 'proveedor_no_disponible'],
    [() => undefined, 'proveedor_no_disponible']
  ];
  for (const [manejador, codigo] of casos) {
    const adaptadores = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(manejador) });
    const comprobar = (error) => {
      assert.equal(error instanceof ErrorAdministracion, true);
      assert.equal(error.estado, 503);
      assert.equal(error.codigo, codigo);
      assert.equal(volcado(error).includes(CLAVE), false);
      assert.equal(volcado(error).includes('Rate limit'), false);
      return true;
    };
    await assert.rejects(adaptadores.generador.generar(entradaTexto()), comprobar);
    await assert.rejects(adaptadores.transcriptor.transcribir({ audio: WEBM, duracionMs: 1000 }), comprobar);
    await assert.rejects(adaptadores.proveedorVozTiempoReal.crearSesion({ idSesion: 'a'.repeat(32), instrucciones: 'x', duracionMaximaMs: 1000, vigenteHasta: new Date(Date.now() + 60000) }), comprobar);
  }
  assert.equal(salidas.some((linea) => linea.includes(CLAVE)), false);
});

test('el timeout propio y el signal recibido cancelan la llamada con errores controlados', async () => {
  const colgado = (_, { signal }) => new Promise((_resolver, rechazar) => { signal.addEventListener('abort', () => rechazar(signal.reason), { once: true }); });
  const lento = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(colgado), tiempoMaximoMs: 20 });
  await assert.rejects(lento.generador.generar(entradaTexto()), (error) => error.codigo === 'proveedor_tiempo_agotado' && !volcado(error).includes(CLAVE));
  const largo = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(colgado), tiempoMaximoMs: 60000 });
  const controlador = new AbortController();
  const pendiente = largo.generador.generar(entradaTexto(controlador.signal));
  setTimeout(() => controlador.abort(), 10);
  await assert.rejects(pendiente, { estado: 503, codigo: 'proveedor_cancelado' });
  const yaAbortado = new AbortController();
  yaAbortado.abort();
  const fetchImpl = crearFetch(colgado);
  await assert.rejects(crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl }).generador.generar(entradaTexto(yaAbortado.signal)), { codigo: 'proveedor_cancelado' });
  assert.equal(fetchImpl.llamadas.length, 0);
});

test('transcripción: multipart con modelo, idioma, formato y archivo, costo por minuto y sin conservar el audio ni el texto', async () => {
  const fetchImpl = crearFetch(() => respuestaJson({ text: '  precio del vino tinto  ' }));
  const { transcriptor } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl });
  const salida = await transcriptor.transcribir({ audio: WEBM, duracionMs: 60000 });
  assert.deepEqual(salida, { texto: 'precio del vino tinto', uso: { unidades: 60000, costo_micro: 4500, costo_usd: '0.004500' } });
  const { url, opciones } = fetchImpl.llamadas[0];
  assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(opciones.method, 'POST');
  assert.equal(opciones.headers.Authorization, `Bearer ${CLAVE}`);
  assert.equal('Content-Type' in opciones.headers, false);
  assert.equal(opciones.body instanceof FormData, true);
  assert.equal(opciones.body.get('model'), 'gpt-transcribe');
  assert.equal(opciones.body.get('language'), 'es');
  assert.equal(opciones.body.get('response_format'), 'json');
  const archivo = opciones.body.get('file');
  assert.equal(archivo.type, 'audio/webm');
  assert.equal(archivo.name, 'audio.webm');
  assert.equal(archivo.size, WEBM.length);
  assert.equal((await transcriptor.transcribir({ audio: WEBM, duracionMs: 30000 })).uso.costo_micro, 2250);
  assert.equal((await transcriptor.transcribir({ audio: WEBM, duracionMs: 1 })).uso.costo_micro, 1);
  const propio = crearAdaptadoresOpenAI({ entorno: { ...ENTORNO, LICORERIA_OPENAI_MODELO_TRANSCRIPCION: 'gpt-4o-mini-transcribe' }, fetchImpl });
  const propia = await propio.transcriptor.transcribir({ audio: WEBM, duracionMs: 60000 });
  assert.equal(fetchImpl.llamadas.at(-1).opciones.body.get('model'), 'gpt-4o-mini-transcribe');
  assert.deepEqual(propia.uso, { unidades: 60000, costo_micro: 3000, costo_usd: '0.003000' });
});

test('transcripción: usa usage.seconds de la respuesta real para el costo y, si no existe o no es válido, la duración recibida', async () => {
  const conUso = (usage) => crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => respuestaJson({ text: 'hola', usage })) }).transcriptor.transcribir({ audio: WEBM, duracionMs: 60000 });
  assert.deepEqual(await conUso({ type: 'duration', seconds: 30 }), { texto: 'hola', uso: { unidades: 30000, costo_micro: 2250, costo_usd: '0.002250' } });
  assert.deepEqual((await conUso({ type: 'duration', seconds: 2.5 })).uso, { unidades: 2500, costo_micro: 188, costo_usd: '0.000188' });
  for (const usage of [undefined, null, {}, { type: 'duration' }, { type: 'duration', seconds: 0 }, { type: 'duration', seconds: -3 }, { type: 'duration', seconds: '30' }, { type: 'duration', seconds: Number.NaN }, { type: 'duration', seconds: Infinity }, { type: 'tokens', input_tokens: 5 }]) {
    assert.deepEqual((await conUso(usage)).uso, { unidades: 60000, costo_micro: 4500, costo_usd: '0.004500' }, JSON.stringify(usage));
  }
});

test('transcripción: entradas inválidas, formato desconocido y respuesta sin texto se rechazan', async () => {
  const fetchImpl = crearFetch(() => respuestaJson({ texto: 'x' }));
  const { transcriptor } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl });
  for (const entrada of [{ audio: 'texto', duracionMs: 1000 }, { audio: Buffer.alloc(0), duracionMs: 1000 }, { audio: WEBM, duracionMs: 0 }, { audio: WEBM, duracionMs: 1.5 }, { audio: Buffer.alloc(64, 7), duracionMs: 1000 }, undefined]) {
    await assert.rejects(transcriptor.transcribir(entrada), { estado: 503, codigo: 'entrada_no_valida' });
  }
  assert.equal(fetchImpl.llamadas.length, 0);
  await assert.rejects(transcriptor.transcribir({ audio: WEBM, duracionMs: 1000 }), { estado: 503, codigo: 'respuesta_no_valida' });
  const vacia = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => respuestaJson({ text: '   ' })) });
  assert.equal((await vacia.transcriptor.transcribir({ audio: WEBM, duracionMs: 1000 })).texto, '');
});

test('voz en tiempo real: crea un secreto efímero, no devuelve la clave permanente y cierra con las unidades de la duración', async () => {
  let reloj = 1000000;
  const fetchImpl = crearFetch(() => respuestaJson({ value: 'ek_efimero_ficticio_123', expires_at: 1, session: { type: 'realtime' } }));
  const { proveedorVozTiempoReal } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl, ahora: () => reloj });
  const idSesion = 'b'.repeat(32);
  const creada = await proveedorVozTiempoReal.crearSesion({ idSesion, asistente: 'aac-001', instrucciones: 'Eres el asistente.', duracionMaximaMs: 120000, vigenteHasta: new Date(reloj + 300000) });
  assert.deepEqual(creada, { referencia: idSesion, cliente: { url: 'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini', secreto_efimero: 'ek_efimero_ficticio_123' } });
  assert.equal(JSON.stringify(creada).includes(CLAVE), false);
  const { url, opciones } = fetchImpl.llamadas[0];
  assert.equal(url, 'https://api.openai.com/v1/realtime/client_secrets');
  assert.equal(opciones.headers.Authorization, `Bearer ${CLAVE}`);
  const cuerpo = JSON.parse(opciones.body);
  assert.deepEqual(cuerpo.expires_after, { anchor: 'created_at', seconds: 300 });
  assert.equal(cuerpo.session.type, 'realtime');
  assert.equal(cuerpo.session.model, 'gpt-realtime-2.1-mini');
  assert.equal(cuerpo.session.instructions, 'Eres el asistente.');
  reloj += 45000;
  assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion, referencia: idSesion }), { uso: { unidades: 45000 } });
  assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion, referencia: idSesion }), {});
  assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion: 'c'.repeat(32), referencia: 'x' }), {});
  assert.equal(fetchImpl.llamadas.length, 1);
  const larga = 'd'.repeat(32);
  await proveedorVozTiempoReal.crearSesion({ idSesion: larga, instrucciones: 'x', duracionMaximaMs: 120000, vigenteHasta: new Date(reloj + 1000) });
  assert.equal(JSON.parse(fetchImpl.llamadas[1].opciones.body).expires_after.seconds, 10);
  reloj += 9999999;
  assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion: larga, referencia: larga }), { uso: { unidades: 120000 } });
  reloj += 0;
  const otra = 'e'.repeat(32);
  await proveedorVozTiempoReal.crearSesion({ idSesion: otra, instrucciones: 'x', duracionMaximaMs: 120000, vigenteHasta: new Date(reloj + 99999999) });
  assert.equal(JSON.parse(fetchImpl.llamadas[2].opciones.body).expires_after.seconds, 7200);
  assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion: otra, referencia: otra }), { uso: { unidades: 1 } });
});

test('voz en tiempo real: lee value como secreto efímero y session.id como referencia, sin devolver nada más de la respuesta', async () => {
  let reloj = 5000000;
  const respuesta = { value: 'ek_efimero_ficticio_456', expires_at: 1790000000, session: { id: 'sess_proveedor_001', type: 'realtime', model: 'gpt-realtime-2.1-mini', instructions: 'otras', client_secret: 'no-debe-salir' }, extra: 'no-debe-salir' };
  const fetchImpl = crearFetch(() => respuestaJson(respuesta));
  const { proveedorVozTiempoReal } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl, ahora: () => reloj });
  const idSesion = 'a1'.repeat(16);
  const creada = await proveedorVozTiempoReal.crearSesion({ idSesion, instrucciones: 'Eres el asistente.', duracionMaximaMs: 120000, vigenteHasta: new Date(reloj + 300000) });
  assert.deepEqual(creada, { referencia: 'sess_proveedor_001', cliente: { url: 'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini', secreto_efimero: 'ek_efimero_ficticio_456' } });
  assert.equal(JSON.stringify(creada).includes('no-debe-salir'), false);
  assert.equal(JSON.stringify(creada).includes(CLAVE), false);
  reloj += 20000;
  assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion, referencia: 'sess_proveedor_001' }), { uso: { unidades: 20000 } });
  assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion, referencia: 'sess_proveedor_001' }), {});
  const otra = 'b2'.repeat(16);
  await proveedorVozTiempoReal.crearSesion({ idSesion: otra, instrucciones: 'x', duracionMaximaMs: 120000, vigenteHasta: new Date(reloj + 300000) });
  reloj += 7000;
  assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion: otra }), { uso: { unidades: 7000 } });
  assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion: otra }), {});
  for (const session of [undefined, {}, { id: '' }, { id: 5 }, { id: 'con\nsalto' }, { id: ' espacio' }, { id: 'ek_efimero_ficticio_456' }, { id: 'x'.repeat(300) }]) {
    const adaptador = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => respuestaJson({ value: 'ek_efimero_ficticio_456', session })), ahora: () => reloj }).proveedorVozTiempoReal;
    const sinReferencia = await adaptador.crearSesion({ idSesion, instrucciones: 'x', duracionMaximaMs: 1000, vigenteHasta: new Date(reloj + 60000) });
    assert.equal(sinReferencia.referencia, idSesion, JSON.stringify(session));
    assert.deepEqual(Object.keys(sinReferencia).sort(), ['cliente', 'referencia']);
  }
});

test('voz en tiempo real: sin secreto válido, con la clave permanente como secreto o con entradas inválidas responde 503 sin registrar sesión', async () => {
  const entrada = { idSesion: 'f'.repeat(32), instrucciones: 'x', duracionMaximaMs: 1000, vigenteHasta: new Date(Date.now() + 60000) };
  for (const cuerpo of [{}, { value: '' }, { value: 5 }, { value: CLAVE }, { value: ' x' }, { value: 'a\nb' }, { value: 'a'.repeat(3000) }]) {
    const { proveedorVozTiempoReal } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl: crearFetch(() => respuestaJson(cuerpo)) });
    await assert.rejects(proveedorVozTiempoReal.crearSesion(entrada), (error) => error.estado === 503 && error.codigo === 'respuesta_no_valida' && !volcado(error).includes(CLAVE), JSON.stringify(Object.keys(cuerpo)));
    assert.deepEqual(await proveedorVozTiempoReal.cerrar({ idSesion: entrada.idSesion, referencia: entrada.idSesion }), {});
  }
  const fetchImpl = crearFetch(() => respuestaJson({ value: 'ek' }));
  const { proveedorVozTiempoReal } = crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl });
  for (const cambio of [{ idSesion: '' }, { instrucciones: '' }, { duracionMaximaMs: 0 }, { vigenteHasta: 'mañana' }, { vigenteHasta: new Date('x') }]) {
    await assert.rejects(proveedorVozTiempoReal.crearSesion({ ...entrada, ...cambio }), { estado: 503, codigo: 'entrada_no_valida' });
  }
  assert.equal(fetchImpl.llamadas.length, 0);
});

test('nunca se llama a fetch con una URL fuera de https://api.openai.com/ en ninguna operación ni con errores', async () => {
  const fetchImpl = crearFetch((url) => (url.endsWith('/responses') ? respuestaTexto('ok') : url.endsWith('/transcriptions') ? respuestaJson({ text: 'hola' }) : url.endsWith('/client_secrets') ? respuestaJson({ value: 'ek' }) : respuestaJson({}, 500)));
  const { generador, transcriptor, proveedorVozTiempoReal } = crearAdaptadoresOpenAI({ entorno: { ...ENTORNO, LICORERIA_OPENAI_MODELO_TEXTO: 'modelo.com/x' }, fetchImpl });
  await generador.generar(entradaTexto());
  await transcriptor.transcribir({ audio: WEBM, duracionMs: 2000 });
  await proveedorVozTiempoReal.crearSesion({ idSesion: 'a'.repeat(32), instrucciones: 'x', duracionMaximaMs: 1000, vigenteHasta: new Date(Date.now() + 60000) });
  await proveedorVozTiempoReal.cerrar({ idSesion: 'a'.repeat(32), referencia: 'a'.repeat(32) });
  assert.equal(fetchImpl.llamadas.length, 3);
  for (const { url } of fetchImpl.llamadas) assert.equal(url.startsWith('https://api.openai.com/'), true, url);
  assert.deepEqual(fetchImpl.llamadas.map(({ url }) => url), ['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/audio/transcriptions', 'https://api.openai.com/v1/realtime/client_secrets']);
});

function montarServicio({ adaptadores, presupuestoNulo = false } = {}) {
  const conciliaciones = [];
  const liberaciones = [];
  const eventos = [];
  const presupuesto = {
    reservar: async () => ({ reservado: true, id: '1'.repeat(32) }),
    conciliar: async (datos) => { conciliaciones.push(datos); },
    liberar: async (datos) => { liberaciones.push(datos); }
  };
  const servicio = crearAsistentesService({
    proveedores: { 'aac-001': async () => ({ productos: [{ nombre: 'Vino tinto', precio: '12.50' }] }), 'aac-002': async () => null, 'aac-003': async () => null },
    ...(presupuestoNulo ? {} : { presupuesto }),
    registrarEvento: async (evento) => { eventos.push(evento); },
    ...(adaptadores ?? {})
  });
  return { servicio, conciliaciones, liberaciones, eventos };
}

const ACTOR = Object.freeze({ id_usuario: '7', rol: 'Usuario' });

test('integración con asistentesService: texto, voz grabada y voz en tiempo real concilian con las unidades reales y no filtran la clave', async (t) => {
  const salidas = capturarSalidas(t);
  const fetchImpl = crearFetch((url) => (url.endsWith('/responses') ? respuestaTexto('El vino tinto cuesta 12.50.') : url.endsWith('/transcriptions') ? respuestaJson({ text: 'precio del vino tinto' }) : respuestaJson({ value: 'ek_efimero_ficticio_123' })));
  const m = montarServicio({ adaptadores: crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl }) });
  const texto = await m.servicio.consultar(ACTOR, 'aac-001', { mensaje: 'precio del vino tinto' });
  assert.deepEqual(texto, { respuesta: 'El vino tinto cuesta 12.50.', asistente: 'aac-001', origen: 'asistente_ia' });
  assert.deepEqual(m.conciliaciones.at(-1), { id: '1'.repeat(32), real: 1200 });
  const voz = await m.servicio.consultarVoz(ACTOR, 'aac-001', { buffer: WEBM, duracionMs: 4000 });
  assert.equal(voz.origen, 'asistente_ia');
  assert.deepEqual(m.conciliaciones.map(({ real }) => real), [1200, 4000, 1200]);
  const abierta = await m.servicio.abrirSesionVoz(ACTOR, 'aac-001');
  assert.equal(abierta.cliente.secreto_efimero, 'ek_efimero_ficticio_123');
  assert.equal(abierta.cliente.url.startsWith('wss://api.openai.com/'), true);
  assert.equal(JSON.stringify(abierta).includes(CLAVE), false);
  const cerrada = await m.servicio.cerrarSesionVoz(ACTOR, 'aac-001', abierta.id_sesion);
  assert.deepEqual(cerrada, { id_sesion: abierta.id_sesion, estado: 'cerrada', idempotente: false });
  assert.equal(m.conciliaciones.length, 4);
  assert.equal(Number.isSafeInteger(m.conciliaciones[3].real) && m.conciliaciones[3].real >= 1, true);
  assert.equal(JSON.stringify([texto, voz, abierta, cerrada, m.eventos, m.conciliaciones, salidas]).includes(CLAVE), false);
  for (const { url } of fetchImpl.llamadas) assert.equal(url.startsWith('https://api.openai.com/'), true, url);
});

test('integración: un fallo del proveedor libera la reserva y responde 503 asistente_no_disponible sin filtrar la clave; fuera de dominio no llama a OpenAI', async () => {
  const fetchImpl = crearFetch(() => respuestaJson({ error: { message: CLAVE } }, 429));
  const m = montarServicio({ adaptadores: crearAdaptadoresOpenAI({ entorno: ENTORNO, fetchImpl }) });
  await assert.rejects(m.servicio.consultar(ACTOR, 'aac-001', { mensaje: 'precio del vino tinto' }), (error) => error.estado === 503 && error.codigo === 'asistente_no_disponible' && !volcado(error).includes(CLAVE));
  assert.equal(m.liberaciones.length, 1);
  assert.equal(m.conciliaciones.length, 0);
  const antes = fetchImpl.llamadas.length;
  await assert.rejects(m.servicio.consultar(ACTOR, 'aac-001', { mensaje: 'quien es luis delgado' }), { estado: 409, codigo: 'fuera_de_dominio' });
  assert.equal(fetchImpl.llamadas.length, antes);
});

test('sin clave el comportamiento no cambia: el servicio sin adaptadores responde 503 asistente_no_configurado y no hay red', async () => {
  const fetchImpl = crearFetch(() => { throw new Error('sin red'); });
  const adaptadores = crearAdaptadoresOpenAI({ entorno: {}, fetchImpl });
  assert.equal(adaptadores, undefined);
  const m = montarServicio({ adaptadores: { ...(adaptadores ?? {}) } });
  await assert.rejects(m.servicio.consultar(ACTOR, 'aac-001', { mensaje: 'precio del vino tinto' }), { estado: 503, codigo: 'asistente_no_configurado' });
  await assert.rejects(m.servicio.consultarVoz(ACTOR, 'aac-001', { buffer: WEBM, duracionMs: 4000 }), { estado: 503, codigo: 'asistente_no_configurado' });
  await assert.rejects(m.servicio.abrirSesionVoz(ACTOR, 'aac-001'), { estado: 503, codigo: 'asistente_no_configurado' });
  assert.equal(fetchImpl.llamadas.length, 0);
});

test('el arranque compone los adaptadores solo si existen y el servicio nuevo no lee process.env ni registra la clave', async () => {
  const arranque = await readFile(new URL('../scripts/arranqueServidor.js', import.meta.url), 'utf8');
  assert.equal(arranque.includes('crearAdaptadoresOpenAI({ entorno })'), true);
  assert.equal(arranque.includes('...(adaptadoresIa ?? {})'), true);
  assert.equal(/LICORERIA_OPENAI|OPENAI_API_KEY/.test(arranque), false);
  const fuente = await readFile(new URL('../src/services/openaiAdaptadoresService.js', import.meta.url), 'utf8');
  assert.equal(/process\.env|OPENAI_API_KEY|console\.|writeFile|createWriteStream|node:fs|node:http|node:net|WebSocket/.test(fuente.replace('LICORERIA_OPENAI_API_KEY', '')), false);
  assert.equal([...fuente.matchAll(/https?:\/\/[^'`"\s)]+|wss:\/\/[^'`"\s)]+/g)].every(([direccion]) => direccion.startsWith('https://api.openai.com/') || direccion.startsWith('wss://api.openai.com/')), true);
  assert.deepEqual([...fuente.matchAll(/^import .* from '(.*)';$/gm)].map((c) => c[1]).sort(), ['../utils/audioMensaje.js', './administracionService.js']);
});
