// Traduce HTTP a llamadas de servicio, sin reglas de negocio.

// Extrae la credencial de la cabecera Authorization.
const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

// TSK-112: origen por defecto, igual al comportamiento anterior (direccion de la conexion directa).
import { origenDirecto } from '../utils/origenCliente.js';

// TSK-116: permiso de operacion que exige la verificacion de edad presencial (la fila en rol_permisos es un dato operativo que registra el propietario).
const PERMISO_VERIFICAR_EDAD = 'edad.verificar';

// TSK-118: permiso reservado que exige OP7 (emision del codigo de restablecimiento asistido); la fila en rol_permisos es un dato operativo que registra el propietario.
const PERMISO_RESTABLECER = 'cuentas.acceso.restablecer';

// Crea los manejadores del panel; "resolverOrigen" es opcional y por defecto usa la direccion de la conexion directa.
// TSK-116: "verificacionEdad" es opcional; sin el no se exponen los manejadores de la verificacion de edad presencial.
// TSK-118: "restablecimiento" es opcional; sin el no se expone la emision del codigo de restablecimiento (OP7).
export function crearAdministracionController({ sesion, administracion, resolverOrigen = origenDirecto, verificacionEdad, restablecimiento, cuentasAdmin, inventario, configuracion, clientes, reportes, destacados }) {
  // Responde errores esperados con su codigo y los demas sin detalles.
  const responderError = (res, error) => res.status(error?.estado ?? 503).json({ error: error?.codigo && error?.estado ? error.codigo : 'no_disponible', ...(error?.codigo && error?.estado && error.detalle !== undefined ? { detalle: error.detalle } : {}) });
  // Envuelve un manejador asincrono con la respuesta de error.
  const manejar = (trabajo) => async (req, res) => {
    // Ejecuta el trabajo.
    try {
      // Espera su resultado.
      await trabajo(req, res);
    } catch (error) {
      // Registra solo el codigo tecnico, sin valores ni sentencias.
      if (!error?.estado) console.log(`Fallo interno: ${error?.original?.code ?? error?.name ?? 'error'}`);
      // Responde de forma controlada.
      responderError(res, error);
    }
  };
  // Devuelve los manejadores disponibles.
  return Object.freeze({
    // Inicio de sesion; el origen lo resuelve la dependencia recibida (TSK-112).
    iniciarSesion: manejar(async (req, res) => res.json(await sesion.iniciar(req.body, resolverOrigen(req)))),
    // Cierre de sesion.
    cerrarSesion: manejar(async (req, res) => {
      // Revoca la credencial recibida.
      await sesion.cerrar(tokenDe(req));
      // Responde sin cuerpo.
      res.status(204).end();
    }),
    // Middleware que autoriza antes de leer el cuerpo.
    exigirAdministrador: async (req, res, next) => {
      // Comprueba la sesion.
      try {
        // Guarda el usuario autorizado para la auditoria.
        res.locals.usuario = await sesion.autorizar(tokenDe(req));
        // Continua.
        next();
      } catch (error) {
        // Deniega por defecto.
        responderError(res, error);
      }
    },
    // Listado de categorias y productos.
    consultar: manejar(async (req, res) => res.json(await administracion.consultar())),
    // Alta de categoria.
    crearCategoria: manejar(async (req, res) => res.status(201).json(await administracion.crearCategoria(req.body, res.locals.usuario.id_usuario))),
    editarCategoria: manejar(async (req, res) => res.json(await administracion.editarCategoria(req.params.id, req.body, res.locals.usuario.id_usuario))),
    eliminarCategoria: manejar(async (req, res) => res.json(await administracion.eliminarCategoria(req.params.id, res.locals.usuario.id_usuario))),
    // Alta de producto.
    crearProducto: manejar(async (req, res) => res.status(201).json(await administracion.crearProducto(req.body, res.locals.usuario.id_usuario))),
    // Responde 200 con el estado resultante del producto cuyo identificador llega en la ruta (RF-127).
    cambiarEstadoProducto: manejar(async (req, res) => res.json(await administracion.cambiarEstadoProducto(req.params.id, req.body, res.locals.usuario.id_usuario))),
    editarProducto: manejar(async (req, res) => res.json(await administracion.editarProducto(req.params.id, req.body, res.locals.usuario.id_usuario))),
    eliminarProducto: manejar(async (req, res) => res.json(await administracion.eliminarProducto(req.params.id, res.locals.usuario.id_usuario))),
    historialPrecios: manejar(async (req, res) => res.json(await administracion.historialPrecios(req.params.id, req.query))),
    // TSK-116: solo si hay servicio de verificacion de edad se exponen el middleware con permiso y el manejador.
    ...(verificacionEdad === undefined ? {} : {
      // Middleware que autoriza al Administrador con el permiso edad.verificar; la ruta no lleva cuerpo.
      exigirVerificadorEdad: async (req, res, next) => {
        // Comprueba sesion, estado, rol y permiso vigentes.
        try {
          // Guarda el administrador autorizado; el actor nunca proviene de la ruta ni del cuerpo.
          res.locals.usuario = await sesion.autorizar(tokenDe(req), PERMISO_VERIFICAR_EDAD);
          // Continua.
          next();
        } catch (error) {
          // Registra solo el codigo tecnico de un fallo inesperado, sin valores.
          if (!error?.estado) console.log(`Fallo interno: ${error?.original?.code ?? error?.name ?? 'error'}`);
          // Deniega por defecto.
          responderError(res, error);
        }
      },
      // Registra la verificacion presencial de la cuenta de la ruta y responde 200 con {verificada, nueva}.
      verificarEdadCuenta: manejar(async (req, res) => res.status(200).json(await verificacionEdad.registrarPresencial({ idAdministrador: res.locals.usuario.id_usuario, idUsuario: req.params.id })))
    }),
    // TSK-118: solo si hay servicio de restablecimiento se exponen el middleware con permiso reservado y el manejador de OP7.
    ...(restablecimiento === undefined ? {} : {
      // Middleware que autoriza al Administrador con el permiso cuentas.acceso.restablecer antes de leer el cuerpo.
      exigirRestablecedor: async (req, res, next) => {
        // Comprueba sesion, estado, rol y permiso vigentes.
        try {
          // Guarda el administrador autorizado; el actor nunca proviene de la ruta ni del cuerpo.
          res.locals.usuario = await sesion.autorizar(tokenDe(req), PERMISO_RESTABLECER);
          // Continua con la lectura del cuerpo.
          next();
        } catch (error) {
          // Registra solo el codigo tecnico de un fallo inesperado, sin valores.
          if (!error?.estado) console.log(`Fallo interno: ${error?.original?.code ?? error?.name ?? 'error'}`);
          // Deniega por defecto.
          responderError(res, error);
        }
      },
      // Emite el codigo y responde 201 con el codigo (unica respuesta que lo contiene), su vigencia y el vencimiento; la cabecera no-store la fija la aplicacion.
      emitirRestablecimiento: manejar(async (req, res) => res.status(201).json(await restablecimiento.emitir({ idAdministrador: res.locals.usuario.id_usuario, idUsuario: req.params.id, entrada: req.body })))
    }),
    ...(configuracion === undefined ? {} : {
      leerNegocio: manejar(async (req, res) => {
        const publica = await configuracion.leerPublica();
        res.set('Cache-Control', 'public, max-age=60').status(200).json(publica);
      }),
      leerConfiguracion: manejar(async (req, res) => res.status(200).json(await configuracion.leerAdministrativa(res.locals.usuario))),
      actualizarConfiguracion: manejar(async (req, res) => res.status(200).json(await configuracion.actualizar(res.locals.usuario, req.body)))
    }),
    ...(destacados === undefined ? {} : {
      leerDestacados: manejar(async (req, res) => res.set('Cache-Control', 'no-store').status(200).json(await destacados.leerAdministrativos(res.locals.usuario))),
      reemplazarDestacados: manejar(async (req, res) => res.set('Cache-Control', 'no-store').status(200).json(await destacados.reemplazar(res.locals.usuario, req.body)))
    }),
    ...(reportes === undefined ? {} : {
      dashboardReportes: manejar(async (req, res) => res.status(200).json(await reportes.dashboard(res.locals.usuario, req.query))),
      pedidosPorEstadoReportes: manejar(async (req, res) => res.status(200).json(await reportes.pedidosPorEstado(res.locals.usuario, req.query))),
      inventarioReportes: manejar(async (req, res) => res.status(200).json(await reportes.inventario(res.locals.usuario, req.query))),
      movimientosReportes: manejar(async (req, res) => res.status(200).json(await reportes.movimientos(res.locals.usuario, req.query))),
      pagosReportes: manejar(async (req, res) => res.status(200).json(await reportes.pagos(res.locals.usuario, req.query))),
      ventasReportes: manejar(async (req, res) => res.status(200).json(await reportes.ventas(res.locals.usuario, req.query))),
      productosVendidosReportes: manejar(async (req, res) => res.status(200).json(await reportes.productosVendidos(res.locals.usuario, req.query))),
      utilidadesReportes: manejar(async (req, res) => res.status(200).json(await reportes.utilidades(res.locals.usuario, req.query))),
      ivaReportes: manejar(async (req, res) => res.status(200).json(await reportes.iva(res.locals.usuario, req.query))),
      perdidasReportes: manejar(async (req, res) => res.status(200).json(await reportes.perdidas(res.locals.usuario, req.query))),
      domiciliosReportes: manejar(async (req, res) => res.status(200).json(await reportes.domicilios(res.locals.usuario, req.query))),
      exportarReporte: manejar(async (req, res) => {
        const archivo = await reportes.exportar(res.locals.usuario, req.params.reporte, req.query);
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${archivo.nombre}"`, 'Cache-Control': 'no-store' }).status(200).send(archivo.contenido);
      })
    }),
    ...(clientes === undefined ? {} : {
      listarClientes: manejar(async (req, res) => res.status(200).json(await clientes.listar(res.locals.usuario, req.query))),
      detalleCliente: manejar(async (req, res) => res.status(200).json(await clientes.detalle(res.locals.usuario, req.params.id))),
      pedidosCliente: manejar(async (req, res) => res.status(200).json(await clientes.listarPedidos(res.locals.usuario, req.params.id, req.query))),
      notaCliente: manejar(async (req, res) => res.status(200).json(await clientes.establecerNota(res.locals.usuario, req.params.id, req.body))),
      actualizarCliente: manejar(async (req, res) => res.status(200).json(await clientes.actualizar(res.locals.usuario, req.params.id, req.body)))
    }),
    ...(cuentasAdmin === undefined && inventario === undefined && configuracion === undefined && clientes === undefined && reportes === undefined && destacados === undefined ? {} : {
      autenticarAdmin: async (req, res, next) => {
        try {
          res.locals.usuario = await sesion.autenticar(tokenDe(req));
          next();
        } catch (error) {
          if (!error?.estado) console.log(`Fallo interno: ${error?.original?.code ?? error?.name ?? 'error'}`);
          responderError(res, error);
        }
      }
    }),
    ...(inventario === undefined ? {} : {
      listarInventario: manejar(async (req, res) => res.status(200).json(await inventario.listarExistencias(res.locals.usuario, req.query))),
      listarPerdidasInventario: manejar(async (req, res) => res.status(200).json(await inventario.listarPerdidas(res.locals.usuario, req.query))),
      listarMovimientosInventario: manejar(async (req, res) => res.status(200).json(await inventario.listarMovimientos(res.locals.usuario, req.params.id_producto, req.query))),
      registrarEntradaInventario: manejar(async (req, res) => { const r = await inventario.registrarEntrada(res.locals.usuario, req.params.id_producto, req.body); res.status(r.repetida ? 200 : 201).json(r); }),
      registrarSalidaInventario: manejar(async (req, res) => { const r = await inventario.registrarSalida(res.locals.usuario, req.params.id_producto, req.body); res.status(r.repetida ? 200 : 201).json(r); }),
      registrarAjusteInventario: manejar(async (req, res) => { const r = await inventario.registrarAjuste(res.locals.usuario, req.params.id_producto, req.body); res.status(r.repetida ? 200 : 201).json(r); }),
      registrarPerdidaInventario: manejar(async (req, res) => { const r = await inventario.registrarPerdida(res.locals.usuario, req.body, req.get('Idempotency-Key')); res.status(r.repetida ? 200 : 201).json(r); }),
      definirMinimoInventario: manejar(async (req, res) => res.status(200).json(await inventario.definirMinimo(res.locals.usuario, req.params.id_producto, req.body)))
    }),
    ...(cuentasAdmin === undefined ? {} : {
      listarCuentas: manejar(async (req, res) => res.status(200).json(await cuentasAdmin.listarCuentas(res.locals.usuario, req.query))),
      detalleCuenta: manejar(async (req, res) => res.status(200).json(await cuentasAdmin.detalleCuenta(res.locals.usuario, req.params.id))),
      crearCuentaAdministrativa: manejar(async (req, res) => res.status(201).json(await cuentasAdmin.crearCuentaAdministrativa(res.locals.usuario, req.body))),
      asignarRolCuenta: manejar(async (req, res) => res.status(200).json(await cuentasAdmin.asignarRol(res.locals.usuario, req.params.id, req.body))),
      cambiarEstadoCuenta: manejar(async (req, res) => res.status(200).json(await cuentasAdmin.cambiarEstadoCuenta(res.locals.usuario, req.params.id, req.body))),
      consultarPermisosRol: manejar(async (req, res) => res.status(200).json(await cuentasAdmin.consultarPermisosRol(res.locals.usuario, req.params.rol))),
      modificarPermisoRol: manejar(async (req, res) => res.status(200).json(await cuentasAdmin.modificarPermiso(res.locals.usuario, req.params.rol, req.params.codigo, req.body)))
    })
  });
}
