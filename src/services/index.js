// Ensambla los servicios con los repositorios Sequelize.
import { loadAuthConfig } from '../config/auth.js';
import { sequelize } from '../models/index.js';
import auditorias from '../repositories/auditoriaRepository.js';
import categorias from '../repositories/categoriaRepository.js';
import inventarios from '../repositories/inventarioRepository.js';
import permisos from '../repositories/permisoRepository.js';
import productos from '../repositories/productoRepository.js';
import sesiones from '../repositories/sesionRepository.js';
import usuarios from '../repositories/usuarioRepository.js';
import { createAuthService } from './authService.js';
import { createCategoriaService } from './categoriaService.js';
import { createInventarioService } from './inventarioService.js';
import { createPermisoService } from './permisoService.js';
import { createProductoService } from './productoService.js';
import { createUsuarioService } from './usuarioService.js';

export function createServices({
  config = loadAuthConfig(),
  runInTransaction = (work) => sequelize.transaction(work)
} = {}) {
  return {
    authService: createAuthService({ usuarios, sesiones, auditorias, runInTransaction, config }),
    permisoService: createPermisoService({ permisos }),
    usuarioService: createUsuarioService({ usuarios, sesiones, auditorias, runInTransaction }),
    categoriaService: createCategoriaService({ categorias, auditorias, runInTransaction }),
    productoService: createProductoService({
      productos,
      categorias,
      inventarios,
      auditorias,
      runInTransaction
    }),
    inventarioService: createInventarioService({ inventarios, auditorias, runInTransaction })
  };
}
