// Permisos que exige la carga; sus nombres son propuesta aprobada al asignarlos en la base.
export const PERMISOS_CARGA = Object.freeze(['categorias.crear', 'productos.crear', 'inventario.registrar']);

// Error de autorizacion con un codigo fijo, sin datos de la cuenta.
export class ErrorAutorizacionCarga extends Error {
  // Recibe el codigo que explica la denegacion.
  constructor(codigo) {
    // Usa un mensaje constante.
    super('Carga no autorizada.');
    // Guarda el codigo para informar sin detalles.
    this.codigo = codigo;
  }
}

// Comprueba identidad, estado, rol y permisos antes de escribir (DERCAS 7.5).
export function crearAutorizacionCargaService({ cuentaRepository, permisoRepository, verificarContrasena }) {
  // Autentica al Administrador y devuelve su identificador solo si todo se cumple.
  async function autorizar(correo, contrasena) {
    // Busca la cuenta por correo con parametro enlazado.
    const cuenta = await cuentaRepository.buscarCuentaPorCorreo(correo);
    // Una cuenta inexistente se deniega igual que una clave erronea.
    if (!cuenta) throw new ErrorAutorizacionCarga('credenciales_o_cuenta_no_validas');
    // Compara la contrasena con el hash Argon2id; un hash de otro formato lanza error.
    const correcta = await verificarContrasena(contrasena, cuenta.password_hash);
    // Exige contrasena correcta, cuenta activa y rol Administrador.
    if (!correcta || cuenta.estado !== 'activo' || cuenta.rol !== 'Administrador') throw new ErrorAutorizacionCarga('credenciales_o_cuenta_no_validas');
    // Obtiene los permisos asignados al rol.
    const asignados = await permisoRepository.codigosDeRol(cuenta.rol);
    // Deniega por defecto si falta cualquiera.
    if (!PERMISOS_CARGA.every((codigo) => asignados.includes(codigo))) throw new ErrorAutorizacionCarga('permiso_faltante');
    // Entrega solo el identificador para auditar.
    return { id_usuario: cuenta.id_usuario };
  }
  // Expone solo la autorizacion.
  return Object.freeze({ autorizar });
}
