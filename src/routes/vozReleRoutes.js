export function registrarConexionVoz({ app, controlador }) {
  const escucharOriginal = app.listen;
  app.listen = function escucharConVoz(...argumentos) {
    const servidor = escucharOriginal.apply(this, argumentos);
    servidor.on('upgrade', (req, socket, head) => { controlador.alActualizar(req, socket, head).catch(() => socket.destroy()); });
    servidor.once('close', () => { controlador.detener().catch(() => {}); });
    return servidor;
  };
}
