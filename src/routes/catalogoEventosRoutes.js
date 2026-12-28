export function registrarRutasCatalogoEventos({ app, controlador, eventos }) {
  app.get('/api/catalogo/eventos', controlador.abrir);
  const escucharOriginal = app.listen;
  app.listen = function escucharConEventos(...argumentos) {
    const servidor = escucharOriginal.apply(this, argumentos);
    const cerrarOriginal = servidor.close;
    servidor.close = function cerrarConEventos(...cierre) {
      eventos.cerrar();
      return cerrarOriginal.apply(this, cierre);
    };
    servidor.once('close', () => eventos.cerrar());
    return servidor;
  };
}
