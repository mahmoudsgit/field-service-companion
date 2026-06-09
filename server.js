// Field Service Companion — Express Server (auto-deploy test)
require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const session = require('express-session');
const crypto = require('crypto');

const salesforceRoutes = require('./routes/salesforce');
const claudeRoutes = require('./routes/claude');
const jobsRoutes = require('./routes/jobs');
const visitsRoutes = require('./routes/visits');
const returnOrderRoutes = require('./routes/returnorders');
const expensesRoutes = require('./routes/expenses');
const formsRoutes = require('./routes/forms');
const tollsRoutes = require('./routes/tolls');
const schedulerRoutes = require('./routes/scheduler');
const partsOrdersRoutes = require('./routes/partsorders');

const app = express();
const PORT = process.env.PORT || 3001;


// Trust Railway's proxy so secure cookies work behind HTTPS termination
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// Session setup (must come after trust proxy)
app.use(session({
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
  },
}));

// --- Login page HTML (served by backend, no React needed) ---
const LOGIN_PAGE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no">
<meta name="theme-color" content="#0f1419">
<title>Field Service Companion</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;700&family=DM+Sans:wght@400;500;600&display=swap" rel="stylesheet">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: 'DM Sans', sans-serif;
    background: #0f1419;
    color: #e8edf4;
    height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .container {
    width: 100%;
    max-width: 320px;
    padding: 0 24px;
  }
  .title {
    text-align: center;
    margin-bottom: 32px;
  }
  .title h1 {
    font-family: 'JetBrains Mono', monospace;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 2px;
    color: #e8edf4;
  }
  .title p {
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    letter-spacing: 3px;
    color: #6b7a8d;
    margin-top: 4px;
  }
  form { display: flex; flex-direction: column; gap: 16px; }
  input[type="password"] {
    width: 100%;
    padding: 14px 16px;
    border-radius: 8px;
    border: 1px solid #2a3441;
    background: #1a2332;
    color: #e8edf4;
    font-family: 'JetBrains Mono', monospace;
    font-size: 14px;
    letter-spacing: 1px;
    outline: none;
    transition: border-color 0.2s;
  }
  input[type="password"]:focus {
    border-color: #4fd1c5;
    box-shadow: 0 0 0 1px #4fd1c5;
  }
  input[type="password"]::placeholder { color: #3d4f5f; }
  button {
    width: 100%;
    padding: 14px;
    border-radius: 8px;
    border: none;
    background: #4fd1c5;
    color: #0f1419;
    font-family: 'JetBrains Mono', monospace;
    font-weight: 700;
    font-size: 13px;
    letter-spacing: 2px;
    text-transform: uppercase;
    cursor: pointer;
    transition: background 0.2s;
    min-height: 48px;
  }
  button:hover { background: #68d9cf; }
  button:active { transform: scale(0.97); }
  .error {
    color: #f87171;
    font-size: 12px;
    text-align: center;
    font-family: 'JetBrains Mono', monospace;
  }
</style>
</head>
<body>
<div class="container">
  <div class="title">
    <h1>FIELD SERVICE</h1>
    <p>CYTOMETER COMPANION</p>
  </div>
  <form method="POST" action="/auth/login">
    <input type="password" name="password" placeholder="Enter password" autofocus required>
    %%ERROR%%
    <button type="submit">Login</button>
  </form>
</div>
</body>
</html>`;

// --- Auth middleware ---
function requireAuth(req, res, next) {
  const appPassword = process.env.APP_PASSWORD;

  // No password configured — allow everything
  if (!appPassword) return next();

  // Login routes are always accessible
  if (req.path === '/auth/login') return next();

  // Check session
  if (req.session && req.session.authenticated) return next();

  // Not authenticated — serve login page for browser requests, 401 for API
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  // Serve login HTML
  res.send(LOGIN_PAGE_HTML.replace('%%ERROR%%', ''));
}

// Health check (before auth — must always respond for Railway health checks)
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    env: {
      salesforce: !!(process.env.SALESFORCE_USERNAME && process.env.SALESFORCE_PASSWORD),
      claude: !!process.env.ANTHROPIC_API_KEY,
    },
  });
});

// Auth login POST handler (plain form submit, not JSON API)
app.post('/auth/login', express.urlencoded({ extended: false }), (req, res) => {
  const { password } = req.body;
  const appPassword = process.env.APP_PASSWORD;

  if (!appPassword || password === appPassword) {
    req.session.authenticated = true;
    return res.redirect('/');
  }

  // Wrong password — re-render login page with error
  res.send(LOGIN_PAGE_HTML.replace('%%ERROR%%', '<p class="error">Incorrect password</p>'));
});

// Auth logout
app.get('/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/');
  });
});

// Apply auth middleware to everything below
app.use(requireAuth);

// API Routes (now behind auth middleware)
app.use('/api/salesforce', salesforceRoutes);
app.use('/api/claude', claudeRoutes);
app.use('/api/jobs', jobsRoutes);
app.use('/api/visits', visitsRoutes);
console.log('[Routes] Registering /api/return-orders');
app.use('/api/return-orders', returnOrderRoutes);
app.use('/api/expenses', expensesRoutes);
app.use('/api/forms', formsRoutes);
app.use('/api/tolls', tollsRoutes);
app.use('/api/scheduler', schedulerRoutes);
app.use('/api/parts-orders', partsOrdersRoutes);

// Serve the built frontend whenever it exists — driven by the presence of the
// build output, NOT by NODE_ENV alone. The /api/health check passes regardless
// of NODE_ENV, so if a deployed container ever booted without NODE_ENV set,
// Railway would route traffic to it yet "Cannot GET /" the UI. Keying on the
// build's existence makes that impossible: a built/deployed server always serves
// the app, and local dev (no build present) stays API-only with Vite on :5174.
const DIST_DIR = path.join(__dirname, 'client', 'dist');
const DIST_INDEX = path.join(DIST_DIR, 'index.html');
const serveFrontend = process.env.NODE_ENV === 'production' || fs.existsSync(DIST_INDEX);

if (serveFrontend) {
  app.use(express.static(DIST_DIR));
  // Catch-all: serve index.html for non-API routes (SPA support).
  app.get('*', (req, res) => {
    // Never serve HTML for API routes — return 404 JSON instead.
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: `API route not found: ${req.method} ${req.path}` });
    }
    res.sendFile(DIST_INDEX);
  });
}

app.listen(PORT, async () => {
  console.log(`Field Service Companion running on port ${PORT}`);
  console.log(`  NODE_ENV: ${process.env.NODE_ENV || '(not set)'}`);
  console.log(`  APP_PASSWORD: ${process.env.APP_PASSWORD ? 'SET (' + process.env.APP_PASSWORD.length + ' chars)' : 'NOT SET — app is unprotected'}`);
  console.log(`  SESSION_SECRET: ${process.env.SESSION_SECRET ? 'SET' : 'NOT SET — using random (sessions reset on restart)'}`);
  const distIndex = path.join(__dirname, 'client', 'dist', 'index.html');
  if (fs.existsSync(distIndex)) {
    console.log(`  Frontend: FOUND client/dist/index.html — serving static frontend`);
  } else {
    console.warn(`  Frontend: WARNING — client/dist/index.html NOT FOUND. Run "npm run build" to build the frontend.`);
  }
  console.log(`  API:      http://localhost:${PORT}/api`);

  // Log all registered routes for debugging
  console.log('\n========== REGISTERED ROUTES ==========');
  function printRoutes(stack, prefix) {
    stack.forEach((layer) => {
      if (layer.route) {
        const methods = Object.keys(layer.route.methods).map(m => m.toUpperCase()).join(',');
        console.log(`  ${methods.padEnd(8)} ${prefix}${layer.route.path}`);
      } else if (layer.name === 'router' && layer.handle.stack) {
        const routerPath = layer.regexp.source
          .replace(/^\^/, '')
          .replace(/\\\//g, '/')
          .replace(/\/\?\(\?=\\\/\|\$\)/, '')
          .replace(/\(\?:\/\)\?\$$/, '');
        printRoutes(layer.handle.stack, routerPath);
      }
    });
  }
  printRoutes(app._router.stack, '');
  console.log('========================================\n');

  // Query and log Work Order child relationships + BtbWorkOrderNote__c fields
  try {
    const axios = require('axios');
    const sfFields = require('./config/salesforce-fields');
    const response = await axios.get(`http://localhost:${PORT}/api/salesforce/schema`);
    const schema = response.data;

    if (schema.workOrderChildRelationships) {
      const rels = schema.workOrderChildRelationships;
      console.log('\n========== WORK ORDER CHILD RELATIONSHIPS ==========');
      const candidates = rels.filter(r =>
        /note|comment|narrative|log|history|line/i.test(r.childSObject + (r.relationshipName || ''))
      );
      if (candidates.length) {
        console.log('--- LIKELY NOTES CHILD OBJECT CANDIDATES ---');
        candidates.forEach(r =>
          console.log(`  ${r.childSObject.padEnd(45)} | via field: ${r.field}  (relationship: ${r.relationshipName || 'n/a'})`)
        );
      }
      console.log('=====================================================\n');
    } else if (schema.workOrderError) {
      console.warn('[Schema] Could not load Work Order schema:', schema.workOrderError);
    }

    // Query and log all fields on the configured notes child object
    const notesObj = sfFields.workOrderNotes.objectName;
    if (notesObj) {
      try {
        const notesSchema = await axios.get(`http://localhost:${PORT}/api/salesforce/schema/object/${encodeURIComponent(notesObj)}`);
        const fields = notesSchema.data.fields || [];
        console.log(`\n========== ${notesObj} FIELDS ==========`);
        fields.forEach(f =>
          console.log(`  ${f.name.padEnd(45)} | ${f.type.padEnd(12)} | ${f.label}`)
        );
        console.log(`========================================\n`);
        console.log(`Current contentField: "${sfFields.workOrderNotes.contentField}" — verify it matches a field above.\n`);
      } catch (err) {
        console.warn(`[Schema] Could not query ${notesObj} fields:`, err.message);
      }
    }
  } catch (err) {
    console.warn('[Schema] Could not query schema on startup:', err.message);
  }

  // Log all ReturnOrder fields on startup to identify tracking number, RMA#, return type field names
  try {
    const { sfRequest: sfReq } = require('./routes/sf-helpers');
    const roDescribe = await sfReq('GET', '/sobjects/ReturnOrder/describe');
    const roFields = roDescribe.fields || [];
    console.log(`\n========== ReturnOrder FIELDS (${roFields.length}) ==========`);
    roFields.forEach(f =>
      console.log(`  ${f.name.padEnd(45)} | ${f.type.padEnd(12)} | ${f.label}`)
    );
    console.log('==============================================\n');
  } catch (err) {
    console.warn('[Schema] Could not query ReturnOrder fields on startup:', err.message);
  }
});
