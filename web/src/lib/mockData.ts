import type {
  Agent,
  AgentPlan,
  DiffFile,
  DiffLine,
  DiffMode,
  FeedbackItem,
  GlobalStats,
  JenkinsConfig,
  JenkinsJobSummary,
  PlanNote,
  PullRequest,
  RepoDeployments,
  ReviewIssue,
  SecretEntry,
  TestCase,
} from '../types';

export const INITIAL_AGENTS: Agent[] = [
  {
    id: 'agent-auth-refresh',
    name: 'auth-refresh',
    cwd: '/Users/dev/work/.harbor/worktrees/api-server-auth',
    targets: [
      {
        id: 'tgt-api-server',
        name: 'api-server',
        path: '/Users/dev/work/.harbor/worktrees/api-server-auth',
        kind: 'worktree',
        branch: 'agent/auth-refresh',
        baseBranch: 'main',
        additions: 64,
        deletions: 15,
        filesChanged: 2,
        prNumber: 412,
      },
      {
        id: 'tgt-web-app',
        name: 'web-app',
        path: '/Users/dev/work/web-app',
        kind: 'repo',
        branch: 'feat/auth-refresh-ui',
        baseBranch: 'main',
        additions: 28,
        deletions: 6,
        filesChanged: 1,
        prNumber: 89,
      },
    ],
    status: 'working',
    statusDetail: 'Coordinating refresh retry between api-server and web-app',
    updatedAt: 'just now',
  },
  {
    id: 'agent-diff-parser',
    name: 'diff-parser',
    cwd: '/Users/dev/work/.harbor/worktrees/harbor-diff',
    targets: [
      {
        id: 'tgt-harbor-diff',
        name: 'harbor',
        path: '/Users/dev/work/.harbor/worktrees/harbor-diff',
        kind: 'worktree',
        branch: 'agent/diff-parser',
        baseBranch: 'main',
        additions: 118,
        deletions: 0,
        filesChanged: 1,
      },
      {
        id: 'tgt-design-docs',
        name: 'design-docs',
        path: '/Users/dev/notes/harbor-specs',
        kind: 'folder',
        additions: 0,
        deletions: 0,
        filesChanged: 0,
      },
    ],
    status: 'needs_attention',
    statusDetail: 'Waiting for permission: run `go test ./internal/git/...`',
    updatedAt: '2m ago',
  },
  {
    id: 'agent-ws-leak',
    name: 'fix-ws-leak',
    cwd: '/Users/dev/work/.harbor/worktrees/harbor-ws',
    targets: [
      {
        id: 'tgt-harbor-ws',
        name: 'harbor',
        path: '/Users/dev/work/.harbor/worktrees/harbor-ws',
        kind: 'worktree',
        branch: 'agent/fix-ws-leak',
        baseBranch: 'main',
        additions: 27,
        deletions: 9,
        filesChanged: 1,
        prNumber: 409,
      },
    ],
    status: 'idle',
    statusDetail: 'Ready for review',
    updatedAt: '11m ago',
  },
  {
    id: 'agent-pr-cache',
    name: 'pr-sync-cache',
    cwd: '/Users/dev/work/.harbor/worktrees/harbor-pr-cache',
    targets: [
      {
        id: 'tgt-harbor-pr-cache',
        name: 'harbor',
        path: '/Users/dev/work/.harbor/worktrees/harbor-pr-cache',
        kind: 'worktree',
        branch: 'agent/pr-sync-cache',
        baseBranch: 'main',
        additions: 42,
        deletions: 8,
        filesChanged: 1,
      },
    ],
    status: 'idle',
    statusDetail: 'Cache TTL tuned to 30s',
    updatedAt: '18m ago',
  },
];

export const INITIAL_TERMINAL_SCROLLBACK: Record<string, string[]> = {
  'agent-auth-refresh': [
    '\x1b[90m╭─ harbor cwd: /Users/dev/work/.harbor/worktrees/api-server-auth\x1b[0m\r\n',
    '\x1b[90m│  --add-dir /Users/dev/work/web-app (repo · feat/auth-refresh-ui)\x1b[0m\r\n',
    '\x1b[1;36mclaude\x1b[0m \x1b[90mv1.0 · Opus\x1b[0m\r\n\r\n',
    '\x1b[34m❯\x1b[0m Fix silent 401 loops when refresh token expires concurrently across tabs (backend + frontend client)\r\n\r\n',
    '\x1b[33m●\x1b[0m \x1b[1mEdit\x1b[0m(api-server/internal/auth/refresh.go)\r\n',
    '  \x1b[32m+ Added singleflight.Group around RefreshToken to coalesce concurrent calls\x1b[0m\r\n',
    '\x1b[33m●\x1b[0m \x1b[1mEdit\x1b[0m(api-server/internal/auth/middleware.go)\r\n',
    '  \x1b[32m+ Clear stale cookie header before retrying upstream request\x1b[0m\r\n',
    '\x1b[33m●\x1b[0m \x1b[1mEdit\x1b[0m(web-app/src/auth/session.ts)\r\n',
    '  \x1b[32m+ Share in-flight refresh promise across concurrent fetch retries\x1b[0m\r\n\r\n',
    '\x1b[32m✻ Verifying cross-repo retry behavior...\x1b[0m\r\n\r\n',
    '\x1b[1;32mclaude>\x1b[0m ',
  ],
  'agent-diff-parser': [
    '\x1b[90m╭─ harbor cwd: /Users/dev/work/.harbor/worktrees/harbor-diff\x1b[0m\r\n',
    '\x1b[90m│  --add-dir /Users/dev/notes/harbor-specs (folder)\x1b[0m\r\n',
    '\x1b[1;36mclaude\x1b[0m \x1b[90mv1.0 · Sonnet\x1b[0m\r\n\r\n',
    '\x1b[34m❯\x1b[0m Implement unified diff parser matching the format in design-docs/diff-contract.md\r\n\r\n',
    '\x1b[33m●\x1b[0m \x1b[1mRead\x1b[0m(/Users/dev/notes/harbor-specs/diff-contract.md)\r\n',
    '  \x1b[90m⎿ Read 64 lines\x1b[0m\r\n',
    '\x1b[33m●\x1b[0m \x1b[1mWrite\x1b[0m(internal/git/diff.go)\r\n',
    '  \x1b[32m+ Created 118 lines\x1b[0m\r\n\r\n',
    '\x1b[31m⚠ Permission requested:\x1b[0m Bash(\x1b[1mgo test ./internal/git/...\x1b[0m)\r\n',
    '  \x1b[90m[y] Allow once   [a] Always allow for session   [n] Deny\x1b[0m\r\n\r\n',
    '\x1b[1;33mclaude (waiting)>\x1b[0m ',
  ],
  'agent-ws-leak': [
    '\x1b[90m╭─ harbor cwd: /Users/dev/work/.harbor/worktrees/harbor-ws (agent/fix-ws-leak)\x1b[0m\r\n',
    '\x1b[1;36mclaude\x1b[0m \x1b[90mv1.0 · Sonnet\x1b[0m\r\n\r\n',
    '\x1b[34m❯\x1b[0m Ensure PTY reader goroutine exits cleanly when WebSocket client disconnects\r\n\r\n',
    '\x1b[33m●\x1b[0m \x1b[1mEdit\x1b[0m(internal/agent/pty_stream.go)\r\n',
    '  \x1b[32m+ Tied read loop to request ctx.Done() and closed subscriber channel\x1b[0m\r\n',
    '\x1b[33m●\x1b[0m \x1b[1mBash\x1b[0m(go test -race ./internal/agent/...)\r\n',
    '  \x1b[32mPASS ok  harbor/internal/agent  0.412s\x1b[0m\r\n\r\n',
    '\x1b[90mDone. Ready for your review in the right pane.\x1b[0m\r\n\r\n',
    '\x1b[1;32mclaude>\x1b[0m ',
  ],
  'agent-pr-cache': [
    '\x1b[90m╭─ harbor cwd: /Users/dev/work/.harbor/worktrees/harbor-pr-cache (agent/pr-sync-cache)\x1b[0m\r\n',
    '\x1b[1;36mclaude\x1b[0m \x1b[90mv1.0 · Haiku\x1b[0m\r\n\r\n',
    '\x1b[34m❯\x1b[0m Add 30s in-memory ETag cache for gh pr view responses\r\n\r\n',
    '\x1b[33m●\x1b[0m \x1b[1mWrite\x1b[0m(internal/github/cache.go)\r\n',
    '  \x1b[32m+ Added TTL cache with single-flight dedupe\x1b[0m\r\n',
    '\x1b[33m●\x1b[0m \x1b[1mBash\x1b[0m(go test ./internal/github/...)\r\n',
    '  \x1b[32mPASS ok  harbor/internal/github  0.184s\x1b[0m\r\n\r\n',
    '\x1b[1;32mclaude>\x1b[0m ',
  ],
};

export const INITIAL_DIFFS: Record<string, Record<DiffMode, DiffFile[]>> = {
  'agent-auth-refresh': {
    working: [
      {
        targetId: 'tgt-api-server',
        targetName: 'api-server',
        targetBranch: 'agent/auth-refresh',
        path: 'internal/auth/refresh.go',
        status: 'modified',
        additions: 14,
        deletions: 5,
        hunks: [
          {
            header: '@@ -38,12 +38,21 @@ func (s *Service) RefreshToken(ctx context.Context, token string) (*TokenPair, error) {',
            oldStart: 38,
            oldLines: 12,
            newStart: 38,
            newLines: 21,
            lines: [
              { type: 'context', oldLine: 38, newLine: 38, content: 'func (s *Service) RefreshToken(ctx context.Context, token string) (*TokenPair, error) {' },
              { type: 'del', oldLine: 39, content: '\tpair, err := s.exchangeToken(ctx, token)' },
              { type: 'del', oldLine: 40, content: '\tif err != nil {' },
              { type: 'del', oldLine: 41, content: '\t\treturn nil, err' },
              { type: 'del', oldLine: 42, content: '\t}' },
              { type: 'del', oldLine: 43, content: '\treturn pair, nil' },
              { type: 'add', newLine: 39, content: '\tres, err, _ := s.sf.Do(tokenHash(token), func() (any, error) {' },
              { type: 'add', newLine: 40, content: '\t\t// Detach cancellation so one cancelled tab does not abort peers' },
              { type: 'add', newLine: 41, content: '\t\tbgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)' },
              { type: 'add', newLine: 42, content: '\t\tdefer cancel()' },
              { type: 'add', newLine: 43, content: '\t\treturn s.exchangeToken(bgCtx, token)' },
              { type: 'add', newLine: 44, content: '\t})' },
              { type: 'add', newLine: 45, content: '\tif err != nil {' },
              { type: 'add', newLine: 46, content: '\t\treturn nil, fmt.Errorf("refresh token exchange: %w", err)' },
              { type: 'add', newLine: 47, content: '\t}' },
              { type: 'add', newLine: 48, content: '\treturn res.(*TokenPair), nil' },
              { type: 'context', oldLine: 44, newLine: 49, content: '}' },
            ],
          },
        ],
      },
      {
        targetId: 'tgt-api-server',
        targetName: 'api-server',
        targetBranch: 'agent/auth-refresh',
        path: 'internal/auth/middleware.go',
        status: 'modified',
        additions: 9,
        deletions: 3,
        hunks: [
          {
            header: '@@ -71,9 +71,15 @@ func (m *Middleware) HandleUnauthorized(w http.ResponseWriter, r *http.Request) {',
            oldStart: 71,
            oldLines: 9,
            newStart: 71,
            newLines: 15,
            lines: [
              { type: 'context', oldLine: 71, newLine: 71, content: '\tpair, err := m.auth.RefreshToken(r.Context(), refreshCookie.Value)' },
              { type: 'del', oldLine: 72, content: '\tif err != nil {' },
              { type: 'del', oldLine: 73, content: '\t\thttp.Error(w, "unauthorized", http.StatusUnauthorized)' },
              { type: 'del', oldLine: 74, content: '\t\treturn' },
              { type: 'add', newLine: 72, content: '\tif err != nil {' },
              { type: 'add', newLine: 73, content: '\t\tm.clearSessionCookies(w)' },
              { type: 'add', newLine: 74, content: '\t\thttp.Error(w, "session expired", http.StatusUnauthorized)' },
              { type: 'add', newLine: 75, content: '\t\treturn' },
              { type: 'add', newLine: 76, content: '\t}' },
              { type: 'add', newLine: 77, content: '\tm.setSessionCookies(w, pair)' },
              { type: 'context', oldLine: 75, newLine: 78, content: '\tr.Header.Set("Authorization", "Bearer "+pair.AccessToken)' },
            ],
          },
        ],
      },
      {
        targetId: 'tgt-web-app',
        targetName: 'web-app',
        targetBranch: 'feat/auth-refresh-ui',
        path: 'src/auth/session.ts',
        status: 'modified',
        additions: 14,
        deletions: 4,
        hunks: [
          {
            header: '@@ -22,8 +22,18 @@ export async function ensureFreshSession(): Promise<string> {',
            oldStart: 22,
            oldLines: 8,
            newStart: 22,
            newLines: 18,
            lines: [
              { type: 'context', oldLine: 22, newLine: 22, content: 'let inflightRefresh: Promise<string> | null = null;' },
              { type: 'del', oldLine: 23, content: 'export async function ensureFreshSession(): Promise<string> {' },
              { type: 'del', oldLine: 24, content: '  const res = await fetch("/api/auth/refresh", { method: "POST" });' },
              { type: 'del', oldLine: 25, content: '  return (await res.json()).accessToken;' },
              { type: 'add', newLine: 23, content: 'export async function ensureFreshSession(): Promise<string> {' },
              { type: 'add', newLine: 24, content: '  if (inflightRefresh) return inflightRefresh;' },
              { type: 'add', newLine: 25, content: '  inflightRefresh = fetch("/api/auth/refresh", { method: "POST" })' },
              { type: 'add', newLine: 26, content: '    .then(async (res) => {' },
              { type: 'add', newLine: 27, content: '      if (!res.ok) throw new Error("refresh_failed");' },
              { type: 'add', newLine: 28, content: '      return (await res.json()).accessToken;' },
              { type: 'add', newLine: 29, content: '    })' },
              { type: 'add', newLine: 30, content: '    .finally(() => { inflightRefresh = null; });' },
              { type: 'add', newLine: 31, content: '  return inflightRefresh;' },
              { type: 'context', oldLine: 26, newLine: 32, content: '}' },
            ],
          },
        ],
      },
    ],
    branch: [
      {
        targetId: 'tgt-api-server',
        targetName: 'api-server',
        targetBranch: 'agent/auth-refresh',
        path: 'internal/auth/refresh.go',
        status: 'modified',
        additions: 46,
        deletions: 11,
        hunks: [
          {
            header: '@@ -12,6 +12,11 @@ type Service struct {',
            oldStart: 12,
            oldLines: 6,
            newStart: 12,
            newLines: 11,
            lines: [
              { type: 'context', oldLine: 12, newLine: 12, content: 'type Service struct {' },
              { type: 'context', oldLine: 13, newLine: 13, content: '\tstore TokenStore' },
              { type: 'add', newLine: 14, content: '\tsf    singleflight.Group' },
              { type: 'add', newLine: 15, content: '\tclock func() time.Time' },
              { type: 'context', oldLine: 14, newLine: 16, content: '}' },
            ],
          },
        ],
      },
      {
        targetId: 'tgt-web-app',
        targetName: 'web-app',
        targetBranch: 'feat/auth-refresh-ui',
        path: 'src/auth/session.ts',
        status: 'modified',
        additions: 28,
        deletions: 6,
        hunks: [
          {
            header: '@@ -22,8 +22,18 @@ export async function ensureFreshSession(): Promise<string> {',
            oldStart: 22,
            oldLines: 8,
            newStart: 22,
            newLines: 18,
            lines: [
              { type: 'context', oldLine: 22, newLine: 22, content: 'let inflightRefresh: Promise<string> | null = null;' },
              { type: 'add', newLine: 24, content: '  if (inflightRefresh) return inflightRefresh;' },
              { type: 'context', oldLine: 26, newLine: 32, content: '}' },
            ],
          },
        ],
      },
    ],
  },
  'agent-diff-parser': {
    working: [
      {
        targetId: 'tgt-harbor-diff',
        targetName: 'harbor',
        targetBranch: 'agent/diff-parser',
        path: 'internal/git/diff.go',
        status: 'added',
        additions: 118,
        deletions: 0,
        hunks: [
          {
            header: '@@ -0,0 +1,15 @@',
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 15,
            lines: [
              { type: 'add', newLine: 1, content: 'package git' },
              { type: 'add', newLine: 2, content: '' },
              { type: 'add', newLine: 3, content: 'func ParseUnifiedDiff(raw string) ([]DiffFile, error) {' },
              { type: 'add', newLine: 4, content: '\tvar files []DiffFile' },
              { type: 'add', newLine: 5, content: '\tvar current *DiffFile' },
              { type: 'add', newLine: 6, content: '\tvar hunk *DiffHunk' },
              { type: 'add', newLine: 7, content: '\tfor _, line := range strings.Split(raw, "\\n") {' },
              { type: 'add', newLine: 8, content: '\t\tif strings.HasPrefix(line, "diff --git ") {' },
              { type: 'add', newLine: 9, content: '\t\t\tfiles = append(files, DiffFile{Status: "modified"})' },
              { type: 'add', newLine: 10, content: '\t\t\tcurrent = &files[len(files)-1]' },
              { type: 'add', newLine: 11, content: '\t\t\thunk = nil' },
              { type: 'add', newLine: 12, content: '\t\t}' },
              { type: 'add', newLine: 13, content: '\t}' },
              { type: 'add', newLine: 14, content: '\treturn files, nil' },
              { type: 'add', newLine: 15, content: '}' },
            ],
          },
        ],
      },
    ],
    branch: [
      {
        targetId: 'tgt-harbor-diff',
        targetName: 'harbor',
        targetBranch: 'agent/diff-parser',
        path: 'internal/git/diff.go',
        status: 'added',
        additions: 118,
        deletions: 0,
        hunks: [
          {
            header: '@@ -0,0 +1,15 @@',
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 15,
            lines: [
              { type: 'add', newLine: 1, content: 'package git' },
              { type: 'add', newLine: 3, content: 'func ParseUnifiedDiff(raw string) ([]DiffFile, error) {' },
              { type: 'add', newLine: 14, content: '\treturn files, nil' },
              { type: 'add', newLine: 15, content: '}' },
            ],
          },
        ],
      },
    ],
  },
  'agent-ws-leak': {
    working: [
      {
        targetId: 'tgt-harbor-ws',
        targetName: 'harbor',
        targetBranch: 'agent/fix-ws-leak',
        path: 'internal/agent/pty_stream.go',
        status: 'modified',
        additions: 27,
        deletions: 9,
        hunks: [
          {
            header: '@@ -44,11 +44,16 @@ func (s *Session) Subscribe(ctx context.Context) <-chan []byte {',
            oldStart: 44,
            oldLines: 11,
            newStart: 44,
            newLines: 16,
            lines: [
              { type: 'context', oldLine: 44, newLine: 44, content: 'func (s *Session) Subscribe(ctx context.Context) <-chan []byte {' },
              { type: 'add', newLine: 45, content: '\tch := make(chan []byte, 64)' },
              { type: 'add', newLine: 46, content: '\ts.mu.Lock()' },
              { type: 'add', newLine: 47, content: '\ts.subs[ch] = struct{}{}' },
              { type: 'add', newLine: 48, content: '\ts.mu.Unlock()' },
              { type: 'add', newLine: 49, content: '\tgo func() {' },
              { type: 'add', newLine: 50, content: '\t\t<-ctx.Done()' },
              { type: 'add', newLine: 51, content: '\t\ts.unsubscribe(ch)' },
              { type: 'add', newLine: 52, content: '\t}()' },
              { type: 'del', oldLine: 48, content: '\treturn s.legacyCh' },
              { type: 'add', newLine: 53, content: '\treturn ch' },
              { type: 'context', oldLine: 49, newLine: 54, content: '}' },
            ],
          },
        ],
      },
    ],
    branch: [
      {
        targetId: 'tgt-harbor-ws',
        targetName: 'harbor',
        targetBranch: 'agent/fix-ws-leak',
        path: 'internal/agent/pty_stream.go',
        status: 'modified',
        additions: 27,
        deletions: 9,
        hunks: [
          {
            header: '@@ -44,11 +44,16 @@ func (s *Session) Subscribe(ctx context.Context) <-chan []byte {',
            oldStart: 44,
            oldLines: 11,
            newStart: 44,
            newLines: 16,
            lines: [
              { type: 'context', oldLine: 44, newLine: 44, content: 'func (s *Session) Subscribe(ctx context.Context) <-chan []byte {' },
              { type: 'add', newLine: 45, content: '\tch := make(chan []byte, 64)' },
              { type: 'add', newLine: 53, content: '\treturn ch' },
              { type: 'context', oldLine: 49, newLine: 54, content: '}' },
            ],
          },
        ],
      },
    ],
  },
  'agent-pr-cache': {
    working: [
      {
        targetId: 'tgt-harbor-pr-cache',
        targetName: 'harbor',
        targetBranch: 'agent/pr-sync-cache',
        path: 'internal/github/cache.go',
        status: 'added',
        additions: 42,
        deletions: 8,
        hunks: [
          {
            header: '@@ -0,0 +1,12 @@',
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 12,
            lines: [
              { type: 'add', newLine: 1, content: 'package github' },
              { type: 'add', newLine: 2, content: '' },
              { type: 'add', newLine: 3, content: 'type Cache struct {' },
              { type: 'add', newLine: 4, content: '\tttl time.Duration' },
              { type: 'add', newLine: 5, content: '\tmu  sync.RWMutex' },
              { type: 'add', newLine: 6, content: '}' },
            ],
          },
        ],
      },
    ],
    branch: [
      {
        targetId: 'tgt-harbor-pr-cache',
        targetName: 'harbor',
        targetBranch: 'agent/pr-sync-cache',
        path: 'internal/github/cache.go',
        status: 'added',
        additions: 42,
        deletions: 8,
        hunks: [
          {
            header: '@@ -0,0 +1,6 @@',
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 6,
            lines: [
              { type: 'add', newLine: 1, content: 'package github' },
              { type: 'add', newLine: 3, content: 'type Cache struct {' },
              { type: 'add', newLine: 6, content: '}' },
            ],
          },
        ],
      },
    ],
  },
};

export const INITIAL_PRS: Record<string, PullRequest[]> = {
  'agent-auth-refresh': [
    {
      targetId: 'tgt-api-server',
      targetName: 'api-server',
      targetBranch: 'agent/auth-refresh',
      number: 412,
      title: 'auth: coalesce concurrent token refreshes with singleflight',
      url: 'https://github.com/harbor-dev/api-server/pull/412',
      state: 'open',
      checks: [
        { name: 'go-test / unit', status: 'pass', duration: '18s' },
        { name: 'golangci-lint', status: 'pass', duration: '9s' },
        { name: 'auth-integration', status: 'fail', duration: '42s' },
      ],
      threads: [
        {
          id: 'pr-th-1',
          author: 'mchen',
          filePath: 'internal/auth/refresh.go',
          lineNumber: 39,
          codeSnippet: 'res, err, _ := s.sf.Do(tokenHash(token), func() (any, error) {',
          body: 'If `exchangeToken` returns a transient 5xx, should we call `s.sf.Forget(tokenHash(token))` or is singleflight already scoped per-flight here?',
          resolved: false,
          createdAt: '14m ago',
        },
        {
          id: 'pr-th-2',
          author: 'priya-k',
          filePath: 'internal/auth/middleware.go',
          lineNumber: 73,
          codeSnippet: 'm.clearSessionCookies(w)',
          body: 'Careful: clearing cookies on a background XHR might log the user out if another request already rotated the cookie. Can we only clear when error is `ErrInvalidRefreshToken`?',
          resolved: false,
          createdAt: '8m ago',
        },
        {
          id: 'pr-th-3',
          author: 'mchen',
          filePath: 'internal/auth/refresh.go',
          lineNumber: 14,
          codeSnippet: 'sf singleflight.Group',
          body: 'Nice use of stdlib-adjacent singleflight here.',
          resolved: true,
          createdAt: '22m ago',
        },
      ],
    },
    {
      targetId: 'tgt-web-app',
      targetName: 'web-app',
      targetBranch: 'feat/auth-refresh-ui',
      number: 89,
      title: 'auth: share in-flight refresh promise across concurrent fetch calls',
      url: 'https://github.com/harbor-dev/web-app/pull/89',
      state: 'open',
      checks: [
        { name: 'vitest', status: 'pass', duration: '11s' },
        { name: 'typecheck', status: 'pass', duration: '6s' },
      ],
      threads: [
        {
          id: 'pr-th-web-1',
          author: 'priya-k',
          filePath: 'src/auth/session.ts',
          lineNumber: 27,
          codeSnippet: 'if (!res.ok) throw new Error("refresh_failed");',
          body: 'If the server returns 401 here we should also trigger `redirectToLogin()` so the caller does not loop.',
          resolved: false,
          createdAt: '5m ago',
        },
      ],
    },
  ],
  'agent-diff-parser': [],
  'agent-ws-leak': [
    {
      targetId: 'tgt-harbor-ws',
      targetName: 'harbor',
      targetBranch: 'agent/fix-ws-leak',
      number: 409,
      title: 'agent: unsubscribe PTY listener on websocket context cancel',
      url: 'https://github.com/harbor-dev/harbor/pull/409',
      state: 'open',
      checks: [
        { name: 'go-test / unit', status: 'pass', duration: '14s' },
        { name: 'go-test -race', status: 'pass', duration: '26s' },
      ],
      threads: [],
    },
  ],
  'agent-pr-cache': [],
};

export const INITIAL_REVIEW_ISSUES: Record<string, ReviewIssue[]> = {
  'agent-auth-refresh': [
    {
      id: 'iss-auth-1',
      agentId: 'agent-auth-refresh',
      targetId: 'tgt-api-server',
      targetName: 'api-server',
      filePath: 'internal/auth/refresh.go',
      lineNumber: 41,
      severity: 'high',
      category: 'race',
      title: 'Detached context outlives revoked token & caches transient 5xx',
      detail:
        'Using context.WithoutCancel keeps the upstream call alive even when all tabs close, and singleflight shares transient 5xx failures across callers.',
      suggestion: 's.sf.Forget(tokenHash(token)) on non-auth errors and bound timeout to 5s',
      status: 'open',
      createdAt: 'just now',
    },
    {
      id: 'iss-auth-2',
      agentId: 'agent-auth-refresh',
      targetId: 'tgt-api-server',
      targetName: 'api-server',
      filePath: 'internal/auth/middleware.go',
      lineNumber: 73,
      severity: 'high',
      category: 'bug',
      title: 'Unconditional cookie clear logs out users on transient network errors',
      detail:
        'clearSessionCookies runs for every RefreshToken error (including 502/timeout), unexpectedly logging out active users.',
      suggestion: 'if errors.Is(err, ErrInvalidRefreshToken) { m.clearSessionCookies(w) }',
      status: 'open',
      createdAt: 'just now',
    },
    {
      id: 'iss-auth-3',
      agentId: 'agent-auth-refresh',
      targetId: 'tgt-web-app',
      targetName: 'web-app',
      filePath: 'src/auth/session.ts',
      lineNumber: 27,
      severity: 'medium',
      category: 'edge-case',
      title: '401 refresh failure rejects without redirecting to login',
      detail:
        'When /api/auth/refresh returns 401, callers retry or hang instead of transitioning to the login screen once.',
      suggestion: 'if (res.status === 401) redirectToLogin();',
      status: 'open',
      createdAt: 'just now',
    },
    {
      id: 'iss-auth-4',
      agentId: 'agent-auth-refresh',
      targetId: 'tgt-api-server',
      targetName: 'api-server',
      filePath: 'internal/auth/refresh.go',
      lineNumber: 92,
      severity: 'low',
      category: 'quality',
      title: 'Emit structured metric tag for token family rotation latency',
      detail:
        'Deferred for follow-up observability ticket after the singleflight mutex fix lands.',
      status: 'dismissed',
      resolution: 'deferred',
      createdAt: '2m ago',
    },
  ],
};

interface FixPatch {
  replaceLine: number;
  replacementLines: string[];
}

const ISSUE_FIX_PATCHES: Record<string, FixPatch> = {
  'iss-auth-1': {
    replaceLine: 41,
    replacementLines: [
      '\t\tbgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)',
      '\t\tdefer cancel()',
      '\t\tpair, err := s.exchangeToken(bgCtx, token)',
      '\t\tif err != nil && !errors.Is(err, ErrInvalidRefreshToken) {',
      '\t\t\ts.sf.Forget(tokenHash(token))',
      '\t\t}',
      '\t\treturn pair, err',
    ],
  },
  'iss-auth-2': {
    replaceLine: 73,
    replacementLines: [
      '\t\tif errors.Is(err, ErrInvalidRefreshToken) {',
      '\t\t\tm.clearSessionCookies(w)',
      '\t\t}',
    ],
  },
  'iss-auth-3': {
    replaceLine: 27,
    replacementLines: [
      '      if (res.status === 401) redirectToLogin();',
      '      if (!res.ok) throw new Error("refresh_failed");',
    ],
  },
};

function recalcFileStats(file: DiffFile): DiffFile {
  let additions = 0;
  let deletions = 0;
  for (const h of file.hunks) {
    for (const l of h.lines) {
      if (l.type === 'add') additions++;
      else if (l.type === 'del') deletions++;
    }
  }
  return { ...file, additions, deletions };
}

function patchLineInFiles(
  files: DiffFile[],
  targetId: string,
  filePath: string,
  lineNumber: number,
  replacementLines: string[],
): DiffFile[] {
  return files.map((file) => {
    if (file.targetId !== targetId || file.path !== filePath) return file;

    let patched = false;
    const nextHunks = file.hunks.map((hunk) => {
      const nextLines: DiffLine[] = [];
      for (const line of hunk.lines) {
        const lineNum = line.newLine ?? line.oldLine;
        if (!patched && line.type !== 'del' && lineNum === lineNumber) {
          patched = true;
          nextLines.push({
            type: 'del',
            oldLine: lineNum,
            content: line.content,
          });
          replacementLines.forEach((text, idx) => {
            nextLines.push({
              type: 'add',
              newLine: lineNum + idx,
              content: text,
            });
          });
        } else {
          nextLines.push(line);
        }
      }
      return { ...hunk, lines: nextLines };
    });

    return recalcFileStats({ ...file, hunks: nextHunks });
  });
}

export function applyMockFixToDiff(
  files: DiffFile[],
  issue: ReviewIssue,
): DiffFile[] {
  const patch = ISSUE_FIX_PATCHES[issue.id];
  if (!patch) return files;
  return patchLineInFiles(
    files,
    issue.targetId,
    issue.filePath,
    patch.replaceLine,
    patch.replacementLines,
  );
}

export function applyFeedbackToDiff(
  files: DiffFile[],
  item: FeedbackItem,
): DiffFile[] {
  if (item.lineNumber === undefined) return files;
  return files.map((file) => {
    if (file.targetId !== item.targetId || file.path !== item.filePath) {
      return file;
    }
    let updated = false;
    const nextHunks = file.hunks.map((hunk) => {
      const nextLines: DiffLine[] = [];
      for (const line of hunk.lines) {
        const num = line.newLine ?? line.oldLine;
        if (!updated && line.type !== 'del' && num === item.lineNumber) {
          updated = true;
          nextLines.push(line);
          nextLines.push({
            type: 'add',
            newLine: (num ?? 0) + 1,
            content: `// addressed: ${item.body.slice(0, 64)}`,
          });
        } else {
          nextLines.push(line);
        }
      }
      return { ...hunk, lines: nextLines };
    });
    return recalcFileStats({ ...file, hunks: nextHunks });
  });
}

export const INITIAL_PLAN_HISTORY: Record<string, AgentPlan[]> = {
  'agent-auth-refresh': [
    {
      id: 'plan-auth-refresh',
      agentId: 'agent-auth-refresh',
      title: 'Single-flight token rotation & 401 replay',
      summary:
        'Serialize concurrent refresh calls on backend and web client.',
      version: 1,
      status: 'draft',
      questions: [
        'When refresh reuse is detected, should we revoke only the active device family or all active sessions for the user?',
      ],
      risks: [
        'Without a per-user mutex in RefreshHandler, two concurrent requests can trigger false-positive reuse revocation.',
      ],
      steps: [
        {
          id: 'step-1',
          title: 'Enforce per-family mutex during refresh rotation',
          detail:
            'Wrap token family validation and new refresh token issuance inside a single transaction/lock before returning the rotated pair.',
          files: [
            {
              targetName: 'api-server',
              filePath: 'internal/auth/refresh.go',
              lineNumber: 34,
            },
          ],
          status: 'done',
        },
        {
          id: 'step-2',
          title: 'Add single-flight refresh lock in browser auth client',
          detail:
            'Share one in-flight refresh Promise across concurrent 401 responses.',
          files: [
            {
              targetName: 'web-app',
              filePath: 'src/auth/session.ts',
              lineNumber: 18,
            },
          ],
          status: 'in_progress',
        },
        {
          id: 'step-3',
          title: 'Propagate structured reuse-detection error codes',
          detail:
            'Return 401 token_reused from api-server so the web client clears local state immediately instead of retrying.',
          files: [
            {
              targetName: 'api-server',
              filePath: 'internal/auth/refresh.go',
              lineNumber: 62,
            },
            {
              targetName: 'web-app',
              filePath: 'src/auth/session.ts',
              lineNumber: 41,
            },
          ],
          status: 'pending',
        },
      ],
      updatedAt: '4m ago',
    },
  ],
};

export const INITIAL_PLANS: Record<string, AgentPlan> = {
  'agent-auth-refresh': {
    id: 'plan-auth-refresh',
    agentId: 'agent-auth-refresh',
    title: 'Single-flight token rotation & 401 replay',
    summary:
      'Serialize concurrent refresh calls on both backend and browser client so rotating tokens do not invalidate parallel tab requests.',
    version: 2,
    status: 'draft',
    questions: [
      'When refresh reuse is detected, should we revoke only the active device family or all active sessions for the user?',
    ],
    decisionOptions: [
      {
        question:
          'When refresh reuse is detected, should we revoke only the active device family or all active sessions for the user?',
        options: ['Active device family only', 'All active user sessions'],
        recommended: 'Active device family only',
      },
    ],
    risks: [
      'Without a per-user mutex in RefreshHandler, two concurrent requests can trigger false-positive reuse revocation.',
      'Replaying queued 401 requests in web-app must bypass the interceptor to avoid infinite retry loops.',
    ],
    steps: [
      {
        id: 'step-1',
        title: 'Enforce per-family mutex during refresh rotation',
        detail:
          'Wrap token family validation and new refresh token issuance inside a single transaction/lock before returning the rotated pair.',
        files: [
          {
            targetName: 'api-server',
            filePath: 'internal/auth/refresh.go',
            lineNumber: 34,
          },
        ],
        status: 'done',
      },
      {
        id: 'step-2',
        title: 'Add single-flight refresh lock in browser auth client',
        detail:
          'Share one in-flight refresh Promise across concurrent 401 responses and replay buffered requests once with the fresh Bearer header.',
        files: [
          {
            targetName: 'web-app',
            filePath: 'src/auth/session.ts',
            lineNumber: 18,
          },
        ],
        status: 'in_progress',
      },
      {
        id: 'step-3',
        title: 'Propagate structured reuse-detection error codes',
        detail:
          'Return 401 token_reused from api-server so the web client clears local state immediately instead of retrying.',
        files: [
          {
            targetName: 'api-server',
            filePath: 'internal/auth/refresh.go',
            lineNumber: 62,
          },
          {
            targetName: 'web-app',
            filePath: 'src/auth/session.ts',
            lineNumber: 41,
          },
        ],
        status: 'pending',
      },
      {
        id: 'step-4',
        title: 'Run race tests across concurrent refresh callers',
        detail:
          'Execute go test -race ./internal/auth/... and verify multi-tab replay behavior in unit tests.',
        status: 'pending',
      },
    ],
    verification: [
      {
        id: 'verify-1',
        label: 'Run race tests across concurrent refresh callers',
        command: 'go test -race ./internal/auth/...',
        status: 'pending',
      },
      {
        id: 'verify-2',
        label: 'Confirm parallel 401 responses trigger one refresh call in Network tab',
        status: 'pending',
      },
    ],
    updatedAt: 'just now',
  },
  'agent-diff-parser': {
    id: 'plan-diff-parser',
    agentId: 'agent-diff-parser',
    title: 'Unified git diff parser & intra-line matcher',
    summary:
      'Parse multi-file unified diffs cleanly, preserve renames/deletes, and compute hunk stats without blocking the HTTP handler.',
    version: 1,
    status: 'approved',
    questions: [],
    risks: [
      'Binary patches and mode-only git changes lack @@ hunk headers and must still produce file summaries.',
    ],
    steps: [
      {
        id: 'dp-1',
        title: 'Implement streaming hunk parser matching diff-contract.md',
        detail: 'Parse file headers, old/new line numbers, and hunk counters in internal/git/diff.go.',
        files: [
          {
            targetName: 'harbor',
            filePath: 'internal/git/diff.go',
            lineNumber: 12,
          },
        ],
        status: 'done',
      },
      {
        id: 'dp-2',
        title: 'Handle binary & mode-only git entries',
        detail: 'Emit empty hunks with accurate status flags when no @@ header is present.',
        status: 'in_progress',
      },
    ],
    updatedAt: '2m ago',
  },
  'agent-ws-leak': {
    id: 'plan-ws-leak',
    agentId: 'agent-ws-leak',
    title: 'Tie PTY subscriber lifecycle to WebSocket context',
    summary:
      'Ensure disconnected clients unsubscribe immediately and clean up goroutines without panicking on closed channels.',
    version: 1,
    status: 'completed',
    questions: [],
    risks: [],
    steps: [
      {
        id: 'ws-1',
        title: 'Bind PTY stream loop to ctx.Done() with deferred unsubscribe',
        detail: 'Drain/remove closed subscriber channel inside pty_stream.go.',
        files: [
          {
            targetName: 'harbor',
            filePath: 'internal/agent/pty_stream.go',
            lineNumber: 14,
          },
        ],
        status: 'done',
      },
    ],
    updatedAt: '11m ago',
  },
};

export function reviseMockPlan(
  plan: AgentPlan,
  notes: PlanNote[],
): AgentPlan {
  const stepNotesByStepId = new Map<string, PlanNote[]>();
  const globalNotes: PlanNote[] = [];

  for (const note of notes) {
    if (note.stepId) {
      const list = stepNotesByStepId.get(note.stepId) ?? [];
      list.push(note);
      stepNotesByStepId.set(note.stepId, list);
    } else {
      globalNotes.push(note);
    }
  }

  const nextSteps = plan.steps.map((step) => {
    const attached = stepNotesByStepId.get(step.id);
    if (!attached || attached.length === 0) return step;
    const summaryNote = attached
      .map((n) => `${n.kind === 'question' ? 'Answered' : 'Updated'}: ${n.body}`)
      .join(' · ');
    return {
      ...step,
      detail: `${step.detail} [${summaryNote}]`,
    };
  });

  if (globalNotes.some((n) => n.kind === 'suggestion')) {
    const combined = globalNotes
      .filter((n) => n.kind === 'suggestion')
      .map((n) => n.body)
      .join('; ');
    nextSteps.push({
      id: `step-${nextSteps.length + 1}`,
      title: 'Incorporate review follow-up',
      detail: combined,
      status: 'pending',
    });
  }

  const answeredAny = notes.some((n) => n.kind === 'question');

  return {
    ...plan,
    version: plan.version + 1,
    status: 'draft',
    questions: answeredAny ? [] : plan.questions,
    steps: nextSteps,
    updatedAt: 'just now',
  };
}

export const INITIAL_DEPLOYMENTS: Record<string, RepoDeployments[]> = {
  'agent-auth-refresh': [
    {
      targetId: 'tgt-api-server',
      targetName: 'api-server',
      repo: 'h4r0015k/api-server',
      defaultBranch: 'main',
      currentBranch: 'agent/auth-refresh',
      updatedAt: 'just now',
      environments: [
        {
          id: 100,
          provider: 'jenkins',
          name: 'dev2',
          protected: false,
          state: 'active',
          ref: 'agent/auth-refresh',
          sha: '8f41c2a',
          actor: 'h4r0015k',
          updatedAt: '4m ago',
          url: 'https://jenkins.acme-internal.example/job/deploy/job/api-server-dev2/142/',
        },
        {
          id: 101,
          provider: 'github',
          name: 'staging',
          protected: false,
          state: 'active',
          ref: 'agent/auth-refresh',
          sha: '8f41c2a',
          actor: 'h4r0015k',
          updatedAt: '6m ago',
          url: 'https://staging.api.example.dev',
          deploymentId: 9012,
        },
        {
          id: 102,
          provider: 'github',
          name: 'production',
          protected: true,
          state: 'active',
          ref: 'main',
          sha: '4e91b02',
          actor: 'h4r0015k',
          updatedAt: '2h ago',
          url: 'https://api.example.dev',
          deploymentId: 8994,
        },
      ],
      workflows: [
        {
          id: 500,
          provider: 'jenkins',
          environment: 'dev2',
          buildJobPath: 'deploy/api-server-feature-artifact',
          recentArtifacts: [
            {
              number: 2194,
              branch: 'agent/auth-refresh',
              sha: '8f41c2a',
              timestamp: '2026-12-09 08:31:28 UTC',
              createdAt: '4m ago',
              url: 'https://jenkins.acme-internal.example/job/deploy/job/api-server-feature-artifact/2194/',
            },
            {
              number: 2193,
              branch: 'main',
              sha: '4e91b02',
              timestamp: '2026-12-09 06:15:10 UTC',
              createdAt: '2h ago',
              url: 'https://jenkins.acme-internal.example/job/deploy/job/api-server-feature-artifact/2193/',
            },
          ],
          name: 'Jenkins · api-server-dev2',
          path: 'deploy/api-server-dev2',
          defaultRef: 'agent/auth-refresh',
          inputs: [
            {
              name: 'BRANCH',
              description: 'Git branch or ref to build',
              type: 'string',
              default: 'agent/auth-refresh',
            },
            {
              name: 'RUN_MIGRATIONS',
              description: 'Execute pending DB migrations after rollout',
              type: 'boolean',
              default: 'false',
            },
          ],
        },
        {
          id: 501,
          provider: 'github',
          name: 'Deploy API Service',
          path: '.github/workflows/deploy.yml',
          defaultRef: 'agent/auth-refresh',
          inputs: [
            {
              name: 'environment',
              description: 'Target environment',
              required: true,
              type: 'choice',
              default: 'staging',
              options: ['staging', 'production'],
            },
            {
              name: 'dry_run',
              description: 'Validate migration plan without shifting traffic',
              type: 'boolean',
              default: 'false',
            },
            {
              name: 'image_tag',
              description: 'Optional custom OCI image tag',
              type: 'string',
              default: '',
            },
          ],
        },
        {
          id: 502,
          provider: 'github',
          name: 'Build Release Artifact',
          path: '.github/workflows/release.yml',
          defaultRef: 'main',
        },
      ],
      pendingApprovals: [
        {
          id: 'appr-102-8841',
          runId: 8841201,
          runName: 'Deploy API Service',
          workflowPath: '.github/workflows/deploy.yml',
          environmentId: 102,
          environmentName: 'production',
          ref: 'agent/auth-refresh',
          sha: '8f41c2a',
          actor: 'h4r0015k',
          requestedAt: '2m ago',
          url: 'https://github.com/h4r0015k/api-server/actions/runs/8841201',
        },
      ],
      runs: [
        {
          id: 910142,
          provider: 'jenkins',
          buildNumber: 142,
          chainStage: 'chained_complete',
          upstreamBuildNumber: 2194,
          upstreamJobName: 'api-server-feature-artifact',
          upstreamBuildUrl:
            'https://jenkins.acme-internal.example/job/deploy/job/api-server-feature-artifact/2194/',
          name: 'api-server-dev2',
          workflowPath: 'deploy/api-server-dev2',
          environment: 'dev2',
          ref: 'agent/auth-refresh',
          sha: '8f41c2a',
          status: 'success',
          actor: 'h4r0015k',
          createdAt: '4m ago',
          duration: '1m 09s',
          url: 'https://jenkins.acme-internal.example/job/deploy/job/api-server-dev2/142/',
        },
        {
          id: 8841201,
          provider: 'github',
          name: 'Deploy API Service',
          workflowPath: '.github/workflows/deploy.yml',
          environment: 'production',
          ref: 'agent/auth-refresh',
          sha: '8f41c2a',
          status: 'waiting',
          actor: 'h4r0015k',
          createdAt: '2m ago',
          url: 'https://github.com/h4r0015k/api-server/actions/runs/8841201',
        },
        {
          id: 8841180,
          name: 'Deploy API Service',
          workflowPath: '.github/workflows/deploy.yml',
          environment: 'staging',
          ref: 'agent/auth-refresh',
          sha: '3a19d04',
          status: 'failure',
          actor: 'h4r0015k',
          createdAt: '14m ago',
          duration: '42s',
          url: 'https://github.com/h4r0015k/api-server/actions/runs/8841180',
          failedSummary: 'Step "Run integration smoke check" exited with code 1 (401 on /v1/auth/refresh reuse test).',
          failedLogSnippet: [
            'smoke-test | POST /v1/auth/refresh -> HTTP 401 {"code":"token_reused"}',
            'smoke-test | expected singleflight peer request to reuse rotated token pair',
            'Error: Process completed with exit code 1.',
          ].join('\n'),
        },
        {
          id: 8840950,
          name: 'Deploy API Service',
          workflowPath: '.github/workflows/deploy.yml',
          environment: 'production',
          ref: 'main',
          sha: '4e91b02',
          status: 'success',
          actor: 'h4r0015k',
          createdAt: '2h ago',
          duration: '1m 18s',
          url: 'https://github.com/h4r0015k/api-server/actions/runs/8840950',
        },
      ],
    },
    {
      targetId: 'tgt-web-app',
      targetName: 'web-app',
      repo: 'h4r0015k/web-app',
      defaultBranch: 'main',
      currentBranch: 'feat/auth-refresh-ui',
      updatedAt: 'just now',
      environments: [
        {
          id: 201,
          name: 'github-pages',
          protected: false,
          state: 'active',
          ref: 'main',
          sha: 'c70e21b',
          actor: 'h4r0015k',
          updatedAt: '38m ago',
          url: 'https://nikhilsahani.com/harbor/',
          deploymentId: 7110,
        },
      ],
      workflows: [
        {
          id: 601,
          name: 'Deploy Harbor to GitHub Pages',
          path: '.github/workflows/pages.yml',
          defaultRef: 'main',
        },
      ],
      pendingApprovals: [],
      runs: [
        {
          id: 7710023,
          name: 'Deploy Harbor to GitHub Pages',
          workflowPath: '.github/workflows/pages.yml',
          environment: 'github-pages',
          ref: 'main',
          sha: 'c70e21b',
          status: 'success',
          actor: 'h4r0015k',
          createdAt: '38m ago',
          duration: '34s',
          url: 'https://github.com/h4r0015k/web-app/actions/runs/7710023',
        },
      ],
    },
  ],
  'agent-ws-leak': [
    {
      targetId: 'tgt-harbor-ws',
      targetName: 'harbor',
      repo: 'h4r0015k/harbor',
      defaultBranch: 'main',
      currentBranch: 'agent/fix-ws-leak',
      updatedAt: '11m ago',
      environments: [
        {
          id: 301,
          name: 'github-pages',
          protected: false,
          state: 'active',
          ref: 'master',
          sha: 'a4de5a0',
          actor: 'h4r0015k',
          updatedAt: '12m ago',
          url: 'https://nikhilsahani.com/harbor/',
          deploymentId: 6501,
        },
      ],
      workflows: [
        {
          id: 701,
          name: 'Deploy Harbor to GitHub Pages',
          path: '.github/workflows/pages.yml',
          defaultRef: 'master',
        },
      ],
      pendingApprovals: [],
      runs: [
        {
          id: 4667782,
          name: 'Deploy Harbor to GitHub Pages',
          workflowPath: '.github/workflows/pages.yml',
          environment: 'github-pages',
          ref: 'master',
          sha: 'a4de5a0',
          status: 'success',
          actor: 'h4r0015k',
          createdAt: '12m ago',
          duration: '39s',
          url: 'https://github.com/h4r0015k/harbor/actions/runs/4667782',
        },
      ],
    },
  ],
};

const DEFAULT_MOCK_TESTS: TestCase[] = [
  {
    id: 'tc-token-rotate',
    title: 'Concurrent refresh token rotation returns single active token',
    owner: 'agent',
    stage: 'local',
    status: 'passed',
    command: 'go test -race -run TestTokenRotation ./internal/auth',
    expected: 'Parallel callers reuse one rotated refresh token without revoking the chain.',
    evidence: 'ok harbor/internal/auth 0.42s (3 subtests passed under -race)',
    filePath: 'internal/auth/refresh.go',
    source: 'review',
    updatedAt: '4m ago',
  },
  {
    id: 'tc-ws-reconnect',
    title: 'WebSocket reconnect replays clean UTF-8 scrollback boundary',
    owner: 'agent',
    stage: 'local',
    status: 'failed',
    command: 'go test -race -run TestWSReconnect ./internal/server',
    expected: 'Reconnected client receives valid UTF-8 chunks without splitting CSI sequences.',
    evidence: 'FAIL: TestWSReconnect (expected valid UTF-8 prefix, got 0x80 continuation byte at offset 0)',
    filePath: 'internal/terminal/ring.go',
    source: 'issue',
    updatedAt: '2m ago',
  },
  {
    id: 'tc-discard-confirm',
    title: 'File discard endpoint restores tracked files and deletes untracked files',
    owner: 'agent',
    stage: 'local',
    status: 'pending',
    command: 'go test -run TestDiscardFileChange ./internal/git',
    expected: 'Tracked file reverts via git checkout; untracked file is removed within repo root.',
    filePath: 'internal/git/diff.go',
    source: 'diff',
    updatedAt: 'just now',
  },
  {
    id: 'tc-manual-session-modal',
    title: 'New session modal keeps model and command defaults on reopen',
    owner: 'user',
    stage: 'local',
    status: 'passed',
    steps: [
      'Open New Session modal, select Sonnet, cancel.',
      'Reopen modal and confirm model resets cleanly to Default.',
    ],
    expected: 'Draft selections do not leak across cancelled modal opens.',
    filePath: 'web/src/components/NewAgentModal.tsx',
    source: 'diff',
    updatedAt: '8m ago',
  },
  {
    id: 'tc-manual-discard-ux',
    title: 'Two-click file discard confirmation resets when switching files',
    owner: 'user',
    stage: 'local',
    status: 'pending',
    steps: [
      'Open Changes tab and click Discard once on a modified file.',
      'Select another file or click away before confirming.',
    ],
    expected: 'Confirm prompt cancels cleanly without discarding unintended changes.',
    filePath: 'web/src/components/DiffFileCard.tsx',
    source: 'diff',
    updatedAt: 'just now',
  },
  {
    id: 'tc-postdeploy-health',
    title: 'Dev1 cookie revocation propagates across gateway within 5s after logout',
    owner: 'user',
    stage: 'post_deploy',
    status: 'pending',
    steps: [
      'Sign in on dev1 after deployment completes.',
      'Trigger POST /api/logout and replay the previous session cookie.',
    ],
    expected: 'Subsequent request returns 401 unauthorized across both API pods.',
    source: 'deploy',
    updatedAt: 'just now',
  },
  {
    id: 'tc-postdeploy-webhook',
    title: 'GitHub deployment webhook updates live environment commit SHA',
    owner: 'user',
    stage: 'post_deploy',
    status: 'pending',
    steps: [
      'Dispatch workflow to dev1 from Deploy tab.',
      'Wait for workflow completion and check Live header.',
    ],
    expected: 'Environment pill shows active state and matches the deployed short SHA.',
    source: 'deploy',
    updatedAt: 'just now',
  },
];

export const INITIAL_TESTS_BY_AGENT: Record<string, TestCase[]> = {
  'agent-auth-refresh': structuredClone(DEFAULT_MOCK_TESTS),
};

export const MOCK_GLOBAL_STATS: GlobalStats = {
  viewerLogin: 'h4r0015k',
  generatedAt: 'just now',
  today: {
    date: new Date().toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }),
    prsOpened: 1,
    prsMerged: 2,
    prsReviewed: 2,
    plansApproved: 3,
    testsPassed: 10,
    commentsPosted: 6,
    deploysTriggered: 2,
    sessionsStarted: 4,
  },
  workspace: {
    activeSessions: 4,
    workingSessions: 1,
    needsAttention: 1,
    idleSessions: 2,
    archivedSessions: 1,
    totalAdditions: 194,
    totalDeletions: 48,
    totalFilesChanged: 9,
    pendingPlans: 1,
    openIssues: 3,
    pendingTests: 5,
    pendingPostDeployTests: 2,
  },
  openPRs: [
    {
      repo: 'acme/api-server',
      number: 412,
      title: 'Rotate refresh tokens atomically with family revocation',
      url: 'https://github.com/acme/api-server/pull/412',
      state: 'open',
      headBranch: 'agent/auth-refresh',
      author: 'h4r0015k',
      reviewDecision: 'APPROVED',
      approvals: ['subodh-bigpicture'],
      checksState: 'passing',
      unresolvedThreads: 0,
      additions: 64,
      deletions: 15,
      updatedAt: '12m ago',
      linkedAgentId: 'agent-auth-refresh',
      linkedAgentName: 'auth-refresh',
    },
    {
      repo: 'acme/web-app',
      number: 89,
      title: 'Handle 401 refresh lock in browser fetch client',
      url: 'https://github.com/acme/web-app/pull/89',
      state: 'open',
      headBranch: 'feat/auth-refresh-ui',
      author: 'h4r0015k',
      reviewDecision: 'CHANGES_REQUESTED',
      checksState: 'failing',
      unresolvedThreads: 2,
      additions: 28,
      deletions: 6,
      updatedAt: '28m ago',
      linkedAgentId: 'agent-auth-refresh',
      linkedAgentName: 'auth-refresh',
    },
    {
      repo: 'h4r0015k/harbor',
      number: 104,
      title: 'Flush UTF-8 scrollback boundary cleanly on WebSocket reconnect',
      url: 'https://github.com/h4r0015k/harbor/pull/104',
      state: 'open',
      headBranch: 'agent/fix-ws-leak',
      author: 'h4r0015k',
      reviewDecision: 'REVIEW_REQUIRED',
      checksState: 'pending',
      unresolvedThreads: 1,
      additions: 46,
      deletions: 11,
      updatedAt: '1h ago',
      linkedAgentId: 'agent-ws-leak',
      linkedAgentName: 'fix-ws-leak',
    },
    {
      repo: 'acme/api-server',
      number: 419,
      title: 'WIP: tighten password reset rate limiter order per route',
      url: 'https://github.com/acme/api-server/pull/419',
      state: 'draft',
      headBranch: 'feat/juno-3444',
      author: 'h4r0015k',
      checksState: 'passing',
      unresolvedThreads: 0,
      additions: 112,
      deletions: 24,
      updatedAt: '2h ago',
    },
  ],
  reviewRequested: [
    {
      repo: 'acme/api-server',
      number: 418,
      title: '[JUNO-3420] End session on Redis at logout',
      url: 'https://github.com/acme/api-server/pull/418',
      state: 'open',
      headBranch: 'fix/juno-3420-logout',
      author: 'subodh-bigpicture',
      reviewDecision: 'REVIEW_REQUIRED',
      checksState: 'passing',
      unresolvedThreads: 3,
      additions: 142,
      deletions: 39,
      updatedAt: '18m ago',
    },
    {
      repo: 'acme/payments-worker',
      number: 207,
      title: 'Add idempotency key guard for SEPA webhook retries',
      url: 'https://github.com/acme/payments-worker/pull/207',
      state: 'open',
      headBranch: 'fix/sepa-idempotency',
      author: 'alex-k',
      reviewDecision: 'REVIEW_REQUIRED',
      checksState: 'failing',
      unresolvedThreads: 1,
      additions: 88,
      deletions: 14,
      updatedAt: '1h ago',
    },
    {
      repo: 'h4r0015k/harbor',
      number: 103,
      title: 'Support bearer token paste in hosted landing connection box',
      url: 'https://github.com/h4r0015k/harbor/pull/103',
      state: 'open',
      headBranch: 'feat/hosted-token-ui',
      author: 'mira-dev',
      reviewDecision: 'REVIEW_REQUIRED',
      checksState: 'passing',
      unresolvedThreads: 0,
      additions: 51,
      deletions: 9,
      updatedAt: '3h ago',
    },
  ],
  mergedToday: [
    {
      repo: 'acme/api-server',
      number: 410,
      title: '[JUNO-3410] Require admin auth on admin-only routes',
      url: 'https://github.com/acme/api-server/pull/410',
      state: 'merged',
      headBranch: 'fix/juno-3410-admin-guards',
      author: 'h4r0015k',
      checksState: 'passing',
      unresolvedThreads: 0,
      additions: 96,
      deletions: 31,
      updatedAt: '2h ago',
      mergedAt: '2h ago',
    },
    {
      repo: 'h4r0015k/harbor',
      number: 101,
      title: 'Split plan history out of hot state.json',
      url: 'https://github.com/h4r0015k/harbor/pull/101',
      state: 'merged',
      headBranch: 'perf/split-plan-history',
      author: 'h4r0015k',
      checksState: 'passing',
      unresolvedThreads: 0,
      additions: 148,
      deletions: 42,
      updatedAt: '5h ago',
      mergedAt: '5h ago',
    },
  ],
  reviewedToday: [
    {
      repo: 'acme/api-server',
      number: 418,
      title: '[JUNO-3420] End session on Redis at logout',
      url: 'https://github.com/acme/api-server/pull/418',
      state: 'open',
      headBranch: 'fix/juno-3420-logout',
      author: 'subodh-bigpicture',
      reviewDecision: 'CHANGES_REQUESTED',
      checksState: 'passing',
      unresolvedThreads: 3,
      additions: 142,
      deletions: 39,
      updatedAt: '18m ago',
    },
    {
      repo: 'acme/api-server',
      number: 409,
      title: 'Mask webhook secret in integration debug logs',
      url: 'https://github.com/acme/api-server/pull/409',
      state: 'merged',
      headBranch: 'fix/mask-webhook-secret',
      author: 'alex-k',
      reviewDecision: 'APPROVED',
      checksState: 'passing',
      unresolvedThreads: 0,
      additions: 19,
      deletions: 8,
      updatedAt: '4h ago',
      mergedAt: '3h ago',
    },
  ],
};

export const MOCK_SECRETS: SecretEntry[] = [
  {
    id: 'sec-dev3-customer',
    key: 'DEV3_TEST_CUSTOMER',
    env: 'dev3',
    url: 'https://app.dev3.acme-test.example/login',
    username: 'qa.reset+dev3@acme-test.example',
    description:
      'QA customer login with readable inbox for forgot-password tests',
    allowMcp: true,
    hasValue: true,
    updatedAt: 'Today',
    lastUsedAt: '12m ago',
    lastUsedBy: 'JUNO-3444',
  },
  {
    id: 'sec-dev3-admin-token',
    key: 'DEV3_ADMIN_TOKEN',
    env: 'dev3',
    url: 'https://admin.dev3.acme-test.example',
    description: 'Bearer token for dev3 admin REST endpoints',
    allowMcp: true,
    hasValue: true,
    updatedAt: '2h ago',
    lastUsedAt: '2h ago',
    lastUsedBy: 'rate limit',
  },
  {
    id: 'sec-dev1-api-base',
    key: 'DEV1_API_BASE',
    env: 'dev1',
    url: 'https://api.dev1.acme-internal.example/restapi',
    description: 'Base URL for dev1 API gateway',
    allowMcp: true,
    hasValue: true,
    updatedAt: 'Yesterday',
  },
  {
    id: 'sec-staging-stripe',
    key: 'STAGING_STRIPE_WEBHOOK_SECRET',
    env: 'staging',
    description: 'Manual QA only — keep hidden from MCP agents',
    allowMcp: false,
    hasValue: true,
    updatedAt: '3d ago',
  },
  {
    id: 'sec-jenkins-ci',
    key: 'JENKINS_CI_TOKEN',
    env: 'ci',
    url: 'https://jenkins.acme-internal.example',
    username: 'h4r0015k',
    description: 'Jenkins API token for triggering dev/staging deploy jobs',
    allowMcp: false,
    hasValue: true,
    updatedAt: 'Today',
  },
];

export const MOCK_SECRET_VALUES: Record<string, string> = {
  'sec-dev3-customer': 'V4lid-Passw0rd!dev3',
  'sec-dev3-admin-token': 'hbr_dev3_adm_8f91c2a7d4e0b631',
  'sec-dev1-api-base': 'https://api.dev1.acme-internal.example/restapi',
  'sec-staging-stripe': 'whsec_test_51P9xKqL2mN8rT4vY9',
  'sec-jenkins-ci': '119c8e2a4b7d9f01e3c5a6b8d2f40719a1',
};

export const MOCK_JENKINS_JOBS: JenkinsJobSummary[] = [
  {
    name: 'api-server-feature-artifact',
    fullName: 'deploy/api-server-feature-artifact',
    url: 'https://jenkins.acme-internal.example/job/deploy/job/api-server-feature-artifact/',
  },
  {
    name: 'api-server-dev2',
    fullName: 'deploy/api-server-dev2',
    url: 'https://jenkins.acme-internal.example/job/deploy/job/api-server-dev2/',
  },
  {
    name: 'api-server-dev3',
    fullName: 'deploy/api-server-dev3',
    url: 'https://jenkins.acme-internal.example/job/deploy/job/api-server-dev3/',
  },
  {
    name: 'api-server-prod',
    fullName: 'deploy/api-server-prod',
    url: 'https://jenkins.acme-internal.example/job/deploy/job/api-server-prod/',
  },
  {
    name: 'web-app-dev2',
    fullName: 'deploy/web-app-dev2',
    url: 'https://jenkins.acme-internal.example/job/deploy/job/web-app-dev2/',
  },
  {
    name: 'web-app-dev3',
    fullName: 'deploy/web-app-dev3',
    url: 'https://jenkins.acme-internal.example/job/deploy/job/web-app-dev3/',
  },
];

export const MOCK_JENKINS_CONFIG: JenkinsConfig = {
  secretId: 'sec-jenkins-ci',
  secretKey: 'JENKINS_CI_TOKEN',
  serverUrl: 'https://jenkins.acme-internal.example',
  repoJobs: {
    'h4r0015k/api-server': [
      {
        environment: 'dev2',
        jobPath: 'deploy/api-server-dev2',
        buildJobPath: 'deploy/api-server-feature-artifact',
        protected: false,
      },
      {
        environment: 'dev3',
        jobPath: 'deploy/api-server-dev3',
        buildJobPath: 'deploy/api-server-feature-artifact',
        protected: false,
      },
    ],
  },
};


