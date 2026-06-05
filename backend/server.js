const express = require('express');
const path = require('path');
const cors = require('cors');
require('dotenv').config();

const { registerIntegrations } = require('./integrations');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '12mb' }));

app.use(express.static(path.join(__dirname, '../frontend')));

app.get('/api/status', (req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
    integrations: {
      github: true,
      vercel: true,
      render: true
    }
  });
});

registerIntegrations(app);

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/index.html'));
});

app.listen(PORT, () => {
  console.log(`=========================================`);
  console.log(`  CodeSync IDE Server running on port ${PORT}`);
  console.log(`  Local Access: http://localhost:${PORT}`);
  console.log(`  Deploy: GitHub · Vercel · Render`);
  console.log(`=========================================`);
});
