// Lee los codigos de permiso asignados a un rol, con el nombre del rol como parametro enlazado.
export function crearPermisoRepository({ sequelize }) {
  // Consulta las tres tablas aprobadas sin modificarlas.
  async function codigosDeRol(rol) {
    // Ejecuta una unica lectura; el valor viaja separado del SQL.
    const filas = await sequelize.query(
      'SELECT p.codigo AS codigo FROM roles r JOIN rol_permisos rp ON rp.id_rol = r.id_rol JOIN permisos p ON p.id_permiso = rp.id_permiso WHERE r.nombre = $rol',
      // Pide filas simples y no registra la sentencia.
      { bind: { rol }, type: 'SELECT', logging: false },
    );
    // Devuelve solo los textos de los codigos.
    return filas.map((fila) => fila.codigo);
  }
  // Expone solo la lectura.
  return Object.freeze({ codigosDeRol });
}
