// RF-013, RF-192, RF-228 y RNF-012: solo se concede lo registrado en `rol_permisos`.
export function createPermisoService({ permisos }) {
  return {
    // Sin permiso declarado o sin rol se deniega; un fallo de consulta se propaga y tampoco concede.
    authorize: async ({ user, permission } = {}) => {
      if (!user?.rol || !permission) return false;
      return (await permisos.roleHasCode(user.rol, permission)) === true;
    }
  };
}
