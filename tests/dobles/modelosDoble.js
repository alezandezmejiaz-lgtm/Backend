// TSK-045 (R1). Dobles de los modelos de cuenta. No usan Sequelize ni base de datos y todos sus valores son ficticios.

// Importa los marcadores sintéticos ya usados por M1 para no inventar otros datos de cuenta.
import { CORREO_SINTETICO, HASH_SINTETICO } from './autenticacionDobles.js';

// Operaciones que el repositorio de solo lectura no debe invocar sobre ningún modelo.
const OPERACIONES_PROHIBIDAS = ['create', 'bulkCreate', 'findOrCreate', 'upsert', 'update', 'destroy', 'save', 'sync', 'findAll'];

// Construye una fila con la forma que se espera de findOne al usar datos planos y anidados.
export function crearFila(cambios = {}) {
  // Devuelve una fila nueva en cada llamada.
  return {
    // Identificador entregado como texto.
    id_usuario: '101',
    // Estado habilitado por defecto.
    estado: 'activo',
    // Marcador que representa el hash almacenado.
    password_hash: HASH_SINTETICO,
    // Rol unido mediante el alias aprobado.
    rol: { nombre: 'Usuario' },
    // Aplica las variaciones propias de cada escenario.
    ...cambios
  };
}

// Añade columnas que el repositorio no pide, para comprobar que nunca las devuelve.
export function crearFilaConColumnasAjenas() {
  // Combina la fila esperada con propiedades sobrantes y ficticias.
  return crearFila({ correo: CORREO_SINTETICO, nombre_completo: 'Nombre Sintetico', telefono: '0000000000', id_rol: '2' });
}

// Construye una fila en la que leer una propiedad concreta ejecuta la función de fallo recibida.
export function crearFilaDefectuosa(propiedad, mecanismo, fallar) {
  // Parte de una fila válida para que solo falle la propiedad elegida.
  const fila = crearFila();
  // Indica si la propiedad pertenece al objeto unido del rol.
  const anidada = propiedad === 'rol.nombre';
  // Selecciona el objeto que contiene la propiedad.
  const contenedor = anidada ? fila.rol : fila;
  // Obtiene el nombre de la clave dentro de ese objeto.
  const clave = anidada ? 'nombre' : propiedad;
  // Crea el objeto defectuoso con un getter propio o con un Proxy, según lo pedido.
  const defectuoso = mecanismo === 'getter'
    // Redefine la clave como un getter que falla al leerse.
    ? Object.defineProperty(contenedor, clave, { get: fallar, enumerable: true })
    // Intercepta las lecturas y falla solo en la clave elegida; las demás, incluida then, se leen normalmente.
    : new Proxy(contenedor, { get: (destino, leida) => (leida === clave ? fallar() : destino[leida]) });
  // Para una columna de usuarios, el objeto defectuoso es la propia fila.
  if (!anidada) return defectuoso;
  // Para el nombre del rol, coloca el objeto defectuoso dentro de la fila.
  fila.rol = defectuoso;
  // Entrega la fila con su relación defectuosa.
  return fila;
}

// Imita solo las dos piezas de Sequelize que el repositorio usa para enlazar el correo.
export class SequelizeSimulado {
  // Ofrece un operador de igualdad ficticio en el mismo lugar que la librería: una propiedad estática Op.
  static Op = Object.freeze({ eq: Symbol('eq-simulado') });

  // Envuelve el texto recibido en un objeto reconocible, sin interpretarlo como SQL.
  literal(texto) {
    // Devuelve el marcador para que la prueba pueda compararlo.
    return { literal: texto };
  }
}

// Crea los dos modelos simulados y registra cómo se usan.
export function crearModelosDoble({
  // Respuesta de findOne; null representa que no hay coincidencia.
  fila = crearFila(),
  // Error que findOne debe lanzar; si se omite, responde con la fila.
  error = null
} = {}) { // Permite pedir el escenario de cuenta existente sin opciones.
  // Guarda las opciones y el contexto de cada lectura, además de los intentos prohibidos.
  const registro = { consultas: [], contextos: [], prohibidas: [] };

  // Añade a un modelo operaciones prohibidas que anotan su uso y fallan.
  const conProhibidas = (modelo) => {
    // Recorre cada nombre que no debe utilizarse.
    for (const operacion of OPERACIONES_PROHIBIDAS) {
      // Sustituye la operación por una trampa.
      modelo[operacion] = () => {
        // Deja constancia aunque quien llama capture la excepción.
        registro.prohibidas.push(operacion);
        // Falla para que un uso indebido sea evidente.
        throw new Error('operacion-no-permitida');
      };
    }
    // Devuelve el mismo modelo ya preparado.
    return modelo;
  };

  // El modelo de roles solo sirve como referencia dentro de la unión.
  const rolModel = conProhibidas({});
  // El modelo de usuarios ofrece la única lectura permitida.
  const usuarioModel = conProhibidas({
    // Asocia el modelo con la instancia simulada que declara el marcador.
    sequelize: new SequelizeSimulado(),
    // Usa un método normal para poder observar el contexto con que se invoca.
    async findOne(opciones) {
      // Registra las opciones recibidas.
      registro.consultas.push(opciones);
      // Registra el objeto sobre el que se llamó.
      registro.contextos.push(this);
      // Simula la caída de la lectura cuando la prueba lo pide.
      if (error !== null) throw error;
      // Entrega la fila configurada.
      return fila;
    }
  });

  // Devuelve los modelos y el registro para las comprobaciones.
  return { usuarioModel, rolModel, registro };
}
