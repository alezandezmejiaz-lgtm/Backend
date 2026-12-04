// RF-131 a RF-135. Los tipos `venta` y `reversion` quedan reservados a las operaciones comerciales.
import { validationError } from '../utils/errors.js';
import { integer, MAX_INT, objectWith, oneOf, optionalText, pagination } from './common.js';

export function movement(body) {
  const input = objectWith(body, ['tipo', 'cantidad', 'motivo']);
  const tipo = oneOf(input.tipo, 'tipo', ['entrada', 'salida', 'ajuste']);

  // En un ajuste la cantidad lleva signo; en entradas y salidas siempre es positiva.
  const cantidad = integer(input.cantidad, 'cantidad', { min: tipo === 'ajuste' ? -MAX_INT : 1 });
  if (cantidad === 0) throw validationError('cantidad', 'La cantidad no puede ser cero.');

  const motivo = input.motivo === undefined ? null : optionalText(input.motivo, 'motivo', { max: 255 });
  if (tipo === 'ajuste' && !motivo) throw validationError('motivo', 'El motivo del ajuste es obligatorio.');

  return { tipo, cantidad, motivo };
}

export function minimumStock(body) {
  const input = objectWith(body, ['stockMinimo']);
  return integer(input.stockMinimo, 'stockMinimo');
}

export function inventoryFilters(query) {
  objectWith({ ...query }, ['estado', 'pagina', 'limite']);
  const filters = pagination(query);
  if (query.estado !== undefined) filters.estado = oneOf(query.estado, 'estado', ['bajo', 'agotado']);
  return filters;
}
