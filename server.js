const express = require('express');
const path = require('path');

const app = express();
app.use(express.static(__dirname));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let clients = [];
const seenMessageIds = new Set(); // Deduplicate retries via Kick-Event-Message-Id

// 1. OBS Browser Source connects here to receive real-time alerts
app.get('/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  clients.push(res);
  req.on('close', () => {
    clients = clients.filter((c) => c !== res);
  });
});

function broadcast(payload) {
  const data = `data: ${JSON.stringify(payload)}\n\n`;
  clients.forEach((client) => client.write(data));
}

// 2. Public webhook endpoint that Kick posts to
app.post('/webhook', (req, res) => {
  const eventType = req.header('Kick-Event-Type');
  const messageId = req.header('Kick-Event-Message-Id');

  // Avoid duplicate alerts if Kick retries the same delivery
  if (messageId) {
    if (seenMessageIds.has(messageId)) return res.sendStatus(200);
    seenMessageIds.add(messageId);
  }

  if (eventType === 'channel.followed') {
    const username = req.body?.follower?.username || 'Someone';
    broadcast({ type: 'follow', username });
  }

  res.sendStatus(200);
});

// 3. Manual test trigger: curl -X POST http://localhost:3000/test
app.post('/test', (req, res) => {
  const username = req.body?.username || 'TestFollower';
  broadcast({ type: 'follow', username });
  res.json({ ok: true, username });
});

// Serve alert overlay directly at /alert
app.get('/alert', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'alert.html'));
});



const crypto = require('crypto');

const CLIENT_ID = '01MAF6H9E798F599ZBNPSM5MK6';
const CLIENT_SECRET = '9478ba41cd974c936c5d263f798415b57ec903dd03bb636a181d4158a22def92';
const REDIRECT_URI = 'https://arab-rejected-tub-learning.trycloudflare.com/callback';

// Simple in-memory PKCE verifier for the one-time login
let codeVerifier = '';

function base64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Step A: Visit this URL in your browser to authorize
app.get('/auth', (req, res) => {
  codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());
  const state = base64Url(crypto.randomBytes(16));

  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    state,
    scope: 'user:read events:subscribe',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  res.redirect(`https://id.kick.com/oauth/authorize?${params.toString()}`);
});

// Step B: Kick redirects back here -> exchange code for token -> subscribe to follows
app.get('/callback', async (req, res) => {
  const { code } = req.query;
  if (!code) return res.status(400).send('Missing ?code=');

  try {
    // 1. Exchange authorization code for access token
    const tokenRes = await fetch('https://id.kick.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: REDIRECT_URI,
        code_verifier: codeVerifier,
        code,
      }),
    });

    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) {
      return res.status(400).json({ error: 'Token exchange failed', tokenData });
    }

    const accessToken = tokenData.access_token;

    // 2. Get your broadcaster_user_id
    const userRes = await fetch('https://api.kick.com/public/v1/users', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const userData = await userRes.json();
    const broadcasterUserId = userData?.data?.[0]?.user_id;

    // 3. Subscribe to channel.followed events
    const subRes = await fetch('https://api.kick.com/public/v1/events/subscriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        broadcaster_user_id: broadcasterUserId,
        events: [{ name: 'channel.followed', version: 1 }],
        method: 'webhook',
      }),
    });

    const subData = await subRes.json();
    console.log('Subscription result:', subData);
    res.json({ ok: true, broadcasterUserId, subscription: subData });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error completing OAuth/subscription');
  }
});


app.listen(3000, () => {
  console.log('Local alert server running at http://localhost:3000/alert');
});
