// TSK-114. Dobles compartidos de la revocación de sesión: clave ficticia, lectura del hash y consulta de cierres, sin MySQL ni red.

// Entorno mínimo con una clave de revocación ficticia de más de 32 caracteres; solo existe en las pruebas y nunca es un secreto real.
export const ENTORNO_REVOCACION = Object.freeze({ REVOCACION_CLAVE: 'clave-ficticia-de-revocacion-solo-para-pruebas-0123456789' });

// Crea una lectura doble del hash vigente a partir de las cuentas en memoria; devuelve null si la cuenta no existe.
export const leerHashDoble = (cuentas) => async (id) => cuentas.find((c) => c.id_usuario === id)?.password_hash ?? null;

// Consulta doble que nunca encuentra cierres; sirve a las pruebas que no cierran sesiones.
export const sinCierresDoble = async () => false;

// Consulta doble de cierres sobre las auditorías en memoria, con la misma semántica que el repositorio real (titular, jti, acción, entidad y fecha >= desde).
export const buscarCierresDoble = (auditorias) => async ({ idUsuario, jti, desde }) => auditorias.some((a) => a.id_usuario === idUsuario && a.accion === 'sesion_cerrada' && a.entidad === 'sesiones' && a.detalle?.jti === jti && a.fecha >= desde);
