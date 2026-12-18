// API local de laboratorio sobre MySQL: catalogo publico (excepcion #355) y panel administrativo autenticado.
// Solo escucha en el bucle local; no es apta para produccion.
// Express, instalado para desarrollo.
import express from 'express';
// Controlador MySQL.
import mysql2 from 'mysql2';
// ORM y operadores.
import { Sequelize, DataTypes, Op } from 'sequelize';
// Resuelve la carpeta de fotografias.
import { fileURLToPath } from 'node:url';
// Lectura de la clave sin mostrarla.
import { leerContrasenaOculta } from '../src/utils/entradaOculta.js';
// Opciones de conexion ya revisadas.
import { opcionesSequelize } from '../src/utils/verificacionLecturaMysql.js';
// Almacen local de fotografias.
import { crearAlmacenImagenes } from '../src/utils/almacenImagenes.js';
// Modelos.
import { definirModelosCatalogo } from '../src/models/catalogoModels.js';
// Modelos de cuenta y rol.
import { definirModelosCuenta } from '../src/models/index.js';
// Modelo de movimientos.
import { definirMovimientoInventarioModel } from '../src/models/movimientoInventarioModel.js';
// Modelo de auditoria.
import { definirAuditoriaModel } from '../src/models/auditoriaModel.js';
// Repositorios.
import { crearCatalogoRepository } from '../src/repositories/catalogoRepository.js';
// Existencias reales.
import { crearExistenciasRepository } from '../src/repositories/existenciasRepository.js';
// Altas transaccionales.
import { crearDatosPruebaRepository } from '../src/repositories/datosPruebaRepository.js';
// Listados del panel.
import { crearAdministracionRepository } from '../src/repositories/administracionRepository.js';
// Cuenta por correo.
import { crearCuentaRepository } from '../src/repositories/cuentaRepository.js';
// Identidad por identificador.
import { crearIdentidadRepository } from '../src/repositories/identidadRepository.js';
// Alta de cuentas Usuario.
import { crearRegistroRepository } from '../src/repositories/registroRepository.js';
// Permisos del rol.
import { crearPermisoRepository } from '../src/repositories/permisoRepository.js';
// Servicio de catalogo.
import { crearCatalogoService } from '../src/services/catalogoService.js';
// Catalogo con existencias.
import { crearCatalogoExistenciasService } from '../src/services/catalogoExistenciasService.js';
// Composicion de la aplicacion.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// TSK-086 (E17): configuracion de cotizaciones, sin valores por defecto; si falta algo, E17 responde 503.
import { leerConfiguracionCotizacion } from '../src/config/cotizacionConfiguracion.js';
// TSK-087 (E1): modelos y repositorio de pedidos.
import { definirModelosPedido } from '../src/models/pedidoModels.js';
// Repositorio de pedidos (lectura por codigo y registro transaccional).
import { crearPedidoRepository } from '../src/repositories/pedidoRepository.js';
// TSK-091: repositorio de solo consulta de pedidos (E2, E3, E6 y E7).
import { crearPedidoConsultaRepository } from '../src/repositories/pedidoConsultaRepository.js';

// Escritura sincrona del registro de arranque.
import { appendFileSync, mkdirSync } from 'node:fs';

// Carpeta local de evidencias, fuera de los repositorios.
const CARPETA_LOG = fileURLToPath(new URL('../../.evidencias/TSK-077', import.meta.url));
// Crea la carpeta si falta.
mkdirSync(CARPETA_LOG, { recursive: true });
// Anota cada paso del arranque; nunca recibe claves ni datos personales.
const anotar = (texto) => appendFileSync(`${CARPETA_LOG}/arranque.log`, `${new Date().toISOString()} ${texto}\n`);
// Registra el codigo de cualquier fallo no controlado antes de salir.
process.on('uncaughtExceptionMonitor', (error) => anotar(`fallo: ${error?.original?.code ?? error?.codigo ?? error?.name} ${error?.original?.sqlMessage ?? ''}`));
// Deja constancia del inicio.
anotar('inicio: esperando clave');

// Cuenta dedicada con SELECT e INSERT minimos; nunca root.
const USUARIO = 'currinchero_demo';
// Pide la clave sin eco.
const password = await leerContrasenaOculta({ entrada: process.stdin, salida: process.stdout, mensaje: `Clave MySQL de ${USUARIO}: ` });
// La clave se recibio; no se guarda su valor.
anotar('clave recibida');
// Crea la conexion sin sincronizar ni migrar.
const sequelize = new Sequelize({ ...opcionesSequelize({ password, controlador: mysql2 }), username: USUARIO });
// Comprueba el acceso antes de abrir el puerto.
try {
  // Abre y valida una conexion.
  await sequelize.authenticate();
} catch (error) {
  // Anota solo el codigo tecnico.
  anotar(`conexion rechazada: ${error?.original?.code ?? error?.name}`);
  // Informa sin detalles.
  console.log('No se pudo conectar con MySQL. No se abre el puerto.');
  // Termina con error.
  process.exit(1);
}
// La conexion con la base fue aceptada.
anotar('conexion aceptada');
// Anota el codigo de cualquier consulta fallida para poder diagnosticarla.
const consultar = sequelize.query.bind(sequelize);
// Envuelve las consultas sin cambiar su resultado.
sequelize.query = (...argumentos) => consultar(...argumentos).catch((error) => {
  // Codigo tecnico de MySQL.
  const codigo = error?.original?.code ?? error?.name ?? 'error';
  // El mensaje solo se guarda en errores de permisos o de estructura, que no contienen datos personales.
  anotar(`consulta fallida: ${codigo} ${/DENIED|BAD_FIELD|NO_DEFAULT|NO_SUCH/.test(codigo) ? error.original.sqlMessage : ''}`);
  // Propaga el error original.
  throw error;
});
// Evidencia de la base conectada: nombre real y cuentas por rol, sin datos personales.
try {
  // Pregunta el nombre de la base activa.
  const [base] = await sequelize.query('SELECT DATABASE() AS nombre', { type: 'SELECT', logging: false });
  // Cuenta usuarios por identificador de rol usando solo columnas autorizadas.
  const porRol = await sequelize.query('SELECT id_rol, COUNT(id_usuario) AS cuentas FROM usuarios GROUP BY id_rol ORDER BY id_rol', { type: 'SELECT', logging: false });
  // Guarda la misma evidencia en el registro.
  anotar(`base ${base.nombre} | cuentas por rol ${porRol.map((f) => `${f.id_rol}=${f.cuentas}`).join(', ')}`);
  // Muestra el resultado en la terminal del propietario.
  console.log(`Base conectada: ${base.nombre} | cuentas por rol: ${porRol.map((f) => `${f.id_rol}=${f.cuentas}`).join(', ')}`);
} catch (error) {
  // Informa solo el codigo tecnico y continua el arranque.
  console.log(`No se pudo leer la evidencia de la base (${error?.original?.code ?? error?.name ?? 'error'}).`);
}

// Modelos del catalogo.
const modelos = definirModelosCatalogo({ sequelize, DataTypes });
// Modelos de cuenta.
const cuentas = definirModelosCuenta({ sequelize, DataTypes });
// Catalogo publico con limite de filas y busqueda enlazada.
const catalogoRepository = crearCatalogoRepository({ ...modelos, limiteFilas: 100, politicaDisponibilidad: () => true, crearLiteral: Sequelize.literal, operadorY: Op.and });
// Lectura de existencias reales (solo lectura, sin reserva), compartida con el catalogo y con E17.
const existenciasRepository = crearExistenciasRepository({ inventarioModel: modelos.inventarioModel });
// Une catalogo y existencias reales.
const catalogoService = crearCatalogoExistenciasService({ catalogoService: crearCatalogoService({ catalogoRepository }), existenciasRepository });
// Modelo de auditoria, definido una sola vez y compartido por las altas y los pedidos.
const auditoriaModel = definirAuditoriaModel(sequelize, DataTypes);
// Modelos de pedidos, detalles, pagos, historial, notificaciones y configuracion del negocio.
const modelosPedido = definirModelosPedido({ sequelize, DataTypes });
// Modelo de movimientos, definido una sola vez y compartido por las altas y la confirmacion de pedidos (TSK-088).
const movimientoModel = definirMovimientoInventarioModel(sequelize, DataTypes);
// Repositorio de pedidos con los modelos de cuenta, rol, producto, categoria, inventario y movimientos ya definidos; Sequelize aporta el literal y el operador del UPDATE condicionado.
const pedidoRepository = crearPedidoRepository({ ...modelosPedido, auditoriaModel, usuarioModel: cuentas.usuarioModel, rolModel: cuentas.rolModel, productoModel: modelos.productoModel, categoriaModel: modelos.categoriaModel, inventarioModel: modelos.inventarioModel, movimientoModel, crearLiteral: Sequelize.literal, operadorMayorOIgual: Op.gte });
// Repositorio de consulta de pedidos: modelos de pedidos y de cuentas/productos ya definidos; Sequelize aporta los operadores LIKE y OR.
const pedidoConsultaRepository = crearPedidoConsultaRepository({ pedidoModel: modelosPedido.pedidoModel, pedidoDetalleModel: modelosPedido.pedidoDetalleModel, pagoModel: modelosPedido.pagoModel, historialEstadoPedidoModel: modelosPedido.historialEstadoPedidoModel, usuarioModel: cuentas.usuarioModel, productoModel: modelos.productoModel, operadores: { like: Op.like, or: Op.or } });
// Agrupa los repositorios que usa el panel.
const repositorios = {
  // Altas y auditoria.
  altas: crearDatosPruebaRepository({ ...modelos, movimientoModel, auditoriaModel }),
  // Listados.
  listados: crearAdministracionRepository(modelos),
  // Autenticacion.
  cuentas: crearCuentaRepository(cuentas),
  // Registro publico de cuentas Usuario.
  registro: crearRegistroRepository(cuentas),
  // Identidad vigente.
  identidades: crearIdentidadRepository(cuentas),
  // Permisos.
  permisos: crearPermisoRepository({ sequelize }),
};
// Configuracion de cotizaciones y pedidos, leida una sola vez sin valores por defecto.
const configuracionCotizacion = leerConfiguracionCotizacion(process.env);
// Compone la aplicacion; "pedidos" NO lleva verificarEdad ni push: sin verificador aprobado (RF-264, DP-17) los pedidos reales quedan bloqueados.
const app = await componerServidorLocal({ express, repositorios, catalogoService, enTransaccion: (trabajo) => sequelize.transaction(trabajo), almacen: crearAlmacenImagenes(fileURLToPath(new URL('../uploads/productos', import.meta.url))), cotizaciones: { configuracion: configuracionCotizacion, leerProductosPorIds: catalogoRepository.buscarProductosActivosPorIds, leerExistenciasPorIds: existenciasRepository.leerPorProductos }, pedidos: { configuracion: configuracionCotizacion, repositorio: pedidoRepository }, pedidosAdmin: { repositorio: pedidoRepository }, pedidosConsulta: { repositorio: pedidoConsultaRepository } });
// Escucha exclusivamente en el bucle local.
app.listen(3001, '127.0.0.1', (error) => {
  // Puerto ocupado u otro fallo de escucha.
  if (error) {
    // Avisa sin afirmar que la API esta activa.
    console.log('No se pudo abrir el puerto 3001: cierre el otro servidor.');
    // Termina con error.
    process.exit(1);
  }
  // Anota que la API quedo activa.
  anotar('escuchando 3001');
  // Confirma la escucha local.
  console.log('API con MySQL en http://127.0.0.1:3001');
});
