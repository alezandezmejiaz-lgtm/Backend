// ============================================================================================================================
// MODO PRUEBAS AISLADAS (TSK-092): NO ES EL SERVIDOR REAL. La edad NO se verifica realmente (DP-17 / RF-264 pendientes).
// Autorizado por el propietario el 2026-12-18 SOLO para pruebas aisladas con datos ficticios. Los pedidos reales siguen bloqueados en scripts/servidorCatalogo.js.
// Se niega a arrancar salvo que se cumpla TODO: PRUEBAS_AISLADAS=SI_SOLO_DATOS_FICTICIOS, destino MySQL 127.0.0.1:3307 y base licoreria_junin_currinchero_v32,
// NODE_ENV exactamente pruebas-aisladas (ausente, vacío, production o cualquier variante se rechazan) y escucha exclusivamente en 127.0.0.1.
// Las mismas guardas se vuelven a exigir dentro de arrancarServidor al aceptar la fábrica del verificador. La clave de MySQL se pide por teclado, como en el launcher real.
// Solo aprueba la edad de cuentas @example.test cuyo id figure en EDAD_DOBLE_IDS_USUARIO, y solo en los momentos «registro» y «confirmacion».
// ============================================================================================================================

// Arranque comun, direccion de escucha local y destino EFECTIVO de la conexion (en la copia aislada su puerto es 3307; en este repositorio es 3306 y el launcher se niega).
import { arrancarServidor, ESCUCHA_LOCAL, obtenerDestinoPrevio } from './arranqueServidor.js';
// Guardas de arranque y doble ficticio de edad, exclusivos de este modo.
import { AVISO_MODO_PRUEBAS, comprobarCondicionesArranque, crearVerificadorEdadDoble, leerIdsAutorizados } from './pruebasAisladas.js';

// Evalúa TODAS las condiciones antes de pedir la clave o abrir ninguna conexión.
const condiciones = comprobarCondicionesArranque({ entorno: process.env, destino: obtenerDestinoPrevio(), escucha: ESCUCHA_LOCAL });
// Si falta cualquiera, se niega a arrancar.
if (!condiciones.permitido) {
  // Informa de cada condición incumplida con mensajes fijos, sin valores del entorno.
  console.log('MODO PRUEBAS AISLADAS: arranque RECHAZADO.');
  // Una línea por motivo.
  for (const mensaje of condiciones.mensajes) console.log(`- ${mensaje}`);
  // Termina con error sin pedir la clave.
  process.exit(1);
}

// Aviso visible antes de pedir la clave.
console.log(AVISO_MODO_PRUEBAS);
// Identificadores autorizados, leídos una sola vez; sin la variable no se aprueba a nadie.
const idsAutorizados = leerIdsAutorizados(process.env);
// Informa cuántas cuentas ficticias quedan autorizadas, sin mostrar sus ids.
console.log(`Cuentas ficticias autorizadas para el doble de edad: ${idsAutorizados.size}.`);

// Arranca con la fabrica del doble: lee el correo de la cuenta con el modelo ya definido por la composicion.
await arrancarServidor({
  // Carpeta de evidencias propia del modo aislado.
  nombreLog: 'TSK-092',
  // Rótulo visible en el mensaje de escucha.
  rotulo: 'PRUEBAS AISLADAS',
  // Repite el aviso junto a la confirmación de escucha.
  avisoFinal: AVISO_MODO_PRUEBAS,
  // Fabrica del verificador: recibe el modelo de usuarios y solo consulta la columna correo de la cuenta evaluada.
  crearVerificadorEdad: ({ usuarioModel }) => crearVerificadorEdadDoble({
    // Lista explícita de cuentas ficticias.
    idsAutorizados,
    // Lectura mínima del correo, sin transacción ni otras columnas.
    obtenerCorreo: async (idUsuario) => (await usuarioModel.findOne({ attributes: ['correo'], where: { id_usuario: idUsuario }, raw: true, logging: false }))?.correo ?? null
  })
});
