package terminal

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"

	"harbor/internal/model"
)

var (
	ErrInvalidCwd        = errors.New("invalid working directory")
	ErrSessionNotRunning = errors.New("terminal session not running")
)

type ExitHandler func(agentID string, err error)

type Options struct {
	Command   string
	HarborURL string
	OnExit    ExitHandler
}

type Session struct {
	mu               sync.Mutex
	agentID          string
	isClaude         bool
	cmd              *exec.Cmd
	ptmx             *os.File
	ring             *ringBuffer
	subs             map[chan []byte]struct{}
	closed           bool
	intentionalClose bool
	done             chan struct{}
}

func (s *Session) Subscribe() ([]byte, <-chan []byte, func()) {
	s.mu.Lock()
	snapshot := s.ring.Bytes()
	if s.closed {
		s.mu.Unlock()
		ch := make(chan []byte)
		close(ch)
		return snapshot, ch, func() {}
	}

	ch := make(chan []byte, 64)
	s.subs[ch] = struct{}{}
	s.mu.Unlock()

	var once sync.Once
	unsubscribe := func() {
		once.Do(func() {
			s.mu.Lock()
			if _, ok := s.subs[ch]; ok {
				delete(s.subs, ch)
				close(ch)
			}
			s.mu.Unlock()
		})
	}
	return snapshot, ch, unsubscribe
}

func (s *Session) Write(p []byte) error {
	if len(p) == 0 {
		return nil
	}
	s.mu.Lock()
	if s.closed || s.ptmx == nil {
		s.mu.Unlock()
		return ErrSessionNotRunning
	}
	f := s.ptmx
	s.mu.Unlock()

	if _, err := f.Write(p); err != nil {
		return fmt.Errorf("%w: %v", ErrSessionNotRunning, err)
	}
	return nil
}

func (s *Session) Resize(cols, rows uint16) error {
	if cols < 10 {
		cols = 10
	} else if cols > 500 {
		cols = 500
	}
	if rows < 4 {
		rows = 4
	} else if rows > 200 {
		rows = 200
	}

	s.mu.Lock()
	if s.closed || s.ptmx == nil {
		s.mu.Unlock()
		return ErrSessionNotRunning
	}
	f := s.ptmx
	s.mu.Unlock()

	return pty.Setsize(f, &pty.Winsize{Rows: rows, Cols: cols})
}

func (s *Session) signalGroup(proc *os.Process, sig syscall.Signal) {
	if proc == nil || proc.Pid <= 0 {
		return
	}
	if err := syscall.Kill(-proc.Pid, sig); err != nil {
		_ = proc.Signal(sig)
	}
}

func (s *Session) Close() {
	s.mu.Lock()
	s.intentionalClose = true
	if s.closed {
		done := s.done
		s.mu.Unlock()
		<-done
		return
	}
	proc := s.cmd.Process
	f := s.ptmx
	done := s.done
	s.mu.Unlock()

	s.signalGroup(proc, syscall.SIGHUP)
	s.signalGroup(proc, syscall.SIGTERM)
	if f != nil {
		_ = f.Close()
	}

	select {
	case <-done:
	case <-time.After(1 * time.Second):
		s.signalGroup(proc, syscall.SIGKILL)
		<-done
	}
}

func (s *Session) broadcast(chunk []byte) {
	s.mu.Lock()
	s.ring.Write(chunk)
	if !s.closed {
		for ch := range s.subs {
			cp := make([]byte, len(chunk))
			copy(cp, chunk)
			select {
			case ch <- cp:
			default:
			}
		}
	}
	s.mu.Unlock()
}

func (s *Session) markClosed() {
	s.mu.Lock()
	if !s.closed {
		s.closed = true
		for ch := range s.subs {
			delete(s.subs, ch)
			close(ch)
		}
	}
	f := s.ptmx
	s.ptmx = nil
	s.mu.Unlock()

	if f != nil {
		_ = f.Close()
	}
}

func (s *Session) wasIntentionalClose() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.intentionalClose
}

type Manager struct {
	mu                sync.Mutex
	opts              Options
	closed            bool
	sessions          map[string]*Session
	starting          map[string]chan struct{}
	cancelled         map[string]uint64
	initialPromptSent map[string]bool
}

func NewManager(opts Options) *Manager {
	if opts.Command == "" {
		opts.Command = "claude"
	}
	return &Manager{
		opts:              opts,
		sessions:          make(map[string]*Session),
		starting:          make(map[string]chan struct{}),
		cancelled:         make(map[string]uint64),
		initialPromptSent: make(map[string]bool),
	}
}

func (m *Manager) Ensure(agent model.Agent) (*Session, error) {
	m.mu.Lock()
	for {
		if m.closed {
			m.mu.Unlock()
			return nil, ErrSessionNotRunning
		}
		if existing, ok := m.sessions[agent.ID]; ok {
			existing.mu.Lock()
			isClosed := existing.closed
			existing.mu.Unlock()
			if !isClosed {
				m.mu.Unlock()
				return existing, nil
			}
			delete(m.sessions, agent.ID)
		}
		if waitCh, ok := m.starting[agent.ID]; ok {
			m.mu.Unlock()
			<-waitCh
			m.mu.Lock()
			continue
		}
		break
	}

	gate := make(chan struct{})
	m.starting[agent.ID] = gate
	cancelSeq := m.cancelled[agent.ID]
	includeInitialPrompt := !m.initialPromptSent[agent.ID]
	m.mu.Unlock()

	releaseGate := func() {
		m.mu.Lock()
		delete(m.starting, agent.ID)
		close(gate)
		m.mu.Unlock()
	}

	cwd := model.ExpandHome(agent.Cwd)
	info, err := os.Stat(cwd)
	if err != nil || !info.IsDir() {
		releaseGate()
		return nil, fmt.Errorf("%w: %q", ErrInvalidCwd, agent.Cwd)
	}

	cmdName := strings.TrimSpace(agent.Command)
	if cmdName == "" {
		cmdName = m.opts.Command
	}

	args := buildCommandArgs(cmdName, m.opts.HarborURL, agent, includeInitialPrompt)
	cmd := exec.Command(cmdName, args...)
	cmd.Dir = cwd
	env := make([]string, 0, len(os.Environ())+4)
	for _, kv := range os.Environ() {
		if key, _, ok := strings.Cut(kv, "="); ok {
			if key == "HARBOR_VAULT_KEY" || key == "HARBOR_TOKEN" {
				continue
			}
		}
		env = append(env, kv)
	}
	cmd.Env = append(
		env,
		"TERM=xterm-256color",
		"COLORTERM=truecolor",
		"HARBOR_AGENT_ID="+agent.ID,
		"HARBOR_URL="+m.opts.HarborURL,
	)

	ptmx, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: 30, Cols: 120})
	if err != nil {
		releaseGate()
		return nil, fmt.Errorf("start pty %q: %w", cmdName, err)
	}

	sess := &Session{
		agentID:  agent.ID,
		isClaude: filepath.Base(cmdName) == "claude",
		cmd:      cmd,
		ptmx:     ptmx,
		ring:    newRingBuffer(defaultScrollbackBytes),
		subs:    make(map[chan []byte]struct{}),
		done:    make(chan struct{}),
	}

	m.mu.Lock()
	aborted := m.closed || m.cancelled[agent.ID] != cancelSeq
	if !aborted {
		m.sessions[agent.ID] = sess
		if includeInitialPrompt {
			m.initialPromptSent[agent.ID] = true
		}
	}
	delete(m.starting, agent.ID)
	close(gate)
	m.mu.Unlock()

	if aborted {
		sess.Close()
		return nil, ErrSessionNotRunning
	}

	go m.readLoop(sess, ptmx)
	return sess, nil
}

func (m *Manager) readLoop(sess *Session, ptmx *os.File) {
	defer close(sess.done)

	buf := make([]byte, 4096)
	for {
		n, err := ptmx.Read(buf)
		if n > 0 {
			chunk := make([]byte, n)
			copy(chunk, buf[:n])
			sess.broadcast(chunk)
		}
		if err != nil {
			break
		}
	}

	waitErr := sess.cmd.Wait()
	sess.markClosed()

	m.mu.Lock()
	if cur, ok := m.sessions[sess.agentID]; ok && cur == sess {
		delete(m.sessions, sess.agentID)
	}
	m.mu.Unlock()

	if m.opts.OnExit != nil && !sess.wasIntentionalClose() {
		m.opts.OnExit(sess.agentID, waitErr)
	}
}

func (m *Manager) Write(agentID string, data []byte) error {
	m.mu.Lock()
	sess := m.sessions[agentID]
	m.mu.Unlock()
	if sess == nil {
		return ErrSessionNotRunning
	}
	return sess.Write(data)
}

func (m *Manager) writePromptPaste(agentID, prompt string) (*Session, error) {
	body := strings.TrimRight(prompt, "\r\n")
	if strings.TrimSpace(body) == "" {
		return nil, nil
	}
	// Strip nested bracketed-paste markers so multi-line prompts cannot terminate the paste early.
	body = strings.NewReplacer("\x1b[200~", "", "\x1b[201~", "").Replace(body)

	m.mu.Lock()
	sess := m.sessions[agentID]
	m.mu.Unlock()
	if sess == nil {
		return nil, ErrSessionNotRunning
	}
	isClaude := sess.isClaude

	payload := []byte(body)
	if isClaude {
		payload = []byte("\x1b[200~" + body + "\x1b[201~")
	}
	if err := sess.Write(payload); err != nil {
		return nil, err
	}
	return sess, nil
}

// PastePrompt injects a prompt into the agent PTY via bracketed paste without pressing Enter.
func (m *Manager) PastePrompt(agentID, prompt string) error {
	_, err := m.writePromptPaste(agentID, prompt)
	return err
}

// SubmitPrompt injects a prompt into the agent PTY and submits it with a separate Enter keystroke.
// For Claude Code's TUI, the body is wrapped in bracketed paste so multi-line prompts are not split
// and the trailing CR arrives after the paste burst completes.
func (m *Manager) SubmitPrompt(agentID, prompt string) error {
	sess, err := m.writePromptPaste(agentID, prompt)
	if err != nil || sess == nil {
		return err
	}

	time.Sleep(120 * time.Millisecond)
	return sess.Write([]byte("\r"))
}

func (m *Manager) Restart(agent model.Agent) (*Session, error) {
	m.CloseSession(agent.ID)
	return m.Ensure(agent)
}

func (m *Manager) RestartWithPrompt(agent model.Agent) (*Session, error) {
	m.CloseSession(agent.ID)
	m.mu.Lock()
	m.initialPromptSent[agent.ID] = false
	m.mu.Unlock()
	return m.Ensure(agent)
}

func (m *Manager) CleanupAgent(agentID string) {
	m.CloseSession(agentID)
	m.mu.Lock()
	delete(m.initialPromptSent, agentID)
	m.mu.Unlock()
	CleanupClaudeConfig(agentID)
}

func (m *Manager) CloseSession(agentID string) {
	m.mu.Lock()
	m.cancelled[agentID]++
	waitCh := m.starting[agentID]
	sess := m.sessions[agentID]
	if sess != nil {
		delete(m.sessions, agentID)
	}
	m.mu.Unlock()
	if sess != nil {
		sess.Close()
	}
	if waitCh != nil {
		<-waitCh
		m.mu.Lock()
		late := m.sessions[agentID]
		if late != nil {
			delete(m.sessions, agentID)
		}
		m.mu.Unlock()
		if late != nil {
			late.Close()
		}
	}
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	m.closed = true
	list := make([]*Session, 0, len(m.sessions))
	for id, sess := range m.sessions {
		list = append(list, sess)
		delete(m.sessions, id)
	}
	waits := make([]chan struct{}, 0, len(m.starting))
	for _, ch := range m.starting {
		waits = append(waits, ch)
	}
	m.mu.Unlock()

	for _, ch := range waits {
		<-ch
	}

	var wg sync.WaitGroup
	for _, sess := range list {
		wg.Add(1)
		go func(s *Session) {
			defer wg.Done()
			s.Close()
		}(sess)
	}
	wg.Wait()
}

func buildCommandArgs(cmdName, harborURL string, agent model.Agent, includeInitialPrompt bool) []string {
	if filepath.Base(cmdName) != "claude" {
		return nil
	}
	var args []string
	if mcpPath, settingsPath, err := ensureClaudeConfig(agent.ID, harborURL); err == nil {
		if mcpPath != "" {
			args = append(args, "--mcp-config", mcpPath)
		}
		if settingsPath != "" {
			args = append(args, "--settings", settingsPath)
		}
		if mcpPath != "" || settingsPath != "" {
			args = append(args, "--append-system-prompt", HarborSystemPrompt)
		}
	}
	if modelName := strings.TrimSpace(agent.Model); modelName != "" {
		args = append(args, "--model", modelName)
	}
	if sid := strings.TrimSpace(agent.ClaudeSessionID); sid != "" {
		args = append(args, "--resume", sid)
	} else if mode := strings.TrimSpace(agent.PermissionMode); mode != "" && mode != "manual" {
		args = append(args, "--permission-mode", mode)
	}

	cleanCwd := filepath.Clean(model.ExpandHome(agent.Cwd))
	seen := map[string]struct{}{cleanCwd: {}}
	for _, tgt := range agent.Targets {
		if tgt.Path == "" {
			continue
		}
		cleanPath := filepath.Clean(model.ExpandHome(tgt.Path))
		if _, ok := seen[cleanPath]; ok {
			continue
		}
		info, err := os.Stat(cleanPath)
		if err != nil || !info.IsDir() {
			continue
		}
		seen[cleanPath] = struct{}{}
		args = append(args, "--add-dir", cleanPath)
	}

	if includeInitialPrompt && strings.TrimSpace(agent.ClaudeSessionID) == "" {
		if prompt := strings.TrimSpace(agent.InitialPrompt); prompt != "" {
			args = append(args, "--", prompt)
		}
	}
	return args
}
