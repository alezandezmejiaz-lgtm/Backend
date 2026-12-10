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
import { crearCredencialJwt } from '../utils/credencialJwt.js';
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

// Rutas de imagen incluidas en la aplicacion Android.
const IMAGEN_LOCAL = /^assets\/productos\/([a-z0-9-]+\.webp)$/;

// Construye la aplicacion con las dependencias de datos recibidas.
export async function componerServidorLocal({ express, repositorios, catalogoService, enTransaccion, almacen }) {
  // Fabrica limitadores en memoria con los mismos limites (RNF-014).
  const nuevoLimitador = () => crearLimitadorIntentos({ ahora: () => Math.floor(performance.now()), ventanaFallosMs: 900000, maximoFallosPorOrigen: 20, maximoFallosPorCuentaYOrigen: 5, ventanaVolumenMs: 60000, maximoVolumenPorOrigen: 300, maximoClaves: 1000, maximoTrabajos: 4, maximoUnidadesClave: 400 });
  // Limitador del volumen general y del inicio de sesion administrativo.
  const limitador = nuevoLimitador();
  // JWT de 30 minutos firmado con una clave que solo existe en memoria.
  const credenciales = crearCredencialJwt({ clave: randomBytes(32), emisor: 'currinchero-local', audiencia: 'currinchero-admin', duracionesSegundos: { Usuario: 1800, Administrador: 1800 }, ahoraSegundos: () => Math.floor(Date.now() / 1000) });
  // Auditoria de eventos de sesion.
  const auditar = ({ idUsuario, accion }) => {
    // Momento del evento.
    const fecha = new Date();
    // Inserta sin datos de la credencial.
    return enTransaccion((t) => repositorios.altas.crearAuditoria({ id_usuario: idUsuario, accion, entidad: 'usuarios', id_registro: idUsuario, fecha, created_at: fecha }, t));
  };
  // Servicio de sesion.
  const sesion = crearSesionAdminService({ cuentaRepository: repositorios.cuentas, identidadRepository: repositorios.identidades, permisoRepository: repositorios.permisos, credenciales, limitador, auditar, verificarContrasena, hashReferencia: await crearHashReferencia() });
  // Servicio de altas del catalogo.
  const administracion = crearAdministracionService({ altas: repositorios.altas, listados: repositorios.listados, enTransaccion, almacen });
  // Hash sin cuenta asociada para la sesion de Usuario.
  const hashReferenciaUsuario = await crearHashReferencia();
  // JWT de Usuario con clave y audiencia propias: no sirve en el panel ni a la inversa.
  const credencialesUsuario = crearCredencialJwt({ clave: randomBytes(32), emisor: 'currinchero-local', audiencia: 'currinchero-usuario', duracionesSegundos: { Usuario: 1800, Administrador: 1800 }, ahoraSegundos: () => Math.floor(Date.now() / 1000) });
  // Sesion de Usuario con intentos separados de los del Administrador.
  const sesionUsuario = crearSesionUsuarioService({ cuentaRepository: repositorios.cuentas, identidadRepository: repositorios.identidades, credenciales: credencialesUsuario, limitador: nuevoLimitador(), auditar, verificarContrasena, hashReferencia: hashReferenciaUsuario });
  // Registro de laboratorio habilitado por decision del propietario (TSK-077).
  const registro = crearRegistroService({ laboratorio: { ahora: () => Date.now(), generarHash, enTransaccion, limitador: nuevoLimitador(), crearUsuario: (datos, opciones) => repositorios.registro.crearUsuario(datos, opciones), crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t) } });
  // Aplicacion HTTP.
  const app = express();
  // No anuncia la tecnologia.
  app.disable('x-powered-by');
  // CORS de Usuario antes del limite de volumen, para que la app pueda leer tambien el rechazo 429.
  app.use('/api/usuarios', (req, res, next) => {
    // La respuesta depende del origen recibido.
    res.set('Vary', 'Origin');
    // Autoriza exclusivamente el origen de Capacitor.
    if (req.headers.origin === 'https://localhost') res.set({ 'Access-Control-Allow-Origin': 'https://localhost', 'Access-Control-Allow-Methods': 'GET,POST,DELETE', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Private-Network': 'true' });
    // La preflight termina sin cuerpo ni credenciales.
    if (req.method === 'OPTIONS') return res.set('Cache-Control', 'no-store').status(204).end();
    // Continua.
    return next();
  });
  // Cabeceras comunes y limite de volumen.
  app.use((req, res, next) => {
    // Sin cache ni deteccion de tipos.
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    // Registra metodo, ruta y estado, sin parametros ni cabeceras.
    res.on('finish', () => console.log(`${req.method} ${req.path} -> ${res.statusCode}`));
    // Rechaza el exceso de solicitudes.
    if (limitador.registrarVolumen(req.socket.remoteAddress ?? 'desconocido') !== 'admitido') return res.status(429).json({ error: req.path.startsWith('/api/usuarios/') ? 'demasiados_intentos' : 'demasiadas_solicitudes' });
    // Continua.
    return next();
  });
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
      return res.json({ demo: true, origen: 'mysql', datos });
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
  registrarRutasAdministracion({ app, express, controlador: crearAdministracionController({ sesion, administracion }) });
  // Rutas de registro y sesion de Usuario.
  registrarRutasUsuario({ app, express, controlador: crearUsuarioController({ registro, sesion: sesionUsuario }) });
  // Ruta desconocida.
  app.use((req, res) => res.status(404).json({ error: 'no_encontrado' }));
  // Cuerpo mal formado o demasiado grande, sin traza.
  app.use((error, req, res, next) => res.status(error?.status === 413 ? 413 : 400).json({ error: 'entrada_invalida' }));
  // Entrega la aplicacion sin abrir puertos.
  return app;
}
