
import 'dotenv/config';
import app from './app.js';
import { isProvisionalRevocationAllowed, loadAuthConfig } from './config/auth.js';
import sequelize from './config/database.js';
import { describeError } from './utils/safeError.js';

const PORT = Number(process.env.PORT) || 3000;

async function iniciarServidor() {
  try {
    await sequelize.authenticate();
    console.log('Conexion MySQL exitosa');
    if (!isProvisionalRevocationAllowed()) {
      console.warn('Autenticacion deshabilitada: requiere NODE_ENV test o development y DB_HOST local.');
    } else if (!loadAuthConfig().secret) {
      console.warn('Autenticacion deshabilitada: defina JWT_SECRET (minimo 32 bytes).');
    }

    app.listen(PORT, async (error) => {
      if (error) {
        console.error('Error al iniciar el servidor:', describeError(error));
        process.exitCode = 1;
        await sequelize.close();
        return;
      }
      console.log(`Servidor ejecutandose en http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('Error al iniciar el servidor:', describeError(error));
    process.exitCode = 1;
  }
}

iniciarServidor();
