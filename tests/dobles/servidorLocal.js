// Ayudante de pruebas HTTP: abre la aplicación en un puerto efímero del bucle local evitando los puertos que fetch (undici) bloquea con «bad port».
// Sin él, un puerto efímero que coincida con uno de la lista de la especificación Fetch hace fallar la prueba de forma intermitente.

// Puertos bloqueados por la especificación Fetch (lista «bad ports»).
const PUERTOS_BLOQUEADOS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

// Abre el servidor en un puerto efímero permitido y lo cierra al terminar la prueba.
export async function abrirServidorLocal(app, t) {
  // Reintenta hasta 50 veces si el sistema asigna un puerto bloqueado.
  for (let intento = 0; intento < 50; intento += 1) {
    // Abre un puerto efímero en el bucle local.
    const servidor = app.listen(0, '127.0.0.1');
    // Espera la escucha.
    await new Promise((resolver) => servidor.once('listening', resolver));
    // Un puerto permitido se entrega y se cierra al terminar la prueba.
    if (!PUERTOS_BLOQUEADOS.has(servidor.address().port)) {
      // Cierra el servidor al terminar.
      t.after(() => servidor.close());
      // Entrega el servidor listo.
      return servidor;
    }
    // Un puerto bloqueado se descarta y se vuelve a intentar.
    await new Promise((resolver) => servidor.close(resolver));
  }
  // Tras 50 intentos fallidos la prueba no puede continuar.
  throw new Error('No se obtuvo un puerto efímero permitido.');
}
