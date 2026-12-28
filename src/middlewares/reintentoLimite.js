export const REINTENTO_VOLUMEN_SEGUNDOS = 60;

export const REINTENTO_AUTENTICACION_SEGUNDOS = 900;

const RUTAS_AUTENTICACION = Object.freeze([
  ['POST', /^\/api\/usuarios\/(?:sesion|registro|restablecimiento|recuperacion\/solicitud)\/?$/i],
  ['POST', /^\/api\/admin\/sesion\/?$/i],
  ['POST', /^\/api\/admin\/cuentas\/[^/]+\/codigo-restablecimiento\/?$/i]
]);

export const esRutaAutenticacion = (metodo, ruta) => typeof ruta === 'string' && RUTAS_AUTENTICACION.some(([permitido, patron]) => permitido === metodo && patron.test(ruta));

export function declararReintentoPorVolumen(res) {
  res.set('Retry-After', String(REINTENTO_VOLUMEN_SEGUNDOS));
}

export function exigirReintentoEnAutenticacion(req, res, next) {
  if (esRutaAutenticacion(req.method, req.path)) {
    const estado = res.status;
    res.status = function fijarEstado(codigo) {
      if (codigo === 429 && !res.hasHeader('Retry-After')) res.set('Retry-After', String(REINTENTO_AUTENTICACION_SEGUNDOS));
      return estado.call(this, codigo);
    };
  }
  next();
}
