// Reglas de registro de categorias y productos, con transaccion y auditoria obligatoria.
// Marca comun de los datos de demostracion.
import { MARCA_PRUEBA } from './datosPruebaService.js';
// Validacion del contenido de la fotografia.
import { decodificarWebp } from '../utils/almacenImagenes.js';

// Error esperado con estado HTTP y codigo fijo, sin detalles internos.
export class ErrorAdministracion extends Error {
  // Recibe el estado y el codigo.
  constructor(estado, codigo) {
    // Usa el codigo como mensaje.
    super(codigo);
    // Estado HTTP que respondera el controlador.
    this.estado = estado;
    // Codigo que entiende el panel.
    this.codigo = codigo;
  }
}

// Valida un texto obligatorio sin caracteres de control y lo devuelve recortado.
function texto(valor, maximo) {
  // Solo recorta cadenas.
  const limpio = typeof valor === 'string' ? valor.trim() : '';
  // Rechaza vacios, excesos y caracteres de control.
  if (!limpio || limpio.length > maximo || /\p{Cc}/u.test(limpio)) throw new ErrorAdministracion(400, 'entrada_invalida');
  // Devuelve el texto aceptado.
  return limpio;
}

// Crea el servicio con sus dependencias de datos y archivos.
export function crearAdministracionService({ altas, listados, enTransaccion, almacen, ahora = () => new Date() }) {
  // Registra una categoria nueva atribuida al Administrador.
  async function crearCategoria(entrada, idUsuario) {
    // Valida el nombre segun la columna VARCHAR(100).
    const nombre = texto(entrada?.nombre, 100);
    // Guarda la marca de prueba cuando se declara como demostracion.
    const descripcion = entrada?.datoPrueba === true ? MARCA_PRUEBA : null;
    // Todo se confirma junto o se revierte.
    return enTransaccion(async (t) => {
      // El nombre es unico en la tabla.
      if (await altas.buscarCategoria(nombre, t)) throw new ErrorAdministracion(409, 'ya_existe');
      // Momento del registro.
      const fecha = ahora();
      // Inserta la categoria activa.
      const id = await altas.crearCategoria({ nombre, descripcion, activo: true, created_at: fecha }, t);
      // Audita quien creo que registro.
      await altas.crearAuditoria({ id_usuario: idUsuario, accion: 'crear_categoria', entidad: 'categorias', id_registro: id, fecha, detalle: { datoPrueba: entrada?.datoPrueba === true }, created_at: fecha }, t);
      // Devuelve el identificador como texto.
      return { id: String(id) };
    });
  }
  // Registra un producto con precio, fotografia y existencias iniciales.
  async function crearProducto(entrada, idUsuario) {
    // Valida nombre y presentacion.
    const nombre = texto(entrada?.nombre, 150);
    // La presentacion es obligatoria en el panel.
    const presentacion = texto(entrada?.presentacion, 100);
    // Toma los valores numericos sin convertirlos todavia.
    const { idCategoria, precio, stock } = entrada;
    // La categoria llega como identificador textual positivo.
    if (typeof idCategoria !== 'string' || !/^[1-9][0-9]{0,17}$/.test(idCategoria)) throw new ErrorAdministracion(400, 'entrada_invalida');
    // El precio usa hasta dos decimales y debe ser mayor que cero.
    if (typeof precio !== 'string' || !/^[0-9]{1,7}(\.[0-9]{1,2})?$/.test(precio) || Number(precio) <= 0) throw new ErrorAdministracion(400, 'precio_invalido');
    // Las existencias son enteros no negativos y acotados.
    if (!Number.isInteger(stock) || stock < 0 || stock > 100000) throw new ErrorAdministracion(400, 'existencias_invalidas');
    // Comprueba el contenido real de la fotografia.
    const bytes = decodificarWebp(entrada.imagenBase64);
    // Sin un WEBP valido no se registra.
    if (!bytes) throw new ErrorAdministracion(400, 'imagen_invalida');
    // Marca de prueba opcional.
    const datoPrueba = entrada.datoPrueba === true;
    // Escribe la fotografia antes de abrir la transaccion.
    const archivo = await almacen.guardar(bytes);
    // Protege la transaccion para no dejar archivos huerfanos.
    try {
      // Producto, inventario, movimiento y auditoria se confirman juntos.
      return await enTransaccion(async (t) => {
        // La categoria debe existir y estar activa.
        if (!await listados.buscarCategoriaActiva(idCategoria, t)) throw new ErrorAdministracion(400, 'categoria_no_valida');
        // Evita registrar dos veces el mismo nombre.
        if (await altas.buscarProducto(nombre, t)) throw new ErrorAdministracion(409, 'ya_existe');
        // Momento del registro.
        const fecha = ahora();
        // Inserta el producto con la ruta publica de su fotografia.
        const id = await altas.crearProducto({ id_categoria: idCategoria, nombre, descripcion: datoPrueba ? MARCA_PRUEBA : null, presentacion, precio, imagen_url: `imagenes/${archivo}`, activo: true, created_at: fecha }, t);
        // Registra las existencias iniciales.
        await altas.crearInventario({ id_producto: id, stock_actual: stock, stock_minimo: 0, created_at: fecha }, t);
        // El movimiento justifica las unidades; la tabla no admite cero.
        if (stock > 0) await altas.crearMovimiento({ id_producto: id, id_usuario: idUsuario, tipo: 'entrada', cantidad_cambio: stock, motivo: 'Existencias iniciales', fecha, created_at: fecha }, t);
        // Audita la creacion con precio y existencias.
        await altas.crearAuditoria({ id_usuario: idUsuario, accion: 'crear_producto', entidad: 'productos', id_registro: id, fecha, detalle: { precio, stock, datoPrueba }, created_at: fecha }, t);
        // Devuelve el identificador.
        return { id: String(id) };
      });
    } catch (error) {
      // Retira la fotografia que quedo sin producto.
      await almacen.descartar(archivo);
      // Propaga el error al controlador.
      throw error;
    }
  }
  // Devuelve categorias y productos para el panel.
  async function consultar() {
    // Lee ambos listados a la vez.
    const [categorias, productos] = await Promise.all([listados.listarCategorias(), listados.listarProductos()]);
    // Traduce a un formato estable sin columnas internas.
    return {
      // Categorias con identificador textual.
      categorias: categorias.map((c) => ({ id: String(c.id_categoria), nombre: c.nombre, descripcion: c.descripcion ?? '', activo: Boolean(c.activo) })),
      // Productos con precio numerico y existencias reales.
      productos: productos.map((p) => ({ id: String(p.id_producto), idCategoria: String(p.id_categoria), categoria: p.categoria.nombre, nombre: p.nombre, precio: Number(p.precio), activo: Boolean(p.activo), stock: p.inventario?.stock_actual ?? 0, minimo: p.inventario?.stock_minimo ?? 0 })),
    };
  }
  // Activa o desactiva un producto existente en nombre del Administrador autenticado (RF-127).
  async function cambiarEstadoProducto(id, entrada, idUsuario) {
    // Rechaza identificadores no numericos y estados que no sean exactamente verdadero o falso.
    if (!/^[1-9][0-9]{0,17}$/.test(id) || typeof entrada?.activo !== 'boolean') throw new ErrorAdministracion(400, 'entrada_invalida');
    // Toma el estado solicitado una vez validado su tipo.
    const { activo } = entrada;
    // Agrupa lectura, actualizacion y auditoria para que se apliquen juntas o no se aplique ninguna.
    return enTransaccion(async (t) => {
      // Consulta el estado actual del producto dentro de la misma transaccion.
      const producto = await listados.buscarEstadoProducto(id, t);
      // Informa que no existe un producto con ese identificador.
      if (!producto) throw new ErrorAdministracion(404, 'no_encontrado');
      // Repetir la misma orden no escribe ni audita de nuevo (operacion idempotente).
      if (Boolean(producto.activo) === activo) return { id, activo };
      // Fecha unica para el producto y su registro de auditoria.
      const fecha = ahora();
      // Guarda el nuevo estado sin eliminar el producto ni sus movimientos.
      await listados.cambiarEstadoProducto(id, activo, fecha, t);
      // Registra quien cambio el estado, sobre que producto y cuando.
      await altas.crearAuditoria({ id_usuario: idUsuario, accion: activo ? 'activar_producto' : 'desactivar_producto', entidad: 'productos', id_registro: id, fecha, detalle: { activo }, created_at: fecha }, t);
      // Devuelve el estado resultante para que la interfaz lo confirme.
      return { id, activo };
    });
  }
  // Expone las operaciones administrativas disponibles sin permitir que se reemplacen.
  return Object.freeze({ crearCategoria, crearProducto, consultar, cambiarEstadoProducto });
}
