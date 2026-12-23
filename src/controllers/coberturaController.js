export function crearCoberturaController({ validacion }) {
  const validar = (req, res) => {
    try {
      res.status(200).json(validacion.validar(req.body));
    } catch (error) {
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      res.status(error?.estado ?? 503).json({ error: error?.estado ? error.codigo : 'no_disponible' });
    }
  };
  return Object.freeze({ validar });
}
