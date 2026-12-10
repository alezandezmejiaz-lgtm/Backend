// TSK-050, capa repositories. Lee en cada llamada el estado y el rol de una cuenta por su identificador (DERCAS 7.5, RF-012).
// Solo invoca findOne: no escribe, no crea conexiones y no pide correo, hash ni otros datos personales.
// Requiere la asociación usuarioModel -> rolModel con el alias 'rol' que declara src/models/index.js.

// Comprueba que el identificador sea un BIGINT positivo en forma de texto antes de usarlo en la consulta.
import { esIdentificadorValido } from '../utils/identificador.js';

// Error propio con mensaje constante, sin consulta, fila ni causa original.
export class ErrorIdentidadRepository extends Error {
  // No recibe datos, para que ningún valor de la solicitud pueda acabar en el error.
  constructor() {
    // Describe el fallo de forma genérica.
    super('No fue posible leer la identidad.');
    // Permite reconocer la clase durante un diagnóstico interno.
    this.name = 'ErrorIdentidadRepository';
  }
}

// Construye el repositorio con los modelos inyectados.
export function crearIdentidadRepository({ usuarioModel, rolModel } = {}) { // El objeto vacío lleva al error controlado.
  // Toma la instancia Sequelize del modelo, necesaria para declarar el marcador del parámetro enlazado.
  const sequelize = usuarioModel?.sequelize;
  // Obtiene el operador de igualdad de la misma librería sin importarla en esta capa.
  const operadorIgual = sequelize?.constructor?.Op?.eq;
  // Exige lectura, modelo asociado y piezas del enlace; sin ellas no existe una vía alternativa con valor incrustado.
  if (typeof usuarioModel?.findOne !== 'function' || !rolModel || typeof sequelize?.literal !== 'function' || typeof operadorIgual !== 'symbol') {
    // Detiene una composición incompleta sin mostrar lo recibido.
    throw new TypeError('Modelos de identidad incompletos.');
  }

  // Devuelve { estado, rol } de la cuenta, o null solo cuando no existe.
  async function buscarIdentidadPorId(idUsuario) {
    // Rechaza números, listas, objetos o textos con otra forma antes de consultar.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorIdentidadRepository();
    // Protege consulta y lectura de la fila, cuyos errores podrían incluir SQL o datos.
    try {
      // Espera una lectura sin caché propia; ver cambios recientes depende del aislamiento transaccional y de las réplicas.
      const fila = await usuarioModel.findOne({
        // De usuarios solo se necesita el estado.
        attributes: ['estado'],
        // Compara con un marcador constante; CAST AS SIGNED pide a MySQL comparar el texto como entero BIGINT y no como decimal aproximado.
        where: { id_usuario: { [operadorIgual]: sequelize.literal('CAST($idUsuario AS SIGNED)') } },
        // Envía el identificador aparte, como texto para conservar sus cifras, en una sentencia preparada.
        bind: { idUsuario },
        // Une con roles para leer el nombre vigente; LEFT JOIN permite detectar una relación rota.
        include: [{ model: rolModel, as: 'rol', attributes: ['nombre'], required: false }],
        // Pide datos planos, sin instancia con métodos de escritura.
        raw: true,
        // Agrupa la columna unida bajo la propiedad rol.
        nest: true,
        // Evita registrar la consulta, que identifica a una persona.
        logging: false
      });
      // null significa que no hay ninguna cuenta con ese identificador.
      if (fila === null) return null;
      // Lee una sola vez el estado y el rol.
      const { estado, rol: { nombre } } = fila;
      // Ambas columnas son NOT NULL: otra cosa indica una lectura inconsistente.
      if (typeof estado !== 'string' || typeof nombre !== 'string') throw new TypeError();
      // Entrega una copia mínima.
      return { estado, rol: nombre };
    } catch { // No conserva el error original.
      // Un fallo nunca se presenta como cuenta inexistente.
      throw new ErrorIdentidadRepository();
    }
  }

  // Expone solo la lectura en un objeto congelado.
  return Object.freeze({ buscarIdentidadPorId });
}
