const { app, BrowserWindow, session } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features', 'OutOfBlinkCors');
app.commandLine.appendSwitch('ignore-certificate-errors');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json'
};

let activeStreamReqs = new Set();

function killAllStreams() {
  for (const r of activeStreamReqs) {
    try { r.destroy(); } catch (_) {}
  }
  activeStreamReqs.clear();
}

function getDataFilePath() {
  return path.join(app.getPath('userData'), 'nafea-tv-data.json');
}

function readSavedState() {
  try {
    const p = getDataFilePath();
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  } catch (_) {}
  return '{}';
}

function writeSavedState(rawJson) {
  try {
    const p = getDataFilePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, rawJson, 'utf8');
  } catch (_) {}
}

function fetchUpstream(targetUrl, res, { isStream = false, rewriteM3u8 = false, port = 0, rangeHeader = null, redirects = 0 } = {}) {
  if (redirects > 6) {
    if (!res.headersSent) res.writeHead(502);
    return res.end('Too many redirects');
  }
  let parsed;
  try { parsed = new URL(targetUrl); } catch (_) {
    if (!res.headersSent) res.writeHead(400);
    return res.end('Invalid URL');
  }

  const reqHeaders = {
    'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20',
    'Accept': '*/*',
    'Accept-Encoding': 'identity',
    'Connection': 'close'
  };
  if (rangeHeader) reqHeaders['Range'] = rangeHeader;

  const client = parsed.protocol === 'https:' ? https : http;
  const req = client.get(parsed, {
    headers: reqHeaders,
    rejectUnauthorized: false,
    timeout: 20000
  }, (upRes) => {
    if ([301, 302, 303, 307, 308].includes(upRes.statusCode) && upRes.headers.location) {
      const nextUrl = new URL(upRes.headers.location, parsed).toString();
      upRes.resume();
      activeStreamReqs.delete(req);
      return fetchUpstream(nextUrl, res, { isStream, rewriteM3u8, port, rangeHeader, redirects: redirects + 1 });
    }

    const ct = (upRes.headers['content-type'] || '').toLowerCase();
    const isManifest = rewriteM3u8 && (ct.includes('mpegurl') || parsed.pathname.toLowerCase().endsWith('.m3u8'));

    if (isManifest) {
      let body = '';
      upRes.setEncoding('utf8');
      upRes.on('data', chunk => { body += chunk; });
      upRes.on('end', () => {
        activeStreamReqs.delete(req);
        const toProxy = (u) => {
          const abs = new URL(u, parsed).toString();
          const isSub = abs.toLowerCase().includes('.m3u8');
          return `http://127.0.0.1:${port}/${isSub ? 'hls' : 'seg'}?url=${encodeURIComponent(abs)}`;
        };
        const rewritten = body.split(/\r?\n/).map(line => {
          const trimmed = line.trim();
          if (!trimmed) return line;
          if (trimmed.startsWith('#')) {
            return line.replace(/URI="([^"]+)"/gi, (_, uri) => {
              try { return `URI="${toProxy(uri)}"`; } catch (_) { return `URI="${uri}"`; }
            });
          }
          try { return toProxy(trimmed); } catch (_) { return line; }
        }).join('\n');
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache'
        });
        res.end(rewritten);
      });
      return;
    }

    const outHeaders = {
      'Content-Type': upRes.headers['content-type'] || 'application/octet-stream',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-cache'
    };
    if (upRes.headers['content-length']) outHeaders['Content-Length'] = upRes.headers['content-length'];
    if (upRes.headers['content-range']) outHeaders['Content-Range'] = upRes.headers['content-range'];
    if (upRes.headers['accept-ranges']) outHeaders['Accept-Ranges'] = upRes.headers['accept-ranges'];

    res.writeHead(upRes.statusCode || 200, outHeaders);
    upRes.pipe(res);
    upRes.on('end', () => activeStreamReqs.delete(req));
  });

  if (isStream) activeStreamReqs.add(req);

  res.on('close', () => {
    activeStreamReqs.delete(req);
    try { req.destroy(); } catch (_) {}
  });

  req.on('error', (err) => {
    activeStreamReqs.delete(req);
    if (!res.headersSent) res.writeHead(502);
    res.end(err.message);
  });

  req.on('timeout', () => {
    activeStreamReqs.delete(req);
    try { req.destroy(); } catch (_) {}
    if (!res.headersSent) res.writeHead(504);
    res.end('Timeout');
  });
}

function startLocalServer() {
  return new Promise((resolve) => {
    let boundPort = 0;
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');

      if (u.pathname === '/state') {
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
          return res.end(readSavedState());
        }
        if (req.method === 'POST') {
          let body = '';
          req.on('data', chunk => { body += chunk; });
          req.on('end', () => {
            writeSavedState(body || '{}');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{"ok":true}');
          });
          return;
        }
      }

      if (u.pathname === '/stop') {
        killAllStreams();
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
        return res.end('ok');
      }

      if (u.pathname === '/api') {
        const target = u.searchParams.get('url');
        if (!target) { res.writeHead(400); return res.end('Missing url'); }
        return fetchUpstream(target, res, { isStream: false });
      }

      if (u.pathname === '/stream') {
        const target = u.searchParams.get('url');
        if (!target) { res.writeHead(400); return res.end('Missing url'); }
        killAllStreams();
        return fetchUpstream(target, res, { isStream: true, rangeHeader: req.headers['range'] || null });
      }

      if (u.pathname === '/hls') {
        const target = u.searchParams.get('url');
        if (!target) { res.writeHead(400); return res.end('Missing url'); }
        return fetchUpstream(target, res, { isStream: true, rewriteM3u8: true, port: boundPort });
      }

      if (u.pathname === '/seg') {
        const target = u.searchParams.get('url');
        if (!target) { res.writeHead(400); return res.end('Missing url'); }
        return fetchUpstream(target, res, { isStream: true, rangeHeader: req.headers['range'] || null });
      }

      let rel = decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname);
      const filePath = path.join(__dirname, rel);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      boundPort = server.address().port;
      resolve(boundPort);
    });
  });
}

async function createWindow() {
  const port = await startLocalServer();

  const win = new BrowserWindow({
    width: 1280,
    height: 760,
    minWidth: 960,
    minHeight: 600,
    title: 'Nafea TV',
    backgroundColor: '#071120',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
      allowRunningInsecureContent: true
    }
  });

  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    if (!details.url.startsWith('http://127.0.0.1')) {
      delete details.requestHeaders['Origin'];
      delete details.requestHeaders['Referer'];
      details.requestHeaders['User-Agent'] = 'VLC/3.0.20 LibVLC/3.0.20';
    }
    callback({ cancel: false, requestHeaders: details.requestHeaders });
  });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    delete headers['access-control-allow-origin'];
    delete headers['Access-Control-Allow-Origin'];
    headers['Access-Control-Allow-Origin'] = ['*'];
    headers['Access-Control-Allow-Headers'] = ['*'];
    headers['Access-Control-Allow-Methods'] = ['GET, POST, OPTIONS'];
    callback({ responseHeaders: headers });
  });

  win.setMenuBarVisibility(false);
  win.loadURL(`http://127.0.0.1:${port}/index.html`);
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  killAllStreams();
  if (process.platform !== 'darwin') app.quit();
});
