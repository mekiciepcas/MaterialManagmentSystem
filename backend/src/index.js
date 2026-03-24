require('dotenv').config();

const express = require('express');
const cors = require('cors');

const { pool } = require('./config/db');
const { authenticate } = require('./middleware/auth');
const projectsRouter = require('./routes/projects');
const deviceModelsRouter = require('./routes/deviceModels');
const devicesRouter = require('./routes/devices');
const partsRouter = require('./routes/parts');
const bomsRouter = require('./routes/boms');
const scanProductionRouter = require('./routes/scanProduction');
const authRouter = require('./routes/auth');

const app = express();

app.use(cors());
app.use(express.json());

app.get('/api', (req, res) => {
  res.json({
    status: 'ok',
    message: 'MMS API is running.',
    endpoints: {
      health: '/api/health',
      login: '/api/auth/login',
    },
  });
});

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch (err) {
    res.status(500).json({ status: 'error', db: 'disconnected' });
  }
});

app.use('/api/auth', authRouter);

app.use('/api/projects', authenticate, projectsRouter);
app.use('/api/device-models', authenticate, deviceModelsRouter);
app.use('/api/devices', authenticate, devicesRouter);
app.use('/api/parts', authenticate, partsRouter);
app.use('/api/boms', authenticate, bomsRouter);
app.use('/api/scan/production', authenticate, scanProductionRouter);

const PORT = process.env.PORT || 4000;

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`API server listening on port ${PORT}`);
});

