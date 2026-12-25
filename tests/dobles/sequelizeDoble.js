// TSK-045 (R2, definiciones). Doble de la instancia y de los tipos: solo anota llamadas y no imita a Sequelize.

// Operaciones de esquema, conexión o consulta que definir modelos no debe invocar.
const OPERACIONES_PROHIBIDAS = ['sync', 'drop', 'truncate', 'query', 'authenticate', 'getQueryInterface', 'transaction'];

// Construye un catálogo de tipos reconocibles para comparar las definiciones.
export function crearTiposDoble() {
  // Devuelve descripciones planas en lugar de tipos reales.
  return {
    // Entero grande; la variante sin signo se marca aparte para detectar su uso.
    BIGINT: { tipo: 'BIGINT', UNSIGNED: { tipo: 'BIGINT UNSIGNED' } },
    // Fecha con hora.
    DATE: { tipo: 'DATE' },
    // Fecha sin hora.
    DATEONLY: { tipo: 'DATEONLY' },
    TEXT: { tipo: 'TEXT' },
    // Texto de longitud máxima indicada.
    STRING: (longitud) => ({ tipo: 'STRING', longitud }),
    // Enumeración con los valores recibidos en orden.
    ENUM: (...valores) => ({ tipo: 'ENUM', valores })
  };
}

// Crea una instancia simulada que registra definiciones, asociaciones y usos indebidos.
export function crearSequelizeDoble() {
  // Acumula lo observado durante la prueba.
  const registro = { definiciones: [], asociaciones: [], prohibidas: [] };

  // Añade a un objeto las operaciones prohibidas como trampas.
  const conProhibidas = (objeto) => {
    // Recorre cada operación no permitida.
    for (const operacion of OPERACIONES_PROHIBIDAS) {
      // Sustituye la operación por una función que deja constancia.
      objeto[operacion] = () => {
        // Anota el intento.
        registro.prohibidas.push(operacion);
        // Falla para hacerlo evidente.
        throw new Error('operacion-no-permitida');
      };
    }
    // Devuelve el objeto preparado.
    return objeto;
  };

  // Construye la instancia con la única operación que los modelos necesitan.
  const sequelize = conProhibidas({
    // Simula el registro de un modelo.
    define(nombre, atributos, opciones) {
      // Crea el modelo simulado con su operación de asociación.
      const modelo = conProhibidas({
        // Anota quién se asocia, con quién y con qué opciones.
        belongsTo(destino, opcionesAsociacion) {
          // Guarda la asociación usando el contexto con que se invocó.
          registro.asociaciones.push({ origen: this, destino, opciones: opcionesAsociacion });
        }
      });
      // Guarda la definición junto con el modelo entregado.
      registro.definiciones.push({ nombre, atributos, opciones, modelo });
      // Devuelve el modelo simulado.
      return modelo;
    }
  });

  // Entrega la instancia y el registro.
  return { sequelize, registro };
}
