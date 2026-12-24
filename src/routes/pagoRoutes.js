export function registrarRutasPago({ app, controlador }) {
  app.get('/api/pagos/banca-movil/datos', controlador.exigirUsuario, controlador.datosBancarios);
}
