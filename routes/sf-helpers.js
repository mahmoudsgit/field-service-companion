const axios = require('axios');

// Cache token in module scope
let _token = null;
let _instanceUrl = null;
let _tokenExpiry = null;
let _userId = null;

async function getAuth() {
  // Direct token mode (simpler, good for testing)
  if (process.env.SF_ACCESS_TOKEN && process.env.SF_INSTANCE_URL) {
    return {
      token: process.env.SF_ACCESS_TOKEN,
      instanceUrl: process.env.SF_INSTANCE_URL,
    };
  }

  // Use cached token if still valid (refresh 10 min before expiry)
  if (_token && _tokenExpiry && Date.now() < _tokenExpiry - 600_000) {
    return { token: _token, instanceUrl: _instanceUrl };
  }

  // SOAP username/password + security token login (no Connected App required)
  const required = ['SALESFORCE_USERNAME', 'SALESFORCE_PASSWORD'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) {
    throw new Error(`Missing Salesforce env vars: ${missing.join(', ')}`);
  }

  const loginUrl = process.env.SALESFORCE_LOGIN_URL || 'https://login.salesforce.com';
  const username = process.env.SALESFORCE_USERNAME;
  // Security token is appended directly to the password
  const password = process.env.SALESFORCE_PASSWORD + (process.env.SALESFORCE_SECURITY_TOKEN || '');

  const soapBody = `<?xml version="1.0" encoding="utf-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"
                  xmlns:urn="urn:partner.soap.sforce.com">
  <soapenv:Body>
    <urn:login>
      <urn:username>${username}</urn:username>
      <urn:password>${password}</urn:password>
    </urn:login>
  </soapenv:Body>
</soapenv:Envelope>`;

  const response = await axios.post(`${loginUrl}/services/Soap/u/59.0`, soapBody, {
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      SOAPAction: 'login',
    },
  });

  const xml = response.data;
  const sessionIdMatch = xml.match(/<sessionId>([^<]+)<\/sessionId>/);
  const serverUrlMatch = xml.match(/<serverUrl>([^<]+)<\/serverUrl>/);
  const userIdMatch = xml.match(/<userId>([^<]+)<\/userId>/);

  if (!sessionIdMatch || !serverUrlMatch) {
    const faultMatch = xml.match(/<faultstring>([^<]+)<\/faultstring>/);
    throw new Error(faultMatch ? faultMatch[1] : 'Salesforce login failed — unexpected response');
  }

  _token = sessionIdMatch[1];
  // Derive the instance URL from the SOAP server URL by stripping the service path
  const rawServerUrl = serverUrlMatch[1];
  _instanceUrl = rawServerUrl.replace(/\/services\/Soap\/u\/.*$/, '');
  _userId = userIdMatch ? userIdMatch[1] : null;
  _tokenExpiry = Date.now() + 2 * 60 * 60 * 1000;

  console.log('[Auth] SOAP login successful');
  console.log('[Auth] Raw serverUrl from SOAP:', rawServerUrl);
  console.log('[Auth] Derived instanceUrl:', _instanceUrl);
  console.log('[Auth] User ID:', _userId);

  return { token: _token, instanceUrl: _instanceUrl };
}

async function sfRequest(method, path, data = null) {
  const { token, instanceUrl } = await getAuth();
  const url = `${instanceUrl}/services/data/v59.0${path}`;
  console.log(`[SF API] ${method} ${url}`);
  const config = {
    method,
    url,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  };
  if (data) config.data = data;
  try {
    const response = await axios(config);
    return response.data;
  } catch (err) {
    console.error(`[SF API] FAILED ${method} ${url} — ${err.response?.status || err.message}`);
    if (err.response?.data) {
      console.error('[SF API] Error body:', JSON.stringify(err.response.data, null, 2).substring(0, 1000));
    }
    throw err;
  }
}

function getUserId() {
  return _userId;
}

module.exports = { getAuth, sfRequest, getUserId };
