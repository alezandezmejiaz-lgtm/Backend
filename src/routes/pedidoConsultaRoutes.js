// TSK-091 (4.2.2, consultas). Declara las rutas de consulta E2, E3, E6 y E7 (contrato 4.1.3 Rev. 4 §1.4 y §1.7). Solo GET: no leen cuerpo.
// CORS: las rutas /api/admin/* no lo declaran (AdminWeb usa ruta relativa y proxy de desarrollo, mismo origen); /api/pedidos lo recibe de la composición junto a E1.
export function registrarRutasPedidoConsulta({ app, controlador }) {
  // E2: lista de pedidos propios; se autoriza al Usuario antes de leer los parámetros.
  app.get('/api/pedidos', controlador.exigirUsuario, controlador.listarPropios);
  // E3: detalle de un pedido propio.
  app.get('/api/pedidos/:id', controlador.exigirUsuario, controlador.detallePropio);
  // E6: lista administrativa; se exige el rol Administrador y el permiso pedidos.consultar.
  app.get('/api/admin/pedidos', controlador.exigirConsultor, controlador.listarAdmin);
  // E7: detalle administrativo.
  app.get('/api/admin/pedidos/:id', controlador.exigirConsultor, controlador.detalleAdmin);
}
