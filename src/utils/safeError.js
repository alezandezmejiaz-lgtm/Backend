// RNF-018: para los registros solo se conservan el tipo y el código técnico del error.
// `message`, `stack`, `sql` y demás propiedades pueden revelar usuarios, hosts o datos personales.
const NAME = /^[A-Za-z]{1,60}$/;
const CODE = /^[A-Z][A-Z0-9_]{1,59}$/;

export function describeError(error) {
  const name = typeof error?.name === 'string' && NAME.test(error.name) ? error.name : 'Error';
  const code = [error?.parent?.code, error?.code].find((value) => typeof value === 'string' && CODE.test(value));
  return code ? `${name} (${code})` : name;
}
