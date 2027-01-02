process.env.WS_NO_BUFFER_UTIL = '1';
process.env.WS_NO_UTF_8_VALIDATE = '1';
import { defineConfig, type Plugin, build } from 'vite';
import { WebSocketServer, type WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import localtunnel from 'localtunnel';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { exec, execFile, execSync } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

import { getAllFeedback, createFeedback, updateFeedbackStatus } from './server/feedbackStore.js';

function parseJsonBody(req: any): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk: any) => {
      body += chunk;
      if (body.length > 1e6) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function parseRawBody(req: any, maxBytes = 50 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Audio file exceeds 50 MB limit'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const AUDIO_EXT_REGEX = /\.(mp3|wav|ogg|flac|m4a|aac|opus|webm|aiff|aif)$/i;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.webm': 'audio/webm',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.webmanifest': 'application/manifest+json',
};

function serveDistFile(reqPath: string, res: any): boolean {
  let cleanPath = reqPath.split('?')[0];
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch { }
  if (cleanPath === '/' || cleanPath === '') cleanPath = '/index.html';

  // Serve newly uploaded or reverted mixer audio directly from public/audio/mixer/ without requiring rebuild
  if (cleanPath.startsWith('/audio/mixer/')) {
    const publicAudioDir = path.resolve(__dirname, 'public', 'audio', 'mixer');
    const rel = cleanPath.replace(/^\/audio\/mixer\//, '');
    const publicAudioPath = path.resolve(publicAudioDir, rel);
    if (publicAudioPath.startsWith(publicAudioDir + path.sep) && fs.existsSync(publicAudioPath) && fs.statSync(publicAudioPath).isFile()) {
      const ext = path.extname(publicAudioPath).toLowerCase();
      res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      fs.createReadStream(publicAudioPath).pipe(res);
      return true;
    }
  }

  const distDir = path.resolve(__dirname, 'dist');
  let filePath = path.resolve(distDir, cleanPath.replace(/^\//, ''));
  if (!filePath.startsWith(distDir)) return false;

  // SPA fallback for HTML routes without file extension
  if (!fs.existsSync(filePath) && !path.extname(cleanPath)) {
    filePath = path.resolve(distDir, 'index.html');
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (cleanPath.endsWith('.html') || cleanPath.endsWith('.json')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
    fs.createReadStream(filePath).pipe(res);
    return true;
  }
  return false;
}

let cachedBuildStatus: any = null;
let lastBuildStatusFetch = 0;
const BUILD_STATUS_CACHE_MS = 10000;

function getCurrentBranch(): string {
  try {
    const gitHead = fs.readFileSync(path.resolve(__dirname, '.git/HEAD'), 'utf8').trim();
    if (gitHead.startsWith('ref: refs/heads/')) {
      return gitHead.replace('ref: refs/heads/', '');
    }
  } catch { }
  return process.env.RAILWAY_GIT_BRANCH || 'dynamic-property-references';
}

async function getLiveBuildStatus() {
  const now = Date.now();
  if (cachedBuildStatus && (now - lastBuildStatusFetch) < BUILD_STATUS_CACHE_MS) {
    return cachedBuildStatus;
  }

  try {
    const headers: Record<string, string> = { 'User-Agent': 'PowerCreatureGame' };
    if (process.env.GITHUB_TOKEN || process.env.GH_TOKEN) {
      headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN || process.env.GH_TOKEN}`;
    }

    const branch = getCurrentBranch();
    const res = await fetch(`https://api.github.com/repos/skindin/powerCreatureGamePrototype1/commits/${encodeURIComponent(branch)}/status`, {
      headers,
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) {
      return cachedBuildStatus || { state: 'unknown', isBuilding: false, isFailed: false, isSuccess: false };
    }

    const data: any = await res.json();
    const hasStatuses = Array.isArray(data.statuses) && data.statuses.length > 0;
    const primary = hasStatuses ? data.statuses[0] : null;
    const sha = data.sha || '';
    const shortSha = sha ? sha.substring(0, 7) : '';
    const rawState = data.state || 'unknown';
    // GitHub returns state: "pending" by default when total_count = 0 / statuses is empty.
    // We must only treat state as active if actual status checks exist.
    const state = hasStatuses ? rawState : (rawState === 'pending' ? 'idle' : rawState);
    const isBuilding = Boolean(hasStatuses && state === 'pending');
    const isFailed = Boolean(hasStatuses && (state === 'failure' || state === 'error'));
    const isSuccess = Boolean(hasStatuses && state === 'success');
    const desc = primary?.description || (isBuilding ? 'Building on Railway...' : '');
    const targetUrl = primary?.target_url || '';

    cachedBuildStatus = {
      state,
      sha,
      shortSha,
      description: desc,
      targetUrl,
      isBuilding,
      isFailed,
      isSuccess,
      lastChecked: new Date().toISOString(),
    };
    lastBuildStatusFetch = now;
    return cachedBuildStatus;
  } catch (err: any) {
    return cachedBuildStatus || { state: 'unknown', isBuilding: false, isFailed: false, isSuccess: false, error: err?.message };
  }
}

function autoTunnelPlugin(): Plugin {
  let tunnelInstance: any = null;
  let isClosing = false;
  let retryTimer: any = null;

  async function connectTunnel(port: number) {
    if (isClosing) return;
    if (process.env.ENABLE_TUNNEL !== 'true') return;
    try {
      // Do not override local_host so the Host header reflects pcg-arena-teal.loca.lt
      const tunnel = await localtunnel({
        port,
        subdomain: 'pcg-arena-teal',
        local_host: '127.0.0.1',
      });

      // Strict enforcement: if localtunnel assigned a random fallback URL, close and retry until pcg-arena-teal is bound
      if (tunnel.url !== 'https://pcg-arena-teal.loca.lt') {
        console.warn(`⚠️ [AutoTunnel] Subdomain temporarily reserved (assigned ${tunnel.url}). Reclaiming 'pcg-arena-teal' in 4s...`);
        tunnel.close();
        if (!isClosing) {
          retryTimer = setTimeout(() => connectTunnel(port), 4000);
        }
        return;
      }

      tunnelInstance = tunnel;
      console.log(`\n======================================================`);
      console.log(`🚀 Nationwide Public URL Live: ${tunnel.url}`);
      console.log(`======================================================\n`);

      const payload = JSON.stringify({ active: true, url: 'https://pcg-arena-teal.loca.lt' }, null, 2);
      try { fs.writeFileSync(path.resolve(__dirname, 'public/tunnel.json'), payload); } catch { }
      try { fs.writeFileSync(path.resolve(__dirname, 'dist/tunnel.json'), payload); } catch { }

      tunnel.on('close', () => {
        tunnelInstance = null;
        if (!isClosing) {
          console.log('⚠️ [AutoTunnel] Disconnected. Reconnecting in 3s...');
          retryTimer = setTimeout(() => connectTunnel(port), 3000);
        }
      });

      tunnel.on('error', (err: any) => {
        console.warn('⚠️ [AutoTunnel] Notice:', err?.message || err);
      });
    } catch (err: any) {
      if (!isClosing) {
        console.warn('⚠️ [AutoTunnel] Connection failed, retrying in 4s...', err?.message || err);
        retryTimer = setTimeout(() => connectTunnel(port), 4000);
      }
    }
  }

  function cleanUpTunnel() {
    isClosing = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (tunnelInstance) {
      try { tunnelInstance.close(); } catch { }
      tunnelInstance = null;
    }
    const payload = JSON.stringify({ active: false, url: 'https://pcg-arena-teal.loca.lt' }, null, 2);
    try { fs.writeFileSync(path.resolve(__dirname, 'public/tunnel.json'), payload); } catch { }
    try { fs.writeFileSync(path.resolve(__dirname, 'dist/tunnel.json'), payload); } catch { }
  }

  let cachedGitStatus: any = null;
  let lastGitStatusCheck = 0;
  let inFlightGitCheck: Promise<any> | null = null;
  let isSyncRebuildInProgress = false;

  async function getGitStatusAsync() {
    const now = Date.now();
    if (cachedGitStatus && now - lastGitStatusCheck < 4000) {
      return cachedGitStatus;
    }
    if (inFlightGitCheck) {
      return inFlightGitCheck;
    }

    inFlightGitCheck = (async () => {
      try {
        const [branchRes, headRes, configRes] = await Promise.all([
          execAsync('git branch --show-current', { encoding: 'utf8', timeout: 3000 }).catch(() => ({ stdout: 'clean-physics-baseline' })),
          execAsync('git rev-parse --short HEAD', { encoding: 'utf8', timeout: 3000 }).catch(() => ({ stdout: '' })),
          execAsync('git status --porcelain -- src/config/worldConfig.json public/audio/mixer', { encoding: 'utf8', timeout: 3000 }).catch(() => ({ stdout: '' })),
        ]);

        const branch = branchRes.stdout.trim() || 'clean-physics-baseline';
        const headCommit = headRes.stdout.trim();
        const dataModified = configRes.stdout.trim().length > 0;

        let aheadCount = 0;
        try {
          const aheadRes = await execAsync(`git rev-list --count origin/${branch}..HEAD`, { encoding: 'utf8', timeout: 3000 });
          aheadCount = parseInt(aheadRes.stdout.trim(), 10) || 0;
        } catch { }

        let codeModified = false;
        let codeFilesCount = 0;
        try {
          const allRes = await execAsync('git status --porcelain src/', { encoding: 'utf8', timeout: 3000 });
          const codeLines = allRes.stdout.trim().split('\n').filter((l) => l.trim() && !l.includes('worldConfig.json'));
          codeModified = codeLines.length > 0;
          codeFilesCount = codeLines.length;
        } catch { }

        cachedGitStatus = {
          branch,
          headCommit,
          dataModified,
          aheadCount,
          codeModified,
          codeFilesCount,
        };
        lastGitStatusCheck = Date.now();
        return cachedGitStatus;
      } finally {
        inFlightGitCheck = null;
      }
    })();

    return inFlightGitCheck;
  }

  function getLastSyncInfo(): { timestamp: number; commit: string } {
    try {
      const p = path.resolve(__dirname, 'dist/.last-sync.json');
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
      }
    } catch { }
    return { timestamp: 0, commit: '' };
  }

  function saveLastSyncInfo(info: { timestamp: number; commit: string }) {
    try {
      const p = path.resolve(__dirname, 'dist/.last-sync.json');
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(info), 'utf8');
    } catch { }
  }

  function hasSourceCodeChangedSince(sinceMs: number): boolean {
    if (sinceMs <= 0) return true;
    try {
      const srcDir = path.resolve(__dirname, 'src');
      const indexHtml = path.resolve(__dirname, 'index.html');
      if (fs.existsSync(indexHtml) && fs.statSync(indexHtml).mtimeMs > sinceMs) return true;

      function checkDir(dir: string): boolean {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (checkDir(full)) return true;
          } else if (entry.isFile()) {
            if (entry.name === 'worldConfig.json') continue;
            if (fs.statSync(full).mtimeMs > sinceMs) return true;
          }
        }
        return false;
      }
      return checkDir(srcDir);
    } catch {
      return true;
    }
  }

  return {
    name: 'auto-localtunnel',
    handleHotUpdate({ file }) {
      const norm = file.replace(/\\/g, '/');
      if (norm.includes('worldConfig') || norm.includes('public/audio/mixer')) {
        // Return empty array to strictly prevent any HMR or page reload when worldConfig.json or mixer audio changes
        return [];
      }
    },
    configureServer(server) {
      let currentRoomManagerInstance: any = null;

      const loadServerSnapshot = async (forceReload = false) => {
        const bundlePath = path.resolve(__dirname, 'server', 'dist', 'UniversalRoomManager.js');
        if (!fs.existsSync(bundlePath)) {
          console.log('🔄 [Vite] Building initial server snapshot (server/dist/UniversalRoomManager.js)...');
          await build({ build: { ssr: 'src/server/UniversalRoomManager.ts', outDir: 'server/dist', emptyOutDir: false } });
        }

        if (forceReload && currentRoomManagerInstance) {
          try {
            console.log('🔄 [Vite] Stopping previous server simulation instance...');
            currentRoomManagerInstance.stop();
          } catch (err) {
            console.warn('⚠️ [Vite] Error stopping previous room manager:', err);
          }
          for (const client of currentRoomManagerInstance.clients?.values?.() || []) {
            try {
              client.ws.close(1001, 'Server restarted with new code snapshot');
            } catch { }
          }
          currentRoomManagerInstance = null;
        }

        if (!currentRoomManagerInstance) {
          try {
            const moduleUrl = pathToFileURL(bundlePath).href + `?v=${Date.now()}`;
            const mod = await import(moduleUrl);
            const RoomManagerClass = mod.UniversalRoomManager;
            currentRoomManagerInstance = RoomManagerClass.getInstance();

            const configPath = path.resolve(__dirname, 'src/config/worldConfig.json');
            if (fs.existsSync(configPath)) {
              try {
                const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
                currentRoomManagerInstance.reloadWorldConfig?.(cfg);
              } catch { }
            }
            console.log('✅ [Vite] Server running from snapshot server/dist/UniversalRoomManager.js');
          } catch (err: any) {
            console.error('❌ [Vite] Could not load server/dist/UniversalRoomManager.js:', err?.message || err);
          }
        }
        return currentRoomManagerInstance;
      };

      const getRoomManager = async () => {
        if (!currentRoomManagerInstance) {
          await loadServerSnapshot(false);
        }
        return {
          getInstance: () => currentRoomManagerInstance,
        };
      };

      // Ensure initial snapshots exist so the game starts from snapshot immediately
      const clientIndex = path.resolve(__dirname, 'dist/index.html');
      const serverBundle = path.resolve(__dirname, 'server/dist/UniversalRoomManager.js');
      if (!fs.existsSync(clientIndex) || !fs.existsSync(serverBundle)) {
        console.log('🔄 [Vite] Initial snapshot missing. Building baseline snapshot...');
        try {
          if (!fs.existsSync(clientIndex)) {
            build({ build: { emptyOutDir: false } }).catch(() => { });
          }
          if (!fs.existsSync(serverBundle)) {
            build({ build: { ssr: 'src/server/UniversalRoomManager.ts', outDir: 'server/dist', emptyOutDir: false } }).catch(() => { });
          }
        } catch { }
      }

      if (server.httpServer) {
        const wss = new WebSocketServer({
          noServer: true,
          perMessageDeflate: {
            zlibDeflateOptions: { chunkSize: 1024, memLevel: 7, level: 1 },
            zlibInflateOptions: { chunkSize: 4 * 1024 },
            clientNoContextTakeover: true,
            serverNoContextTakeover: false,
            concurrencyLimit: 10,
            threshold: 256,
          },
        });

        server.httpServer.on('upgrade', (req: IncomingMessage, socket, head) => {
          try {
            const rawUrl = (req.url || '/').split('?')[0].replace(/\/+$/, '');
            const isWsPath = rawUrl === '/ws' || rawUrl.endsWith('/ws');
            if (isWsPath) {
              try {
                (socket as any)?.setNoDelay?.(true);
                (socket as any)?.setKeepAlive?.(true, 15000);
              } catch { }
              wss.handleUpgrade(req, socket, head, (ws) => {
                wss.emit('connection', ws, req);
              });
            }
          } catch (err) {
            console.warn('[Vite] WS upgrade error:', err);
          }
        });

        wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
          if (currentRoomManagerInstance) {
            currentRoomManagerInstance.handleConnection(ws, req);
          } else {
            console.warn('⚠️ [Vite] WS connection before server simulation ready, closing...');
            try { ws.close(1013, 'Server initializing'); } catch { }
          }
        });

        loadServerSnapshot(false).catch((err) => {
          console.error('❌ [Vite] Error initializing server snapshot:', err);
        });
      }

      // 1. Intercept public tunnel requests (loca.lt) and serve the single pre-bundled production dist/
      // This prevents 50+ concurrent unbundled ESM requests from choking localtunnel with 502 Bad Gateway
      server.middlewares.use(async (req, res, next) => {
        const host = (req.headers['host'] || '').toString().toLowerCase();
        const forwardedHost = (req.headers['x-forwarded-host'] || '').toString().toLowerCase();
        const isTunnel =
          forwardedHost.includes('loca.lt') ||
          host.includes('loca.lt') ||
          Boolean(req.headers['bypass-tunnel-reminder']);

        const rawUrl = req.url || '/';
        const urlObj = new URL(rawUrl, `http://${req.headers['host'] || 'localhost'}`);
        const urlPath = decodeURIComponent(urlObj.pathname);

        // World Config API endpoints (Local Development Only)
        if (urlPath === '/api/dev/world-config') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

          if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }

          const configPath = path.resolve(__dirname, 'src/config/worldConfig.json');
          if (fs.existsSync(configPath)) {
            const data = fs.readFileSync(configPath, 'utf8');
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.end(data);
          } else {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Config not found' }));
          }
          return;
        }

        // Local-only Music Mixer audio upload endpoint
        if (urlPath === '/api/dev/music/upload') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');

          if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }

          if (isTunnel) {
            res.statusCode = 403;
            res.end(JSON.stringify({ error: 'Audio upload is not permitted via public tunnel' }));
            return;
          }

          if (req.method !== 'POST') {
            res.statusCode = 405;
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
          }

          const rawTrackId = urlObj.searchParams.get('trackId') || `trk_${Date.now()}`;
          const rawFileName = urlObj.searchParams.get('fileName') || 'track.mp3';
          const ext = path.extname(rawFileName).toLowerCase();
          if (!AUDIO_EXT_REGEX.test(rawFileName)) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: `Unsupported audio format: ${ext || 'unknown'}` }));
            return;
          }

          const safeTrackId = rawTrackId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || `trk_${Date.now()}`;
          const baseName = path.basename(rawFileName, ext).replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'track';
          const diskFileName = `${safeTrackId}_${baseName}${ext}`;
          const publicDir = path.resolve(__dirname, 'public', 'audio', 'mixer');
          const targetPath = path.resolve(publicDir, diskFileName);

          if (!targetPath.startsWith(publicDir + path.sep)) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'Invalid target filename' }));
            return;
          }

          parseRawBody(req).then((buf) => {
            fs.mkdirSync(publicDir, { recursive: true });
            const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(tmpPath, buf);
            fs.renameSync(tmpPath, targetPath);

            try {
              const distRoot = path.resolve(__dirname, 'dist');
              if (fs.existsSync(distRoot)) {
                const distAudioDir = path.resolve(distRoot, 'audio', 'mixer');
                fs.mkdirSync(distAudioDir, { recursive: true });
                fs.copyFileSync(targetPath, path.join(distAudioDir, diskFileName));
              }
            } catch { }

            cachedGitStatus = null;
            lastGitStatusCheck = 0;

            res.statusCode = 200;
            res.end(JSON.stringify({
              success: true,
              url: `/audio/mixer/${diskFileName}`,
              diskFileName,
              sizeBytes: buf.length,
            }));
          }).catch((err: any) => {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: err?.message || 'Failed to upload audio file' }));
          });
          return;
        }

        if (urlPath === '/api/dev/save-config') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

          if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }

          // Strict Security Guard: Only allow from local machine/LAN, never from external public tunnel
          if (isTunnel) {
            res.statusCode = 403;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'World config saving is not permitted via public tunnel' }));
            return;
          }

          parseJsonBody(req).then((delta: any) => {
            const configPath = path.resolve(__dirname, 'src/config/worldConfig.json');
            let currentConfig: any = {};
            if (fs.existsSync(configPath)) {
              try {
                const rawExisting = fs.readFileSync(configPath, 'utf8');
                if (!rawExisting.trim()) {
                  throw new Error('Existing worldConfig.json is empty');
                }
                currentConfig = JSON.parse(rawExisting);
              } catch (readErr: any) {
                console.error('[DevSave] Aborting save to avoid wiping worldConfig.json:', readErr?.message || readErr);
                res.statusCode = 409;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({ error: 'Failed to parse existing worldConfig.json; save aborted to preserve map data.' }));
                return;
              }
            }

            function deepMerge(target: any, source: any): any {
              if (!source || typeof source !== 'object' || Array.isArray(source)) return source;
              const result = { ...(target || {}) };
              for (const key of Object.keys(source)) {
                if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
                  result[key] = deepMerge(result[key], source[key]);
                } else {
                  result[key] = source[key];
                }
              }
              return result;
            }

            // Merge delta selectively
            const updatedConfig: any = {
              version: (currentConfig.version || 1) + 1,
              lastSaved: new Date().toISOString(),
              arena: { ...(currentConfig.arena || {}), ...(delta.arena || {}) },
              globalPhysics: { ...(currentConfig.globalPhysics || {}), ...(delta.globalPhysics || {}) },
              ...(currentConfig.viewSettings || delta.viewSettings
                ? { viewSettings: { ...(currentConfig.viewSettings || {}), ...(delta.viewSettings || {}) } }
                : {}),
              ...(currentConfig.gamepadStickLerp || delta.gamepadStickLerp
                ? { gamepadStickLerp: { ...(currentConfig.gamepadStickLerp || {}), ...(delta.gamepadStickLerp || {}) } }
                : {}),
              ...(delta.musicMixer !== undefined
                ? { musicMixer: delta.musicMixer }
                : (currentConfig.musicMixer !== undefined ? { musicMixer: currentConfig.musicMixer } : {})),
              ...(delta.sightSettings !== undefined
                ? { sightSettings: delta.sightSettings }
                : (currentConfig.sightSettings !== undefined ? { sightSettings: currentConfig.sightSettings } : {})),
              ...(delta.radarSettings !== undefined
                ? { radarSettings: delta.radarSettings }
                : (currentConfig.radarSettings !== undefined ? { radarSettings: currentConfig.radarSettings } : {})),
              player: delta.player ? deepMerge(currentConfig.player || {}, delta.player) : currentConfig.player,
              objects: [...(currentConfig.objects || [])],
              prefabs: delta.prefabs ? [...delta.prefabs] : (currentConfig.prefabs ? [...currentConfig.prefabs] : undefined),
              spawners: delta.spawners ? [...delta.spawners] : (currentConfig.spawners ? [...currentConfig.spawners] : undefined),
            };

            if (delta.arena?.tileGrid) {
              updatedConfig.arena.tileGrid = delta.arena.tileGrid.map((row: any) => [...row]);
            }

            if (delta.objectsDelta) {
              if (delta.objectsDelta.replaceAll && Array.isArray(delta.objectsDelta.replaceAll)) {
                updatedConfig.objects = [...delta.objectsDelta.replaceAll];
              } else {
                const { upsert, deletedIds } = delta.objectsDelta;
                const objectMap = new Map();
                for (const obj of updatedConfig.objects) {
                  objectMap.set(obj.id, obj);
                }
                if (deletedIds && Array.isArray(deletedIds)) {
                  for (const id of deletedIds) objectMap.delete(id);
                }
                if (upsert && Array.isArray(upsert)) {
                  for (const item of upsert) objectMap.set(item.id, item);
                }
                updatedConfig.objects = Array.from(objectMap.values());
              }
            }

            if (delta.prefabsDelta) {
              if (delta.prefabsDelta.replaceAll && Array.isArray(delta.prefabsDelta.replaceAll)) {
                updatedConfig.prefabs = [...delta.prefabsDelta.replaceAll];
              } else {
                const { upsert, deletedIds } = delta.prefabsDelta;
                const prefabMap = new Map();
                for (const p of (updatedConfig.prefabs || [])) {
                  prefabMap.set(p.id, p);
                }
                if (deletedIds && Array.isArray(deletedIds)) {
                  for (const id of deletedIds) prefabMap.delete(id);
                }
                if (upsert && Array.isArray(upsert)) {
                  for (const item of upsert) prefabMap.set(item.id, item);
                }
                updatedConfig.prefabs = Array.from(prefabMap.values());
              }
            }

            const jsonStr = JSON.stringify(updatedConfig, null, 2);
            const tmpConfigPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(tmpConfigPath, jsonStr, 'utf8');
            fs.renameSync(tmpConfigPath, configPath);

            // Prune orphaned mixer audio files when musicMixer section is saved
            if (delta.musicMixer !== undefined) {
              const referenced = new Set<string>();
              const tracksList = Array.isArray(updatedConfig.musicMixer?.tracks) ? updatedConfig.musicMixer.tracks : [];
              for (const t of tracksList) {
                if (t && typeof t.url === 'string' && t.url.startsWith('/audio/mixer/')) {
                  referenced.add(path.basename(t.url.split('?')[0]));
                }
              }
              for (const dir of [
                path.resolve(__dirname, 'public', 'audio', 'mixer'),
                path.resolve(__dirname, 'dist', 'audio', 'mixer'),
              ]) {
                try {
                  if (fs.existsSync(dir)) {
                    for (const entry of fs.readdirSync(dir)) {
                      if (!referenced.has(entry)) {
                        const full = path.join(dir, entry);
                        if (fs.statSync(full).isFile()) fs.unlinkSync(full);
                      }
                    }
                  }
                } catch { }
              }
            }

            cachedGitStatus = null;
            lastGitStatusCheck = 0;

            // Keep moduleGraph fresh for future reads without triggering HMR reload
            try {
              const mod = server.moduleGraph.getModuleById(configPath);
              if (mod) server.moduleGraph.invalidateModule(mod);
            } catch { }

            // Also keep public/dist in sync if present
            try {
              const distConfigPath = path.resolve(__dirname, 'dist/config/worldConfig.json');
              if (fs.existsSync(path.resolve(__dirname, 'dist'))) {
                fs.mkdirSync(path.dirname(distConfigPath), { recursive: true });
                fs.writeFileSync(distConfigPath, jsonStr, 'utf8');
              }
            } catch { }

            // Hot reload UniversalRoomManager in background without triggering dev server SSR re-eval
            getRoomManager().then((UniversalRoomManager) => {
              UniversalRoomManager?.getInstance().reloadWorldConfig?.(updatedConfig);
            }).catch(() => { });

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ success: true, version: updatedConfig.version, lastSaved: updatedConfig.lastSaved }));
          }).catch((err) => {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Failed to parse delta payload', details: err?.message }));
          });
          return;
        }

        // Git Data Status API (inspects worldConfig, ahead commits, and active branch non-blockingly)
        if (urlPath === '/api/dev/git-status') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

          if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }

          try {
            const status = await getGitStatusAsync();
            res.statusCode = 200;
            res.end(JSON.stringify(status));
          } catch (err: any) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: err?.message || String(err) }));
          }
          return;
        }

        // Git Push Data API (Commits and pushes ONLY worldConfig.json)
        if (urlPath === '/api/dev/git-push-data') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');

          if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }

          if (isTunnel) {
            res.statusCode = 403;
            res.end(JSON.stringify({ error: 'Git push operations are prohibited via public tunnel' }));
            return;
          }

          try {
            const branch = execSync('git branch --show-current', { encoding: 'utf8', timeout: 2000 }).trim() || 'clean-physics-baseline';

            // Check if worldConfig.json or public/audio/mixer have uncommitted changes
            const dataStatus = execSync('git status --porcelain -- src/config/worldConfig.json public/audio/mixer', { encoding: 'utf8', timeout: 3000 }).trim();
            let commitCreated = false;
            if (dataStatus.length > 0) {
              execSync('git add -- src/config/worldConfig.json', { encoding: 'utf8', timeout: 3000 });
              const publicAudioDir = path.resolve(__dirname, 'public', 'audio', 'mixer');
              const audioStatus = execSync('git status --porcelain -- public/audio/mixer', { encoding: 'utf8', timeout: 3000 }).trim();
              const hasAudioChanges = fs.existsSync(publicAudioDir) || audioStatus.length > 0;
              if (hasAudioChanges) {
                try {
                  execSync('git add -A -- public/audio/mixer', { encoding: 'utf8', timeout: 10000 });
                } catch { }
              }
              const staged = execSync('git diff --cached --name-only', { encoding: 'utf8', timeout: 3000 }).trim();
              if (staged.length > 0) {
                const stagedIncludesAudio = staged.split('\n').some((f) => f.trim().startsWith('public/audio/mixer/'));
                const commitMsg = stagedIncludesAudio
                  ? 'chore(data): update world config and music mixer tracks from editor'
                  : 'chore(data): update world properties and configuration from editor';
                execSync(`git commit -m "${commitMsg}"`, { encoding: 'utf8', timeout: 10000 });
                commitCreated = true;
              }
            }

            // Push to remote branch (longer timeout so audio files can upload cleanly)
            execSync(`git push origin ${branch}`, { encoding: 'utf8', timeout: 120000 });
            const newHead = execSync('git rev-parse --short HEAD', { encoding: 'utf8', timeout: 2000 }).trim();
            cachedGitStatus = null;
            lastGitStatusCheck = 0;

            res.statusCode = 200;
            res.end(JSON.stringify({
              success: true,
              branch,
              commitSha: newHead,
              commitCreated,
              message: `Successfully pushed data to origin/${branch}`,
            }));
          } catch (err: any) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: err?.message || String(err) }));
          }
          return;
        }

        // Git Discard Data API (Reverts ONLY worldConfig.json and data-only unpushed commits)
        if (urlPath === '/api/dev/git-discard-data') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');

          if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }

          if (isTunnel) {
            res.statusCode = 403;
            res.end(JSON.stringify({ error: 'Git discard operations are prohibited via public tunnel' }));
            return;
          }

          try {
            const branch = execSync('git branch --show-current', { encoding: 'utf8', timeout: 2000 }).trim() || 'clean-physics-baseline';
            let discardedCommits = 0;
            let aheadCount = 0;
            let aheadFiles: string[] = [];

            try {
              aheadCount = parseInt(
                execSync(`git rev-list --count origin/${branch}..HEAD`, { encoding: 'utf8', timeout: 3000 }).trim(),
                10
              ) || 0;
              if (aheadCount > 0) {
                const diffOut = execSync(`git diff --name-only origin/${branch}..HEAD`, { encoding: 'utf8', timeout: 3000 }).trim();
                aheadFiles = diffOut ? diffOut.split('\n').map((s) => s.trim()).filter(Boolean) : [];
              }
            } catch { }

            const isDataOnlyAhead = aheadFiles.length > 0 && aheadFiles.every(
              (f) => f === 'src/config/worldConfig.json' || f.startsWith('public/audio/mixer/')
            );
            if (aheadCount > 0 && isDataOnlyAhead) {
              execSync(`git reset --soft origin/${branch}`, { encoding: 'utf8', timeout: 4000 });
              try { execSync('git reset HEAD -- src/config/worldConfig.json public/audio/mixer', { encoding: 'utf8', timeout: 3000 }); } catch { }
              execSync('git checkout -- src/config/worldConfig.json', { encoding: 'utf8', timeout: 3000 });
              try { execSync('git checkout -- public/audio/mixer', { encoding: 'utf8', timeout: 5000 }); } catch { }
              try { execSync('git clean -fd -- public/audio/mixer', { encoding: 'utf8', timeout: 5000 }); } catch { }
              discardedCommits = aheadCount;
            } else {
              try { execSync('git reset HEAD -- src/config/worldConfig.json public/audio/mixer', { encoding: 'utf8', timeout: 3000 }); } catch { }
              execSync('git checkout HEAD -- src/config/worldConfig.json', { encoding: 'utf8', timeout: 3000 });
              try { execSync('git checkout HEAD -- public/audio/mixer', { encoding: 'utf8', timeout: 5000 }); } catch { }
              try { execSync('git clean -fd -- public/audio/mixer', { encoding: 'utf8', timeout: 5000 }); } catch { }
            }

            // Mirror restored public/audio/mixer to dist/audio/mixer
            try {
              const pubAudio = path.resolve(__dirname, 'public', 'audio', 'mixer');
              const distRoot = path.resolve(__dirname, 'dist');
              if (fs.existsSync(distRoot)) {
                const distAudio = path.resolve(distRoot, 'audio', 'mixer');
                fs.rmSync(distAudio, { recursive: true, force: true });
                if (fs.existsSync(pubAudio)) {
                  fs.mkdirSync(distAudio, { recursive: true });
                  for (const f of fs.readdirSync(pubAudio)) {
                    const srcF = path.join(pubAudio, f);
                    if (fs.statSync(srcF).isFile()) {
                      fs.copyFileSync(srcF, path.join(distAudio, f));
                    }
                  }
                }
              }
            } catch { }

            const configPath = path.resolve(__dirname, 'src/config/worldConfig.json');
            const restoredJson = fs.readFileSync(configPath, 'utf8');
            const restoredConfig = JSON.parse(restoredJson);

            try {
              const mod = server.moduleGraph.getModuleById(configPath);
              if (mod) server.moduleGraph.invalidateModule(mod);
            } catch { }

            try {
              const distConfigPath = path.resolve(__dirname, 'dist/config/worldConfig.json');
              if (fs.existsSync(path.resolve(__dirname, 'dist'))) {
                fs.mkdirSync(path.dirname(distConfigPath), { recursive: true });
                fs.writeFileSync(distConfigPath, restoredJson, 'utf8');
              }
            } catch { }

            getRoomManager().then((UniversalRoomManager) => {
              UniversalRoomManager?.getInstance().reloadWorldConfig?.(restoredConfig);
            }).catch(() => { });

            cachedGitStatus = null;
            lastGitStatusCheck = 0;

            res.statusCode = 200;
            res.end(JSON.stringify({
              success: true,
              branch,
              version: restoredConfig?.version,
              discardedCommits,
              message: discardedCommits > 0
                ? `Discarded ${discardedCommits} unpushed data commit(s) and restored worldConfig.json (v${restoredConfig?.version ?? '?'})`
                : `Restored worldConfig.json (v${restoredConfig?.version ?? '?'}) to HEAD`,
            }));
          } catch (err: any) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: err?.message || String(err) }));
          }
          return;
        }

        // Sync & Rebuild API (Verifies tsc, rebuilds dist snapshot, reloads server)
        if (urlPath === '/api/dev/sync-rebuild') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');

          if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }

          if (isTunnel) {
            res.statusCode = 403;
            res.end(JSON.stringify({ error: 'Sync/rebuild prohibited via public tunnel' }));
            return;
          }

          if (isSyncRebuildInProgress) {
            res.statusCode = 409;
            res.end(JSON.stringify({
              success: false,
              busy: true,
              error: 'Sync rebuild already in progress.',
            }));
            return;
          }

          isSyncRebuildInProgress = true;
          try {
            let currentHead = '';
            try {
              currentHead = execSync('git rev-parse --short HEAD', { encoding: 'utf8', timeout: 2000 }).trim();
            } catch { }

            // Pre-flight type check to prevent compiling broken code mid-agent-edit
            try {
              console.log('🔍 [SyncRebuild] Checking TypeScript compilation...');
              const tscPath = path.resolve(__dirname, 'node_modules/typescript/bin/tsc');
              await execFileAsync(process.execPath, [tscPath, '--noEmit'], {
                encoding: 'utf8',
                timeout: 60000,
                maxBuffer: 4 * 1024 * 1024,
              });
            } catch (tscErr: any) {
              const details = tscErr.stdout || tscErr.stderr || tscErr.message;
              console.warn('⚠️ [SyncRebuild] TypeScript errors detected. Aborting rebuild snapshot:', details);
              res.statusCode = 422;
              res.end(JSON.stringify({
                success: false,
                error: 'TypeScript compile errors detected.',
                details,
              }));
              return;
            }

            try {
              console.log('🔄 [SyncRebuild] Dropping old snapshot and compiling new client & server snapshot...');
              await build({ build: { emptyOutDir: false } });
              await build({ build: { ssr: 'src/server/UniversalRoomManager.ts', outDir: 'server/dist', emptyOutDir: false } });

              try {
                const srcCfg = path.resolve(__dirname, 'src/config/worldConfig.json');
                const dstCfg = path.resolve(__dirname, 'dist/config/worldConfig.json');
                if (fs.existsSync(srcCfg)) {
                  fs.mkdirSync(path.dirname(dstCfg), { recursive: true });
                  fs.copyFileSync(srcCfg, dstCfg);
                }
              } catch { }

              // Reload server simulation with the new code snapshot
              await loadServerSnapshot(true);

              saveLastSyncInfo({ timestamp: Date.now(), commit: currentHead });

              console.log(`✅ [SyncRebuild] Successfully updated runtime snapshot to commit ${currentHead || 'local'}!`);
              res.statusCode = 200;
              res.end(JSON.stringify({
                success: true,
                commitSha: currentHead,
                timestamp: new Date().toISOString(),
                message: 'Runtime snapshot rebuilt and synced successfully.',
              }));
            } catch (err: any) {
              console.error('❌ [SyncRebuild] Build error:', err);
              res.statusCode = 500;
              res.end(JSON.stringify({ error: 'Build failed: ' + (err?.message || String(err)) }));
            }
          } finally {
            isSyncRebuildInProgress = false;
          }
          return;
        }

        // Restart Server Simulation API
        if (urlPath === '/api/dev/restart-server') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');

          if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }

          try {
            const configPath = path.resolve(__dirname, 'src/config/worldConfig.json');
            if (fs.existsSync(configPath)) {
              const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
              const UniversalRoomManager = await getRoomManager();
              UniversalRoomManager?.getInstance().reloadWorldConfig?.(cfg);
            }
            res.statusCode = 200;
            res.end(JSON.stringify({ success: true, message: 'Server physics simulation restarted cleanly.' }));
          } catch (err: any) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: err?.message || String(err) }));
          }
          return;
        }

        // Feedback API endpoints
        if (urlPath === '/api/feedback') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

          if (req.method === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }

          if (req.method === 'GET') {
            const items = getAllFeedback();
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.end(JSON.stringify(items));
            return;
          }

          if (req.method === 'POST') {
            parseJsonBody(req).then((body) => {
              if (!body.description || typeof body.description !== 'string') {
                res.statusCode = 400;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({ error: 'Description is required' }));
                return;
              }
              const created = createFeedback(body);
              res.statusCode = 201;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify(created));
            }).catch(() => {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ error: 'Invalid JSON body' }));
            });
            return;
          }
        }

        if (urlPath.startsWith('/api/feedback/') && req.method === 'PATCH') {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          const id = urlPath.replace('/api/feedback/', '');
          parseJsonBody(req).then((body) => {
            const updated = updateFeedbackStatus(id, body.completed);
            if (!updated) {
              res.statusCode = 404;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ error: 'Feedback not found' }));
              return;
            }
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(updated));
          }).catch(() => {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          });
          return;
        }

        if (req.url && (req.url.startsWith('/api/version') || req.url.startsWith('/api/deploy-status') || req.url === '/health')) {
          getLiveBuildStatus().then((buildStatus) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.end(JSON.stringify({
              deployId: process.env.RAILWAY_GIT_COMMIT_SHA || process.env.RAILWAY_DEPLOYMENT_ID || 'local-dev',
              commit: (process.env.RAILWAY_GIT_COMMIT_SHA || 'dev').substring(0, 7),
              bootTime: new Date().toISOString(),
              buildStatus,
            }));
          });
          return;
        }

        // Serve pre-bundled production snapshot from dist/ for all game requests
        // (both local desktop app and remote tunnel devices).
        // This guarantees the game runs from an immutable snapshot of code that DOES NOT CHANGE
        // when files in src/ are edited. The snapshot only changes when the user clicks "Sync New Code".
        if (serveDistFile(req.url || '/', res)) {
          return;
        }

        next();
      });

      // 3. Start tunnel
      server.httpServer?.once('listening', () => {
        const addr = server.httpServer?.address();
        const port = typeof addr === 'object' && addr?.port ? addr.port : 3000;
        connectTunnel(port);
      });

      if (server.httpServer?.listening) {
        const addr = server.httpServer.address();
        const port = typeof addr === 'object' && addr?.port ? addr.port : 3000;
        connectTunnel(port);
      }

      server.httpServer?.once('close', cleanUpTunnel);
      process.once('SIGINT', cleanUpTunnel);
      process.once('SIGTERM', cleanUpTunnel);
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: command === 'serve' ? [autoTunnelPlugin()] : [],
  ssr: {
    external: ['ws'],
  },
  server: {
    host: '0.0.0.0', // Listen on all network addresses (0.0.0.0)
    port: 3000,
    allowedHosts: true, // Allow external tunnel hosts (e.g. *.loca.lt, ngrok, LAN IPs)
    watch: {
      ignored: [
        '**/app/**',
        '**/desktop_app/**',
        '**/*.WebView2/**',
        '**/scratch/**',
        '**/.git/**',
        '**/tunnel.json',
        '**/dist/**',
        '**/public/audio/mixer/**',
        /worldConfig/,
      ],
    },
  },
}));
