import 'dotenv/config';
import { createApp } from './createApp.js';
import { createServices } from './services/index.js';

const app = createApp(createServices());

export default app;
