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

const CAMPOS_EDICION = Object.freeze(['nombre', 'descripcion', 'marca', 'presentacion', 'idCategoria', 'precio', 'imagenBase64']);
const FORMATO_ID = /^[1-9][0-9]{0,17}$/;
const FORMATO_IMAGEN_PUBLICA = /^imagenes\/([0-9a-f-]{36}\.webp)$/;
const FORMATO_PAGINA = /^[1-9][0-9]{0,8}$/;
const FORMATO_LIMITE = /^[0-9]{1,3}$/;
const MAXIMO_DESCRIPCION = 1000;
const MAXIMO_INTENTOS = 3;

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const aPrecio = (valor) => Number(valor).toFixed(2);
const imagenPublicaONull = (valor) => (typeof valor === 'string' && FORMATO_IMAGEN_PUBLICA.test(valor) ? valor : null);

function textoLibre(valor, maximo) {
  if (typeof valor !== 'string' || !valor.isWellFormed()) throw invalida();
  const limpio = valor.trim();
  if (limpio === '' || Array.from(limpio).length > maximo || /\p{Cc}/u.test(limpio.replace(/[\n\r\t]/g, ' '))) throw invalida();
  return limpio;
}

function leerEdicion(entrada) {
  if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) throw invalida();
  const prototipo = Object.getPrototypeOf(entrada);
  if (prototipo !== Object.prototype && prototipo !== null) throw invalida();
  const claves = Reflect.ownKeys(entrada);
  if (claves.length < 1 || !claves.every((clave) => CAMPOS_EDICION.includes(clave))) throw invalida();
  const datos = {};
  if (claves.includes('nombre')) datos.nombre = texto(entrada.nombre, 150);
  if (claves.includes('presentacion')) datos.presentacion = texto(entrada.presentacion, 100);
  if (claves.includes('descripcion')) datos.descripcion = entrada.descripcion === null ? null : textoLibre(entrada.descripcion, MAXIMO_DESCRIPCION);
  if (claves.includes('marca')) datos.marca = entrada.marca === null ? null : texto(entrada.marca, 100);
  if (claves.includes('idCategoria')) {
    if (typeof entrada.idCategoria !== 'string' || !FORMATO_ID.test(entrada.idCategoria)) throw invalida();
    datos.idCategoria = entrada.idCategoria;
  }
  if (claves.includes('precio')) {
    if (typeof entrada.precio !== 'string' || !/^[0-9]{1,7}(\.[0-9]{1,2})?$/.test(entrada.precio) || Number(entrada.precio) <= 0) throw new ErrorAdministracion(400, 'precio_invalido');
    datos.precio = aPrecio(entrada.precio);
  }
  if (claves.includes('imagenBase64')) {
    const bytes = decodificarWebp(entrada.imagenBase64);
    if (!bytes) throw new ErrorAdministracion(400, 'imagen_invalida');
    datos.imagen = bytes;
  }
  return datos;
}

const CAMPOS_CATEGORIA = Object.freeze(['nombre', 'descripcion', 'activo']);
const MAXIMO_DESCRIPCION_CATEGORIA = 65535;

function leerCategoria(entrada) {
  if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) throw invalida();
  const prototipo = Object.getPrototypeOf(entrada);
  if (prototipo !== Object.prototype && prototipo !== null) throw invalida();
  const claves = Reflect.ownKeys(entrada);
  if (claves.length < 1 || !claves.every((clave) => CAMPOS_CATEGORIA.includes(clave))) throw invalida();
  const datos = {};
  if (claves.includes('nombre')) datos.nombre = texto(entrada.nombre, 100);
  if (claves.includes('descripcion')) {
    if (entrada.descripcion !== null && typeof entrada.descripcion !== 'string') throw invalida();
    datos.descripcion = entrada.descripcion === null || (entrada.descripcion.isWellFormed() && entrada.descripcion.trim() === '') ? null : textoLibre(entrada.descripcion, MAXIMO_DESCRIPCION_CATEGORIA);
  }
  if (claves.includes('activo')) {
    if (typeof entrada.activo !== 'boolean') throw invalida();
    datos.activo = entrada.activo;
  }
  return datos;
}

const proyectarCategoria = (c) => ({ id: c.id_categoria, nombre: c.nombre, descripcion: c.descripcion, activo: c.activo });

function leerPaginacion(consulta) {
  if (consulta === null || typeof consulta !== 'object' || Array.isArray(consulta)) throw invalida();
  const { pagina, limite } = consulta;
  if (!Object.keys(consulta).every((clave) => ['pagina', 'limite'].includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  if (pagina !== undefined && !FORMATO_PAGINA.test(pagina)) throw invalida();
  if (limite !== undefined && (!FORMATO_LIMITE.test(limite) || Number(limite) < 1 || Number(limite) > 50)) throw invalida();
  return { pagina: pagina === undefined ? 1 : Number(pagina), limite: limite === undefined ? 20 : Number(limite) };
}

const proyectar = (p) => ({ id: p.id_producto, idCategoria: p.id_categoria, nombre: p.nombre, descripcion: p.descripcion, marca: p.marca, presentacion: p.presentacion, precio: aPrecio(p.precio), activo: p.activo });

// Crea el servicio con sus dependencias de datos y archivos.
export function crearAdministracionService({ altas, listados, enTransaccion, almacen, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => { setTimeout(resolver, ms); }) }) {
  const codigosError = (error) => [error?.original?.errno, error?.parent?.errno, error?.errno];

  const conflictoConProductos = () => {
    const conflicto = new ErrorAdministracion(409, 'con_productos');
    conflicto.detalle = 'La categoría tiene productos y no se puede eliminar: desactívela con PATCH y activo en false.';
    return conflicto;
  };

  async function transaccionar(trabajo, codigoDuplicado = 'ya_existe') {
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion(trabajo);
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (codigosError(error).includes(1062)) throw new ErrorAdministracion(409, codigoDuplicado);
        if (!codigosError(error).some((errno) => errno === 1213 || errno === 1205)) throw new ErrorAdministracion(503, 'no_disponible');
        if (intento >= MAXIMO_INTENTOS) throw new ErrorAdministracion(503, 'conflicto_concurrencia');
        await esperar(25 * intento);
      }
    }
  }

  async function descartarPublica(url) {
    const archivo = typeof url === 'string' ? FORMATO_IMAGEN_PUBLICA.exec(url)?.[1] : undefined;
    if (archivo === undefined) return;
    try {
      await almacen.descartar(archivo);
    } catch {
      return;
    }
  }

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
      productos: productos.map((p) => ({ id: String(p.id_producto), idCategoria: String(p.id_categoria), categoria: p.categoria.nombre, nombre: p.nombre, descripcion: p.descripcion ?? null, marca: p.marca ?? null, presentacion: p.presentacion ?? null, precio: Number(p.precio), activo: Boolean(p.activo), stock: p.inventario?.stock_actual ?? 0, minimo: p.inventario?.stock_minimo ?? 0, imagen_url: imagenPublicaONull(p.imagen_url) })),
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
  async function editarProducto(id, entrada, idUsuario) {
    if (typeof id !== 'string' || !FORMATO_ID.test(id)) throw invalida();
    const datos = leerEdicion(entrada);
    const archivo = datos.imagen === undefined ? undefined : await almacen.guardar(datos.imagen);
    let resultado;
    try {
      resultado = await transaccionar(async (t) => {
        const actual = await listados.bloquearProducto(id, t);
        if (!actual) throw new ErrorAdministracion(404, 'no_encontrado');
        const valores = {};
        const campos = [];
        const cambia = (campo, columna, nuevo, anterior) => {
          if (nuevo === anterior) return;
          valores[columna] = nuevo;
          campos.push(campo);
        };
        if (datos.nombre !== undefined) cambia('nombre', 'nombre', datos.nombre, actual.nombre);
        if (datos.descripcion !== undefined) cambia('descripcion', 'descripcion', datos.descripcion, actual.descripcion);
        if (datos.marca !== undefined) cambia('marca', 'marca', datos.marca, actual.marca);
        if (datos.presentacion !== undefined) cambia('presentacion', 'presentacion', datos.presentacion, actual.presentacion);
        if (datos.idCategoria !== undefined) cambia('idCategoria', 'id_categoria', datos.idCategoria, actual.id_categoria);
        if (datos.precio !== undefined) cambia('precio', 'precio', datos.precio, aPrecio(actual.precio));
        if (archivo !== undefined) cambia('imagen', 'imagen_url', `imagenes/${archivo}`, actual.imagen_url);
        if (campos.length === 0) return { cambio: false, producto: proyectar(actual), anterior: null };
        if (valores.id_categoria !== undefined && !await listados.buscarCategoriaActiva(valores.id_categoria, t)) throw new ErrorAdministracion(400, 'categoria_no_valida');
        if (valores.nombre !== undefined) {
          const repetido = await altas.buscarProducto(valores.nombre, t);
          if (repetido && String(repetido.id_producto) !== id) throw new ErrorAdministracion(409, 'ya_existe');
        }
        const fecha = ahora();
        if ((await listados.actualizarProducto(id, valores, fecha, t)) !== 1) throw new ErrorAdministracion(409, 'conflicto');
        if (campos.includes('precio')) await altas.crearAuditoria({ id_usuario: idUsuario, accion: 'actualizar_precio_producto', entidad: 'productos', id_registro: id, fecha, detalle: { precio_anterior: aPrecio(actual.precio), precio_nuevo: valores.precio }, created_at: fecha }, t);
        const otros = campos.filter((campo) => campo !== 'precio');
        if (otros.length > 0) await altas.crearAuditoria({ id_usuario: idUsuario, accion: 'editar_producto', entidad: 'productos', id_registro: id, fecha, detalle: { campos: otros }, created_at: fecha }, t);
        const producto = proyectar({ ...actual, ...valores, id_categoria: valores.id_categoria ?? actual.id_categoria });
        return { cambio: true, campos, producto, anterior: campos.includes('imagen') ? actual.imagen_url : null };
      });
    } catch (error) {
      if (archivo !== undefined) await almacen.descartar(archivo);
      throw error;
    }
    if (resultado.cambio) await descartarPublica(resultado.anterior);
    else if (archivo !== undefined) await almacen.descartar(archivo);
    return { id, cambio: resultado.cambio, campos: resultado.cambio ? resultado.campos : [], producto: resultado.producto };
  }

  async function eliminarProducto(id, idUsuario) {
    if (typeof id !== 'string' || !FORMATO_ID.test(id)) throw invalida();
    const imagen = await transaccionar(async (t) => {
      const producto = await listados.bloquearProducto(id, t);
      if (!producto) throw new ErrorAdministracion(404, 'no_encontrado');
      const historial = await listados.contarHistorial(id, t);
      if (['pedidos', 'ventas', 'perdidas', 'movimientos'].some((origen) => historial?.[origen] !== false)) {
        const conflicto = new ErrorAdministracion(409, 'con_historial');
        conflicto.detalle = 'El producto tiene historial y no se puede eliminar: desactívelo con PATCH y activo en false.';
        throw conflicto;
      }
      const fecha = ahora();
      await listados.eliminarInventario(id, t);
      if ((await listados.eliminarProducto(id, t)) !== 1) throw new ErrorAdministracion(409, 'conflicto');
      await altas.crearAuditoria({ id_usuario: idUsuario, accion: 'eliminar_producto', entidad: 'productos', id_registro: id, fecha, detalle: { nombre: producto.nombre }, created_at: fecha }, t);
      return producto.imagen_url;
    });
    await descartarPublica(imagen);
    return { id, eliminado: true };
  }

  async function editarCategoria(id, entrada, idUsuario) {
    if (typeof id !== 'string' || !FORMATO_ID.test(id)) throw invalida();
    const datos = leerCategoria(entrada);
    return transaccionar(async (t) => {
      const actual = await listados.bloquearCategoria(id, t);
      if (!actual) throw new ErrorAdministracion(404, 'no_encontrado');
      const valores = {};
      const campos = [];
      for (const campo of CAMPOS_CATEGORIA) {
        if (datos[campo] === undefined || datos[campo] === actual[campo]) continue;
        valores[campo] = datos[campo];
        campos.push(campo);
      }
      if (campos.length === 0) return { cambio: false, categoria: proyectarCategoria(actual) };
      if (valores.nombre !== undefined) {
        const repetida = await altas.buscarCategoria(valores.nombre, t);
        if (repetida && String(repetida.id_categoria) !== id) throw new ErrorAdministracion(409, 'nombre_duplicado');
      }
      const fecha = ahora();
      if ((await listados.actualizarCategoria(id, valores, fecha, t)) !== 1) throw new ErrorAdministracion(409, 'conflicto');
      const anterior = Object.fromEntries(campos.map((campo) => [campo, actual[campo]]));
      const nuevo = Object.fromEntries(campos.map((campo) => [campo, valores[campo]]));
      await altas.crearAuditoria({ id_usuario: idUsuario, accion: 'actualizar_categoria', entidad: 'categorias', id_registro: id, fecha, detalle: { campos, anterior, nuevo }, created_at: fecha }, t);
      return { cambio: true, categoria: proyectarCategoria({ ...actual, ...valores }) };
    }, 'nombre_duplicado');
  }

  async function eliminarCategoria(id, idUsuario) {
    if (typeof id !== 'string' || !FORMATO_ID.test(id)) throw invalida();
    await transaccionar(async (t) => {
      const categoria = await listados.bloquearCategoria(id, t);
      if (!categoria) throw new ErrorAdministracion(404, 'no_encontrado');
      if (await listados.tieneProductosCategoria(id, t) !== false) throw conflictoConProductos();
      const fecha = ahora();
      let eliminadas;
      try {
        eliminadas = await listados.eliminarCategoria(id, t);
      } catch (error) {
        if (codigosError(error).includes(1451)) throw conflictoConProductos();
        throw error;
      }
      if (eliminadas !== 1) throw new ErrorAdministracion(409, 'conflicto');
      await altas.crearAuditoria({ id_usuario: idUsuario, accion: 'eliminar_categoria', entidad: 'categorias', id_registro: id, fecha, detalle: { nombre: categoria.nombre }, created_at: fecha }, t);
    });
    return { eliminada: true };
  }

  async function historialPrecios(id, consulta) {
    if (typeof id !== 'string' || !FORMATO_ID.test(id)) throw invalida();
    const { pagina, limite } = leerPaginacion(consulta);
    const leer = async (trabajo) => {
      try {
        return await trabajo();
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        throw new ErrorAdministracion(503, 'no_disponible');
      }
    };
    if (!await leer(() => listados.buscarEstadoProducto(id))) throw new ErrorAdministracion(404, 'no_encontrado');
    const { filas, total } = await leer(() => listados.listarCambiosPrecio({ idProducto: id, pagina, limite }));
    return { datos: filas.map((f) => ({ fecha: f.fecha, precio_anterior: f.precio_anterior, precio_nuevo: f.precio_nuevo, id_usuario: f.id_usuario })), paginacion: { pagina, limite, total } };
  }
  // Expone las operaciones administrativas disponibles sin permitir que se reemplacen.
  return Object.freeze({ crearCategoria, editarCategoria, eliminarCategoria, crearProducto, consultar, cambiarEstadoProducto, editarProducto, eliminarProducto, historialPrecios });
}
