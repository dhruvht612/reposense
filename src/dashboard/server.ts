import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { analyzeWorkingTree } from '../analyzers/working-tree.js';
import { diffFiles, totalsOf } from '../analyzers/history.js';
import { resolveHome } from '../config/config.js';
import { openRepository, scanRepository, getStatus, getBranches, compareRefs, getHistory, getCommit, TOOL_VERSION, type RepoContext } from '../core/use-cases.js';
import { RepoSenseError } from '../schemas/errors.js';
import { intInRange, RefInputSchema, WhenSchema } from '../schemas/input.js';
import type { ScanReport } from '../schemas/report.js';
import { gatherAncestry, recordScan } from '../session/record.js';
import { openDatabase } from '../storage/db.js';
import { getScanSnapshot, listScansForWorktree, listSessionsForWorktree, getRepositoryByCommonDir, normalizePathKey } from '../storage/store.js';
import { computeSessionSection } from '../session/diff.js';

export interface DashboardOptions {
  cwdPaths: string[];
  port?: number;
  record?: boolean;
  env?: NodeJS.ProcessEnv;
}

interface RepoEntry {
  id: string;
  path: string;
  ctx: RepoContext;
  lastScan: ScanReport | null;
  lastScanAt: number;
  scanning: Promise<ScanReport> | null;
  lastScanStartedAt: number;
  /** FR-077: every scan of one server run joins one `dashboard` session. */
  sessionKey: string;
}

interface JsonError {
  error: { code: string; message: string; hint?: string };
}

const MAX_BODY = 64 * 1024;
const RATE_LIMIT_MS = 2000;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  res.end(json);
}

function sendError(res: ServerResponse, error: unknown): void {
  if (error instanceof RepoSenseError) {
    const status = error.code === 'E_INVALID_INPUT' || error.code === 'E_REF_NOT_FOUND' || error.code === 'E_USAGE' || error.code === 'E_CONFIG_INVALID' ? 400
      : error.code === 'E_NOT_A_REPO' || error.code === 'E_CWD_NOT_FOUND' || error.code === 'E_BARE_REPO' ? 404
      : error.code === 'E_STORAGE_UNAVAILABLE' ? 503
      : 500;
    const body: JsonError = { error: { code: error.code, message: error.message, ...(error.hint ? { hint: error.hint } : {}) } };
    sendJson(res, status, body);
    return;
  }
  if (error instanceof SyntaxError) {
    sendJson(res, 400, { error: { code: 'E_INVALID_INPUT', message: 'invalid JSON body' } });
    return;
  }
  // Query and body validation (SEC-019): unknown or malformed parameters are client errors.
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    const what = issue?.code === 'unrecognized_keys' ? `unknown parameter "${issue.keys.join('", "')}"` : `${issue?.path.join('.') || 'input'}: ${issue?.message ?? 'invalid'}`;
    sendJson(res, 400, { error: { code: 'E_INVALID_INPUT', message: what } });
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  sendJson(res, 500, { error: { code: 'E_INTERNAL', message } });
}

function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.trim().toLowerCase();
  const h = host.startsWith('[') ? host.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1') : host.replace(/:\d+$/, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function originAllowed(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const originHost = u.hostname.toLowerCase();
    const loopback = originHost === '127.0.0.1' || originHost === 'localhost' || originHost === '::1';
    if (!loopback) return false;
    if (!isLoopbackHost(hostHeader)) return false;
    // if both specify ports, they must match
    const reqPort = hostHeader?.includes(':') ? hostHeader.slice(hostHeader.lastIndexOf(':') + 1) : '';
    if (reqPort && u.port && reqPort !== u.port) return false;
    return true;
  } catch {
    return false;
  }
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buf.length;
    if (total > MAX_BODY) throw new RepoSenseError('E_INVALID_INPUT', 'request body too large');
    chunks.push(buf);
  }
  if (total === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function getQuery(url: URL): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of url.searchParams.entries()) out[k] = v;
  return out;
}

const repoQuery = z.object({ repo: z.string().min(1).max(128) }).strict();
const compareQuery = z.object({ repo: z.string().min(1).max(128), base: RefInputSchema, head: RefInputSchema.optional() }).strict();
const commitsQuery = z.object({
  repo: z.string().min(1).max(128),
  ref: RefInputSchema.optional(),
  all: z.enum(['true', 'false', '1', '0']).optional(),
  since: z.string().optional(),
  limit: z.string().optional(),
}).strict();
const scanBodySchema = z.object({
  staleDays: intInRange(1, 3650).optional(),
  maxBranches: intInRange(1, 1000).optional(),
  recentCommits: intInRange(0, 200).optional(),
}).strict();

function opaqueId(seed: string): string {
  return createHash('sha256').update(seed).digest('hex').slice(0, 16);
}
function makeToken(): string { return randomBytes(32).toString('hex'); }
function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a); const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

async function serveStatic(res: ServerResponse, webRoot: string, pathname: string): Promise<boolean> {
  const raw = pathname === '/' ? '/index.html' : pathname;
  let decoded: string;
  try { decoded = decodeURIComponent(raw); } catch { sendJson(res, 400, { error: { code: 'E_INVALID_INPUT', message: 'bad path' } }); return true; }
  const rel = decoded.replace(/^\/+/, '');
  const resolved = path.resolve(webRoot, rel);
  const rootResolved = path.resolve(webRoot);
  if (!resolved.toLowerCase().startsWith(rootResolved.toLowerCase() + path.sep) && resolved.toLowerCase() !== rootResolved.toLowerCase()) {
    sendJson(res, 403, { error: { code: 'E_INVALID_INPUT', message: 'forbidden' } });
    return true;
  }
  let file = resolved;
  let st: Awaited<ReturnType<typeof stat>> | null;
  try { st = await stat(file); } catch { st = null; }
  if (!st || !st.isFile()) {
    if (!path.extname(decoded)) {
      file = path.join(webRoot, 'index.html');
      try { st = await stat(file); } catch { st = null; }
    }
  }
  if (!st || !st.isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  const type = ext === '.html' ? 'text/html; charset=utf-8'
    : ext === '.js' ? 'text/javascript; charset=utf-8'
    : ext === '.css' ? 'text/css; charset=utf-8'
    : ext === '.json' || ext === '.map' ? 'application/json; charset=utf-8'
    : ext === '.svg' ? 'image/svg+xml'
    : ext === '.png' ? 'image/png'
    : ext === '.ico' ? 'image/x-icon'
    : 'application/octet-stream';
  res.statusCode = 200;
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', ext === '.html' ? 'no-store' : 'no-cache');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  createReadStream(file).pipe(res);
  return true;
}

function getRepo(entries: Map<string, RepoEntry>, repoId: string): RepoEntry {
  const entry = entries.get(repoId);
  if (!entry) throw new RepoSenseError('E_INVALID_INPUT', `unknown repository: ${repoId}`);
  return entry;
}

async function maybeRecordScan(entry: RepoEntry, report: ScanReport, env: NodeJS.ProcessEnv): Promise<ScanReport> {
  const config = entry.ctx.config;
  if (!config.scan.record || env.REPOSENSE_NO_RECORD === '1') return report;
  try {
    const record = await recordScan({
      report,
      repo: entry.ctx.repo,
      config,
      home: entry.ctx.home,
      trigger: 'dashboard-scan',
      sessionSource: 'dashboard',
      externalSessionId: entry.sessionKey,
    });
    return { ...report, ...(record.scanId ? { scanId: record.scanId } : {}), session: record.session };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...report, session: { status: 'unavailable', notes: [message] } };
  }
}

async function doScan(entry: RepoEntry, overrides: { staleDays?: number | undefined; maxBranches?: number | undefined; recentCommits?: number | undefined }, env: NodeJS.ProcessEnv): Promise<ScanReport> {
  // Clone-ish override by mutating a shallow config copy
  const ctx: RepoContext = {
    ...entry.ctx,
    config: {
      ...entry.ctx.config,
      branches: { ...entry.ctx.config.branches },
      scan: { ...entry.ctx.config.scan },
      history: { ...entry.ctx.config.history },
      workingTree: { ...entry.ctx.config.workingTree },
      remote: { ...entry.ctx.config.remote },
      git: { ...entry.ctx.config.git },
      claude: { ...entry.ctx.config.claude },
      storage: { ...entry.ctx.config.storage },
    },
  };
  if (overrides.staleDays !== undefined) ctx.config.branches.staleDays = overrides.staleDays;
  if (overrides.maxBranches !== undefined) ctx.config.branches.maxBranches = overrides.maxBranches;
  if (overrides.recentCommits !== undefined) ctx.config.scan.recentCommits = overrides.recentCommits;
  const report = await scanRepository(ctx);
  const enriched = await maybeRecordScan(entry, report, env);
  entry.lastScan = enriched;
  entry.lastScanAt = Date.now();
  return enriched;
}

async function ensureScan(entry: RepoEntry, env: NodeJS.ProcessEnv): Promise<ScanReport> {
  if (entry.lastScan) return entry.lastScan;
  if (entry.scanning) return entry.scanning;
  entry.scanning = (async () => {
    try { return await doScan(entry, {}, env); }
    finally { entry.scanning = null; }
  })();
  return entry.scanning;
}

export interface DashboardServer {
  server: Server;
  port: number;
  token: string;
  url: string;
  close(): Promise<void>;
}

export async function startDashboard(options: DashboardOptions): Promise<DashboardServer> {
  const env = options.env ?? process.env;
  const home = resolveHome(env);
  const token = makeToken();
  const requestedPort = options.port ?? 4317;

  // Discover repos
  const entries = new Map<string, RepoEntry>();
  const paths = options.cwdPaths.length > 0 ? options.cwdPaths : [process.cwd()];
  for (const p of paths) {
    const ctx = await openRepository({ cwd: p, env });
    if (!options.record) ctx.config.scan.record = false;
    // stable opaque id per run derived from token+commonDir so it's not guessable/stable across runs
    const id = opaqueId(`${token}\n${ctx.repo.commonDir}\n${ctx.repo.root}`);
    if (!entries.has(id)) {
      entries.set(id, { id, path: ctx.repo.root, ctx, lastScan: null, lastScanAt: 0, scanning: null, lastScanStartedAt: 0, sessionKey: `dashboard-${opaqueId(token)}` });
    }
  }

  // dist/dashboard/server.js -> dist/web (npm); plugin/dist/reposense.mjs -> plugin/web (ADR-0008).
  const staticRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web');

  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      const pathname = url.pathname;

      if (!isLoopbackHost(req.headers.host)) {
        sendJson(res, 403, { error: { code: 'E_FORBIDDEN', message: 'Host header not allowed' } });
        return;
      }
      if (!originAllowed(req.headers.origin, req.headers.host)) {
        sendJson(res, 403, { error: { code: 'E_FORBIDDEN', message: 'Origin not allowed' } });
        return;
      }

      // API routes
      if (pathname.startsWith('/api/')) {
        const auth = req.headers.authorization ?? '';
        const expected = `Bearer ${token}`;
        if (!safeEqual(auth, expected)) {
          sendJson(res, 401, { error: { code: 'E_UNAUTHORIZED', message: 'missing or invalid token' } });
          return;
        }
        if (method !== 'GET' && method !== 'POST') {
          sendJson(res, 405, { error: { code: 'E_INVALID_INPUT', message: 'method not allowed' } });
          return;
        }

        const q = getQuery(url);

        if (pathname === '/api/health' && method === 'GET') {
          sendJson(res, 200, { status: 'ok', version: TOOL_VERSION });
          return;
        }
        if (pathname === '/api/repositories' && method === 'GET') {
          sendJson(res, 200, [...entries.values()].map((e) => ({ id: e.id, name: e.ctx.repo.name, root: e.ctx.repo.root })));
          return;
        }
        if (pathname === '/api/repository' && method === 'GET') {
          const { repo } = repoQuery.parse(q);
          const entry = getRepo(entries, repo);
          const scan = entry.lastScan;
          sendJson(res, 200, {
            id: entry.id,
            name: entry.ctx.repo.name,
            root: entry.ctx.repo.root,
            gitDir: entry.ctx.repo.gitDir,
            commonDir: entry.ctx.repo.commonDir,
            isLinkedWorktree: entry.ctx.repo.isLinkedWorktree,
            shallow: entry.ctx.repo.shallow,
            head: scan?.head ?? null,
            defaultBranch: scan?.defaultBranch ?? null,
            lastScanAt: scan?.generatedAt ?? null,
            lastScanId: scan?.scanId ?? null,
          });
          return;
        }
        if (pathname === '/api/scan' && method === 'GET') {
          const { repo } = repoQuery.parse(q);
          const entry = getRepo(entries, repo);
          const report = await ensureScan(entry, env);
          sendJson(res, 200, report);
          return;
        }
        if (pathname === '/api/scan' && method === 'POST') {
          const { repo } = repoQuery.parse(q);
          const body = scanBodySchema.parse(await readBody(req));
          const entry = getRepo(entries, repo);
          const now = Date.now();
          if (entry.scanning) {
            sendJson(res, 429, { error: { code: 'E_RATE_LIMITED', message: 'scan already in progress' } });
            return;
          }
          if (now - entry.lastScanStartedAt < RATE_LIMIT_MS) {
            sendJson(res, 429, { error: { code: 'E_RATE_LIMITED', message: 'scan rate limited; try again shortly' } });
            return;
          }
          entry.lastScanStartedAt = now;
          entry.scanning = (async () => {
            try { return await doScan(entry, body, env); }
            finally { entry.scanning = null; }
          })();
          const report = await entry.scanning;
          sendJson(res, 200, report);
          return;
        }
        if (pathname === '/api/status' && method === 'GET') {
          const { repo } = repoQuery.parse(q);
          const entry = getRepo(entries, repo);
          const report = await getStatus(entry.ctx);
          sendJson(res, 200, report);
          return;
        }
        if (pathname === '/api/branches' && method === 'GET') {
          const { repo } = repoQuery.parse(q);
          const entry = getRepo(entries, repo);
          const report = await getBranches(entry.ctx, { remote: true });
          sendJson(res, 200, report);
          return;
        }
        if (pathname === '/api/compare' && method === 'GET') {
          const parsed = compareQuery.parse(q);
          const entry = getRepo(entries, parsed.repo);
          const report = await compareRefs(entry.ctx, parsed.base, parsed.head ?? 'HEAD', { maxCommits: 50, files: true });
          sendJson(res, 200, report);
          return;
        }
        if (pathname === '/api/commits' && method === 'GET') {
          const parsed = commitsQuery.parse(q);
          const entry = getRepo(entries, parsed.repo);
          const since = parsed.since ? WhenSchema.parse(parsed.since) : undefined;
          const limit = parsed.limit ? intInRange(1, 5000).parse(parsed.limit) : undefined;
          const report = await getHistory(entry.ctx, {
            ...(parsed.ref ? { ref: parsed.ref } : {}),
            all: parsed.all === 'true' || parsed.all === '1',
            ...(since ? { since } : {}),
            ...(limit ? { maxCount: limit } : {}),
            stat: false,
            stats: true,
          });
          sendJson(res, 200, report);
          return;
        }
        if (pathname.startsWith('/api/commits/') && method === 'GET') {
          const { repo } = repoQuery.parse(q);
          const entry = getRepo(entries, repo);
          const oid = decodeURIComponent(pathname.slice('/api/commits/'.length));
          if (!/^[0-9a-fA-F]{4,64}$/.test(oid)) throw new RepoSenseError('E_INVALID_INPUT', 'invalid commit id');
          const detail = await getCommit(entry.ctx, oid);
          sendJson(res, 200, detail);
          return;
        }
        if (pathname === '/api/changes' && method === 'GET') {
          const { repo } = repoQuery.parse(q);
          const entry = getRepo(entries, repo);
          const { head, workingTree } = await analyzeWorkingTree(entry.ctx.repo, { untracked: entry.ctx.config.workingTree.untracked, maxFiles: entry.ctx.config.workingTree.maxFiles });
          let baseComparison: { baseRef: string; mergeBase: string | null; files: unknown[]; totals: ReturnType<typeof totalsOf>; truncated: boolean } | null = null;
          const scan = entry.lastScan;
          const base = scan?.defaultBranch.comparisonRef ?? null;
          if (base && !head.unborn) {
            try {
              const mb = await entry.ctx.repo.git.run(entry.ctx.repo.root, ['merge-base', 'HEAD', base]);
              const mergeBase = mb.exitCode === 0 ? mb.stdout.toString('utf8').trim() : null;
              const files = mergeBase ? await diffFiles(entry.ctx.repo, base, 'HEAD', true) : [];
              const cap = entry.ctx.config.workingTree.maxFiles;
              baseComparison = { baseRef: base, mergeBase, files: files.slice(0, cap), totals: totalsOf(files), truncated: files.length > cap };
            } catch { baseComparison = null; }
          }
          sendJson(res, 200, { head, workingTree, baseComparison, operation: scan?.operation ?? { state: 'none', detail: null } });
          return;
        }
        if (pathname === '/api/findings' && method === 'GET') {
          const { repo } = repoQuery.parse(q);
          const entry = getRepo(entries, repo);
          const report = await ensureScan(entry, env);
          sendJson(res, 200, { findings: report.findings, generatedAt: report.generatedAt, scanId: report.scanId ?? null });
          return;
        }
        if (pathname === '/api/sessions' && method === 'GET') {
          const { repo } = repoQuery.parse(q);
          const entry = getRepo(entries, repo);
          const data = await readSessions(entry, home);
          sendJson(res, 200, data);
          return;
        }
        if (pathname === '/api/config' && method === 'GET') {
          const { repo } = repoQuery.parse(q);
          const entry = getRepo(entries, repo);
          sendJson(res, 200, {
            config: entry.ctx.config,
            defaultBranch: entry.lastScan?.defaultBranch ?? null,
          });
          return;
        }

        sendJson(res, 404, { error: { code: 'E_NOT_FOUND', message: 'not found' } });
        return;
      }

      // Static
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: { code: 'E_INVALID_INPUT', message: 'method not allowed' } });
        return;
      }
      const served = await serveStatic(res, staticRoot, pathname);
      if (!served) sendJson(res, 404, { error: { code: 'E_NOT_FOUND', message: 'not found' } });
    } catch (error) {
      sendError(res, error);
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : requestedPort;
  const url = `http://127.0.0.1:${port}/#token=${token}`;
  return {
    server, port, token, url,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())),
  };
}

async function readSessions(entry: RepoEntry, home: string): Promise<unknown> {
  try {
    const db = await openDatabase({ home });
    try {
      const repoRow = getRepositoryByCommonDir(db.db, entry.ctx.repo.commonDir);
      if (!repoRow) return { sessions: [], scans: [] };
      // find worktree
      const wt = db.db.prepare('SELECT * FROM worktrees WHERE repository_id = ? AND path_key = ?').get(repoRow.id, normalizePathKey(entry.ctx.repo.root)) as { id: string } | undefined;
      if (!wt) return { sessions: [], scans: [] };
      const sessions = listSessionsForWorktree(db.db, wt.id, 50);
      const scans = listScansForWorktree(db.db, wt.id, 50).map((s) => ({
        id: s.id,
        sessionId: s.sessionId,
        trigger: s.trigger,
        startedAt: s.startedAt,
        durationMs: s.durationMs,
        complete: Boolean(s.complete),
        headBranch: s.headBranch,
        headOid: s.headOid,
        defaultBranch: s.defaultBranch,
        operation: s.operation,
        stagedCount: s.stagedCount,
        unstagedCount: s.unstagedCount,
        untrackedCount: s.untrackedCount,
        conflictedCount: s.conflictedCount,
        branchesSkipped: s.branchesSkipped,
      }));
      // compute diffs between consecutive scans for this worktree
      const diffs: Array<{ scanId: string; baselineScanId: string | null; session: ReturnType<typeof computeSessionSection> }> = [];
      for (let i = 0; i < scans.length; i++) {
        const current = getScanSnapshot(db.db, scans[i]!.id);
        const baseline = i + 1 < scans.length ? getScanSnapshot(db.db, scans[i + 1]!.id) : null;
        if (current) {
          const currentRefs = current.refs;
          // FR-075: classify changed refs with Git ancestry, as since-last-session does.
          const ancestry = baseline ? await gatherAncestry(entry.ctx.repo, baseline, currentRefs, current.scan.defaultComparisonOid) : undefined;
          const session = computeSessionSection({
            baseline,
            current: {
              // minimal fake report shape for diff; easier to compute from stored counts directly
              head: { branch: current.scan.headBranch, oid: current.scan.headOid, detached: Boolean(current.scan.headDetached), unborn: !current.scan.headOid, upstream: null },
              defaultBranch: { name: current.scan.defaultBranch, localRef: null, comparisonRef: current.scan.defaultComparisonRef, source: 'unknown', confidence: 'none' },
              workingTree: {
                clean: current.scan.stagedCount === 0 && current.scan.unstagedCount === 0 && (current.scan.untrackedCount ?? 0) === 0 && current.scan.conflictedCount === 0,
                counts: { staged: current.scan.stagedCount, unstaged: current.scan.unstagedCount, untracked: current.scan.untrackedCount ?? 0, conflicted: current.scan.conflictedCount, deleted: 0, renamed: 0 },
                staged: [], unstaged: [], untracked: [], conflicted: [],
                untrackedScanned: current.scan.untrackedCount !== null,
                lineStats: { staged: { insertions: 0, deletions: 0 }, unstaged: { insertions: 0, deletions: 0 } },
                truncated: false,
              },
              remoteFreshness: { lastFetchAt: current.scan.lastFetchAt, ageHours: null, state: 'unknown', basis: 'FETCH_HEAD' },
              // the rest not used by diff
            } as unknown as ScanReport,
            currentRefs,
            ...(ancestry ? { ancestry } : {}),
            pathsAvailable: false,
            currentDefaultComparisonOid: current.scan.defaultComparisonOid,
          });
          diffs.push({ scanId: scans[i]!.id, baselineScanId: baseline?.scan.id ?? null, session });
        }
      }
      return { sessions, scans, diffs };
    } finally {
      db.close();
    }
  } catch (error) {
    return { sessions: [], scans: [], error: error instanceof Error ? error.message : String(error) };
  }
}

