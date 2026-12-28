const METODOS_ESCRITURA = Object.freeze(new Set(['POST', 'PUT', 'PATCH', 'DELETE']));

export const REGLAS_CAMBIO = Object.freeze([
  { recurso: 'catalogo', metodos: ['POST', 'PUT', 'PATCH', 'DELETE'], ruta: /^\/api\/admin\/categorias(\/[^/]+)?\/?$/i },
  { recurso: 'catalogo', metodos: ['POST', 'PUT', 'PATCH', 'DELETE'], ruta: /^\/api\/admin\/productos(\/[^/]+)?\/?$/i },
  { recurso: 'catalogo', metodos: ['PUT', 'POST', 'PATCH'], ruta: /^\/api\/admin\/productos-destacados\/?$/i },
  { recurso: 'catalogo', metodos: ['POST', 'PUT', 'PATCH', 'DELETE'], ruta: /^\/api\/admin\/inventario(\/[^/]+){1,2}\/?$/i },
  { recurso: 'catalogo', metodos: ['POST'], ruta: /^\/api\/pedidos\/?$/i },
  { recurso: 'catalogo', metodos: ['POST'], ruta: /^\/api\/pedidos\/[^/]+\/cancelacion\/?$/i },
  { recurso: 'catalogo', metodos: ['POST'], ruta: /^\/api\/admin\/pedidos\/[^/]+\/(confirmacion|cancelacion|entrega)\/?$/i },
  { recurso: 'catalogo', metodos: ['POST'], ruta: /^\/api\/admin\/pagos\/[^/]+\/(aprobacion|rechazo)\/?$/i },
  { recurso: 'catalogo', metodos: ['POST'], ruta: /^\/api\/admin\/ventas(\/[^/]+\/anulacion)?\/?$/i },
  { recurso: 'negocio', metodos: ['PATCH', 'PUT', 'POST'], ruta: /^\/api\/admin\/configuracion\/?$/i }
]);

export function recursosAfectados(metodo, ruta, reglas = REGLAS_CAMBIO) {
  if (typeof metodo !== 'string' || typeof ruta !== 'string' || !METODOS_ESCRITURA.has(metodo)) return [];
  return [...new Set(reglas.filter((regla) => regla.metodos.includes(metodo) && regla.ruta.test(ruta)).map((regla) => regla.recurso))];
}

export function crearPublicadorCambios({ eventos, reglas = REGLAS_CAMBIO } = {}) {
  if (typeof eventos?.publicar !== 'function') throw new TypeError('Emisor de eventos no disponible.');
  return function publicarCambios(req, res, next) {
    const recursos = recursosAfectados(req.method, req.path, reglas);
    if (recursos.length > 0) {
      res.once('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 400) {
          for (const recurso of recursos) {
            try {
              eventos.publicar(recurso);
            } catch {
              return;
            }
          }
        }
      });
    }
    next();
  };
}
