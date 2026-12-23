import { ErrorConfiguracionRepository } from '../../src/repositories/configuracionRepository.js';
import { crearAlmacenCuentasAdmin } from './cuentasAdminDobles.js';

export function crearAlmacenConfiguracion({ cuentas, permisos, rolPermisos, auditorias, filas, fallos = {} }) {
  const base = crearAlmacenCuentasAdmin({ cuentas, permisos, rolPermisos, auditorias, fallos });
  const contadores = { lecturas: 0, bloqueos: 0, escrituras: 0 };

  const primera = () => [...filas].sort((a, b) => Number(a.id_configuracion) - Number(b.id_configuracion))[0];
  const proyectar = (f) => (f === undefined ? null : {
    id_configuracion: f.id_configuracion,
    nombre_comercial: f.nombre_comercial,
    direccion: f.direccion,
    telefono: f.telefono,
    horarios_json: f.horarios_json,
    modalidades_json: f.modalidades_json,
    metodos_pago_json: f.metodos_pago_json,
    stock_minimo_default: f.stock_minimo_default,
    datos_bancarios_configurado: f.datos_bancarios_json !== null && f.datos_bancarios_json !== undefined,
    updated_at: f.updated_at ?? null
  });

  const repositorio = {
    async leerConfiguracion() {
      contadores.lecturas += 1;
      if (fallos.lecturaConfiguracion) throw new ErrorConfiguracionRepository('consulta_fallida');
      return proyectar(primera());
    },
    async leerConfiguracionBloqueada() {
      contadores.bloqueos += 1;
      if (fallos.interbloqueos > 0) {
        fallos.interbloqueos -= 1;
        throw new ErrorConfiguracionRepository('interbloqueo');
      }
      if (fallos.lecturaConfiguracion) throw new ErrorConfiguracionRepository('consulta_fallida');
      return proyectar(primera());
    },
    async actualizarConfiguracion({ idConfiguracion, valores, fecha }, t) {
      if (fallos.escritura) throw new ErrorConfiguracionRepository('escritura_fallida');
      if (fallos.sinFilasAfectadas) return 0;
      const f = filas.find((x) => x.id_configuracion === idConfiguracion);
      if (f === undefined) return 0;
      const previo = { ...f };
      Object.assign(f, valores, { updated_at: fecha });
      contadores.escrituras += 1;
      t.deshacer.push(() => Object.assign(f, previo));
      return 1;
    }
  };

  return { ...base, repositorio, contadores, filas };
}
