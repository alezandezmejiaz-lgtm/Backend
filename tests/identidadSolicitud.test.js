// TSK-050. Pruebas aisladas de identidad por solicitud: JWT y Sequelize reales, conexión sustituida, claves ficticias.
// No demuestran nada sobre un servidor MySQL, su esquema ni HTTP.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Genera una clave aleatoria efímera para firmar tokens de prueba.
import { randomBytes } from 'node:crypto';
// Declarador de pruebas de Node.
import test from 'node:test';
// Librería ORM real, usada sin abrir conexiones.
import { DataTypes, Sequelize } from 'sequelize';

// Modelos reales de usuarios y roles con su asociación.
import { definirModelosCuenta } from '../src/models/index.js';
// Repositorio que se verifica.
import { crearIdentidadRepository, ErrorIdentidadRepository } from '../src/repositories/identidadRepository.js';
// Servicio que se verifica.
import { crearIdentidadSolicitudService } from '../src/services/identidadSolicitudService.js';
// Emisor y verificador JWT reales del proyecto.
import { crearCredencialJwt } from '../src/utils/credencialJwt.js';

// Monta el repositorio real sobre una conexión sustituida que responde con filas o un error.
function montarRepositorio({ filas = [], error = null } = {}) {
  // Crea la instancia MySQL sin credenciales ni registro.
  const sequelize = new Sequelize({ dialect: 'mysql', logging: false });
  // Acumula las sentencias que se habrían enviado.
  const sentencias = [];
  // Acumula por separado los parámetros de cada sentencia preparada.
  const enlazados = [];
  // Sustituto de la conexión; solo ofrece execute, así que una consulta sin parámetros enlazados fallaría.
  const conexion = {
    // Recibe, como mysql2.execute, el texto con marcadores, los valores y la función de retorno.
    execute(sql, parametros, retorno) {
      // Anota la sentencia para inspeccionarla.
      sentencias.push(sql);
      // Anota los valores que viajaron fuera del texto SQL.
      enlazados.push(parametros);
      // Responde de forma asíncrona sin consultar ningún servidor.
      queueMicrotask(() => retorno(error, filas));
      // Método que Sequelize invoca sobre lo devuelto.
      return { setMaxListeners() {} };
    }
  };
  // Evita que se abra una conexión real.
  sequelize.connectionManager.getConnection = async () => conexion;
  // No hay conexión que liberar.
  sequelize.connectionManager.releaseConnection = () => {};
  // Compone el repositorio con los modelos reales.
  const repositorio = crearIdentidadRepository(definirModelosCuenta({ sequelize, DataTypes }));
  // Entrega lo necesario para las aserciones.
  return { repositorio, sentencias, enlazados };
}

// Verifica la consulta generada y la copia mínima devuelta.
test('repositorio: lee solo estado y rol por identificador, sin escribir', async () => {
  // Prepara una fila sintética con una columna extra que no debe salir.
  const { repositorio, sentencias, enlazados } = montarRepositorio({ filas: [{ estado: 'activo', 'rol.nombre': 'Administrador', password_hash: 'ficticio' }] });
  // Solo deben devolverse los dos datos.
  assert.deepEqual(await repositorio.buscarIdentidadPorId('9223372036854775807'), { estado: 'activo', rol: 'Administrador' });
  // Debe existir exactamente una sentencia.
  assert.equal(sentencias.length, 1);
  // Es una lectura.
  assert.match(sentencias[0], /^SELECT /);
  // Une con roles sin excluir cuentas con relación rota.
  assert.match(sentencias[0], /LEFT OUTER JOIN `roles`/);
  // La igualdad usa un marcador posicional con conversión entera.
  assert.match(sentencias[0], /`id_usuario` = CAST\(\? AS SIGNED\)/);
  // El valor no aparece incrustado en el texto SQL.
  assert.doesNotMatch(sentencias[0], /9223372036854775807/);
  // Viaja aparte, como texto y con todas sus cifras.
  assert.deepEqual(enlazados, [['9223372036854775807']]);
  // No solicita datos sensibles.
  assert.doesNotMatch(sentencias[0], /password_hash|correo|telefono|nombre_completo|fecha_nacimiento/);
});

// Verifica ausencia, fallos y entradas peligrosas.
test('repositorio: distingue ausencia de fallo y no consulta identificadores inválidos', async () => {
  // Sin filas la cuenta no existe.
  assert.equal(await montarRepositorio().repositorio.buscarIdentidadPorId('1'), null);
  // Un fallo del controlador y una relación sin rol deben ser errores propios.
  for (const opciones of [{ error: new Error('detalle-interno') }, { filas: [{ estado: 'activo', 'rol.nombre': null }] }]) {
    // El mensaje no debe contener el detalle original.
    await assert.rejects(montarRepositorio(opciones).repositorio.buscarIdentidadPorId('1'), (fallo) => fallo instanceof ErrorIdentidadRepository && !fallo.message.includes('detalle-interno') && fallo.cause === undefined);
  }
  // Monta un repositorio para observar que no consulte.
  const { repositorio, sentencias } = montarRepositorio();
  // Valores no canónicos o de otros tipos.
  for (const id of [1, '0', '-1', '1 OR 1=1', ['1'], { id: '1' }, undefined]) {
    // Cada uno se rechaza.
    await assert.rejects(repositorio.buscarIdentidadPorId(id), ErrorIdentidadRepository);
  }
  // Ninguno llegó a la conexión.
  assert.equal(sentencias.length, 0);
});

// Crea el emisor real con configuración ficticia y reloj fijo.
function crearJwt() {
  // La clave existe solo en memoria durante la prueba.
  return crearCredencialJwt({ clave: randomBytes(32), emisor: 'emisor-prueba', audiencia: 'audiencia-prueba', duracionesSegundos: { Usuario: 60, Administrador: 60 }, ahoraSegundos: () => 1000 });
}

// Verifica que mande el estado y el rol leídos en la solicitud, no los del momento de emisión.
test('servicio: usa el estado y rol leídos en cada solicitud', async () => {
  // Emisor y verificador reales.
  const jwt = crearJwt();
  // Token emitido cuando la cuenta ficticia era Administrador.
  const token = await jwt.emitir({ id_usuario: '7', rol: 'Administrador' });
  // Identidad que la prueba cambia entre solicitudes.
  let identidad;
  // Compone el servicio con el verificador real y una lectura doble.
  const servicio = crearIdentidadSolicitudService({ verificarCredencial: jwt.verificar, buscarIdentidadPorId: async (id) => (id === '7' ? identidad : null) });
  // Cuenta activa con el rol exigido.
  identidad = { estado: 'activo', rol: 'Administrador' };
  // Se confirma el rol sin añadir otros datos.
  assert.deepEqual(await servicio.comprobarRol(token, 'Administrador'), { resultado: 'rol_confirmado', usuario: { id_usuario: '7', rol: 'Administrador' } });
  // La cuenta perdió el rol después de emitir.
  identidad = { estado: 'activo', rol: 'Usuario' };
  // El token anterior no conserva el privilegio.
  assert.deepEqual(await servicio.comprobarRol(token, 'Administrador'), { resultado: 'rol_insuficiente' });
  // Casos que no constituyen una identidad utilizable.
  for (const caso of [{ estado: 'bloqueado', rol: 'Administrador' }, { estado: 'inactivo', rol: 'Administrador' }, { estado: 'activo', rol: 'Otro' }, null]) {
    // Aplica el caso a la lectura doble.
    identidad = caso;
    // Se deniega de manera uniforme.
    assert.deepEqual(await servicio.comprobarRol(token, 'Administrador'), { resultado: 'no_autenticado' });
  }
});

// Verifica que un sujeto defectuoso entregado por un verificador doble nunca llegue al repositorio.
test('servicio: rechaza sujetos no canónicos o no leídos como dato propio', async () => {
  // Cuenta las lecturas del repositorio doble.
  let lecturas = 0;
  // Cuenta las ejecuciones de accesores, que deben ser cero.
  let accesos = 0;
  // Credenciales hostiles: formas inválidas, accesor, dato heredado y valores que no son objetos.
  const credenciales = [
    // Identificadores no canónicos, fuera de BIGINT o de otro tipo.
    ...['0', '-1', '01', ' 1', '9223372036854775808', '1 OR 1=1', 7, ['7'], undefined].map((id_usuario) => ({ id_usuario })),
    // El accesor registraría su ejecución.
    { get id_usuario() { accesos += 1; return '7'; } },
    // El sujeto heredado no es propio.
    Object.create({ id_usuario: '7' }),
    // Un valor primitivo no aporta datos.
    'credencial'
  ];
  // Recorre cada caso con su propio servicio.
  for (const credencial of credenciales) {
    // El verificador doble entrega el caso; la lectura doble aceptaría cualquier sujeto.
    const servicio = crearIdentidadSolicitudService({ verificarCredencial: async () => credencial, buscarIdentidadPorId: async () => { lecturas += 1; return { estado: 'activo', rol: 'Usuario' }; } });
    // Se deniega.
    assert.deepEqual(await servicio.comprobarRol('token-ficticio', 'Usuario'), { resultado: 'no_autenticado' });
  }
  // Nada llegó al repositorio.
  assert.equal(lecturas, 0);
  // Ningún accesor se ejecutó.
  assert.equal(accesos, 0);
});

// Verifica identidades mutables, heredadas o que fallan al inspeccionarse.
test('servicio: no confía en accesores, herencia ni Proxy en la identidad', async () => {
  // Cuenta ejecuciones de accesores.
  let accesos = 0;
  // Construye el servicio con un sujeto válido y la identidad indicada.
  const comprobar = (identidad) => crearIdentidadSolicitudService({ verificarCredencial: async () => ({ id_usuario: '7' }), buscarIdentidadPorId: async () => identidad }).comprobarRol('token-ficticio', 'Administrador');
  // Rol cambiante: respondería distinto en cada lectura.
  const rolMutable = { estado: 'activo', get rol() { accesos += 1; return accesos > 1 ? 'Administrador' : 'Usuario'; } };
  // Estado servido mediante accesor.
  const estadoAccesor = { rol: 'Administrador', get estado() { accesos += 1; return 'activo'; } };
  // Datos solo heredados.
  const heredada = Object.create({ estado: 'activo', rol: 'Administrador' });
  // Todos se rechazan.
  for (const identidad of [rolMutable, estadoAccesor, heredada]) assert.deepEqual(await comprobar(identidad), { resultado: 'no_autenticado' });
  // Los accesores nunca se ejecutaron.
  assert.equal(accesos, 0);
  // Cuenta las inspecciones de cada propiedad en un Proxy.
  const inspecciones = [];
  // El Proxy entrega Usuario la primera vez y Administrador después, para detectar relecturas.
  const cambiante = new Proxy({ estado: 'activo', rol: 'Usuario' }, {
    // Intercepta la inspección de descriptores.
    getOwnPropertyDescriptor(objetivo, clave) {
      // Anota la propiedad inspeccionada.
      inspecciones.push(clave);
      // Obtiene el descriptor original.
      const descriptor = Reflect.getOwnPropertyDescriptor(objetivo, clave);
      // Cambia el rol para las siguientes inspecciones.
      if (clave === 'rol') objetivo.rol = 'Administrador';
      // Entrega lo leído antes del cambio.
      return descriptor;
    }
  });
  // Decide con el primer valor capturado.
  assert.deepEqual(await comprobar(cambiante), { resultado: 'rol_insuficiente' });
  // Cada propiedad se inspeccionó exactamente una vez.
  assert.deepEqual(inspecciones, ['estado', 'rol']);
  // Un Proxy cuya inspección lanza no debe propagar su detalle.
  const defectuoso = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('detalle-interno'); } });
  // Falla cerrado.
  assert.deepEqual(await comprobar(defectuoso), { resultado: 'no_disponible' });
});

// Verifica las denegaciones por token y por dependencias.
test('servicio: no lee cuentas con token inválido y falla cerrado', async () => {
  // Emisor y verificador reales.
  const jwt = crearJwt();
  // Cuenta las lecturas realizadas.
  let lecturas = 0;
  // La lectura doble siempre falla con un detalle que no debe escapar.
  const servicio = crearIdentidadSolicitudService({ verificarCredencial: jwt.verificar, buscarIdentidadPorId: async () => { lecturas += 1; throw new Error('detalle-interno'); } });
  // Token firmado con otra clave.
  const ajeno = await crearJwt().emitir({ id_usuario: '7', rol: 'Administrador' });
  // Ausente, mal formado o ajeno.
  for (const token of [undefined, '', 'a.b.c', ajeno]) {
    // No autentica.
    assert.deepEqual(await servicio.comprobarRol(token, 'Administrador'), { resultado: 'no_autenticado' });
  }
  // Ninguna lectura se hizo para esos tokens.
  assert.equal(lecturas, 0);
  // Un token válido llega a la lectura, cuyo fallo deniega sin detalles.
  assert.deepEqual(await servicio.comprobarRol(await jwt.emitir({ id_usuario: '7', rol: 'Usuario' }), 'Usuario'), { resultado: 'no_disponible' });
  // Omitir o inventar el rol exigido es un error, nunca un acceso.
  for (const rol of [undefined, 'Cliente', 'administrador']) await assert.rejects(servicio.comprobarRol(ajeno, rol), TypeError);
  // La composición sin dependencias se rechaza.
  assert.throws(() => crearIdentidadSolicitudService(), TypeError);
  // El repositorio sin modelos también.
  assert.throws(() => crearIdentidadRepository(), TypeError);
});
