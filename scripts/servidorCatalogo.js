// API local de laboratorio sobre MySQL: catalogo publico (excepcion #355) y panel administrativo autenticado.
// Solo escucha en el bucle local; no es apta para produccion.
// TSK-092: el arranque comun vive ahora en scripts/arranqueServidor.js, sin cambios de comportamiento.
// ESTE launcher es el REAL: NO inyecta ningun verificador de edad, asi que todo pedido real queda bloqueado con 422 edad_no_verificada (RF-264, DP-17 pendientes).
// No importa nada del modo de pruebas aisladas ni existe forma de activarlo desde aqui.

// Arranque comun: pide la clave por teclado, comprueba MySQL, compone la aplicacion y escucha en 127.0.0.1.
import { arrancarServidor } from './arranqueServidor.js';

// Arranca sin ninguna fabrica de verificador de edad: la composicion real queda sin verificador y los pedidos siguen bloqueados.
await arrancarServidor();
