// Une catalogo publico y panel administrativo en una aplicacion Express de laboratorio.
// Clave aleatoria de firma.
import { randomBytes } from 'node:crypto';
// Ruta de las fotografias.
import { join } from 'node:path';
// Manejadores del panel.
import { crearAdministracionController } from '../controllers/administracionController.js';
// Rutas del panel.
import { registrarRutasAdministracion } from '../routes/administracionRoutes.js';
// Sesion administrativa.
import { crearSesionAdminService } from '../services/sesionAdminService.js';
// Registro de categorias y productos.
import { crearAdministracionService } from '../services/administracionService.js';
// Emision y verificacion de JWT.
import { crearCalculadorHuella, crearCredencialJwt, leerClaveRestablecimiento, leerClaveRevocacion, leerClavesJwt } from '../utils/credencialJwt.js';
// Limitador de intentos y volumen.
import { crearLimitadorIntentos } from '../utils/limitadorIntentos.js';
// Argon2id.
import { crearHashReferencia, generarHash, verificarContrasena } from '../utils/hashContrasena.js';
// Manejadores de registro y sesion de Usuario.
import { crearUsuarioController } from '../controllers/usuarioController.js';
// Rutas de Usuario.
import { registrarRutasUsuario } from '../routes/usuarioRoutes.js';
// Registro de cuentas Usuario.
import { crearRegistroService } from '../services/registroService.js';
// Sesion de Usuario.
import { crearSesionUsuarioService } from '../services/sesionUsuarioService.js';
// Nombres validos de fotografias.
import { NOMBRE_IMAGEN } from '../utils/almacenImagenes.js';
// TSK-086 (E17): manejadores, rutas y servicio de cotizacion.
import { crearCotizacionController } from '../controllers/cotizacionController.js';
// Ruta POST /api/cotizaciones.
import { registrarRutasCotizacion } from '../routes/cotizacionRoutes.js';
// Servicio que cotiza y firma el token.
import { crearCotizacionService } from '../services/cotizacionService.js';
// TSK-087 (E1): manejadores, rutas y servicio de registro de pedidos.
import { crearPedidoController } from '../controllers/pedidoController.js';
// Ruta POST /api/pedidos.
import { registrarRutasPedido } from '../routes/pedidoRoutes.js';
// Servicio que registra el pedido de retiro y efectivo.
import { crearPedidoService } from '../services/pedidoService.js';
// TSK-088 (E8): manejadores, rutas y servicio de confirmación de pedidos del Administrador.
import { crearPedidoAdminController } from '../controllers/pedidoAdminController.js';
// Ruta POST /api/admin/pedidos/:id/confirmacion.
import { registrarRutasPedidoAdmin } from '../routes/pedidoAdminRoutes.js';
// Servicio que confirma el pedido y descuenta el stock una sola vez.
import { crearConfirmacionPedidoService } from '../services/pedidoConfirmacionService.js';
import { crearCancelacionPedidoService } from '../services/pedidoCancelacionService.js';
import { crearGestionPedidoService } from '../services/pedidoGestionService.js';
import { crearCancelacionUsuarioService } from '../services/pedidoCancelacionUsuarioService.js';
// TSK-091 (E2, E3, E6, E7): manejadores, rutas y servicio de consulta de pedidos.
import { crearPedidoConsultaController } from '../controllers/pedidoConsultaController.js';
// Rutas GET de consulta de pedidos.
import { registrarRutasPedidoConsulta } from '../routes/pedidoConsultaRoutes.js';
// Servicio de solo lectura de pedidos.
import { crearPedidoConsultaService } from '../services/pedidoConsultaService.js';

// TSK-116 (DEC03 opcion A): servicio de verificacion de edad presencial respaldado por auditorias.
import { crearVerificacionEdadService } from '../services/verificacionEdadService.js';

// TSK-118: servicio de recuperacion asistida (emision OP7 y canje OP8) y su codigo firmado sin estado.
import { crearRestablecimientoService } from '../services/restablecimientoService.js';
import { crearCuentasAdminService } from '../services/cuentasAdminService.js';
import { crearPerfilUsuarioService } from '../services/perfilUsuarioService.js';
import { crearCambioCorreoService } from '../services/cambioCorreoService.js';
import { crearEnviadorCorreo, leerConfiguracionCorreo } from './correoConfiguracion.js';
import { crearSolicitudCorreo } from '../utils/solicitudCorreoToken.js';
import { crearInventarioService } from '../services/inventarioService.js';
import { leerCoberturaDeEntorno } from '../services/coberturaService.js';
import { crearDireccionesService } from '../services/direccionesService.js';
import { crearConfiguracionService } from '../services/configuracionService.js';
import { crearDestacadosService } from '../services/destacadosService.js';
import { crearClientesService } from '../services/clientesService.js';
import { crearReportesService } from '../services/reportesService.js';
import { crearDatosBancariosService } from '../services/datosBancariosService.js';
import { crearPagoController } from '../controllers/pagoController.js';
import { registrarRutasPago } from '../routes/pagoRoutes.js';
import { crearNotificacionesService } from '../services/notificacionesService.js';
import { crearPushBeams } from '../services/pushBeamsService.js';
import { crearSoporteService } from '../services/soporteService.js';
import { crearSoporteController } from '../controllers/soporteController.js';
import { registrarRutasSoporte } from '../routes/soporteRoutes.js';
import { crearNotificacionesController } from '../controllers/notificacionesController.js';
import { registrarRutasNotificaciones } from '../routes/notificacionesRoutes.js';
import { crearCatalogoPublicoController } from '../controllers/catalogoPublicoController.js';
import { registrarRutasCatalogoPublico } from '../routes/catalogoPublicoRoutes.js';
import { crearAsistentesController } from '../controllers/asistentesController.js';
import { registrarRutasAsistentes } from '../routes/asistentesRoutes.js';
import { crearVozReleService } from '../services/vozReleService.js';
import { crearVozReleController } from '../controllers/vozReleController.js';
import { registrarConexionVoz } from '../routes/vozReleRoutes.js';
import { crearConsumoAsistentesService } from '../services/presupuestoAsistentesService.js';
import { crearIvaCostosService } from '../services/ivaCostosService.js';
import { crearIvaCostosController } from '../controllers/ivaCostosController.js';
import { registrarRutasIvaCostos } from '../routes/ivaCostosRoutes.js';
import { crearGastosService } from '../services/gastosService.js';
import { crearGastosController } from '../controllers/gastosController.js';
import { registrarRutasGastos } from '../routes/gastosRoutes.js';
import { crearVentasService } from '../services/ventasService.js';
import { crearVentasController } from '../controllers/ventasController.js';
import { registrarRutasVentas } from '../routes/ventasRoutes.js';
import { crearVerificacionPagosService } from '../services/verificacionPagosService.js';
import { crearVerificacionPagoController } from '../controllers/verificacionPagoController.js';
import { registrarRutasVerificacionPago } from '../routes/verificacionPagoRoutes.js';
import { crearCoberturaValidacionService } from '../services/coberturaValidacionService.js';
import { crearCoberturaController } from '../controllers/coberturaController.js';
import { registrarRutasCobertura } from '../routes/coberturaRoutes.js';
// TSK-118: emisor y verificador del codigo de restablecimiento.
import { crearCodigoRestablecimiento } from '../utils/codigoRestablecimiento.js';

// TSK-112 (RNF-080): resolvedor del origen real del cliente y lectura de su configuracion.
import { crearResolvedorOrigen } from '../utils/origenCliente.js';
import { leerConfiguracionProxy } from './origenProxy.js';
import { crearCatalogoEventos } from '../services/catalogoEventosService.js';
import { crearCatalogoEventosController } from '../controllers/catalogoEventosController.js';
import { registrarRutasCatalogoEventos } from '../routes/catalogoEventosRoutes.js';
import { crearPublicadorCambios } from '../middlewares/publicarCambios.js';
import { declararReintentoPorVolumen, exigirReintentoEnAutenticacion } from '../middlewares/reintentoLimite.js';

// TSK-116-C1: segmento de ruta que es un entero (con signo opcional), es decir, un identificador de cuenta, pedido o producto.
const SEGMENTO_NUMERICO = /^[+-]?\d+$/;
const SEGMENTO_SESION_VOZ = /^[0-9a-f]{32}$/;
const ORIGENES_CORS_PREDETERMINADOS = Object.freeze(['https://localhost']);
const FORMATO_ORIGEN_CORS = /^(https?|capacitor):\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;

// TSK-116-C1: devuelve la ruta para el registro del servidor sustituyendo por ':id' cada segmento que sea un entero, incluso si llega codificado (%32).
// Solo sustituye los segmentos enteros por ':id' y conserva los demas segmentos tal cual, por lo que NO garantiza que la ruta no contenga otros identificadores (por ejemplo, codigos o nombres en un segmento no numerico).
// Cubre los identificadores numericos de cuenta, pedido y producto de las rutas actuales, tambien en respuestas 401 o 403.
export function rutaParaRegistro(ruta) {
  // Separa la ruta en segmentos, trabaja cada uno por separado y vuelve a unirlos con la barra.
  return String(ruta).split('/').map((segmento) => {
    // Declara la forma decodificada del segmento, que por defecto es el propio segmento.
    let decodificado = segmento;
    // Un porcentaje mal formado lanza URIError: en ese caso se compara el segmento tal cual.
    try { decodificado = decodeURIComponent(segmento); } catch { /* sin decodificar: se mantiene el segmento original */ }
    // Un entero se sustituye por el marcador; cualquier otro segmento se conserva.
    return SEGMENTO_NUMERICO.test(decodificado) || SEGMENTO_SESION_VOZ.test(decodificado) ? ':id' : segmento;
  }).join('/');
}

// Rutas de imagen incluidas en la aplicacion Android.
const IMAGEN_LOCAL = /^assets\/productos\/([a-z0-9-]+\.webp)$/;

// Construye la aplicacion con las dependencias de datos recibidas.
// TSK-086: "cotizaciones" es opcional; sin el no se registra E17. Con el, la clave y la duracion llegan por configuracion y, si faltan, E17 responde 503.
// TSK-087: "pedidos" es opcional; sin el no se registra E1. Sin "verificarEdad" todo pedido real queda bloqueado (RF-264, DP-17).
// TSK-088: "pedidosAdmin" es opcional; sin el no se registra E8. Sin "verificarEdad" toda confirmación real queda bloqueada (RF-264, DP-17).
// TSK-091: "pedidosConsulta" es opcional; sin el no se registran las consultas E2, E3, E6 y E7 (solo lectura).
// TSK-112: "entorno" es opcional (por defecto process.env); CONFIAR_CLOUDFLARE y CLOUDFLARE_RANGOS definen el origen del cliente y una configuracion invalida hace fallar la composicion.
// TSK-114-C1: "entorno" puede traer JWT_CLAVE_USUARIO y JWT_CLAVE_ADMIN (minimo 32 caracteres Unicode cada una, distintas entre si y de REVOCACION_CLAVE) para firmar con claves estables; ausentes, cada una es aleatoria por proceso.
// TSK-116: "repositorios.edad" es opcional (lecturas buscarUsuarioDestino y existeVerificacionPresencial); con el se registra POST /api/admin/cuentas/:id/verificacion-edad (permiso edad.verificar) y, si no se inyecta otro, su puerto verificarEdad alimenta pedidos y pedidosAdmin; sin el todo pedido real sigue bloqueado.
// TSK-118: "repositorios.restablecimiento" es opcional (leerCuentaParaRestablecer, leerUltimaEmision y actualizarPasswordHash); con el se registran OP7 (POST /api/admin/cuentas/:id/codigo-restablecimiento, permiso cuentas.acceso.restablecer) y OP8 (POST /api/usuarios/restablecimiento) y "entorno" debe traer RESTABLECIMIENTO_CLAVE (minimo 32 caracteres Unicode, distinta de las demas claves); sin el repositorio las rutas no existen y la clave no se exige.
// TSK-118: "restablecimiento" (parametro) es opcional y solo sustituye el reloj (ahoraSegundos) y el generador del nonce en pruebas.
// TSK-114: "entorno" debe traer REVOCACION_CLAVE (minimo 32 caracteres Unicode); sin ella la composicion falla cerrada. "repositorios.identidades" debe exponer buscarHashPorId y "repositorios.altas" existeSesionCerrada.
export async function componerServidorLocal({ express, repositorios, catalogoService, catalogoPublico, asistentes, enTransaccion, almacen, cotizaciones, pedidos, pedidosAdmin, pedidosConsulta, coberturaValidacion, eventosCatalogo: opcionesEventos, destacados: opcionesDestacados, restablecimiento: opcionesRestablecimiento, ventas: opcionesVentas, presupuestoAsistentes, push, soporte: opcionesSoporte, correo: opcionesCorreo, origenesCors = ORIGENES_CORS_PREDETERMINADOS, entorno = process.env }) {
  if (!Array.isArray(origenesCors) || origenesCors.length < 1 || !origenesCors.every((origen) => typeof origen === 'string' && FORMATO_ORIGEN_CORS.test(origen))) throw new TypeError('Los origenes CORS deben ser una lista de origenes explicitos sin comodines.');
  // TSK-112: falla cerrada; sin CONFIAR_CLOUDFLARE='true' el origen es siempre la conexion directa y las cabeceras no se leen.
  const resolverOrigen = crearResolvedorOrigen(leerConfiguracionProxy(entorno));
  // TSK-114: falla cerrada; sin REVOCACION_CLAVE valida no se compone la aplicacion. La clave solo vive en el calculador de huellas.
  const calcularHuella = crearCalculadorHuella(leerClaveRevocacion(entorno));
  // TSK-114-C1: claves de firma JWT estables y opcionales (JWT_CLAVE_USUARIO y JWT_CLAVE_ADMIN); presentes pero invalidas, repetidas o iguales a REVOCACION_CLAVE hacen fallar la composicion con un mensaje fijo.
  const clavesJwt = leerClavesJwt(entorno);
  // TSK-118: falla cerrada; solo si se entregaron los repositorios de recuperacion se exige RESTABLECIMIENTO_CLAVE (la lectura lanza un mensaje fijo sin mostrar el valor).
  const claveRestablecimiento = repositorios.restablecimiento === undefined ? undefined : leerClaveRestablecimiento(entorno);
  const cobertura = cotizaciones === undefined && pedidos === undefined && coberturaValidacion === undefined ? undefined : leerCoberturaDeEntorno(entorno);
  const eventosCatalogo = crearCatalogoEventos(opcionesEventos);
  // Fabrica limitadores en memoria con los mismos limites (RNF-014).
  const nuevoLimitador = () => crearLimitadorIntentos({ ahora: () => Math.floor(performance.now()), ventanaFallosMs: 900000, maximoFallosPorOrigen: 20, maximoFallosPorCuentaYOrigen: 5, ventanaVolumenMs: 60000, maximoVolumenPorOrigen: 300, maximoClaves: 1000, maximoTrabajos: 4, maximoUnidadesClave: 400 });
  // Limitador del volumen general y del inicio de sesion administrativo.
  const limitador = nuevoLimitador();
  // JWT de 30 minutos firmado con JWT_CLAVE_ADMIN si esta configurada (las sesiones sobreviven a un reinicio); sin ella se mantiene el comportamiento anterior: clave aleatoria por proceso que solo existe en memoria, y un reinicio invalida todas las sesiones.
  const credenciales = crearCredencialJwt({ clave: clavesJwt.admin ?? randomBytes(32), emisor: 'currinchero-local', audiencia: 'currinchero-admin', duracionesSegundos: { Usuario: 1800, Administrador: 1800 }, ahoraSegundos: () => Math.floor(Date.now() / 1000) });
  // Auditoria de eventos de sesion.
  const auditar = ({ idUsuario, accion }) => {
    // Momento del evento.
    const fecha = new Date();
    // Inserta sin datos de la credencial.
    return enTransaccion((t) => repositorios.altas.crearAuditoria({ id_usuario: idUsuario, accion, entidad: 'usuarios', id_registro: idUsuario, fecha, created_at: fecha }, t));
  };
  // TSK-114: persiste el cierre de una sesion en auditorias (accion 'sesion_cerrada', entidad 'sesiones'); el detalle solo lleva el jti, sin secretos ni huella.
  const registrarCierre = ({ idUsuario, jti }) => {
    // Momento del cierre.
    const fecha = new Date();
    // Inserta en una transaccion; si falla, el error llega al servicio y el cierre no se confirma.
    return enTransaccion((t) => repositorios.altas.crearAuditoria({ id_usuario: idUsuario, accion: 'sesion_cerrada', entidad: 'sesiones', id_registro: null, fecha, detalle: { jti }, created_at: fecha }, t));
  };
  // TSK-114: consulta si la credencial tiene un cierre persistido desde su emision (fecha >= iat); el servicio convierte iat de segundos a fecha.
  const existeCierre = ({ idUsuario, jti, desdeSegundos }) => repositorios.altas.existeSesionCerrada({ idUsuario, jti, desde: new Date(desdeSegundos * 1000) });
  // Servicio de sesion.
  const sesion = crearSesionAdminService({ cuentaRepository: repositorios.cuentas, identidadRepository: repositorios.identidades, permisoRepository: repositorios.permisos, credenciales, limitador, auditar, verificarContrasena, hashReferencia: await crearHashReferencia(), calcularHuella, registrarCierre, existeCierre });
  // Servicio de altas del catalogo.
  const administracion = crearAdministracionService({ altas: repositorios.altas, listados: repositorios.listados, enTransaccion, almacen });
  // Hash sin cuenta asociada para la sesion de Usuario.
  const hashReferenciaUsuario = await crearHashReferencia();
  // JWT de Usuario con clave y audiencia propias: no sirve en el panel ni a la inversa. Usa JWT_CLAVE_USUARIO si esta configurada; sin ella, clave aleatoria por proceso (un reinicio invalida las sesiones).
  const credencialesUsuario = crearCredencialJwt({ clave: clavesJwt.usuario ?? randomBytes(32), emisor: 'currinchero-local', audiencia: 'currinchero-usuario', duracionesSegundos: { Usuario: 1800, Administrador: 1800 }, ahoraSegundos: () => Math.floor(Date.now() / 1000) });
  const limitadorUsuario = nuevoLimitador();
  // Sesion de Usuario con intentos separados de los del Administrador.
  const sesionUsuario = crearSesionUsuarioService({ cuentaRepository: repositorios.cuentas, identidadRepository: repositorios.identidades, credenciales: credencialesUsuario, limitador: limitadorUsuario, auditar, verificarContrasena, hashReferencia: hashReferenciaUsuario, calcularHuella, registrarCierre, existeCierre });
  // Registro de laboratorio habilitado por decision del propietario (TSK-077).
  const registro = crearRegistroService({ laboratorio: { ahora: () => Date.now(), generarHash, enTransaccion, limitador: nuevoLimitador(), crearUsuario: (datos, opciones) => repositorios.registro.crearUsuario(datos, opciones), crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t) } });
  // TSK-116: servicio de verificacion de edad presencial; solo existe si se entregaron sus lecturas, y su escritura usa la auditoria y la transaccion de la composicion.
  const verificacionEdad = repositorios.edad === undefined ? undefined : crearVerificacionEdadService({ repositorio: repositorios.edad, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t) });
  const servicioPerfilUsuario = repositorios.perfilUsuario === undefined ? undefined : crearPerfilUsuarioService({ repositorio: repositorios.perfilUsuario, identidadRepository: repositorios.identidades, verificarContrasena, generarHash, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t), limitador: limitadorUsuario });
  const enviadorCorreo = crearEnviadorCorreo({ configuracion: leerConfiguracionCorreo(entorno), crearTransporte: opcionesCorreo?.crearTransporte });
  const servicioCambioCorreo = typeof repositorios.perfilUsuario?.actualizarCorreo !== 'function' ? undefined : (() => {
    const ahoraSegundosCorreo = opcionesCorreo?.ahoraSegundos ?? (() => Math.floor(Date.now() / 1000));
    let claveCorreo;
    try {
      claveCorreo = leerClaveRestablecimiento(entorno);
    } catch {
      claveCorreo = undefined;
    }
    return crearCambioCorreoService({
      repositorio: repositorios.perfilUsuario,
      identidadRepository: repositorios.identidades,
      verificarContrasena,
      enTransaccion,
      crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t),
      limitador: crearLimitadorIntentos({ ahora: () => Math.floor(performance.now()), ventanaFallosMs: 900000, maximoFallosPorOrigen: 3, maximoFallosPorCuentaYOrigen: 3, ventanaVolumenMs: 60000, maximoVolumenPorOrigen: 300, maximoClaves: 1000, maximoTrabajos: 4, maximoUnidadesClave: 400 }),
      enviador: enviadorCorreo,
      solicitudes: claveCorreo === undefined ? undefined : crearSolicitudCorreo({ clave: claveCorreo, ahoraSegundos: ahoraSegundosCorreo }),
      generarCodigo: opcionesCorreo?.generarCodigo,
      ahoraSegundos: ahoraSegundosCorreo
    });
  })();
  const limitadorReautenticacionAdmin = repositorios.cuentasAdmin === undefined && repositorios.restablecimiento === undefined ? undefined : crearLimitadorIntentos({ ahora: () => Math.floor(performance.now()), ventanaFallosMs: 900000, maximoFallosPorOrigen: 5, maximoFallosPorCuentaYOrigen: 5, ventanaVolumenMs: 60000, maximoVolumenPorOrigen: 300, maximoClaves: 1000, maximoTrabajos: 4, maximoUnidadesClave: 400 });
  const servicioCuentasAdmin = repositorios.cuentasAdmin === undefined ? undefined : crearCuentasAdminService({ repositorio: repositorios.cuentasAdmin, autorizarPermisos: sesion.autorizarPermisos, identidadRepository: repositorios.identidades, verificarContrasena, generarHash, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t), limitadorReautenticacion: limitadorReautenticacionAdmin, ...(push?.configurado && typeof push.desvincularUsuario === 'function' ? { desvincularPush: push.desvincularUsuario } : {}) });
  const servicioDirecciones = repositorios.direcciones === undefined ? undefined : crearDireccionesService({ repositorio: repositorios.direcciones, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t) });
  const servicioDatosBancarios = typeof repositorios.configuracion?.leerDatosBancarios === 'function' ? crearDatosBancariosService({ repositorio: repositorios.configuracion }) : undefined;
  const servicioConfiguracion = repositorios.configuracion === undefined ? undefined : crearConfiguracionService({ repositorio: repositorios.configuracion, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t), ...(pedidos?.comprobantes !== undefined && servicioDatosBancarios !== undefined ? { bancaMovil: { almacen: pedidos.comprobantes, datosBancarios: servicioDatosBancarios } } : {}) });
  const repositorioProductosDestacados = opcionesDestacados?.repositorioProductos ?? (typeof catalogoPublico?.listarProductosPorIds === 'function' && typeof catalogoPublico?.leerEstadosProductos === 'function' ? catalogoPublico : undefined);
  const servicioDestacados = repositorios.configuracion === undefined || repositorioProductosDestacados === undefined ? undefined : crearDestacadosService({ repositorioConfiguracion: repositorios.configuracion, repositorioProductos: repositorioProductosDestacados, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t), ahora: opcionesDestacados?.ahora, esperar: opcionesDestacados?.esperar });
  const repositorioPedidosPagos = pedidosAdmin?.repositorio ?? pedidos?.repositorio;
  const servicioVerificacionPagos = repositorios.verificacionPagos === undefined || repositorioPedidosPagos === undefined ? undefined : crearVerificacionPagosService({ repositorio: repositorios.verificacionPagos, repositorioPedidos: repositorioPedidosPagos, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, ahoraSegundos: pedidosAdmin?.ahoraSegundos ?? pedidos?.ahoraSegundos ?? (() => Math.floor(Date.now() / 1000)), datosBancarios: servicioDatosBancarios, comprobantes: pedidos?.comprobantes, notificarPush: pedidosAdmin?.notificarPush ?? pedidos?.notificarPush, maximoIntentos: pedidosAdmin?.maximoIntentos ?? pedidos?.maximoIntentos, esperar: pedidosAdmin?.esperar ?? pedidos?.esperar });
  const servicioClientes = repositorios.clientes === undefined ? undefined : crearClientesService({ repositorio: repositorios.clientes, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t) });
  const servicioReportes = repositorios.reportes === undefined ? undefined : crearReportesService({ repositorio: repositorios.reportes, autorizarPermisos: sesion.autorizarPermisos, registrarExportacion: ({ idUsuario, fecha, detalle }) => enTransaccion((t) => repositorios.altas.crearAuditoria({ id_usuario: idUsuario, accion: 'exportar_reporte', entidad: 'reportes', id_registro: null, fecha, detalle, created_at: fecha }, t)) });
  const servicioNotificaciones = repositorios.notificaciones === undefined ? undefined : crearNotificacionesService({ repositorio: repositorios.notificaciones });
  const servicioIvaCostos = repositorios.ivaCostos === undefined ? undefined : crearIvaCostosService({ repositorio: repositorios.ivaCostos, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t) });
  const servicioGastos = repositorios.gastos === undefined ? undefined : crearGastosService({ repositorio: repositorios.gastos, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t) });
  const servicioVentas = repositorios.ventas === undefined || repositorios.inventario === undefined ? undefined : crearVentasService({ repositorio: repositorios.ventas, inventario: repositorios.inventario, leerTarifaIva: pedidos?.leerTarifaIva ?? repositorios.ivaCostos?.leerTarifaVigente, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t), ahora: opcionesVentas?.ahora, esperar: opcionesVentas?.esperar, generarNumero: opcionesVentas?.generarNumero });
  const servicioSoporte = repositorios.soporte === undefined ? undefined : crearSoporteService({ repositorio: repositorios.soporte, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t), notificarPush: pedidosAdmin?.notificarPush ?? pedidos?.notificarPush, ahora: opcionesSoporte?.ahora, esperar: opcionesSoporte?.esperar });
  const servicioInventario = repositorios.inventario === undefined ? undefined : crearInventarioService({ repositorio: repositorios.inventario, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t) });
  // TSK-118: servicio de recuperacion asistida; solo existe con los repositorios inyectados, y sin el no cambia el comportamiento actual.
  const servicioRestablecimiento = repositorios.restablecimiento === undefined ? undefined : (() => {
    // Reloj del servidor en segundos UTC, sustituible en pruebas.
    const ahoraSegundos = opcionesRestablecimiento?.ahoraSegundos ?? (() => Math.floor(Date.now() / 1000));
    // Fabrica un limitador de fallos por Administrador con el maximo indicado en una ventana de 15 minutos (RNF-014); no cuenta como acreditacion de RNF-080.
    const limitadorPor = (maximo) => crearLimitadorIntentos({ ahora: () => Math.floor(performance.now()), ventanaFallosMs: 900000, maximoFallosPorOrigen: maximo, maximoFallosPorCuentaYOrigen: maximo, ventanaVolumenMs: 60000, maximoVolumenPorOrigen: 300, maximoClaves: 1000, maximoTrabajos: 4, maximoUnidadesClave: 400 });
    // Crea el servicio con el codigo firmado, sus limitadores y las dependencias de datos.
    return crearRestablecimientoService({
      // Lecturas y cambio condicionado del hash.
      repositorio: repositorios.restablecimiento,
      // Busqueda de la cuenta por correo, la misma del inicio de sesion.
      cuentaRepository: repositorios.cuentas,
      // Lectura del hash del Administrador para su reautenticacion.
      identidadRepository: repositorios.identidades,
      // Transaccion gestionada de la composicion.
      enTransaccion,
      // Escritura de auditoria dentro de la transaccion recibida.
      crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t),
      // Comparacion Argon2id de la contrasena de reautenticacion.
      verificarContrasena,
      // Hash Argon2id de la contrasena nueva.
      generarHash,
      // TSK-118-C1: hash sin cuenta asociada (el mismo de la sesion de Usuario) que iguala el trabajo del canje cuando la cuenta no existe o no tiene hash.
      hashReferencia: hashReferenciaUsuario,
      // Codigo firmado con la clave de restablecimiento, distinta de las claves de acceso.
      codigos: crearCodigoRestablecimiento({ clave: claveRestablecimiento, ahoraSegundos, generarNonce: opcionesRestablecimiento?.generarNonce }),
      // Limite de emision: 10 por Administrador cada 15 minutos.
      limitadorEmision: limitadorPor(10),
      // Limite de fallos de reautenticacion: 5 por Administrador cada 15 minutos.
      limitadorReautenticacion: limitadorReautenticacionAdmin,
      // Limitador del canje por correo y origen, con los mismos limites que el inicio de sesion.
      limitadorCanje: nuevoLimitador(),
      // Reloj del servidor.
      ahoraSegundos,
      enviador: enviadorCorreo,
      programar: opcionesRestablecimiento?.programar
    });
  })();
  // Aplicacion HTTP.
  const app = express();
  // No anuncia la tecnologia.
  app.disable('x-powered-by');
  // CORS de Usuario antes del limite de volumen, para que la app pueda leer tambien el rechazo 429.
  app.use('/api/usuarios', (req, res, next) => {
    // La respuesta depende del origen recibido.
    res.set('Vary', 'Origin');
    // Autoriza exclusivamente el origen de Capacitor.
    if (origenesCors.includes(req.headers.origin)) res.set({ 'Access-Control-Allow-Origin': req.headers.origin, 'Access-Control-Allow-Methods': repositorios.perfilUsuario === undefined && repositorios.direcciones === undefined ? 'GET,POST,DELETE' : 'GET,POST,PUT,PATCH,DELETE', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Private-Network': 'true' });
    // La preflight termina sin cuerpo ni credenciales.
    if (req.method === 'OPTIONS') return res.set('Cache-Control', 'no-store').status(204).end();
    // Continua.
    return next();
  });
  // TSK-086 (E17) y TSK-087 (E1): CORS de cotizaciones y pedidos, solo para las rutas que se registran; mismo origen de Capacitor, solo POST y sin cookies.
  // TSK-091: /api/pedidos tambien se publica si se registran las consultas E2/E3 de la app (GET); /api/admin/* no lleva CORS (AdminWeb usa mismo origen por proxy).
  const rutasConCors = [...(cotizaciones !== undefined ? ['/api/cotizaciones'] : []), ...(coberturaValidacion !== undefined ? ['/api/cobertura'] : []), ...(repositorios.configuracion !== undefined ? ['/api/negocio'] : []), ...(servicioDatosBancarios !== undefined ? ['/api/pagos'] : []), ...(servicioNotificaciones !== undefined ? ['/api/notificaciones'] : []), ...(servicioSoporte !== undefined ? ['/api/soporte'] : []), ...(catalogoPublico !== undefined ? ['/api/categorias', '/api/productos'] : []), '/api/catalogo', ...(asistentes !== undefined ? ['/api/asistentes'] : []), ...(pedidos !== undefined || pedidosConsulta !== undefined ? ['/api/pedidos'] : [])];
  // Metodos permitidos en /api/pedidos segun lo que realmente se registra: GET (consultas) y POST (registro).
  const metodosPedidos = [pedidosConsulta !== undefined || servicioVerificacionPagos !== undefined ? 'GET' : null, pedidos !== undefined ? 'POST' : null].filter(Boolean).join(',');
  // Solo se instala el manejador si hay alguna ruta registrada.
  if (rutasConCors.length > 0) {
    // Aplica a esas rutas antes del limite de volumen, para que la app pueda leer tambien el rechazo 429.
    app.use(rutasConCors, (req, res, next) => {
      // La respuesta depende del origen recibido.
      res.set('Vary', 'Origin');
      // Autoriza exclusivamente el origen de Capacitor; cotizaciones solo POST y pedidos los metodos registrados.
      if (origenesCors.includes(req.headers.origin)) res.set({ 'Access-Control-Allow-Origin': req.headers.origin, 'Access-Control-Allow-Methods': req.baseUrl === '/api/pedidos' ? metodosPedidos : req.baseUrl === '/api/notificaciones' ? 'GET,POST,DELETE' : req.baseUrl === '/api/soporte' ? 'GET,POST' : req.baseUrl === '/api/negocio' || req.baseUrl === '/api/categorias' || req.baseUrl === '/api/productos' || req.baseUrl === '/api/pagos' || req.baseUrl === '/api/catalogo' ? 'GET' : req.baseUrl === '/api/asistentes' ? 'POST,DELETE' : 'POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Private-Network': 'true' });
      // La preflight termina sin cuerpo ni credenciales.
      if (req.method === 'OPTIONS') return res.set('Cache-Control', 'no-store').status(204).end();
      // Continua.
      return next();
    });
  }
  // Cabeceras comunes y limite de volumen.
  app.use((req, res, next) => {
    // Sin cache ni deteccion de tipos.
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    // Registra metodo, ruta y estado, sin parametros de consulta ni cabeceras; TSK-116-C1: los segmentos numericos de la ruta (identificadores) se registran como ':id'.
    res.on('finish', () => console.log(`${req.method} ${rutaParaRegistro(req.path)} -> ${res.statusCode}`));
    // Rechaza el exceso de solicitudes.
    if (limitador.registrarVolumen(resolverOrigen(req)) !== 'admitido') {
      declararReintentoPorVolumen(res);
      return res.status(429).json({ error: req.path.startsWith('/api/usuarios/') ? 'demasiados_intentos' : 'demasiadas_solicitudes' });
    }
    // Continua.
    return exigirReintentoEnAutenticacion(req, res, next);
  });
  app.use(crearPublicadorCambios({ eventos: eventosCatalogo }));
  // CORS solo para el origen de la aplicacion Android y solo en el catalogo publico.
  app.use(['/api/demo', '/imagenes'], (req, res, next) => {
    // Autoriza el origen de Capacitor.
    res.set({ 'Access-Control-Allow-Origin': 'https://localhost', 'Access-Control-Allow-Private-Network': 'true' });
    // Continua.
    next();
  });
  // Catalogo publico de laboratorio con existencias reales.
  app.get('/api/demo/catalogo', async (req, res) => {
    // Texto buscado.
    const nombre = req.query.nombre ?? '';
    // Valida tipo, longitud y caracteres.
    if (typeof nombre !== 'string' || nombre.length > 40 || !/^[\p{L}\p{N} ]*$/u.test(nombre)) return res.status(400).json({ error: 'entrada_invalida' });
    // Responde de forma controlada ante fallos.
    try {
      // Consulta mediante el servicio.
      const filas = await catalogoService.consultarProductos(nombre.trim() ? { nombre: nombre.trim() } : {});
      // Traduce al formato que consume Android.
      const datos = filas.map((p) => ({ id: Number(p.id_producto), nombre: p.nombre, categoria: p.categoria.nombre, presentacion: p.presentacion ?? '', precio: Number(p.precio), disponible: p.disponible, stock: p.stock, imagen: IMAGEN_LOCAL.exec(p.imagen_url ?? '')?.[1] ?? '', imagenUrl: p.imagen_url?.startsWith('imagenes/') && NOMBRE_IMAGEN.test(p.imagen_url.slice(9)) ? p.imagen_url : '' }));
      // Identifica el origen real de los datos.
      return res.set('Cache-Control', 'no-cache').json({ demo: true, origen: 'mysql', datos });
    } catch {
      // Sin detalles internos.
      return res.status(503).json({ error: 'no_disponible' });
    }
  });
  // Entrega solo archivos con nombre generado por el servidor.
  app.get('/imagenes/:nombre', (req, res) => {
    // Rechaza cualquier otro nombre.
    if (!NOMBRE_IMAGEN.test(req.params.nombre)) return res.status(404).end();
    // Permite guardar en cache la fotografia publica, cuyo nombre nunca se reutiliza.
    return res.sendFile(join(almacen.carpeta, req.params.nombre), { cacheControl: false, headers: { 'Cache-Control': 'public, max-age=86400' } }, (error) => { if (error && !res.headersSent) res.status(404).end(); });
  });
  // Rutas del panel.
  registrarRutasAdministracion({ app, express, controlador: crearAdministracionController({ sesion, administracion, resolverOrigen, verificacionEdad, restablecimiento: servicioRestablecimiento, cuentasAdmin: servicioCuentasAdmin, inventario: servicioInventario, configuracion: servicioConfiguracion, clientes: servicioClientes, reportes: servicioReportes, destacados: servicioDestacados }) });
  // Rutas de registro y sesion de Usuario; TSK-118: incluye el canje publico del codigo si hay servicio de restablecimiento.
  registrarRutasUsuario({ app, express, controlador: crearUsuarioController({ registro, sesion: sesionUsuario, resolverOrigen, restablecimiento: servicioRestablecimiento, perfilUsuario: servicioPerfilUsuario, direcciones: servicioDirecciones, cambioCorreo: servicioCambioCorreo }) });
  if (servicioSoporte !== undefined) registrarRutasSoporte({ app, express, controlador: crearSoporteController({ sesionUsuario, sesionAdmin: sesion, soporte: servicioSoporte }) });
  if (servicioVentas !== undefined) registrarRutasVentas({ app, express, controlador: crearVentasController({ sesion, ventas: servicioVentas }) });
  if (servicioGastos !== undefined) registrarRutasGastos({ app, express, controlador: crearGastosController({ sesion, gastos: servicioGastos }) });
  if (servicioIvaCostos !== undefined) registrarRutasIvaCostos({ app, express, controlador: crearIvaCostosController({ sesion, ivaCostos: servicioIvaCostos }) });
  const consumoAsistentes = presupuestoAsistentes === undefined ? undefined : crearConsumoAsistentesService({ presupuesto: presupuestoAsistentes, autorizarPermisos: sesion.autorizarPermisos });
  if (asistentes !== undefined || consumoAsistentes !== undefined) registrarRutasAsistentes({ app, express, controlador: crearAsistentesController({ sesionUsuario, sesionAdmin: sesion, asistentes, consumo: consumoAsistentes }) });
  if (typeof asistentes?.autorizarConexionVoz === 'function') registrarConexionVoz({ app, controlador: crearVozReleController({ origenesCors, rele: crearVozReleService({ asistentes, verificarUsuarioActivo: async (idUsuario) => { const identidad = await repositorios.identidades.buscarIdentidadPorId(idUsuario); return identidad?.estado === 'activo' && identidad?.rol === 'Usuario'; } }) }) });
  if (catalogoPublico !== undefined) registrarRutasCatalogoPublico({ app, controlador: crearCatalogoPublicoController({ catalogo: catalogoPublico, destacados: servicioDestacados }) });
  registrarRutasCatalogoEventos({ app, controlador: crearCatalogoEventosController({ eventos: eventosCatalogo, resolverOrigen }), eventos: eventosCatalogo });
  if (servicioNotificaciones !== undefined) registrarRutasNotificaciones({ app, controlador: crearNotificacionesController({ sesionUsuario, sesionAdmin: sesion, notificaciones: servicioNotificaciones, push: push ?? crearPushBeams() }) });
  if (servicioVerificacionPagos !== undefined) registrarRutasVerificacionPago({ app, express, controlador: crearVerificacionPagoController({ sesion, verificacion: servicioVerificacionPagos }) });
  if (servicioDatosBancarios !== undefined) registrarRutasPago({ app, controlador: crearPagoController({ sesion: sesionUsuario, datosBancarios: servicioDatosBancarios }) });
  if (coberturaValidacion !== undefined) registrarRutasCobertura({ app, express, controlador: crearCoberturaController({ validacion: crearCoberturaValidacionService({ cobertura }) }) });
  // TSK-086 (E17): registra POST /api/cotizaciones solo si se entrego la composicion de cotizaciones.
  if (cotizaciones !== undefined) {
    // Servicio con la clave y la duracion recibidas; si faltan, cada solicitud responde 503 no_disponible.
    const cotizacion = crearCotizacionService({
      // Clave, identificador de clave, clave del codigo, duracion y tope; sin valores por defecto.
      configuracion: cotizaciones.configuracion,
      // Lectura de productos activos por identificador (repositorio de catalogo).
      leerProductosPorIds: cotizaciones.leerProductosPorIds,
      // Lectura real de existencias, solo lectura y sin reserva, para los avisos informativos de la cotizacion.
      leerExistenciasPorIds: cotizaciones.leerExistenciasPorIds,
      // Consulta del pedido por codigo (DP-41): la recibida o, si se entrego la composicion de pedidos, la del repositorio real; sin ninguna, la cotizacion anterior responde 503.
      buscarPedidoPorCodigo: cotizaciones.buscarPedidoPorCodigo ?? pedidos?.repositorio?.buscarPorCodigo,
      // Reloj del servidor en segundos UTC, sustituible en pruebas.
      ahoraSegundos: cotizaciones.ahoraSegundos ?? (() => Math.floor(Date.now() / 1000)),
      // Generador del identificador de cotizacion; si es undefined se usa el aleatorio del servicio.
      generarIdCotizacion: cotizaciones.generarIdCotizacion,
      cobertura,
      leerDireccion: cotizaciones.leerDireccion
    });
    // Registra la ruta con el controlador y la sesion de Usuario ya compuesta.
    registrarRutasCotizacion({ app, express, controlador: crearCotizacionController({ sesion: sesionUsuario, cotizacion }) });
  }
  // TSK-087 (E1): registra POST /api/pedidos solo si se entrego la composicion de pedidos.
  if (pedidos !== undefined) {
    // Servicio con la configuracion y el repositorio recibidos; sin verificador de edad todo registro se rechaza.
    const pedidoService = crearPedidoService({
      // Claves, identificador y tope; sin valores por defecto.
      configuracion: pedidos.configuracion,
      // Repositorio de pedidos.
      repositorio: pedidos.repositorio,
      // Transaccion gestionada de la composicion: COMMIT al terminar el trabajo y ROLLBACK si lanza.
      enTransaccion,
      // Reloj del servidor en segundos UTC, sustituible en pruebas.
      ahoraSegundos: pedidos.ahoraSegundos ?? (() => Math.floor(Date.now() / 1000)),
      // Puerto de verificacion de edad: el recibido o, si existe, el del servicio de verificacion presencial; sin ninguno los pedidos reales quedan bloqueados.
      verificarEdad: pedidos.verificarEdad ?? verificacionEdad?.verificarEdad,
      // Puerto de push, invocado solo despues del COMMIT; ausente si no hay proveedor aprobado.
      notificarPush: pedidos.notificarPush,
      // Maximo de intentos ante interbloqueo; undefined usa el valor provisional del servicio.
      maximoIntentos: pedidos.maximoIntentos,
      // Espera entre reintentos; undefined usa la espera real.
      esperar: pedidos.esperar,
      cobertura,
      leerDireccion: pedidos.leerDireccion ?? cotizaciones?.leerDireccion,
      bancaMovil: pedidos.comprobantes !== undefined && servicioDatosBancarios !== undefined ? { almacen: pedidos.comprobantes, datosBancarios: servicioDatosBancarios } : undefined,
      leerTarifaIva: pedidos.leerTarifaIva ?? repositorios.ivaCostos?.leerTarifaVigente
    });
    // Registra la ruta con el controlador y la sesion de Usuario ya compuesta.
    const cancelacionUsuario = pedidos.cancelacionUsuario === true ? crearCancelacionUsuarioService({ repositorio: pedidos.repositorio, enTransaccion, ahoraSegundos: pedidos.ahoraSegundos ?? (() => Math.floor(Date.now() / 1000)), maximoIntentos: pedidos.maximoIntentos, esperar: pedidos.esperar }) : undefined;
    registrarRutasPedido({ app, express, controlador: crearPedidoController({ sesion: sesionUsuario, pedidos: pedidoService, cancelacion: cancelacionUsuario, comprobantes: servicioVerificacionPagos }) });
  }
  // TSK-088 (E8): registra POST /api/admin/pedidos/:id/confirmacion solo si se entrego la composicion de confirmacion.
  // Sin CORS a proposito: como las demas rutas /api/admin/*, AdminWeb la llama con ruta relativa y el proxy de desarrollo (proxy.conf.json: /api/admin → 127.0.0.1:3001) la hace mismo origen.
  if (pedidosAdmin !== undefined) {
    // Servicio con el repositorio recibido; sin verificador de edad toda confirmacion se rechaza.
    const confirmacion = crearConfirmacionPedidoService({
      // Repositorio de pedidos, inventarios y movimientos.
      repositorio: pedidosAdmin.repositorio,
      // Transaccion gestionada de la composicion: COMMIT al terminar el trabajo y ROLLBACK si lanza.
      enTransaccion,
      // Reloj del servidor en segundos UTC, sustituible en pruebas.
      ahoraSegundos: pedidosAdmin.ahoraSegundos ?? (() => Math.floor(Date.now() / 1000)),
      // Puerto de verificacion de edad: el recibido o, si existe, el del servicio de verificacion presencial; sin ninguno la confirmacion real queda bloqueada.
      verificarEdad: pedidosAdmin.verificarEdad ?? verificacionEdad?.verificarEdad,
      // Puerto de push, invocado solo despues del COMMIT; ausente si no hay proveedor aprobado.
      notificarPush: pedidosAdmin.notificarPush,
      // Maximo de intentos ante interbloqueo; undefined usa el valor provisional del servicio.
      maximoIntentos: pedidosAdmin.maximoIntentos,
      // Espera entre reintentos; undefined usa la espera real.
      esperar: pedidosAdmin.esperar
    });
    // Registra la ruta con el controlador y la sesion administrativa ya compuesta.
    const cancelacion = repositorios.inventario === undefined ? undefined : crearCancelacionPedidoService({ repositorio: pedidosAdmin.repositorio, repositorioInventario: repositorios.inventario, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, ahoraSegundos: pedidosAdmin.ahoraSegundos ?? (() => Math.floor(Date.now() / 1000)), notificarPush: pedidosAdmin.notificarPush, maximoIntentos: pedidosAdmin.maximoIntentos, esperar: pedidosAdmin.esperar });
    const gestion = pedidosAdmin.repositorioPagos === undefined ? undefined : crearGestionPedidoService({ repositorio: pedidosAdmin.repositorio, repositorioPagos: pedidosAdmin.repositorioPagos, repositorioVentas: repositorios.ventas, autorizarPermisos: sesion.autorizarPermisos, enTransaccion, ahoraSegundos: pedidosAdmin.ahoraSegundos ?? (() => Math.floor(Date.now() / 1000)), notificarPush: pedidosAdmin.notificarPush, maximoIntentos: pedidosAdmin.maximoIntentos, esperar: pedidosAdmin.esperar });
    registrarRutasPedidoAdmin({ app, express, controlador: crearPedidoAdminController({ sesion, confirmacion, cancelacion, gestion }) });
  }
  // TSK-091: registra las consultas E2, E3, E6 y E7 solo si se entrego la composicion de consulta.
  if (pedidosConsulta !== undefined) {
    // Servicio de solo lectura con el repositorio recibido.
    const consulta = crearPedidoConsultaService({ repositorio: pedidosConsulta.repositorio });
    // Registra las rutas con las sesiones de Usuario y de Administrador ya compuestas.
    registrarRutasPedidoConsulta({ app, controlador: crearPedidoConsultaController({ sesionUsuario, sesionAdmin: sesion, consulta }) });
  }
  // Ruta desconocida.
  app.use((req, res) => res.status(404).json({ error: 'no_encontrado' }));
  // Cuerpo mal formado o demasiado grande, sin traza.
  app.use((error, req, res, next) => res.status(error?.status === 413 ? 413 : 400).json({ error: 'entrada_invalida' }));
  // Entrega la aplicacion sin abrir puertos.
  return app;
}
