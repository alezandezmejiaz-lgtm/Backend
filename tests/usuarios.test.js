// TSK-077. Registro y sesion de Usuario: servicio con dobles y humo HTTP de la aplicacion compuesta, sin MySQL.

// Comparaciones estrictas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Framework HTTP real para el humo en el bucle local.
import express from 'express';

// Composicion real de la aplicacion.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// Servicio de registro bajo prueba.
import { crearRegistroService } from '../src/services/registroService.js';
// Limitador real.
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
// Hash real para sembrar la cuenta administradora ficticia.
import { generarHash } from '../src/utils/hashContrasena.js';
// Apertura del servidor en un puerto efimero que fetch no bloquee.
import { abrirServidorLocal } from './dobles/servidorLocal.js';
// TSK-114: clave de revocación ficticia y dobles de la lectura del hash y de la consulta de cierres.
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

// Solicitud valida con datos inventados.
const SOLICITUD = Object.freeze({ nombre_completo: 'Persona Ficticia', correo: 'Ficticia@Example.test', telefono: '0990000000', contrasena: 'clave-ficticia', fecha_nacimiento: '1990-01-01', acepta_terminos: true });

// La edad se calcula con el dia de Ecuador y cumple justo el dia del aniversario.
test('registro laboratorio: exige 18 anios cumplidos y contrasena de 8 a 128', async () => {
  // Contara las cuentas insertadas.
  let altas = 0;
  // Limitador amplio para no interferir.
  const limitador = crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: 50, maximoFallosPorCuentaYOrigen: 50, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 });
  // Instante fijo: 2026-06-15 04:00 UTC, todavia 14 de junio en Ecuador.
  const registro = crearRegistroService({ laboratorio: { ahora: () => Date.parse('2026-06-15T04:00:00Z'), limitador, generarHash: async () => 'hash', enTransaccion: (trabajo) => trabajo({}), crearUsuario: async () => ({ id_usuario: String(++altas) }), crearAuditoria: async () => {} } });
  // Cumple 18 el 15 de junio: aun no en Ecuador.
  assert.deepEqual(await registro.registrar({ ...SOLICITUD, fecha_nacimiento: '2008-06-15' }, 'o'), { resultado: 'edad_no_permitida' });
  // La fecha es obligatoria.
  const { fecha_nacimiento, ...sinFecha } = SOLICITUD;
  // Sin fecha es entrada invalida.
  assert.deepEqual(await registro.registrar(sinFecha, 'o'), { resultado: 'entrada_invalida' });
  // Longitudes fuera del rango.
  for (const contrasena of ['1234567', 'a'.repeat(129)]) assert.deepEqual(await registro.registrar({ ...SOLICITUD, contrasena }, 'o'), { resultado: 'contrasena_debil' });
  // Nada se inserto con los rechazos.
  assert.equal(altas, 0);
  // Cumplidos exactamente hoy en Ecuador se admite.
  assert.deepEqual(await registro.registrar({ ...SOLICITUD, fecha_nacimiento: '2008-06-14' }, 'o'), { resultado: 'registrado' });
});

// Recorre el contrato completo por HTTP con repositorios en memoria.
test('usuarios HTTP: registro, duplicado, sesion, perfil, cierre y rol cruzado', async (t) => {
  // Contrasena de la cuenta administradora ficticia.
  const claveAdmin = 'clave-admin-ficticia';
  // Cuentas en memoria, con un Administrador sembrado.
  const cuentas = [{ id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash: await generarHash(claveAdmin) }];
  // Auditorias confirmadas.
  const auditorias = [];
  // Repositorios dobles.
  const repositorios = {
    // Alta con correo unico.
    registro: { crearUsuario: async (datos) => {
      // Imita la restriccion UNIQUE.
      if (cuentas.some((c) => c.correo === datos.correo)) throw Object.assign(new Error(), { codigo: 'correo_duplicado' });
      // Identificador consecutivo.
      const id_usuario = String(cuentas.length + 1);
      // Guarda la cuenta como Usuario.
      cuentas.push({ ...datos, id_usuario, rol: 'Usuario', estado: 'activo' });
      // Devuelve solo el identificador.
      return { id_usuario };
    } },
    // Lectura por correo.
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    // Lectura por identificador.
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    // Permisos del Administrador.
    permisos: { codigosDeRol: async () => [] },
    // Auditoria en memoria; TSK-114: tambien responde la consulta de cierres persistidos.
    altas: { crearAuditoria: async (datos) => auditorias.push(datos), existeSesionCerrada: buscarCierresDoble(auditorias) },
    // Listados no usados.
    listados: {},
  };
  // Aplicacion compuesta sin MySQL.
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  // Puerto efimero permitido en el bucle local, cerrado al terminar.
  const servidor = await abrirServidorLocal(app, t);
  // Envia una solicitud y devuelve estado, cuerpo y cabeceras.
  const pedir = async (method, ruta, { cuerpo, token, origen = 'https://localhost' } = {}) => {
    // Solicitud real.
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { Origin: origen, ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    // Lee el texto, vacio en 204.
    const texto = await r.text();
    // Resume la respuesta.
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  // Comprueba estado y cuerpo.
  const espera = (r, estado, cuerpo) => assert.deepEqual([r.estado, r.cuerpo], [estado, cuerpo]);

  // Preflight del origen permitido.
  const previa = await pedir('OPTIONS', '/api/usuarios/registro');
  // Responde sin cuerpo.
  assert.equal(previa.estado, 204);
  // Cabeceras acordadas.
  assert.deepEqual(['origin', 'methods', 'headers'].map((n) => previa.cabeceras.get(`access-control-allow-${n}`)), ['https://localhost', 'GET,POST,DELETE', 'Content-Type, Authorization']);
  // Otro origen no recibe permiso.
  assert.equal((await pedir('OPTIONS', '/api/usuarios/registro', { origen: 'https://ajeno.test' })).cabeceras.get('access-control-allow-origin'), null);
  // El rol enviado por el cliente se rechaza.
  espera(await pedir('POST', '/api/usuarios/registro', { cuerpo: { ...SOLICITUD, rol: 'Administrador' } }), 400, { error: 'entrada_invalida' });
  // El cuerpo mayor de 4kb se rechaza.
  assert.equal((await pedir('POST', '/api/usuarios/registro', { cuerpo: { ...SOLICITUD, nombre_completo: 'a'.repeat(5000) } })).estado, 413);
  // Alta correcta.
  espera(await pedir('POST', '/api/usuarios/registro', { cuerpo: SOLICITUD }), 201, { registrado: true });
  // Correo repetido con otras mayusculas.
  espera(await pedir('POST', '/api/usuarios/registro', { cuerpo: { ...SOLICITUD, correo: 'FICTICIA@example.test' } }), 409, { error: 'correo_duplicado' });
  // Se guardo en minusculas.
  assert.equal(cuentas[1].correo, 'ficticia@example.test');
  // La auditoria declara los limites, sin correo.
  assert.deepEqual([auditorias[0].accion, auditorias[0].detalle], ['registrar_usuario', { terminos: 'sin_texto_aprobado', edad: 'declarada' }]);

  // Contrasena errada, cuenta inexistente y Administrador responden igual.
  for (const cuerpo of [{ correo: SOLICITUD.correo, contrasena: 'otra-clave' }, { correo: 'nadie@example.test', contrasena: 'otra-clave' }, { correo: 'admin@example.test', contrasena: claveAdmin }]) espera(await pedir('POST', '/api/usuarios/sesion', { cuerpo }), 401, { error: 'credenciales_no_validas' });
  // Inicio de sesion correcto.
  const sesion = await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: SOLICITUD.correo, contrasena: SOLICITUD.contrasena } });
  // Solo devuelve el token.
  assert.deepEqual([sesion.estado, Object.keys(sesion.cuerpo)], [200, ['token']]);
  // Credencial emitida.
  const { token } = sesion.cuerpo;
  // Perfil vigente.
  espera(await pedir('GET', '/api/usuarios/perfil', { token }), 200, { rol: 'Usuario' });
  // El token de Usuario no entra al panel.
  espera(await pedir('GET', '/api/admin/catalogo', { token }), 401, { error: 'sesion_no_valida' });
  // El rol actual manda sobre el token ya emitido.
  cuentas[1].rol = 'Administrador';
  // Se deniega.
  espera(await pedir('GET', '/api/usuarios/perfil', { token }), 401, { error: 'sesion_no_valida' });
  // El token de un Administrador no sirve como Usuario.
  const admin = (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: SOLICITUD.correo, contrasena: SOLICITUD.contrasena } }));
  // Sin permisos asignados el panel lo rechaza; se asignan para obtener el token.
  assert.equal(admin.estado, 401);
  // Concede los permisos al doble.
  repositorios.permisos.codigosDeRol = async () => (await import('../src/services/autorizacionCargaService.js')).PERMISOS_CARGA;
  // Obtiene un token administrativo real.
  const tokenAdmin = (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: SOLICITUD.correo, contrasena: SOLICITUD.contrasena } })).cuerpo.token;
  // La audiencia distinta lo rechaza.
  espera(await pedir('GET', '/api/usuarios/perfil', { token: tokenAdmin }), 401, { error: 'sesion_no_valida' });
  // Restaura el rol.
  cuentas[1].rol = 'Usuario';
  // Cierra la sesion.
  assert.equal((await pedir('DELETE', '/api/usuarios/sesion', { token })).estado, 204);
  // El token revocado deja de servir.
  espera(await pedir('GET', '/api/usuarios/perfil', { token }), 401, { error: 'sesion_no_valida' });
  // Agota los intentos de una cuenta.
  const fallido = { correo: 'limite@example.test', contrasena: 'otra-clave' };
  // Cinco fallos admitidos.
  for (let i = 0; i < 5; i += 1) await pedir('POST', '/api/usuarios/sesion', { cuerpo: fallido });
  // El sexto se limita.
  espera(await pedir('POST', '/api/usuarios/sesion', { cuerpo: fallido }), 429, { error: 'demasiados_intentos' });
});
