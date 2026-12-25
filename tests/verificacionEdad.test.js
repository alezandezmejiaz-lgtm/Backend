// TSK-116 (DEC03 opcion A, DERCAS 14.2). Pruebas de la verificacion de edad presencial respaldada por auditorias.
// Usan dobles en memoria: no demuestran el comportamiento de Sequelize ni de MySQL. Todos los datos y claves son ficticios.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Framework HTTP real para el humo en el bucle local.
import express from 'express';

// Composicion real de la aplicacion.
import { componerServidorLocal, rutaParaRegistro } from '../src/config/composicionAdministracion.js';
// Repositorio de lecturas que se verifica con modelos simulados.
import { crearEdadRepository, ErrorEdadRepository } from '../src/repositories/edadRepository.js';
// Servicio de registro, cuyo alta audita ahora la comprobacion de edad.
import { crearRegistroService } from '../src/services/registroService.js';
// Servicio de verificacion presencial y su puerto verificarEdad.
import { crearVerificacionEdadService } from '../src/services/verificacionEdadService.js';
// Permisos de carga que exige el inicio de sesion administrativo.
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
// Hash Argon2id de la cuenta administradora ficticia.
import { generarHash } from '../src/utils/hashContrasena.js';
// Limitador de intentos para el registro de laboratorio.
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
// Dobles de pedidos, de confirmacion, del servidor local y de la revocacion de sesion.
import { CLAVE, CLAVE_PEDIDOS, INICIO, crearAlmacen } from './dobles/pedidoDobles.js';
// Almacen transaccional del doble de confirmacion.
import { crearAlmacenConfirmacion } from './dobles/confirmacionDobles.js';
// Apertura del servidor en un puerto efimero que fetch no bloquee.
import { abrirServidorLocal } from './dobles/servidorLocal.js';
// Clave de revocacion ficticia y dobles de la lectura del hash y de la consulta de cierres.
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';
// Modelos y literal simulados de Sequelize para el repositorio.
import { SequelizeSimulado } from './dobles/modelosDoble.js';

// Accion con la que se registra la verificacion presencial.
const ACCION = 'verificacion_edad_presencial';
// Fecha declarada ficticia de una persona mayor de edad.
const FECHA_ADULTA = '1990-01-01';
// Fecha declarada ficticia de una persona menor de edad.
const FECHA_MENOR = '2020-01-01';
// Instante fijo del reloj del servicio en las pruebas del servicio: 2026-12-22 en Ecuador.
const AHORA = Date.parse('2026-12-22T15:00:00Z');

// Crea una cuenta ficticia; los valores por defecto describen un Usuario activo y adulto.
const cuenta = (cambios = {}) => ({ id_usuario: '2', rol: 'Usuario', estado: 'activo', fecha_nacimiento: FECHA_ADULTA, ...cambios });

// Monta el servicio sobre cuentas y auditorias en memoria con una transaccion que confirma o revierte.
function montarServicio({ cuentas = [cuenta()], fallos = {}, maximoCache } = {}) {
  // Auditorias confirmadas.
  const auditorias = [];
  // Auditorias escritas en la transaccion abierta, que solo se confirman si termina sin error.
  let pendientes = [];
  // Cuenta cuantas veces se consulto cada operacion de lectura.
  const llamadas = { buscar: 0, existe: 0, transacciones: [] };
  // Repositorio doble sobre los datos en memoria.
  const repositorio = {
    // Lectura de la cuenta destino.
    async buscarUsuarioDestino(id, t) {
      // Cuenta la lectura y anota la transaccion recibida.
      llamadas.buscar += 1;
      // Anota la transaccion con la que se leyo.
      llamadas.transacciones.push(t?.id);
      // Simula un fallo de consulta.
      if (fallos.buscar) throw new Error('SELECT secreto-interno');
      // Entrega una copia de la cuenta o null.
      const fila = cuentas.find((c) => c.id_usuario === id);
      // Una cuenta inexistente devuelve null.
      return fila === undefined ? null : { ...fila };
    },
    // Existencia de la fila de verificacion presencial.
    async existeVerificacionPresencial(id, t) {
      // Cuenta la lectura.
      llamadas.existe += 1;
      // Anota la transaccion con la que se leyo.
      llamadas.transacciones.push(t?.id);
      // Simula un fallo de consulta.
      if (fallos.existe) throw new Error('SELECT secreto-interno');
      // Busca la fila en lo confirmado y en lo pendiente de la transaccion.
      return [...auditorias, ...pendientes].some((a) => a.accion === ACCION && a.entidad === 'usuarios' && a.id_registro === id);
    }
  };
  // Transaccion doble: confirma lo pendiente solo si el trabajo termina sin error.
  const enTransaccion = async (trabajo) => {
    // Inicia sin filas pendientes.
    pendientes = [];
    // Protege el trabajo para descartar lo pendiente si falla.
    try {
      // Ejecuta el trabajo con una transaccion identificable.
      const resultado = await trabajo({ id: 't1' });
      // Confirma lo escrito.
      auditorias.push(...pendientes);
      // Entrega el resultado.
      return resultado;
    } finally {
      // Descarta lo pendiente, confirmado o no.
      pendientes = [];
    }
  };
  // Escritura de auditoria que exige la transaccion abierta.
  const crearAuditoria = async (datos, t) => {
    // Sin transaccion no se escribe.
    assert.equal(t?.id, 't1');
    // Simula un fallo de escritura.
    if (fallos.auditar) throw new Error('INSERT secreto-interno');
    // Deja la fila pendiente hasta el COMMIT.
    pendientes.push(datos);
  };
  // Servicio con el reloj fijo.
  const servicio = crearVerificacionEdadService({ repositorio, enTransaccion, crearAuditoria, ahora: () => AHORA, maximoCache });
  // Entrega el servicio y lo observable.
  return { servicio, auditorias, llamadas };
}

// Resume un rechazo del servicio como estado y codigo.
const rechazo = (promesa) => promesa.then(() => null, (e) => [e.estado, e.codigo, e.message]);

// Caso de prueba: composicion incompleta.
test('el servicio exige repositorio, transaccion y escritura de auditoria', () => {
  // Cada composicion incompleta falla con un mensaje fijo.
  for (const dependencias of [undefined, {}, { repositorio: {}, enTransaccion: () => {}, crearAuditoria: () => {} }, { repositorio: { buscarUsuarioDestino() {}, existeVerificacionPresencial() {} }, crearAuditoria() {} }, { repositorio: { buscarUsuarioDestino() {}, existeVerificacionPresencial() {} }, enTransaccion() {} }]) {
    // Falla al componer.
    assert.throws(() => crearVerificacionEdadService(dependencias), { name: 'TypeError', message: 'Dependencias de verificacion de edad incompletas.' });
  }
});

// Caso de prueba: fila con la forma aprobada y sin datos prohibidos.
test('verificacion presencial de un Usuario activo y mayor escribe UNA fila con la forma aprobada y sin datos prohibidos', async () => {
  // Servicio con un Usuario adulto.
  const { servicio, auditorias, llamadas } = montarServicio();
  // Verifica a la cuenta 2 por el Administrador 1.
  const r = await servicio.registrarPresencial({ idAdministrador: '1', idUsuario: '2' });
  // Informa verificacion nueva.
  assert.deepEqual(r, { verificada: true, nueva: true });
  // Se escribio exactamente una fila.
  assert.equal(auditorias.length, 1);
  // La fila atribuye el hecho al Administrador y apunta a la cuenta verificada.
  assert.deepEqual(auditorias[0], { id_usuario: '1', accion: ACCION, entidad: 'usuarios', id_registro: '2', fecha: new Date(AHORA), detalle: { resultado: 'verificada', metodo: 'presencial' }, created_at: new Date(AHORA) });
  // El detalle contiene solo resultado y metodo.
  assert.deepEqual(Object.keys(auditorias[0].detalle).sort(), ['metodo', 'resultado']);
  // La fila no contiene la fecha de nacimiento, imagenes ni datos del documento.
  assert.equal(/1990|fecha_nacimiento|imagen|documento|numero|tipo/i.test(JSON.stringify(auditorias[0].detalle)), false);
  // La lectura de la cuenta y la comprobacion de existencia ocurrieron dentro de la transaccion.
  assert.deepEqual(llamadas.transacciones, ['t1', 't1']);
});

// Caso de prueba: idempotencia.
test('repetir la verificacion no escribe otra fila y responde nueva:false', async () => {
  // Servicio con un Usuario adulto.
  const { servicio, auditorias } = montarServicio();
  // Primera verificacion.
  assert.deepEqual(await servicio.registrarPresencial({ idAdministrador: '1', idUsuario: '2' }), { verificada: true, nueva: true });
  // Segunda verificacion, incluso por otro Administrador.
  assert.deepEqual(await servicio.registrarPresencial({ idAdministrador: '3', idUsuario: '2' }), { verificada: true, nueva: false });
  // Sigue habiendo una sola fila, la original.
  assert.deepEqual(auditorias.map((a) => [a.id_usuario, a.id_registro]), [['1', '2']]);
});

// Caso de prueba: rechazos sin fila.
test('menor, sin fecha, inactivo, bloqueado, Administrador o inexistente se rechazan sin escribir fila', async () => {
  // Cuentas ficticias con cada situacion.
  const cuentas = [cuenta({ id_usuario: '2', fecha_nacimiento: FECHA_MENOR }), cuenta({ id_usuario: '3', fecha_nacimiento: null }), cuenta({ id_usuario: '4', estado: 'inactivo' }), cuenta({ id_usuario: '5', estado: 'bloqueado' }), cuenta({ id_usuario: '6', rol: 'Administrador' })];
  // Servicio sobre esas cuentas.
  const { servicio, auditorias } = montarServicio({ cuentas });
  // Resultado esperado por cuenta: estado y codigo.
  const esperado = { 2: [409, 'edad_no_permitida'], 3: [409, 'edad_no_permitida'], 4: [409, 'cuenta_no_activa'], 5: [409, 'cuenta_no_activa'], 6: [404, 'cuenta_no_encontrada'], 99: [404, 'cuenta_no_encontrada'] };
  // Recorre cada cuenta.
  for (const [id, [estado, codigo]] of Object.entries(esperado)) {
    // El rechazo trae estado y codigo fijos, sin valores internos.
    assert.deepEqual((await rechazo(servicio.registrarPresencial({ idAdministrador: '1', idUsuario: id })))?.slice(0, 2), [estado, codigo]);
  }
  // Ningun rechazo escribio una fila.
  assert.equal(auditorias.length, 0);
});

// Caso de prueba: identificadores invalidos.
test('identificadores invalidos del actor o del destinatario responden 400 entrada_invalida sin consultar', async () => {
  // Servicio con un Usuario adulto.
  const { servicio, llamadas } = montarServicio();
  // Recorre valores que no son identificadores BIGINT canonicos.
  for (const mal of ['abc', '0', '05', '-1', 2, null, undefined, '9223372036854775808']) {
    // Destinatario invalido.
    assert.deepEqual((await rechazo(servicio.registrarPresencial({ idAdministrador: '1', idUsuario: mal })))?.slice(0, 2), [400, 'entrada_invalida']);
    // Actor invalido.
    assert.deepEqual((await rechazo(servicio.registrarPresencial({ idAdministrador: mal, idUsuario: '2' })))?.slice(0, 2), [400, 'entrada_invalida']);
  }
  // Sin argumentos tambien se rechaza.
  assert.deepEqual((await rechazo(servicio.registrarPresencial()))?.slice(0, 2), [400, 'entrada_invalida']);
  // No se consulto nada.
  assert.deepEqual([llamadas.buscar, llamadas.existe], [0, 0]);
});

// Caso de prueba: fallos de infraestructura.
test('un fallo de lectura o de escritura responde 503 no_disponible sin detalles y no deja fila', async () => {
  // Recorre cada punto de fallo.
  for (const fallos of [{ buscar: true }, { existe: true }, { auditar: true }]) {
    // Servicio con ese fallo.
    const { servicio, auditorias } = montarServicio({ fallos });
    // El rechazo es 503 y el mensaje no contiene SQL.
    assert.deepEqual(await rechazo(servicio.registrarPresencial({ idAdministrador: '1', idUsuario: '2' })), [503, 'no_disponible', 'no_disponible']);
    // La transaccion revertida no deja fila.
    assert.equal(auditorias.length, 0);
  }
});

// Caso de prueba: puerto verificarEdad.
test('el puerto verificarEdad devuelve verificada solo con fila y cuenta vigente', async () => {
  // Cuentas del Usuario 2 y de un Usuario 3 sin verificar.
  const cuentas = [cuenta({ id_usuario: '2' }), cuenta({ id_usuario: '3' })];
  // Servicio sobre esas cuentas.
  const { servicio } = montarServicio({ cuentas });
  // Sin fila, el titular no esta verificado.
  assert.deepEqual(await servicio.verificarEdad({ idUsuario: '2', momento: 'registro' }), { resultado: 'no_verificada' });
  // Un Administrador verifica al titular 2.
  await servicio.registrarPresencial({ idAdministrador: '1', idUsuario: '2' });
  // Con fila y cuenta vigente, el resultado es verificada con metodo presencial.
  assert.deepEqual(await servicio.verificarEdad({ idUsuario: '2', momento: 'registro' }), { resultado: 'verificada', metodo: 'presencial' });
  // El otro titular sigue sin verificar.
  assert.deepEqual(await servicio.verificarEdad({ idUsuario: '3', momento: 'registro' }), { resultado: 'no_verificada' });
  // Un identificador invalido o inexistente no esta verificado.
  for (const id of ['abc', undefined, '99']) assert.deepEqual(await servicio.verificarEdad({ idUsuario: id }), { resultado: 'no_verificada' });
  // Sin argumentos tampoco.
  assert.deepEqual(await servicio.verificarEdad(), { resultado: 'no_verificada' });
  // El metodo cumple el formato que exigen los servicios de pedidos.
  assert.match((await servicio.verificarEdad({ idUsuario: '2' })).metodo, /^[A-Za-z0-9_-]{1,40}$/);
});

// Caso de prueba: la verificacion deja de valer si la cuenta cambia, aunque la fila exista y este en cache.
test('con fila existente, una cuenta inactiva, que ya no es Usuario, sin fecha o menor deja de estar verificada', async () => {
  // Cuenta modificable.
  const cuentas = [cuenta({ id_usuario: '2' })];
  // Servicio sobre la cuenta.
  const { servicio } = montarServicio({ cuentas });
  // Verifica y memoriza el resultado positivo.
  await servicio.registrarPresencial({ idAdministrador: '1', idUsuario: '2' });
  // Verificada mientras la cuenta cumple.
  assert.equal((await servicio.verificarEdad({ idUsuario: '2' })).resultado, 'verificada');
  // Cada cambio de la cuenta invalida la verificacion aunque el resultado positivo este memorizado.
  for (const cambio of [{ estado: 'inactivo' }, { estado: 'bloqueado' }, { rol: 'Administrador' }, { fecha_nacimiento: null }, { fecha_nacimiento: FECHA_MENOR }]) {
    // Aplica el cambio.
    Object.assign(cuentas[0], cuenta(), cambio);
    // La verificacion deja de valer.
    assert.deepEqual(await servicio.verificarEdad({ idUsuario: '2' }), { resultado: 'no_verificada' });
  }
  // Al restaurar la cuenta vuelve a valer.
  Object.assign(cuentas[0], cuenta());
  // Verificada de nuevo.
  assert.equal((await servicio.verificarEdad({ idUsuario: '2' })).resultado, 'verificada');
});

// Caso de prueba: falla cerrada.
test('si falla la consulta el puerto devuelve no_disponible (falla cerrada) y no memoriza nada', async () => {
  // Recorre cada lectura que puede fallar.
  for (const fallos of [{ buscar: true }, { existe: true }]) {
    // Servicio con ese fallo.
    const { servicio } = montarServicio({ fallos });
    // El resultado es no_disponible y no incluye detalles.
    assert.deepEqual(await servicio.verificarEdad({ idUsuario: '2' }), { resultado: 'no_disponible' });
  }
});

// Caso de prueba: cache solo positiva y acotada.
test('la cache es solo positiva y tiene limite de tamano', async () => {
  // Tres Usuarios adultos y una cache de dos.
  const cuentas = ['2', '3', '4'].map((id) => cuenta({ id_usuario: id }));
  // Servicio con cache maxima de dos titulares.
  const { servicio, llamadas } = montarServicio({ cuentas, maximoCache: 2 });
  // Dos consultas negativas consultan cada vez la existencia: lo negativo no se memoriza.
  await servicio.verificarEdad({ idUsuario: '2' });
  // Segunda consulta negativa.
  await servicio.verificarEdad({ idUsuario: '2' });
  // Dos consultas de existencia para dos resultados negativos.
  assert.equal(llamadas.existe, 2);
  // Verifica a los tres titulares; cada verificacion hace una consulta de existencia y memoriza lo positivo.
  for (const id of ['2', '3', '4']) await servicio.registrarPresencial({ idAdministrador: '1', idUsuario: id });
  // Reinicia el contador tras las verificaciones.
  llamadas.existe = 0;
  // Los titulares 3 y 4 estan memorizados: no consultan la existencia.
  for (const id of ['3', '4']) assert.equal((await servicio.verificarEdad({ idUsuario: id })).resultado, 'verificada');
  // Sin consulta de existencia.
  assert.equal(llamadas.existe, 0);
  // El titular 2 fue desplazado por el limite: consulta la existencia y vuelve a memorizarse.
  assert.equal((await servicio.verificarEdad({ idUsuario: '2' })).resultado, 'verificada');
  // Una sola consulta de existencia.
  assert.equal(llamadas.existe, 1);
});

// Caso de prueba: la fila de registro no equivale a verificacion presencial.
test('una auditoria verificacion_edad_registro NO cuenta como verificacion presencial', async () => {
  // Servicio cuyo repositorio solo reconoce la accion presencial.
  const { servicio, auditorias } = montarServicio();
  // Simula la fila que deja el registro con edad declarada.
  auditorias.push({ id_usuario: '2', accion: 'verificacion_edad_registro', entidad: 'usuarios', id_registro: '2', detalle: { resultado: 'verificada', metodo: 'fecha_declarada' } });
  // La edad declarada en el registro no desbloquea pedidos.
  assert.deepEqual(await servicio.verificarEdad({ idUsuario: '2' }), { resultado: 'no_verificada' });
});

// Crea un findOne doble que anota sus opciones y devuelve la respuesta indicada.
const modeloDoble = (respuesta) => ({ opciones: [], sequelize: new SequelizeSimulado(), async findOne(opciones) { this.opciones.push(opciones); if (respuesta instanceof Error) throw respuesta; return typeof respuesta === 'function' ? respuesta(opciones) : respuesta; } });

// Caso de prueba: repositorio, composicion.
test('repositorio: exige los tres modelos con findOne y el enlace de parametros', () => {
  // Modelos validos.
  const usuarioModel = modeloDoble(null);
  // Auditoria valida.
  const auditoriaModel = modeloDoble(null);
  // Rol cualquiera.
  const rolModel = {};
  // Cada composicion incompleta falla con un mensaje fijo.
  for (const modelos of [undefined, {}, { usuarioModel, rolModel }, { usuarioModel, auditoriaModel }, { rolModel, auditoriaModel }, { usuarioModel: { findOne() {} }, rolModel, auditoriaModel }]) {
    // Falla al componer.
    assert.throws(() => crearEdadRepository(modelos), { name: 'TypeError', message: 'Modelos de verificacion de edad incompletos.' });
  }
  // La composicion completa expone solo lecturas y esta congelada.
  const repositorio = crearEdadRepository({ usuarioModel, rolModel, auditoriaModel });
  // Solo dos lecturas.
  assert.deepEqual(Object.keys(repositorio).sort(), ['buscarUsuarioDestino', 'existeVerificacionPresencial']);
  // No admite anadir operaciones.
  assert.throws(() => { repositorio.escribir = () => {}; }, TypeError);
});

// Caso de prueba: lectura de la cuenta.
test('repositorio: lee la cuenta con parametros enlazados, sin hash ni correo, y normaliza la fecha', async () => {
  // Fila con la fecha como texto, como la entrega DATEONLY.
  const usuarioModel = modeloDoble({ id_usuario: '2', estado: 'activo', fecha_nacimiento: FECHA_ADULTA, rol: { nombre: 'Usuario' } });
  // Repositorio sobre los dobles.
  const repositorio = crearEdadRepository({ usuarioModel, rolModel: {}, auditoriaModel: modeloDoble(null) });
  // Transaccion doble con el bloqueo de Sequelize.
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  // Lee dentro de una transaccion.
  assert.deepEqual(await repositorio.buscarUsuarioDestino('2', transaction), { id_usuario: '2', rol: 'Usuario', estado: 'activo', fecha_nacimiento: FECHA_ADULTA });
  // La consulta usa el marcador enlazado y el valor viaja aparte.
  const consulta = usuarioModel.opciones[0];
  // Solo las columnas necesarias.
  assert.deepEqual(consulta.attributes, ['id_usuario', 'estado', 'fecha_nacimiento']);
  // El valor no esta incrustado en el filtro.
  assert.deepEqual([consulta.where.id_usuario[SequelizeSimulado.Op.eq], consulta.bind], [{ literal: 'CAST($idUsuario AS SIGNED)' }, { idUsuario: '2' }]);
  // Bloquea la fila dentro de la transaccion y no registra la consulta.
  assert.deepEqual([consulta.lock, consulta.transaction === transaction, consulta.logging, consulta.raw], ['UPDATE', true, false, true]);
  // Fuera de una transaccion no pide bloqueo.
  await repositorio.buscarUsuarioDestino('2');
  // Sin bloqueo ni transaccion.
  assert.deepEqual([usuarioModel.opciones[1].lock, usuarioModel.opciones[1].transaction], [undefined, undefined]);
});

// Caso de prueba: formas de la fecha y de la cuenta.
test('repositorio: una cuenta inexistente es null; una fecha Date se reduce al dia; una fila incoherente falla sin detalles', async () => {
  // Cuenta inexistente.
  assert.equal(await crearEdadRepository({ usuarioModel: modeloDoble(null), rolModel: {}, auditoriaModel: modeloDoble(null) }).buscarUsuarioDestino('2'), null);
  // Fecha como objeto Date y sin fecha declarada.
  const conDate = crearEdadRepository({ usuarioModel: modeloDoble({ id_usuario: '2', estado: 'activo', fecha_nacimiento: new Date('1990-01-01T00:00:00Z'), rol: { nombre: 'Usuario' } }), rolModel: {}, auditoriaModel: modeloDoble(null) });
  // La fecha se reduce al dia.
  assert.equal((await conDate.buscarUsuarioDestino('2')).fecha_nacimiento, FECHA_ADULTA);
  // Sin fecha declarada.
  const sinFecha = crearEdadRepository({ usuarioModel: modeloDoble({ id_usuario: '2', estado: 'activo', fecha_nacimiento: null, rol: { nombre: 'Usuario' } }), rolModel: {}, auditoriaModel: modeloDoble(null) });
  // La fecha ausente se entrega como null.
  assert.equal((await sinFecha.buscarUsuarioDestino('2')).fecha_nacimiento, null);
  // Filas incoherentes y un fallo de la base.
  for (const respuesta of [{ id_usuario: '2', estado: 'activo', fecha_nacimiento: 'no-es-fecha', rol: { nombre: 'Usuario' } }, { id_usuario: '2', estado: 'activo', fecha_nacimiento: null, rol: null }, { id_usuario: '2', estado: 7, fecha_nacimiento: null, rol: { nombre: 'Usuario' } }, new Error('SELECT secreto-interno')]) {
    // Repositorio con esa respuesta.
    const repositorio = crearEdadRepository({ usuarioModel: modeloDoble(respuesta), rolModel: {}, auditoriaModel: modeloDoble(null) });
    // Falla con un error fijo, sin causa ni SQL.
    await assert.rejects(repositorio.buscarUsuarioDestino('2'), (e) => e instanceof ErrorEdadRepository && e.codigo === 'consulta_fallida' && !e.message.includes('secreto') && e.cause === undefined);
  }
  // Un identificador invalido no consulta.
  const modelo = modeloDoble(null);
  // Repositorio de la comprobacion.
  const repo = crearEdadRepository({ usuarioModel: modelo, rolModel: {}, auditoriaModel: modeloDoble(null) });
  // Rechaza con codigo fijo.
  await assert.rejects(repo.buscarUsuarioDestino('abc'), (e) => e.codigo === 'entrada_invalida');
  // No se llamo a la base.
  assert.equal(modelo.opciones.length, 0);
});

// Caso de prueba: existencia de la fila.
test('repositorio: la existencia filtra por accion, entidad e id_registro enlazado y falla cerrada', async () => {
  // Auditoria con una fila.
  const auditoriaModel = modeloDoble({ id_auditoria: '9' });
  // Repositorio sobre los dobles.
  const repositorio = crearEdadRepository({ usuarioModel: modeloDoble(null), rolModel: {}, auditoriaModel });
  // Hay fila.
  assert.equal(await repositorio.existeVerificacionPresencial('2', { id: 't' }), true);
  // La consulta filtra por los tres valores y envia el identificador aparte.
  const consulta = auditoriaModel.opciones[0];
  // Filtro y valor enlazado.
  assert.deepEqual([consulta.where.accion, consulta.where.entidad, consulta.where.id_registro[SequelizeSimulado.Op.eq], consulta.bind], [ACCION, 'usuarios', { literal: 'CAST($idUsuario AS SIGNED)' }, { idUsuario: '2' }]);
  // Sin fila.
  assert.equal(await crearEdadRepository({ usuarioModel: modeloDoble(null), rolModel: {}, auditoriaModel: modeloDoble(null) }).existeVerificacionPresencial('2'), false);
  // Una respuesta que no es fila ni null (undefined) o un error de la base nunca equivale a «verificada».
  for (const respuesta of [undefined, 'si', new Error('SELECT secreto-interno')]) {
    // Repositorio con esa respuesta.
    const repo = crearEdadRepository({ usuarioModel: modeloDoble(null), rolModel: {}, auditoriaModel: modeloDoble(respuesta) });
    // Falla con un error fijo.
    await assert.rejects(repo.existeVerificacionPresencial('2'), (e) => e instanceof ErrorEdadRepository && e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
  }
  // Un identificador invalido no consulta.
  await assert.rejects(repositorio.existeVerificacionPresencial(2), (e) => e.codigo === 'entrada_invalida');
});

// Contrasena ficticia del administrador.
const CLAVE_ADMIN = 'clave-admin-ficticia';
// Solicitud de registro del Usuario ficticio.
const SOLICITUD = Object.freeze({ nombre_completo: 'Persona Ficticia', correo: 'ficticia@example.test', telefono: '0990000000', contrasena: 'clave-ficticia', fecha_nacimiento: FECHA_ADULTA, acepta_terminos: true });

// Monta la aplicacion compuesta con cuentas y auditorias en memoria y, opcionalmente, el repositorio de edad.
async function montarHttp(t, { conEdad = true, permisos = [...PERMISOS_CARGA, 'edad.verificar'], pedidos, pedidosAdmin, almacen = crearAlmacen(), fallos = {} } = {}) {
  // Cuentas en memoria: el Administrador 1.
  const cuentas = [{ id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash: await generarHash(CLAVE_ADMIN), fecha_nacimiento: null }];
  // Auditorias confirmadas.
  const auditorias = [];
  // Permisos del rol Administrador, modificables por la prueba.
  const asignados = { lista: permisos };
  // Repositorios dobles.
  const repositorios = {
    // Alta con identificador consecutivo y datos guardados, incluida la fecha declarada.
    registro: { crearUsuario: async (datos) => { const id_usuario = String(cuentas.length + 1); cuentas.push({ ...datos, id_usuario, rol: 'Usuario', estado: 'activo' }); return { id_usuario }; } },
    // Lectura por correo.
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    // Lectura por identificador.
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    // Permisos del Administrador.
    permisos: { codigosDeRol: async () => asignados.lista },
    // Auditoria en memoria que tambien responde la consulta de cierres de sesion.
    altas: { crearAuditoria: async (datos) => { auditorias.push(datos); }, existeSesionCerrada: buscarCierresDoble(auditorias) },
    // Listados sin uso.
    listados: {}
  };
  // Lecturas de edad sobre los mismos datos en memoria, solo si la prueba las pide.
  if (conEdad) repositorios.edad = {
    // Lectura de la cuenta destino.
    buscarUsuarioDestino: async (id) => { if (fallos.buscar) throw new Error('SELECT secreto-interno'); const c = cuentas.find((x) => x.id_usuario === id); return c === undefined ? null : { id_usuario: c.id_usuario, rol: c.rol, estado: c.estado, fecha_nacimiento: c.fecha_nacimiento ?? null }; },
    // Existencia de la fila presencial.
    existeVerificacionPresencial: async (id) => auditorias.some((a) => a.accion === ACCION && a.entidad === 'usuarios' && a.id_registro === id)
  };
  // Cotizaciones con reloj y catalogo dobles, solo si hay pedidos.
  const cotizaciones = pedidos === undefined ? undefined : { configuracion: { clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 }, leerProductosPorIds: async (ids) => [{ id_producto: '1', nombre: 'Vino ficticio', precio: '10.50', disponible: true }, { id_producto: '2', nombre: 'Ron ficticio', precio: '5.00', disponible: true }].filter((p) => ids.includes(p.id_producto)), ahoraSegundos: () => INICIO, generarIdCotizacion: () => 'AAAAAAAAAAAAAAAAAAAAAA' };
  // Composicion de pedidos sin verificarEdad propio: debe provenir del servicio de edad.
  const compPedidos = pedidos === undefined ? undefined : { configuracion: { clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 }, repositorio: almacen.repositorio, ahoraSegundos: () => INICIO, esperar: async () => {}, ...pedidos };
  // Composicion de confirmacion sin verificarEdad propio.
  const compAdmin = pedidosAdmin === undefined ? undefined : { repositorio: pedidosAdmin.repositorio, ahoraSegundos: () => INICIO, esperar: async () => {} };
  // Transaccion de la composicion: la del almacen de pedidos o la de confirmacion; sin ellos, una simple.
  const enTransaccion = pedidosAdmin?.enTransaccion ?? (pedidos === undefined ? (trabajo) => trabajo({}) : almacen.enTransaccion);
  // Aplicacion compuesta.
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion, almacen: { carpeta: '.' }, cotizaciones, pedidos: compPedidos, pedidosAdmin: compAdmin, entorno: ENTORNO_REVOCACION });
  // Abre un puerto efimero permitido en el bucle local y lo cierra al terminar.
  const servidor = await abrirServidorLocal(app, t);
  // Envia una solicitud y devuelve estado, cuerpo y cabeceras.
  const pedir = async (method, ruta, { cuerpo, token } = {}) => {
    // Solicitud real contra el puerto efimero.
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    // Lee el texto de la respuesta.
    const texto = await r.text();
    // Resume la respuesta.
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  // Inicia sesion administrativa y devuelve el JWT.
  const sesionAdmin = async () => (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } })).cuerpo.token;
  // Registra al Usuario ficticio, inicia su sesion y devuelve el JWT.
  const sesionUsuario = async () => {
    // Alta de la cuenta.
    assert.equal((await pedir('POST', '/api/usuarios/registro', { cuerpo: SOLICITUD })).estado, 201);
    // Inicio de sesion.
    return (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: SOLICITUD.correo, contrasena: SOLICITUD.contrasena } })).cuerpo.token;
  };
  // Entrega el cliente y las ayudas.
  return { pedir, sesionAdmin, sesionUsuario, cuentas, auditorias, asignados, almacen };
}

// Caso de prueba: ruta, 401 y 403.
test('ruta: 401 sin sesion o con token de Usuario y 403 sin edad.verificar o sin ser Administrador', async (t) => {
  // Aplicacion con la ruta registrada y un Usuario 2.
  const { pedir, sesionAdmin, sesionUsuario, asignados, auditorias, cuentas } = await montarHttp(t, { permisos: [...PERMISOS_CARGA] });
  // Sin cabecera Authorization.
  const sin = await pedir('POST', '/api/admin/cuentas/2/verificacion-edad');
  // Responde 401 y sin cache.
  assert.deepEqual([sin.estado, sin.cuerpo, sin.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store']);
  // Con un token que no es un JWT.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('POST', '/api/admin/cuentas/2/verificacion-edad', { token: 'a'.repeat(40) })), [401, { error: 'sesion_no_valida' }]);
  // El JWT de Usuario tiene otra audiencia y no sirve en el panel.
  const usuario = await sesionUsuario();
  // Responde 401.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('POST', '/api/admin/cuentas/2/verificacion-edad', { token: usuario })), [401, { error: 'sesion_no_valida' }]);
  // Administrador sin el permiso edad.verificar.
  const token = await sesionAdmin();
  // Responde 403 sin escribir.
  const denegado = await pedir('POST', '/api/admin/cuentas/2/verificacion-edad', { token });
  // Estado, cuerpo y cache.
  assert.deepEqual([denegado.estado, denegado.cuerpo, denegado.cabeceras.get('cache-control')], [403, { error: 'sin_permiso' }, 'no-store']);
  // Solo hay las filas del alta y del inicio de sesion, ninguna de verificacion presencial.
  assert.equal(auditorias.some((a) => a.accion === ACCION), false);
  // Al asignarse el permiso la misma sesion verifica.
  asignados.lista = [...PERMISOS_CARGA, 'edad.verificar'];
  // Verifica.
  assert.equal((await pedir('POST', '/api/admin/cuentas/2/verificacion-edad', { token })).estado, 200);
  // Si el rol del Administrador cambia a Usuario, el rol actual manda y responde 403.
  cuentas[0].rol = 'Usuario';
  // Responde 403.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('POST', '/api/admin/cuentas/2/verificacion-edad', { token })), [403, { error: 'sin_permiso' }]);
});

// Caso de prueba: 200, idempotencia, 404, 409, 400 y 503.
test('ruta: 200 nueva e idempotente, 404, 409 edad_no_permitida y cuenta_no_activa, 400 por id invalido y 503', async (t) => {
  // Aplicacion con la ruta registrada, un Usuario 2 y el Administrador 1.
  const { pedir, sesionAdmin, sesionUsuario, cuentas, auditorias } = await montarHttp(t);
  // Registra al Usuario 2.
  await sesionUsuario();
  // Sesion administrativa.
  const token = await sesionAdmin();
  // Resume una respuesta en estado y cuerpo.
  const r = async (ruta) => (({ estado, cuerpo }) => [estado, cuerpo])(await pedir('POST', `/api/admin/cuentas/${ruta}/verificacion-edad`, { token }));
  // Primera verificacion.
  assert.deepEqual(await r('2'), [200, { verificada: true, nueva: true }]);
  // La fila lleva al Administrador como actor, al Usuario como registro y el detalle aprobado.
  const fila = auditorias.find((a) => a.accion === ACCION);
  // Forma de la fila.
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro, fila.detalle], ['1', 'usuarios', '2', { resultado: 'verificada', metodo: 'presencial' }]);
  // Repetir responde nueva:false y no escribe otra fila.
  assert.deepEqual(await r('2'), [200, { verificada: true, nueva: false }]);
  // Una sola fila presencial.
  assert.equal(auditorias.filter((a) => a.accion === ACCION).length, 1);
  // Cuenta inexistente y Administrador: 404 con el mismo codigo.
  assert.deepEqual(await r('99'), [404, { error: 'cuenta_no_encontrada' }]);
  // Un Administrador no es verificable.
  assert.deepEqual(await r('1'), [404, { error: 'cuenta_no_encontrada' }]);
  // Identificadores invalidos en la ruta.
  for (const id of ['abc', '0', '05', '-1']) assert.deepEqual(await r(id), [400, { error: 'entrada_invalida' }]);
  // Menor de edad.
  cuentas.push({ id_usuario: '3', rol: 'Usuario', estado: 'activo', fecha_nacimiento: FECHA_MENOR });
  // Responde 409.
  assert.deepEqual(await r('3'), [409, { error: 'edad_no_permitida' }]);
  // Cuenta inactiva.
  cuentas.push({ id_usuario: '4', rol: 'Usuario', estado: 'inactivo', fecha_nacimiento: FECHA_ADULTA });
  // Responde 409.
  assert.deepEqual(await r('4'), [409, { error: 'cuenta_no_activa' }]);
  // Ninguno de los rechazos escribio fila: sigue habiendo una.
  assert.equal(auditorias.filter((a) => a.accion === ACCION).length, 1);
});

// Caso de prueba: 503 y registros sin secretos.
test('ruta: un fallo de lectura responde 503 no_disponible sin detalles y sin registrar el mensaje interno', async (t) => {
  // Acumula todo lo que se escriba en los registros del proceso.
  const registros = [];
  // Guarda las funciones originales.
  const originales = { log: console.log, error: console.error };
  // Sustituye cada funcion por un colector.
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  // Restaura al terminar la prueba.
  t.after(() => Object.assign(console, originales));
  // Aplicacion cuya lectura de la cuenta falla.
  const { pedir, sesionAdmin } = await montarHttp(t, { fallos: { buscar: true } });
  // Intenta verificar.
  const r = await pedir('POST', '/api/admin/cuentas/2/verificacion-edad', { token: await sesionAdmin() });
  // Respuesta controlada.
  assert.deepEqual([r.estado, r.cuerpo], [503, { error: 'no_disponible' }]);
  // Ningun registro contiene el mensaje interno.
  assert.equal(registros.some((linea) => linea.includes('secreto-interno')), false);
});

// Caso de prueba (TSK-116-C1): el registro de solicitudes no contiene identificadores numericos de la ruta.
test('registro de solicitudes: ningun identificador numerico de la ruta aparece en el log, ni en respuestas 401, 403, 200, 404 o 400', async (t) => {
  // Acumula todo lo que se escriba en los registros del proceso.
  const registros = [];
  // Guarda las funciones originales.
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  // Sustituye cada funcion por un colector.
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  // Restaura al terminar la prueba.
  t.after(() => Object.assign(console, originales));
  // Aplicacion con la ruta registrada y solo los permisos de carga, para provocar un 403.
  const { pedir, sesionAdmin, cuentas, asignados } = await montarHttp(t, { permisos: [...PERMISOS_CARGA] });
  // Cuenta adulta con un identificador reconocible en el log.
  cuentas.push({ id_usuario: '424242', rol: 'Usuario', estado: 'activo', fecha_nacimiento: FECHA_ADULTA });
  // Ruta de la verificacion de esa cuenta.
  const ruta = '/api/admin/cuentas/424242/verificacion-edad';
  // 401: sin sesion.
  assert.equal((await pedir('POST', ruta)).estado, 401);
  // Sesion administrativa sin el permiso edad.verificar.
  const token = await sesionAdmin();
  // 403: sin permiso.
  assert.equal((await pedir('POST', ruta, { token })).estado, 403);
  // Se asigna el permiso a la misma sesion.
  asignados.lista = [...PERMISOS_CARGA, 'edad.verificar'];
  // 200: verificacion correcta.
  assert.equal((await pedir('POST', ruta, { token })).estado, 200);
  // 200 idempotente con el identificador codificado (%34%32... equivale a 424242 para Express).
  assert.equal((await pedir('POST', '/api/admin/cuentas/%34%32%34%32%34%32/verificacion-edad', { token })).estado, 200);
  // 404: cuenta inexistente con otro identificador reconocible.
  assert.equal((await pedir('POST', '/api/admin/cuentas/987654/verificacion-edad', { token })).estado, 404);
  // 400: identificador no canonico (ceros iniciales).
  assert.equal((await pedir('POST', '/api/admin/cuentas/0555/verificacion-edad', { token })).estado, 400);
  // Otras rutas con identificador numerico: producto (401 sin sesion) y ruta desconocida (404).
  assert.equal((await pedir('PATCH', '/api/admin/productos/777001')).estado, 401);
  // Ruta desconocida con identificador.
  assert.equal((await pedir('GET', '/api/pedidos/888002')).estado, 404);
  // Cede un turno para el cierre de las respuestas.
  await new Promise((resolver) => setImmediate(resolver));
  // Lineas de registro de solicitudes de esas rutas.
  const lineas = registros.filter((linea) => /^(POST|PATCH|GET) \/api\//.test(linea));
  // Se registraron las solicitudes autorizadas y las denegadas, con el marcador y sin cambiar el formato.
  assert.deepEqual(lineas.filter((linea) => linea.includes('/api/admin/cuentas/')).map((linea) => linea.replace(/^POST /, '')), [
    // 401, 403, 200, 200, 404 y 400 en orden de solicitud.
    '/api/admin/cuentas/:id/verificacion-edad -> 401', '/api/admin/cuentas/:id/verificacion-edad -> 403', '/api/admin/cuentas/:id/verificacion-edad -> 200', '/api/admin/cuentas/:id/verificacion-edad -> 200', '/api/admin/cuentas/:id/verificacion-edad -> 404', '/api/admin/cuentas/:id/verificacion-edad -> 400'
  ]);
  // Las otras rutas con identificador tambien usan el marcador.
  assert.equal(lineas.includes('PATCH /api/admin/productos/:id -> 401'), true);
  // La ruta desconocida tambien.
  assert.equal(lineas.includes('GET /api/pedidos/:id -> 404'), true);
  // Ningun registro de ningun tipo contiene los identificadores, ni codificados.
  for (const linea of registros) for (const identificador of ['424242', '987654', '0555', '777001', '888002', '%34%32']) assert.equal(linea.includes(identificador), false);
  // El resto del registro conserva su formato: la sesion administrativa se registra igual.
  assert.equal(registros.includes('POST /api/admin/sesion -> 200'), true);
});

// Caso de prueba (TSK-116-C1): normalizacion de la ruta para el registro.
test('rutaParaRegistro sustituye solo segmentos enteros por :id y conserva el resto', () => {
  // Casos de entrada y salida esperada.
  const casos = [['/api/admin/cuentas/12/verificacion-edad', '/api/admin/cuentas/:id/verificacion-edad'], ['/api/pedidos/7', '/api/pedidos/:id'], ['/api/admin/pedidos/5/confirmacion', '/api/admin/pedidos/:id/confirmacion'], ['/api/x/-3/y/+4/z', '/api/x/:id/y/:id/z'], ['/api/x/%31%32', '/api/x/:id'], ['/api/admin/cuentas/abc/verificacion-edad', '/api/admin/cuentas/abc/verificacion-edad'], ['/api/x/12a', '/api/x/12a'], ['/api/x/%E0%A4%A', '/api/x/%E0%A4%A'], ['/api/demo/catalogo', '/api/demo/catalogo'], ['/api/asistentes/aac-001/voz/sesiones/0123456789abcdef0123456789abcdef', '/api/asistentes/aac-001/voz/sesiones/:id'], ['/api/x/0123456789ABCDEF0123456789ABCDEF', '/api/x/0123456789ABCDEF0123456789ABCDEF'], ['/', '/']];
  // Recorre cada caso.
  for (const [entrada, esperado] of casos) assert.equal(rutaParaRegistro(entrada), esperado);
});

// Caso de prueba: sin repositorio de edad la ruta no existe.
test('sin repositorios.edad la ruta no existe y los pedidos siguen bloqueados', async (t) => {
  // Aplicacion sin lecturas de edad y con pedidos sin verificador propio.
  const { pedir, sesionAdmin, sesionUsuario } = await montarHttp(t, { conEdad: false, pedidos: {} });
  // La ruta no se registro.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('POST', '/api/admin/cuentas/2/verificacion-edad', { token: await sesionAdmin() })), [404, { error: 'no_encontrado' }]);
  // El Usuario cotiza y pide, pero el pedido se bloquea por edad.
  const token = await sesionUsuario();
  // Cotizacion firmada.
  const cotizacion = (await pedir('POST', '/api/cotizaciones', { cuerpo: { modalidad_entrega: 'retiro', detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }] }, token })).cuerpo.cotizacion;
  // Registro del pedido.
  const r = await pedir('POST', '/api/pedidos', { cuerpo: { cotizacion: cotizacion.token, total_cotizado: cotizacion.total_cotizado, metodo_pago: 'efectivo' }, token });
  // Sigue bloqueado.
  assert.deepEqual([r.estado, r.cuerpo], [422, { error: 'edad_no_verificada' }]);
});

// Caso de prueba: composicion con pedidos reales.
test('composicion: el pedido deja de bloquearse por edad cuando el titular esta verificado y sigue bloqueado cuando no', async (t) => {
  // Aplicacion con edad y pedidos que NO traen verificador propio.
  const { pedir, sesionAdmin, sesionUsuario, almacen, auditorias } = await montarHttp(t, { pedidos: {} });
  // Sesion del Usuario 2.
  const token = await sesionUsuario();
  // Cuerpo de cotizacion de retiro.
  const cuerpoCotizacion = { modalidad_entrega: 'retiro', detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }] };
  // Cotizacion firmada.
  const cotizacion = (await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpoCotizacion, token })).cuerpo.cotizacion;
  // Cuerpo del pedido.
  const cuerpo = { cotizacion: cotizacion.token, total_cotizado: cotizacion.total_cotizado, metodo_pago: 'efectivo' };
  // Sin verificacion presencial el pedido se bloquea, aunque el registro dejo la edad declarada.
  const bloqueado = await pedir('POST', '/api/pedidos', { cuerpo, token });
  // Respuesta de edad no verificada y sin pedido persistido.
  assert.deepEqual([bloqueado.estado, bloqueado.cuerpo, almacen.confirmado.pedidos.length], [422, { error: 'edad_no_verificada' }, 0]);
  // El Administrador verifica en persona al titular.
  assert.deepEqual((({ estado, cuerpo: c }) => [estado, c])(await pedir('POST', '/api/admin/cuentas/2/verificacion-edad', { token: await sesionAdmin() })), [200, { verificada: true, nueva: true }]);
  // Ahora el pedido se registra.
  const aceptado = await pedir('POST', '/api/pedidos', { cuerpo, token });
  // Pedido creado.
  assert.equal(aceptado.estado, 201);
  // La auditoria del pedido deja el resultado y el metodo del verificador real.
  const verificacion = almacen.confirmado.auditorias.find((a) => a.accion === 'verificar_edad');
  // Detalle de la verificacion del pedido.
  assert.deepEqual([verificacion.detalle.resultado, verificacion.detalle.metodo], ['verificada', 'presencial']);
  // Las filas de edad del registro y la presencial conviven sin confundirse.
  assert.deepEqual(auditorias.filter((a) => a.accion.startsWith('verificacion_edad')).map((a) => a.accion), ['verificacion_edad_registro', ACCION]);
});

// Caso de prueba: composicion con confirmacion de pedidos.
test('composicion: la confirmacion de pedidos usa el mismo puerto y se bloquea hasta la verificacion presencial', async (t) => {
  // Almacen de confirmacion con el pedido pendiente del titular 7.
  const almacenConfirmacion = crearAlmacenConfirmacion();
  // Aplicacion con edad y confirmacion sin verificador propio; el permiso pedidos.confirmar se suma a los de edad.
  const { pedir, sesionAdmin, cuentas } = await montarHttp(t, { permisos: [...PERMISOS_CARGA, 'edad.verificar', 'pedidos.confirmar'], pedidosAdmin: { repositorio: almacenConfirmacion.repositorio, enTransaccion: almacenConfirmacion.enTransaccion } });
  // Titular del pedido: Usuario activo y adulto con identificador 7.
  cuentas.push({ id_usuario: '7', rol: 'Usuario', estado: 'activo', fecha_nacimiento: FECHA_ADULTA });
  // Sesion administrativa.
  const token = await sesionAdmin();
  // Sin verificacion presencial la confirmacion se bloquea.
  const bloqueada = await pedir('POST', '/api/admin/pedidos/5/confirmacion', { token });
  // Respuesta de edad no verificada.
  assert.deepEqual([bloqueada.estado, bloqueada.cuerpo], [422, { error: 'edad_no_verificada' }]);
  // El Administrador verifica al titular 7.
  assert.equal((await pedir('POST', '/api/admin/cuentas/7/verificacion-edad', { token })).estado, 200);
  // Ahora la confirmacion procede.
  const confirmada = await pedir('POST', '/api/admin/pedidos/5/confirmacion', { token });
  // Confirmada.
  assert.deepEqual([confirmada.estado, confirmada.cuerpo.pedido.estado], [200, 'confirmado']);
});

// Caso de prueba: el registro audita la comprobacion de edad aceptada dentro de la transaccion.
test('registro: audita verificacion_edad_registro con detalle sin fecha de nacimiento, dentro de la misma transaccion del alta', async () => {
  // Orden de los eventos observados por la prueba.
  const eventos = [];
  // Auditorias confirmadas.
  const confirmadas = [];
  // Limitador amplio para no interferir.
  const limitador = crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: 50, maximoFallosPorCuentaYOrigen: 50, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 });
  // Construye el servicio con una transaccion que confirma o revierte todo junto.
  const montar = (fallaEn) => {
    // Filas escritas en la transaccion abierta.
    let pendientes = [];
    // Servicio de registro de laboratorio.
    return crearRegistroService({ laboratorio: {
      // Instante fijo.
      ahora: () => AHORA,
      // Limitador sin interferencia.
      limitador,
      // Hash ficticio.
      generarHash: async () => 'hash',
      // Transaccion doble: confirma lo pendiente solo si el trabajo termina sin error.
      enTransaccion: async (trabajo) => { pendientes = []; eventos.push('inicio'); try { await trabajo({ id: 't1' }); confirmadas.push(...pendientes); eventos.push('commit'); } catch (e) { eventos.push('rollback'); throw e; } },
      // Alta de la cuenta dentro de la transaccion.
      crearUsuario: async (datos, opciones) => { assert.equal(opciones.transaction.id, 't1'); eventos.push('usuario'); return { id_usuario: '9' }; },
      // Auditoria dentro de la misma transaccion; puede fallar en la accion indicada.
      crearAuditoria: async (datos, t) => { assert.equal(t.id, 't1'); if (datos.accion === fallaEn) throw new Error('fallo ficticio'); eventos.push(datos.accion); pendientes.push(datos); }
    } });
  };
  // Alta correcta.
  assert.deepEqual(await montar().registrar({ ...SOLICITUD }, 'origen-1'), { resultado: 'registrado' });
  // El orden es: transaccion, cuenta, auditoria del alta, auditoria de edad y COMMIT.
  assert.deepEqual(eventos, ['inicio', 'usuario', 'registrar_usuario', 'verificacion_edad_registro', 'commit']);
  // La fila de edad aceptada apunta al nuevo Usuario, con resultado y metodo declarado.
  const fila = confirmadas.find((a) => a.accion === 'verificacion_edad_registro');
  // Forma de la fila.
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro, fila.detalle], ['9', 'usuarios', '9', { resultado: 'verificada', metodo: 'fecha_declarada' }]);
  // El detalle no guarda la fecha de nacimiento.
  assert.equal(JSON.stringify(fila).includes(FECHA_ADULTA), false);
  // Si falla la auditoria de edad, se revierte todo: no queda ninguna fila confirmada.
  confirmadas.length = 0;
  // Reinicia la bitacora.
  eventos.length = 0;
  // El registro responde no_disponible porque la transaccion falla.
  assert.deepEqual(await montar('verificacion_edad_registro').registrar({ ...SOLICITUD, correo: 'otra@example.test' }, 'origen-2'), { resultado: 'no_disponible' });
  // Se revirtio y no se confirmo ninguna fila.
  assert.deepEqual([eventos.at(-1), confirmadas.length], ['rollback', 0]);
  // Un menor rechazado no escribe nada: no hay patron de auditoria de rechazos en el servicio.
  eventos.length = 0;
  // Menor de edad.
  assert.deepEqual(await montar().registrar({ ...SOLICITUD, correo: 'menor@example.test', fecha_nacimiento: FECHA_MENOR }, 'origen-3'), { resultado: 'edad_no_permitida' });
  // Sin transaccion ni filas.
  assert.deepEqual(eventos, []);
});
