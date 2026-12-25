// TSK-045 (R2, definiciones). Comprueba lo que se declara frente al SQL de DERCAS 7.4.3; no demuestra cómo lo interpreta Sequelize ni MySQL.

// Importa las aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Importa la lectura de archivos para la revisión estática.
import { readFile } from 'node:fs/promises';
// Importa el ejecutor de pruebas de Node.
import test from 'node:test';

// Importa la composición de modelos que se verifica.
import { definirModelosCuenta } from '../src/models/index.js';
// Importa el repositorio que consume los modelos, sin modificarlo.
import { crearCuentaRepository } from '../src/repositories/cuentaRepository.js';
// Importa la instancia y los tipos simulados.
import { crearSequelizeDoble, crearTiposDoble } from './dobles/sequelizeDoble.js';
// Importa las piezas simuladas que el repositorio usa para enlazar el correo.
import { SequelizeSimulado } from './dobles/modelosDoble.js';

// Define los modelos sobre dobles nuevos y devuelve todo lo observable.
function montar() {
  // Crea la instancia simulada.
  const { sequelize, registro } = crearSequelizeDoble();
  // Crea los tipos simulados.
  const DataTypes = crearTiposDoble();
  // Compone los modelos.
  const modelos = definirModelosCuenta({ sequelize, DataTypes });
  // Localiza la definición de roles por el nombre del modelo.
  const rol = registro.definiciones.find((definicion) => definicion.nombre === 'Rol');
  // Localiza la definición de usuarios.
  const usuario = registro.definiciones.find((definicion) => definicion.nombre === 'Usuario');
  // Reúne lo necesario para las comprobaciones.
  return { modelos, registro, DataTypes, rol, usuario };
}

// Verifica las dependencias obligatorias.
test('Modelos: exige una instancia con define y el catálogo de tipos', () => {
  // Obtiene dependencias válidas para retirar piezas.
  const { sequelize } = crearSequelizeDoble();
  // Recorre composiciones incompletas.
  for (const dependencias of [undefined, {}, { sequelize }, { DataTypes: crearTiposDoble() }, { sequelize: {}, DataTypes: crearTiposDoble() }]) {
    // Cada una falla con un mensaje fijo.
    assert.throws(() => definirModelosCuenta(dependencias), { name: 'TypeError', message: 'Dependencias de modelos incompletas.' });
  }
});

// Verifica qué se define y qué se devuelve.
test('Modelos: define solo Rol y Usuario y los entrega con los nombres del repositorio', () => {
  // Monta los modelos.
  const { modelos, registro, rol, usuario } = montar();
  // Hay exactamente dos definiciones, primero la referenciada.
  assert.deepEqual(registro.definiciones.map((definicion) => definicion.nombre), ['Rol', 'Usuario']);
  // Cada nombre público apunta a su modelo.
  assert.equal(modelos.rolModel, rol.modelo);
  // Comprueba el modelo de usuarios.
  assert.equal(modelos.usuarioModel, usuario.modelo);
  // No se exponen otros elementos.
  assert.deepEqual(Object.keys(modelos), ['usuarioModel', 'rolModel']);
  // El contenedor está congelado.
  assert.equal(Object.isFrozen(modelos), true);
});

// Compara roles columna por columna.
test('Modelos: Rol declara exactamente las columnas de la tabla roles', () => {
  // Obtiene la definición y los tipos usados.
  const { rol, DataTypes: T } = montar();
  // Compara el objeto completo, de modo que no sobre ni falte nada.
  assert.deepStrictEqual(rol.atributos, {
    // Clave primaria.
    id_rol: { type: T.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Nombre único.
    nombre: { type: T.STRING(50), allowNull: false, unique: true },
    // Descripción opcional.
    descripcion: { type: T.STRING(255), allowNull: true },
    // Creación opcional.
    created_at: { type: T.DATE, allowNull: true },
    // Actualización opcional.
    updated_at: { type: T.DATE, allowNull: true }
  });
  // Las opciones fijan la tabla y desactivan marcas automáticas.
  assert.deepStrictEqual(rol.opciones, { tableName: 'roles', freezeTableName: true, timestamps: false });
});

// Compara usuarios columna por columna.
test('Modelos: Usuario declara exactamente las columnas de la tabla usuarios', () => {
  // Obtiene la definición y los tipos usados.
  const { usuario, DataTypes: T } = montar();
  // Compara el objeto completo.
  assert.deepStrictEqual(usuario.atributos, {
    // Clave primaria.
    id_usuario: { type: T.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Referencia obligatoria al rol.
    id_rol: { type: T.BIGINT, allowNull: false },
    // Nombre completo.
    nombre_completo: { type: T.STRING(150), allowNull: false },
    // Correo único.
    correo: { type: T.STRING(150), allowNull: false, unique: true },
    // Teléfono opcional.
    telefono: { type: T.STRING(20), allowNull: true },
    // Hash obligatorio.
    password_hash: { type: T.STRING(255), allowNull: false },
    // Fecha sin hora y opcional.
    fecha_nacimiento: { type: T.DATEONLY, allowNull: true },
    // ENUM en el orden del SQL con su valor por defecto.
    estado: { type: T.ENUM('activo', 'inactivo', 'bloqueado'), allowNull: false, defaultValue: 'activo' },
    nota_administrativa: { type: T.TEXT, allowNull: true },
    // Creación opcional.
    created_at: { type: T.DATE, allowNull: true },
    // Actualización opcional.
    updated_at: { type: T.DATE, allowNull: true }
  });
});

// Verifica que las claves no se declaren sin signo.
test('Modelos: las claves usan BIGINT con signo', () => {
  // Obtiene las definiciones y los tipos.
  const { rol, usuario, DataTypes } = montar();
  // Recorre las tres columnas de clave.
  for (const columna of [rol.atributos.id_rol, usuario.atributos.id_usuario, usuario.atributos.id_rol]) {
    // El tipo es la referencia con signo y no su variante UNSIGNED.
    assert.equal(columna.type, DataTypes.BIGINT);
  }
});

// Verifica que las fechas no añadan comportamiento.
test('Modelos: las marcas de tiempo no son automáticas ni tienen valores por defecto', () => {
  // Obtiene ambas definiciones.
  const { rol, usuario } = montar();
  // Recorre los dos modelos.
  for (const { atributos, opciones } of [rol, usuario]) {
    // Sequelize no debe gestionar las marcas.
    assert.equal(opciones.timestamps, false);
    // Recorre las dos columnas.
    for (const columna of ['created_at', 'updated_at']) {
      // Admiten NULL.
      assert.equal(atributos[columna].allowNull, true);
      // No declaran valor por defecto.
      assert.equal('defaultValue' in atributos[columna], false);
    }
  }
});

// Verifica la protección por defecto del hash.
test('Modelos: el alcance por defecto de Usuario excluye únicamente password_hash y nota_administrativa', () => {
  // Obtiene la definición de usuarios.
  const { usuario } = montar();
  // Compara todas sus opciones.
  assert.deepStrictEqual(usuario.opciones, { tableName: 'usuarios', freezeTableName: true, timestamps: false, defaultScope: { attributes: { exclude: ['password_hash', 'nota_administrativa'] } } });
});

// Verifica la asociación.
test('Modelos: Usuario pertenece a Rol con alias rol y sin acciones en cascada', () => {
  // Monta los modelos.
  const { modelos, registro } = montar();
  // Existe una sola asociación.
  assert.equal(registro.asociaciones.length, 1);
  // Obtiene sus datos.
  const [{ origen, destino, opciones }] = registro.asociaciones;
  // Parte de usuarios.
  assert.equal(origen, modelos.usuarioModel);
  // Apunta a roles.
  assert.equal(destino, modelos.rolModel);
  // Usa las claves y el alias previstos.
  assert.deepStrictEqual(opciones, { as: 'rol', foreignKey: 'id_rol', targetKey: 'id_rol', onDelete: 'NO ACTION', onUpdate: 'NO ACTION' });
});

// Verifica la coherencia entre los modelos y la consulta del repositorio.
test('Modelos: la consulta del repositorio solo usa columnas y alias declarados, y pide el hash de forma expresa', async () => {
  // Monta los modelos.
  const { modelos, registro, rol, usuario } = montar();
  // Guardará las opciones de la consulta.
  let consulta;
  // Asocia el modelo simulado con la instancia que declara el marcador del parámetro.
  modelos.usuarioModel.sequelize = new SequelizeSimulado();
  // Añade al modelo simulado una lectura que no encuentra cuentas.
  modelos.usuarioModel.findOne = async (opciones) => {
    // Conserva las opciones que envió el repositorio para poder revisarlas después de la búsqueda.
    consulta = opciones;
    // Responde null para simular que ninguna cuenta coincide, sin consultar ninguna base de datos.
    return null;
  };
  // Ejecuta el repositorio con los modelos compuestos.
  await crearCuentaRepository(modelos).buscarCuentaPorCorreo('persona.sintetica@example.test');
  // Cada columna pedida o filtrada existe en usuarios.
  for (const columna of [...consulta.attributes, ...Object.keys(consulta.where)]) assert.ok(Object.hasOwn(usuario.atributos, columna), columna);
  // Cada columna pedida del rol existe en roles.
  for (const columna of consulta.include[0].attributes) assert.ok(Object.hasOwn(rol.atributos, columna), columna);
  // El alias coincide con el de la asociación.
  assert.equal(consulta.include[0].as, registro.asociaciones[0].opciones.as);
  // El modelo unido es el definido.
  assert.equal(consulta.include[0].model, modelos.rolModel);
  // La proyección pide el hash que el alcance por defecto omite.
  assert.ok(consulta.attributes.includes('password_hash'));
});

// Verifica que definir no toque el esquema ni la base.
test('Modelos: definirlos no sincroniza, consulta ni conecta', () => {
  // Monta los modelos.
  const { registro } = montar();
  // No hubo ninguna operación prohibida.
  assert.deepEqual(registro.prohibidas, []);
});

// Revisa estáticamente el código de la capa.
test('Modelos: no importan librerías externas, no leen entorno ni sincronizan', async () => {
  // Recorre los tres archivos.
  for (const archivo of ['index.js', 'rolModel.js', 'usuarioModel.js']) {
    // Lee el código fuente.
    const fuente = await readFile(new URL(`../src/models/${archivo}`, import.meta.url), 'utf8');
    // Retira los comentarios.
    const codigo = fuente.replace(/\/\/.*$/gm, '');
    // Extrae los destinos importados.
    const destinos = [...codigo.matchAll(/from\s+'([^']+)'/g)].map((coincidencia) => coincidencia[1]);
    // Todos son rutas relativas.
    assert.equal(destinos.every((destino) => destino.startsWith('./')), true, archivo);
    // Busca construcciones fuera del alcance.
    for (const prohibido of [/\bsync\b/, /\bprocess\b/, /new\s+Sequelize/, /\brequire\(/, /\bimport\(/, /\bconsole\b/]) {
      // Ninguna debe aparecer.
      assert.equal(prohibido.test(codigo), false, `${archivo} no debe contener ${prohibido}`);
    }
  }
});
