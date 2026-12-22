// TSK-077. Declara las rutas de registro y sesion de Usuario.
export function registrarRutasUsuario({ app, express, controlador }) {
  // Cuerpo pequeno para registro e inicio de sesion.
  const corto = express.json({ limit: '4kb' });
  // Registro publico.
  app.post('/api/usuarios/registro', corto, controlador.registrar);
  // TSK-118 (OP8): canje publico del codigo de restablecimiento; solo se registra si el controlador lo ofrece. Hereda el CORS, el limite de volumen y el cuerpo de 4 kb de /api/usuarios.
  if (typeof controlador.restablecer === 'function') app.post('/api/usuarios/restablecimiento', corto, controlador.restablecer);
  if (typeof controlador.cambiarContrasena === 'function') {
    app.put('/api/usuarios/contrasena', controlador.autenticarUsuario, corto, controlador.cambiarContrasena);
    app.patch('/api/usuarios/perfil', controlador.autenticarUsuario, corto, controlador.actualizarPerfil);
  }
  // Inicio de sesion.
  app.post('/api/usuarios/sesion', corto, controlador.iniciarSesion);
  // Cierre de sesion.
  app.delete('/api/usuarios/sesion', controlador.cerrarSesion);
  // Perfil protegido; el servicio autoriza.
  app.get('/api/usuarios/perfil', controlador.perfil);
}
