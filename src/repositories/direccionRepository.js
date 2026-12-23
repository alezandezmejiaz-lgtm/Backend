import { esIdentificadorValido } from '../utils/identificador.js';

const aTexto = (valor) => (valor === null || valor === undefined ? null : String(valor));

export function crearDireccionRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de direcciones incompletas.');

  async function leerCoordenadas(idDireccion, idUsuario) {
    if (!esIdentificadorValido(idDireccion) || !esIdentificadorValido(idUsuario)) throw new TypeError('Identificador de dirección no válido.');
    const filas = await sequelize.query('SELECT d.latitud, d.longitud FROM direcciones d WHERE d.id_direccion = CAST($idDireccion AS SIGNED) AND d.id_usuario = CAST($idUsuario AS SIGNED) LIMIT 1', { bind: { idDireccion, idUsuario }, type: 'SELECT', logging: false });
    return filas[0] === undefined ? null : { latitud: aTexto(filas[0].latitud), longitud: aTexto(filas[0].longitud) };
  }

  return Object.freeze({ leerCoordenadas });
}
