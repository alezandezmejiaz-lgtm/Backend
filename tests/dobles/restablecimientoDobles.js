// TSK-118. Dobles de pruebas del restablecimiento asistido: almacén en memoria con cuentas y auditorías y transacciones serializadas.
// No usa base de datos ni red. Todos los datos son ficticios. La cola de transacciones imita el bloqueo FOR UPDATE de la fila del titular:
// una transacción no empieza hasta que la anterior confirma o revierte, de modo que las emisiones y los canjes concurrentes se serializan.

// Acciones de auditoría que consulta el doble, las mismas que escribe el servicio.
import { ACCION_EMISION } from '../../src/repositories/restablecimientoRepository.js';

// Crea el almacén sobre las listas recibidas; "fallos" es modificable por la prueba para simular indisponibilidades.
export function crearAlmacenRestablecimiento({ cuentas, auditorias, fallos = {} }) {
  // Cola a la que se encadena cada transacción para que se ejecuten de una en una.
  let cola = Promise.resolve();
  // Contador de transacciones.
  let numero = 0;
  // Registro de las operaciones observadas, para comprobar el orden.
  const eventos = [];

  // Transacción gestionada: confirma las auditorías pendientes al terminar y revierte los cambios si el trabajo lanza.
  const enTransaccion = (trabajo) => {
    // Encadena la ejecución tras la transacción anterior.
    const ejecucion = cola.then(async () => {
      // Transacción nueva con sus auditorías pendientes y las acciones para deshacer.
      const t = { id: ++numero, pendientes: [], deshacer: [] };
      // Protege el trabajo para decidir entre confirmar y revertir.
      try {
        // Ejecuta el trabajo con la transacción abierta.
        const resultado = await trabajo(t);
        // Confirma las auditorías escritas.
        auditorias.push(...t.pendientes);
        // Registra el COMMIT.
        eventos.push(`commit:${t.id}`);
        // Entrega el resultado.
        return resultado;
      } catch (error) {
        // Deshace los cambios en orden inverso.
        for (const deshacer of [...t.deshacer].reverse()) deshacer();
        // Registra el ROLLBACK.
        eventos.push(`rollback:${t.id}`);
        // Propaga el error original.
        throw error;
      }
    });
    // La cola continúa aunque esta transacción falle.
    cola = ejecucion.catch(() => {});
    // Entrega la promesa de esta transacción.
    return ejecucion;
  };

  // Repositorio de restablecimiento doble sobre las listas en memoria.
  const repositorio = {
    // Lee la cuenta del titular.
    async leerCuentaParaRestablecer(id) {
      // Simula un fallo de lectura.
      if (fallos.leerCuenta) throw new Error('SELECT secreto-interno');
      // Busca la cuenta.
      const c = cuentas.find((x) => x.id_usuario === id);
      // Entrega una copia mínima o null.
      return c === undefined ? null : { id_usuario: c.id_usuario, rol: c.rol, estado: c.estado, password_hash: c.password_hash };
    },
    // Lee la última emisión del titular, la confirmada o la de la propia transacción.
    async leerUltimaEmision(id, t) {
      // Simula un fallo de lectura.
      if (fallos.leerEmision) throw new Error('SELECT secreto-interno');
      // Emisiones del titular en orden de escritura.
      const emisiones = [...auditorias, ...(t?.pendientes ?? [])].filter((a) => a.id_usuario === id && a.accion === ACCION_EMISION);
      // La última, o null si nunca hubo.
      const ultima = emisiones.at(-1);
      // Entrega solo huella y expiración.
      return ultima === undefined ? null : { nonce_huella: ultima.detalle.nonce_huella, exp: ultima.detalle.exp, ...(typeof ultima.detalle.id_emision === 'string' && typeof ultima.detalle.codigo_huella === 'string' ? { id_emision: ultima.detalle.id_emision, codigo_huella: ultima.detalle.codigo_huella } : {}) };
    },
    // Cambia el hash solo si sigue siendo el leído y la cuenta está activa.
    async actualizarPasswordHash({ idUsuario, hashAnterior, hashNuevo, fecha }, t) {
      // Simula un fallo de escritura.
      if (fallos.actualizar) throw new Error('UPDATE secreto-interno');
      // Busca la cuenta.
      const c = cuentas.find((x) => x.id_usuario === idUsuario);
      // La condición del UPDATE: hash leído y estado activo.
      if (c === undefined || c.password_hash !== hashAnterior || c.estado !== 'activo') return 0;
      // Guarda el hash previo para revertir si la transacción falla.
      const previo = c.password_hash;
      // Aplica el cambio.
      Object.assign(c, { password_hash: hashNuevo, updated_at: fecha });
      // Registra cómo deshacerlo.
      t.deshacer.push(() => { c.password_hash = previo; });
      // Una fila afectada.
      return 1;
    }
  };

  // Escritura de auditoría doble: queda pendiente en la transacción hasta el COMMIT.
  const crearAuditoria = async (datos, t) => {
    // Simula un fallo de auditoría para la fila indicada.
    if (typeof fallos.auditar === 'function' && fallos.auditar(datos)) throw new Error('INSERT secreto-interno');
    // Sin transacción se escribe directamente; con ella queda pendiente.
    (t?.pendientes ?? auditorias).push(datos);
  };

  // Entrega el almacén.
  return { enTransaccion, repositorio, crearAuditoria, eventos };
}
