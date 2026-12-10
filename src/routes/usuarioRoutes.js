// TSK-077. Declara las rutas de registro y sesion de Usuario.
export function registrarRutasUsuario({ app, express, controlador }) {
  // Cuerpo pequeno para registro e inicio de sesion.
  const corto = express.json({ limit: '4kb' });
  // Registro publico.
  app.post('/api/usuarios/registro', corto, controlador.registrar);
  // Inicio de sesion.
  app.post('/api/usuarios/sesion', corto, controlador.iniciarSesion);
  // Cierre de sesion.
  app.delete('/api/usuarios/sesion', controlador.cerrarSesion);
  // Perfil protegido; el servicio autoriza.
  app.get('/api/usuarios/perfil', controlador.perfil);
}
