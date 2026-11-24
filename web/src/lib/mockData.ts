import type {
  Agent,
  AgentPlan,
  DiffFile,
  DiffLine,
  DiffMode,
  FeedbackItem,
  PlanNote,
  PlanStep,
  PullRequest,
  ReviewIssue,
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

export function formatFeedbackPrompt(items: FeedbackItem[]): string {
  const header =
    items[0]?.source === 'pr_review'
      ? 'Please address these GitHub PR review comments:'
      : 'Please address these review notes on your current changes:';

  const body = items
    .map((item, idx) => {
      const who = item.author ? ` (from @${item.author})` : '';
      const scope = `[${item.targetName}]`;
      if (item.lineNumber !== undefined) {
        const lines = [`${idx + 1}. ${scope} \`${item.filePath}:${item.lineNumber}\`${who}`];
        if (item.codeSnippet) {
          lines.push(`   Code: \`${item.codeSnippet.trim()}\``);
        }
        lines.push(`   Note: ${item.body}`);
        return lines.join('\n');
      }
      return [
        `${idx + 1}. ${scope} \`${item.filePath}\` (change review)${who}`,
        `   Note: ${item.body}`,
      ].join('\n');
    })
    .join('\n\n');

  return `${header}\n\n${body}`;
}

export const MOCK_REVIEW_ISSUES: Record<string, ReviewIssue[]> = {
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
  ],
  'agent-diff-parser': [
    {
      id: 'iss-diff-1',
      agentId: 'agent-diff-parser',
      targetId: 'tgt-harbor-diff',
      targetName: 'harbor',
      filePath: 'internal/git/diff.go',
      lineNumber: 10,
      severity: 'high',
      category: 'bug',
      title: 'Slice element pointer `current` becomes stale after `append`',
      detail:
        'Holding `&files[len(files)-1]` across subsequent `append(files, ...)` calls causes `current` to point into the old backing array once capacity grows.',
      suggestion: 'Track `currentIdx := len(files) - 1` or store `[]*DiffFile`.',
      status: 'open',
      createdAt: 'just now',
    },
    {
      id: 'iss-diff-2',
      agentId: 'agent-diff-parser',
      targetId: 'tgt-harbor-diff',
      targetName: 'harbor',
      filePath: 'internal/git/diff.go',
      lineNumber: 7,
      severity: 'medium',
      category: 'edge-case',
      title: 'Raw strings.Split("\\n") leaves trailing \\r on CRLF repos',
      detail:
        'Diff headers or context lines from Windows-formatted files keep `\\r`, breaking prefix checks and line matching.',
      suggestion: 'Use bufio.NewScanner(strings.NewReader(raw)) or TrimSuffix(line, "\\r").',
      status: 'open',
      createdAt: 'just now',
    },
  ],
  'agent-ws-leak': [
    {
      id: 'iss-ws-1',
      agentId: 'agent-ws-leak',
      targetId: 'tgt-harbor-ws',
      targetName: 'harbor',
      filePath: 'internal/agent/pty_stream.go',
      lineNumber: 49,
      severity: 'medium',
      category: 'race',
      title: 'Watcher goroutine blocks until ctx cancels even if session closes',
      detail:
        'If the PTY exits before the request context cancels, the `<-ctx.Done()` goroutine remains parked until client disconnect.',
      suggestion: 'select { case <-ctx.Done(): case <-s.closed: }',
      status: 'open',
      createdAt: 'just now',
    },
  ],
  'agent-pr-cache': [
    {
      id: 'iss-cache-1',
      agentId: 'agent-pr-cache',
      targetId: 'tgt-harbor-pr-cache',
      targetName: 'harbor',
      filePath: 'internal/github/cache.go',
      lineNumber: 5,
      severity: 'low',
      category: 'quality',
      title: 'TTL cache has no max entries bound',
      detail:
        'Long-running harbor sessions across many branches accumulate expired cache entries until read.',
      suggestion: 'Add `maxEntries int` with simple sweep on write.',
      status: 'open',
      createdAt: 'just now',
    },
  ],
};

export const INITIAL_REVIEW_ISSUES: Record<string, ReviewIssue[]> = {
  'agent-auth-refresh': structuredClone(MOCK_REVIEW_ISSUES['agent-auth-refresh']),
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
  'iss-diff-1': {
    replaceLine: 10,
    replacementLines: [
      '\t\t\tcurrentIdx := len(files) - 1',
      '\t\t\t_ = currentIdx // indexed safely across slice growth',
    ],
  },
  'iss-diff-2': {
    replaceLine: 7,
    replacementLines: [
      '\tfor _, rawLine := range strings.Split(raw, "\\n") {',
      '\t\tline := strings.TrimSuffix(rawLine, "\\r")',
    ],
  },
  'iss-ws-1': {
    replaceLine: 49,
    replacementLines: [
      '\tgo func() {',
      '\t\tselect {',
      '\t\tcase <-ctx.Done():',
      '\t\tcase <-s.closed:',
      '\t\t}',
      '\t\ts.unsubscribe(ch)',
      '\t}()',
    ],
  },
  'iss-cache-1': {
    replaceLine: 5,
    replacementLines: [
      '\tmu         sync.RWMutex',
      '\tmaxEntries int',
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

export const INITIAL_PLANS: Record<string, AgentPlan> = {
  'agent-auth-refresh': {
    id: 'plan-auth-refresh',
    agentId: 'agent-auth-refresh',
    title: 'Single-flight token rotation & 401 replay',
    summary:
      'Serialize concurrent refresh calls on both backend and browser client so rotating tokens do not invalidate parallel tab requests.',
    version: 1,
    status: 'draft',
    questions: [
      'When refresh reuse is detected, should we revoke only the active device family or all active sessions for the user?',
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
            filePath: 'src/auth/client.ts',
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
            filePath: 'src/auth/client.ts',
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

export function createMockPlanForAgent(
  agent: Agent,
  prompt?: string,
): AgentPlan {
  const primaryTarget = agent.targets[0]?.name ?? 'workspace';
  const topic = prompt?.trim()
    ? prompt.trim().replace(/^plan\s+/i, '')
    : `Implementation plan for ${agent.name}`;

  const steps: PlanStep[] = agent.targets.map((target, idx) => ({
    id: `step-${idx + 1}`,
    title: `Update ${target.name} for ${topic.slice(0, 48)}`,
    detail: `Inspect ${target.kind} target (${target.path}) and apply minimal, reversible edits without breaking existing contracts.`,
    status: 'pending',
  }));

  steps.push({
    id: `step-${steps.length + 1}`,
    title: `Verify changes and submit review issues in ${primaryTarget}`,
    detail:
      'Run typechecks/tests, call harbor_raise_issues for any remaining edge cases, and wait for final diff inspection.',
    status: 'pending',
  });

  return {
    id: `plan-${agent.id}-${Date.now()}`,
    agentId: agent.id,
    title: topic.length > 64 ? `${topic.slice(0, 61)}...` : topic,
    summary: `Structured execution plan across ${agent.targets.length} attached target${agent.targets.length === 1 ? '' : 's'} submitted via harbor_submit_plan.`,
    version: 1,
    status: 'draft',
    questions: [
      `Confirm scope for ${primaryTarget}: should backwards-compatibility shims stay during rollout?`,
    ],
    risks: [
      'Cross-target interface drift if shared types change before consumers are updated.',
    ],
    steps,
    updatedAt: 'just now',
  };
}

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

export function formatPlanFollowupPrompt(
  plan: AgentPlan,
  notes: PlanNote[],
): string {
  const lines = [
    `Review feedback on Plan v${plan.version} ("${plan.title}"). Update via harbor_submit_plan (v${plan.version + 1}):`,
  ];
  for (const note of notes) {
    const tag = note.kind === 'question' ? 'QUESTION' : 'SUGGESTION';
    const scope = note.stepTitle ? `Step "${note.stepTitle}"` : 'Overall plan';
    lines.push(`- [${tag}] (${scope}): ${note.body}`);
  }
  return lines.join('\n');
}

