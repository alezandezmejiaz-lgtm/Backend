// RNF de privacidad: las respuestas con datos personales o protegidos no se almacenan en caché.
export function noStore(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}
