// TSK-045 (M2a). Reloj simulado: permite avanzar el tiempo a voluntad, sin esperas ni temporizadores reales.

// Crea un reloj independiente para cada prueba.
export function crearRelojDoble() {
  // Instante actual simulado, en milisegundos.
  let instante = 0;
  // Acciones programadas que todavía no se ejecutaron ni anularon.
  const tareas = new Set();

  // Devuelve las operaciones que usan el limitador, la guarda y el servicio.
  return {
    // Entrega el instante simulado como reloj monotónico.
    ahora: () => instante,
    // Registra una acción diferida y devuelve su función de anulación.
    programar: (accion, demora) => {
      // Describe la acción y el instante en que vence.
      const tarea = { accion, vence: instante + demora };
      // La añade a las pendientes.
      tareas.add(tarea);
      // Permite retirarla antes de que venza.
      return () => tareas.delete(tarea);
    },
    // Adelanta el tiempo y ejecuta las acciones que hayan vencido.
    avanzar: (milisegundos) => {
      // Mueve el instante simulado.
      instante += milisegundos;
      // Recorre una copia porque las acciones pueden modificar el conjunto.
      for (const tarea of [...tareas]) {
        // Ejecuta únicamente las vencidas que sigan pendientes.
        if (tarea.vence <= instante && tareas.delete(tarea)) tarea.accion();
      }
    },
    // Adelanta el tiempo sin ejecutar acciones, para simular un temporizador atrasado.
    adelantarSinEjecutar: (milisegundos) => { instante += milisegundos; },
    // Informa cuántas acciones siguen programadas.
    pendientes: () => tareas.size
  };
}
