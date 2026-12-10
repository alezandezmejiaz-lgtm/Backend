// TSK-046, capa models. Compone los modelos de lectura del catálogo y sus asociaciones.
// No crea la instancia de Sequelize, no lee configuración, no sincroniza ni migra.

// Importa la definición de la tabla categorias.
import { definirCategoriaModel } from './categoriaModel.js';
// Importa la definición de la tabla inventarios.
import { definirInventarioModel } from './inventarioModel.js';
// Importa la definición de la tabla productos.
import { definirProductoModel } from './productoModel.js';

// Recibe la instancia y los tipos y entrega los tres modelos que espera el repositorio de catálogo.
export function definirModelosCatalogo({ sequelize, DataTypes } = {}) { // El objeto vacío por defecto lleva al error controlado.
  // Comprueba que existan la operación define y el catálogo de tipos antes de definir nada.
  if (typeof sequelize?.define !== 'function' || !DataTypes) {
    // Detiene una composición incompleta sin incluir lo recibido en el mensaje.
    throw new TypeError('Dependencias de modelos incompletas.');
  }

  // Define el modelo referenciado por productos.
  const categoriaModel = definirCategoriaModel(sequelize, DataTypes);
  // Define el modelo principal del catálogo.
  const productoModel = definirProductoModel(sequelize, DataTypes);
  // Define el modelo del que se deriva la disponibilidad.
  const inventarioModel = definirInventarioModel(sequelize, DataTypes);

  // Cada producto pertenece a una categoría, lo que permite unirlas en la misma lectura.
  productoModel.belongsTo(categoriaModel, {
    // Alias bajo el que llega la categoría unida.
    as: 'categoria',
    // Columna de productos que guarda la referencia.
    foreignKey: 'id_categoria',
    // Columna referenciada de categorias.
    targetKey: 'id_categoria',
    // El SQL no declara cascada al borrar.
    onDelete: 'NO ACTION',
    // El SQL no declara cascada al actualizar.
    onUpdate: 'NO ACTION'
  });
  // Cada producto tiene como máximo un inventario porque inventarios.id_producto es único.
  productoModel.hasOne(inventarioModel, {
    // Alias bajo el que llega el inventario unido.
    as: 'inventario',
    // Columna de inventarios que referencia al producto.
    foreignKey: 'id_producto',
    // Columna referenciada de productos.
    sourceKey: 'id_producto',
    // El SQL no declara cascada al borrar.
    onDelete: 'NO ACTION',
    // El SQL no declara cascada al actualizar.
    onUpdate: 'NO ACTION'
  });

  // Entrega los modelos en un contenedor congelado.
  return Object.freeze({ categoriaModel, productoModel, inventarioModel });
}
