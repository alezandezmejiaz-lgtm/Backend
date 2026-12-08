// TSK-045 (R2, definiciones), capa models. Compone los modelos de identidad y su asociación.
// No crea la instancia de Sequelize, no lee configuración, no sincroniza ni migra.

// Importa la definición de la tabla roles.
import { definirRolModel } from './rolModel.js';
// Importa la definición de la tabla usuarios.
import { definirUsuarioModel } from './usuarioModel.js';

// Recibe la instancia y los tipos, y entrega los modelos con los nombres que espera el repositorio de cuentas.
export function definirModelosCuenta({ sequelize, DataTypes } = {}) { // El objeto vacío por defecto lleva al error controlado.
  // Comprueba que existan la operación define y el catálogo de tipos antes de definir nada.
  if (typeof sequelize?.define !== 'function' || !DataTypes) {
    // Detiene una composición incompleta con un mensaje que no incluye lo recibido.
    throw new TypeError('Dependencias de modelos incompletas.');
  }

  // Define primero el modelo referenciado.
  const rolModel = definirRolModel(sequelize, DataTypes);
  // Define el modelo que contiene la clave foránea.
  const usuarioModel = definirUsuarioModel(sequelize, DataTypes);

  // Declara que cada usuario pertenece a un rol, relación que permite el LEFT JOIN del repositorio.
  usuarioModel.belongsTo(rolModel, {
    // Alias aprobado bajo el cual se obtiene el rol unido.
    as: 'rol',
    // Columna de usuarios que guarda la referencia.
    foreignKey: 'id_rol',
    // Columna de roles que se referencia.
    targetKey: 'id_rol',
    // El SQL no declara acción al borrar, por lo que no se permite ningún borrado en cascada.
    onDelete: 'NO ACTION',
    // El SQL no declara acción al actualizar, por lo que no se propagan cambios de clave.
    onUpdate: 'NO ACTION'
  });

  // Devuelve solo los dos modelos en un objeto congelado; los propios modelos conservan sus métodos de escritura.
  return Object.freeze({ usuarioModel, rolModel });
}
