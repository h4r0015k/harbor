package secrets

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"harbor/internal/model"
)

const (
	placeholderPrefix = "__HARBOR_SECRET_"
	placeholderSuffix = "__"
	maxProxyBodyBytes = 4 << 20 // 4 MiB
)

var systemCABundlePaths = []string{
	"/etc/ssl/certs/ca-certificates.crt",
	"/etc/pki/tls/certs/ca-bundle.crt",
	"/etc/ssl/ca-bundle.pem",
	"/etc/ssl/cert.pem",
}

// ProxyRule binds a per-run placeholder token to a real secret value for a single normalized host:port.
type ProxyRule struct {
	Key             string
	Scheme          string
	AllowedHostPort string
	Placeholder     string
	RealValue       string
}

type scrubPair struct {
	key string
	val string
}

// SecretProxy runs an ephemeral loopback HTTP/HTTPS proxy for a single command invocation,
// swapping fake placeholder tokens for real Vault secrets only on requests targeting the allowed host.
type SecretProxy struct {
	addr            string
	listener        net.Listener
	server          *http.Server
	caCert          *x509.Certificate
	caKey           *ecdsa.PrivateKey
	caOnlyPath      string
	caBundlePath    string
	proxyToken      string
	rulesByHost     map[string][]ProxyRule
	allRules        []ProxyRule
	scrubPairs      []scrubPair
	targetsLoopback bool

	mu          sync.RWMutex
	closed      bool
	activeConns map[net.Conn]struct{}
	wg          sync.WaitGroup

	leafMu    sync.Mutex
	leafCache map[string]*tls.Certificate

	transport *http.Transport
	client    *http.Client
}

// NormalizeHostPortScheme parses an http:// or https:// URL into scheme, lowercase host:port, and reports if it is loopback.
func NormalizeHostPortScheme(rawURL string) (scheme string, hostPort string, isLoopback bool, ok bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", "", false, false
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", "", false, false
	}
	scheme = strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", "", false, false
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" {
		return "", "", false, false
	}
	port := u.Port()
	if port == "" {
		if scheme == "https" {
			port = "443"
		} else {
			port = "80"
		}
	}
	loopback := host == "localhost"
	if !loopback {
		if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
			loopback = true
		}
	}
	return scheme, net.JoinHostPort(host, port), loopback, true
}

// NormalizeHostPort parses an http:// or https:// URL into lowercase host:port and reports if it is loopback.
func NormalizeHostPort(rawURL string) (hostPort string, isLoopback bool, ok bool) {
	_, hostPort, isLoopback, ok = NormalizeHostPortScheme(rawURL)
	return hostPort, isLoopback, ok
}

func normalizeConnectTarget(target string) string {
	host, port, err := net.SplitHostPort(strings.TrimSpace(target))
	if err != nil {
		host = strings.Trim(strings.TrimSpace(target), "[]")
		port = "443"
	}
	host = strings.ToLower(strings.TrimSpace(host))
	if port == "" {
		port = "443"
	}
	return net.JoinHostPort(host, port)
}

func normalizeHTTPTarget(u *url.URL) string {
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	port := u.Port()
	if port == "" {
		if strings.EqualFold(u.Scheme, "https") {
			port = "443"
		} else {
			port = "80"
		}
	}
	return net.JoinHostPort(host, port)
}

// StartSecretProxy launches a loopback proxy for entries with ProxyOnly enabled.
func StartSecretProxy(entries []model.SecretEntry, values map[string]string) (*SecretProxy, map[string]string, error) {
	rulesByHost := make(map[string][]ProxyRule)
	placeholders := make(map[string]string)
	var allRules []ProxyRule
	targetsLoopback := false

	for _, entry := range entries {
		if !entry.ProxyOnly {
			continue
		}
		val := values[entry.Key]
		if val == "" {
			continue
		}
		scheme, hostPort, isLoop, ok := NormalizeHostPortScheme(entry.URL)
		if !ok {
			continue
		}
		if isLoop {
			targetsLoopback = true
		}

		var rnd [12]byte
		if _, err := rand.Read(rnd[:]); err != nil {
			return nil, nil, fmt.Errorf("generate placeholder: %w", err)
		}
		ph := placeholderPrefix + hex.EncodeToString(rnd[:]) + placeholderSuffix
		rule := ProxyRule{
			Key:             entry.Key,
			Scheme:          scheme,
			AllowedHostPort: hostPort,
			Placeholder:     ph,
			RealValue:       val,
		}
		rulesByHost[hostPort] = append(rulesByHost[hostPort], rule)
		allRules = append(allRules, rule)
		placeholders[entry.Key] = ph
	}

	caCert, caKey, caPEM, err := generateEphemeralCA()
	if err != nil {
		return nil, nil, err
	}

	caOnlyFile, err := os.CreateTemp("", "harbor-proxy-ca-*.pem")
	if err != nil {
		return nil, nil, fmt.Errorf("create proxy ca file: %w", err)
	}
	caOnlyPath := caOnlyFile.Name()
	cleanupCAOnly := true
	defer func() {
		if cleanupCAOnly {
			_ = os.Remove(caOnlyPath)
		}
	}()
	if err := os.Chmod(caOnlyPath, 0o600); err != nil {
		_ = caOnlyFile.Close()
		return nil, nil, err
	}
	if _, err := caOnlyFile.Write(caPEM); err != nil {
		_ = caOnlyFile.Close()
		return nil, nil, err
	}
	if err := caOnlyFile.Close(); err != nil {
		return nil, nil, err
	}

	bundleBytes := buildCombinedCABundle(caPEM)
	caBundleFile, err := os.CreateTemp("", "harbor-proxy-bundle-*.pem")
	if err != nil {
		return nil, nil, fmt.Errorf("create proxy ca bundle: %w", err)
	}
	caBundlePath := caBundleFile.Name()
	cleanupBundle := true
	defer func() {
		if cleanupBundle {
			_ = os.Remove(caBundlePath)
		}
	}()
	if err := os.Chmod(caBundlePath, 0o600); err != nil {
		_ = caBundleFile.Close()
		return nil, nil, err
	}
	if _, err := caBundleFile.Write(bundleBytes); err != nil {
		_ = caBundleFile.Close()
		return nil, nil, err
	}
	if err := caBundleFile.Close(); err != nil {
		return nil, nil, err
	}

	var tokBytes [16]byte
	if _, err := rand.Read(tokBytes[:]); err != nil {
		return nil, nil, fmt.Errorf("generate proxy token: %w", err)
	}
	proxyToken := hex.EncodeToString(tokBytes[:])

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, nil, fmt.Errorf("listen secret proxy: %w", err)
	}

	tr := &http.Transport{
		Proxy: nil, // Never recursively use HTTP_PROXY/HTTPS_PROXY
		DialContext: (&net.Dialer{
			Timeout:   15 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2: false,
	}

	p := &SecretProxy{
		addr:            ln.Addr().String(),
		listener:        ln,
		caCert:          caCert,
		caKey:           caKey,
		caOnlyPath:      caOnlyPath,
		caBundlePath:    caBundlePath,
		proxyToken:      proxyToken,
		rulesByHost:     rulesByHost,
		allRules:        allRules,
		scrubPairs:      buildScrubPairs(allRules),
		targetsLoopback: targetsLoopback,
		activeConns:     make(map[net.Conn]struct{}),
		leafCache:       make(map[string]*tls.Certificate),
		transport:       tr,
		client: &http.Client{
			Transport: tr,
			Timeout:   60 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}

	p.server = &http.Server{
		Handler:           p,
		ReadHeaderTimeout: 15 * time.Second,
	}

	cleanupCAOnly = false
	cleanupBundle = false

	go func() {
		_ = p.server.Serve(ln)
	}()

	return p, placeholders, nil
}

// EnvOverrides returns proxy & CA environment variables for subprocess execution.
func (p *SecretProxy) EnvOverrides() map[string]string {
	proxyURL := fmt.Sprintf("http://harbor:%s@%s", p.proxyToken, p.addr)
	env := map[string]string{
		"HTTP_PROXY":          proxyURL,
		"HTTPS_PROXY":         proxyURL,
		"http_proxy":          proxyURL,
		"https_proxy":         proxyURL,
		"NODE_USE_ENV_PROXY":  "1",
		"NODE_EXTRA_CA_CERTS": p.caOnlyPath,
		"SSL_CERT_FILE":       p.caBundlePath,
		"REQUESTS_CA_BUNDLE":  p.caBundlePath,
		"CURL_CA_BUNDLE":      p.caBundlePath,
	}
	if !p.targetsLoopback {
		env["NO_PROXY"] = "localhost,127.0.0.1,::1"
		env["no_proxy"] = "localhost,127.0.0.1,::1"
	} else {
		env["NO_PROXY"] = ""
		env["no_proxy"] = ""
	}
	return env
}

// ProxyToken returns the ephemeral Proxy-Authorization secret so stdout/stderr scrubbing can mask it too.
func (p *SecretProxy) ProxyToken() string {
	return p.proxyToken
}

// Addr returns the proxy listen address (127.0.0.1:<port>).
func (p *SecretProxy) Addr() string {
	return p.addr
}

func (p *SecretProxy) trackHijackedConn(conn net.Conn) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return false
	}
	p.activeConns[conn] = struct{}{}
	p.wg.Add(1)
	return true
}

func (p *SecretProxy) untrackHijackedConn(conn net.Conn) {
	p.mu.Lock()
	delete(p.activeConns, conn)
	p.mu.Unlock()
	p.wg.Done()
}

func (p *SecretProxy) rulesForTarget(target, scheme string) []ProxyRule {
	p.mu.RLock()
	defer p.mu.RUnlock()
	if p.closed {
		return nil
	}
	raw := p.rulesByHost[target]
	if len(raw) == 0 {
		return nil
	}
	var filtered []ProxyRule
	for _, r := range raw {
		if r.Scheme == "" || strings.EqualFold(r.Scheme, scheme) {
			filtered = append(filtered, r)
		}
	}
	return filtered
}

// Close shuts down the proxy listener, removes temporary CA files, and wipes rule secrets from memory.
func (p *SecretProxy) Close() {
	if p == nil {
		return
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return
	}
	p.closed = true
	conns := make([]net.Conn, 0, len(p.activeConns))
	for c := range p.activeConns {
		conns = append(conns, c)
	}
	p.mu.Unlock()

	for _, c := range conns {
		_ = c.Close()
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if p.server != nil {
		_ = p.server.Shutdown(ctx)
	}
	if p.listener != nil {
		_ = p.listener.Close()
	}
	if p.transport != nil {
		p.transport.CloseIdleConnections()
	}
	p.wg.Wait()

	if p.caOnlyPath != "" {
		_ = os.Remove(p.caOnlyPath)
	}
	if p.caBundlePath != "" {
		_ = os.Remove(p.caBundlePath)
	}

	p.mu.Lock()
	for i := range p.allRules {
		p.allRules[i].RealValue = ""
	}
	for i := range p.scrubPairs {
		p.scrubPairs[i].val = ""
	}
	p.scrubPairs = nil
	for host := range p.rulesByHost {
		for i := range p.rulesByHost[host] {
			p.rulesByHost[host][i].RealValue = ""
		}
	}
	p.rulesByHost = nil
	p.mu.Unlock()
}

func (p *SecretProxy) authenticateProxy(r *http.Request) bool {
	auth := strings.TrimSpace(r.Header.Get("Proxy-Authorization"))
	if len(auth) < 6 || !strings.EqualFold(auth[:6], "Basic ") {
		return false
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(auth[6:]))
	if err != nil {
		return false
	}
	expected := "harbor:" + p.proxyToken
	return subtle.ConstantTimeCompare(raw, []byte(expected)) == 1
}

func (p *SecretProxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !p.authenticateProxy(r) {
		w.Header().Set("Proxy-Authenticate", `Basic realm="harbor-proxy"`)
		http.Error(w, "proxy authentication required", http.StatusProxyAuthRequired)
		return
	}

	if r.Method == http.MethodConnect {
		p.handleConnect(w, r)
		return
	}
	p.handleHTTP(w, r)
}

func (p *SecretProxy) handleConnect(w http.ResponseWriter, r *http.Request) {
	target := normalizeConnectTarget(r.Host)
	if target == "" {
		http.Error(w, "missing CONNECT target", http.StatusBadRequest)
		return
	}

	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "hijacking unavailable", http.StatusInternalServerError)
		return
	}
	clientConn, clientRW, err := hj.Hijack()
	if err != nil {
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}

	if _, err := io.WriteString(clientConn, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		_ = clientConn.Close()
		return
	}
	if !p.trackHijackedConn(clientConn) {
		_ = clientConn.Close()
		return
	}

	rules := p.rulesForTarget(target, "https")
	if len(rules) == 0 {
		// Unlisted HTTPS target: raw TCP passthrough (no TLS MITM, no placeholder substitution).
		upstream, err := net.DialTimeout("tcp", target, 15*time.Second)
		if err != nil {
			p.untrackHijackedConn(clientConn)
			_ = clientConn.Close()
			return
		}
		go p.tunnelRaw(clientConn, clientRW, upstream)
		return
	}
	defer p.untrackHijackedConn(clientConn)

	leafCert, err := p.leafForHostPort(target)
	if err != nil {
		_ = clientConn.Close()
		return
	}

	bufferedConn := &prefixedConn{Conn: clientConn, reader: clientRW.Reader}
	tlsConn := tls.Server(bufferedConn, &tls.Config{
		Certificates: []tls.Certificate{*leafCert},
		NextProtos:   []string{"http/1.1"},
	})
	if err := tlsConn.Handshake(); err != nil {
		_ = tlsConn.Close()
		return
	}
	defer func() { _ = tlsConn.Close() }()

	br := bufio.NewReader(tlsConn)
	for {
		req, err := http.ReadRequest(br)
		if err != nil {
			return
		}
		if req.URL.Scheme != "" && !strings.EqualFold(req.URL.Scheme, "https") {
			_ = writeMITMError(tlsConn, http.StatusForbidden, "scheme mismatch for CONNECT tunnel")
			return
		}
		if req.URL.Host != "" && normalizeConnectTarget(req.URL.Host) != target {
			_ = writeMITMError(tlsConn, http.StatusForbidden, "host mismatch for CONNECT tunnel")
			return
		}
		if req.Host != "" && normalizeConnectTarget(req.Host) != target {
			_ = writeMITMError(tlsConn, http.StatusForbidden, "Host header mismatch for CONNECT tunnel")
			return
		}
		req.URL.Scheme = "https"
		req.URL.Host = target
		if err := p.forwardMITMRequest(tlsConn, req, target, rules); err != nil {
			return
		}
		if req.Close {
			return
		}
	}
}

func (p *SecretProxy) tunnelRaw(clientConn net.Conn, clientRW *bufio.ReadWriter, upstream net.Conn) {
	defer func() {
		_ = clientConn.Close()
		_ = upstream.Close()
		p.untrackHijackedConn(clientConn)
	}()
	errCh := make(chan error, 2)
	go func() {
		_, err := io.Copy(upstream, clientRW.Reader)
		errCh <- err
	}()
	go func() {
		_, err := io.Copy(clientConn, upstream)
		errCh <- err
	}()
	<-errCh
}

func (p *SecretProxy) handleHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Scheme == "" {
		r.URL.Scheme = "http"
	}
	if r.URL.Host == "" {
		r.URL.Host = r.Host
	}
	target := normalizeHTTPTarget(r.URL)
	rules := p.rulesForTarget(target, strings.ToLower(r.URL.Scheme))

	outReq, err := p.prepareUpstreamRequest(r, rules)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	resp, err := p.client.Do(outReq)
	if err != nil {
		http.Error(w, p.scrubText(err.Error()), http.StatusBadGateway)
		return
	}
	defer func() { _ = resp.Body.Close() }()

	bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, maxProxyBodyBytes+1))
	if err != nil {
		http.Error(w, p.scrubText(err.Error()), http.StatusBadGateway)
		return
	}
	if len(bodyBytes) > maxProxyBodyBytes {
		http.Error(w, "upstream response exceeds 4 MiB proxy limit", http.StatusBadGateway)
		return
	}
	scrubbedBody := p.scrubBytes(bodyBytes)

	copyScrubbedHeaders(w.Header(), resp.Header, p)
	w.Header().Del("Content-Length")
	w.Header().Del("Transfer-Encoding")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(scrubbedBody)
}

func writeMITMError(w io.Writer, statusCode int, msg string) error {
	resp := &http.Response{
		StatusCode:    statusCode,
		ProtoMajor:    1,
		ProtoMinor:    1,
		Header:        make(http.Header),
		Body:          io.NopCloser(strings.NewReader(msg)),
		ContentLength: int64(len(msg)),
	}
	return resp.Write(w)
}

func (p *SecretProxy) forwardMITMRequest(tlsConn net.Conn, r *http.Request, target string, rules []ProxyRule) error {
	outReq, err := p.prepareUpstreamRequest(r, rules)
	if err != nil {
		return writeMITMError(tlsConn, http.StatusBadRequest, err.Error())
	}
	outReq.URL.Scheme = "https"
	outReq.URL.Host = target
	if outReq.Host == "" {
		outReq.Host = target
	}

	resp, err := p.client.Do(outReq)
	if err != nil {
		return writeMITMError(tlsConn, http.StatusBadGateway, p.scrubText(err.Error()))
	}
	defer func() { _ = resp.Body.Close() }()

	bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, maxProxyBodyBytes+1))
	if err != nil {
		return writeMITMError(tlsConn, http.StatusBadGateway, p.scrubText(err.Error()))
	}
	if len(bodyBytes) > maxProxyBodyBytes {
		return writeMITMError(tlsConn, http.StatusBadGateway, "upstream response exceeds 4 MiB proxy limit")
	}

	scrubbedBody := p.scrubBytes(bodyBytes)
	outResp := &http.Response{
		Status:        resp.Status,
		StatusCode:    resp.StatusCode,
		Proto:         "HTTP/1.1",
		ProtoMajor:    1,
		ProtoMinor:    1,
		Header:        make(http.Header),
		Body:          io.NopCloser(bytes.NewReader(scrubbedBody)),
		ContentLength: int64(len(scrubbedBody)),
		Close:         resp.Close,
	}
	copyScrubbedHeaders(outResp.Header, resp.Header, p)
	outResp.Header.Del("Transfer-Encoding")
	outResp.Header.Set("Content-Length", fmt.Sprintf("%d", len(scrubbedBody)))
	return outResp.Write(tlsConn)
}

func (p *SecretProxy) prepareUpstreamRequest(r *http.Request, rules []ProxyRule) (*http.Request, error) {
	u := *r.URL
	if len(rules) > 0 {
		nextPath := replaceInText(u.Path, rules, identityString)
		if nextPath != u.Path {
			u.Path = nextPath
			u.RawPath = ""
		}
		u.RawQuery = replaceQueryTokens(u.RawQuery, rules)
	}

	var bodyBytes []byte
	if r.Body != nil {
		var err error
		bodyBytes, err = io.ReadAll(io.LimitReader(r.Body, maxProxyBodyBytes+1))
		_ = r.Body.Close()
		if err != nil {
			return nil, fmt.Errorf("read request body: %w", err)
		}
		if len(bodyBytes) > maxProxyBodyBytes {
			return nil, fmt.Errorf("request body exceeds 4 MiB proxy limit")
		}
	}

	if len(rules) > 0 && len(bodyBytes) > 0 {
		ct := strings.ToLower(r.Header.Get("Content-Type"))
		switch {
		case strings.Contains(ct, "application/json"):
			bodyBytes = []byte(replaceInText(string(bodyBytes), rules, jsonEscapeInner))
		case strings.Contains(ct, "application/x-www-form-urlencoded"):
			bodyBytes = []byte(replaceQueryTokens(string(bodyBytes), rules))
		default:
			bodyBytes = []byte(replaceInText(string(bodyBytes), rules, identityString))
		}
	}

	var bodyReader io.Reader
	if len(bodyBytes) > 0 {
		bodyReader = bytes.NewReader(bodyBytes)
	}
	outReq, err := http.NewRequestWithContext(r.Context(), r.Method, u.String(), bodyReader)
	if err != nil {
		return nil, err
	}
	outReq.Host = r.Host
	outReq.ContentLength = int64(len(bodyBytes))

	for k, vals := range r.Header {
		if isHopByHopHeader(k) {
			continue
		}
		for _, v := range vals {
			val := v
			if len(rules) > 0 {
				val = replaceHeaderValue(k, val, rules)
			}
			outReq.Header.Add(k, val)
		}
	}
	// Request uncompressed upstream responses so secret scrubbing works cleanly.
	outReq.Header.Set("Accept-Encoding", "identity")
	outReq.Header.Del("Content-Length")
	return outReq, nil
}

func isHopByHopHeader(k string) bool {
	switch strings.ToLower(strings.TrimSpace(k)) {
	case "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailers", "transfer-encoding", "upgrade":
		return true
	default:
		return false
	}
}

func replaceHeaderValue(headerName, val string, rules []ProxyRule) string {
	if strings.EqualFold(headerName, "Authorization") {
		trimmed := strings.TrimSpace(val)
		if len(trimmed) >= 6 && strings.EqualFold(trimmed[:6], "Basic ") {
			b64 := strings.TrimSpace(trimmed[6:])
			if raw, err := base64.StdEncoding.DecodeString(b64); err == nil {
				replaced := replaceInText(string(raw), rules, identityString)
				if replaced != string(raw) {
					return "Basic " + base64.StdEncoding.EncodeToString([]byte(replaced))
				}
			}
		}
	}
	return replaceInText(val, rules, identityString)
}

func replaceQueryTokens(raw string, rules []ProxyRule) string {
	if raw == "" {
		return raw
	}
	out := raw
	for _, r := range rules {
		escPh := url.QueryEscape(r.Placeholder)
		escVal := url.QueryEscape(r.RealValue)
		if strings.Contains(out, escPh) {
			out = strings.ReplaceAll(out, escPh, escVal)
		}
		if strings.Contains(out, r.Placeholder) {
			out = strings.ReplaceAll(out, r.Placeholder, escVal)
		}
	}
	return out
}

func replaceInText(raw string, rules []ProxyRule, transform func(string) string) string {
	if raw == "" {
		return raw
	}
	out := raw
	for _, r := range rules {
		if strings.Contains(out, r.Placeholder) {
			out = strings.ReplaceAll(out, r.Placeholder, transform(r.RealValue))
		}
	}
	return out
}

func identityString(s string) string {
	return s
}

func jsonEscapeInner(s string) string {
	b, err := json.Marshal(s)
	if err != nil || len(b) < 2 {
		return s
	}
	return string(b[1 : len(b)-1])
}

func buildScrubPairs(rules []ProxyRule) []scrubPair {
	var pairs []scrubPair
	for _, r := range rules {
		if len(r.RealValue) < 4 {
			continue
		}
		pairs = append(pairs, scrubPair{key: r.Key, val: r.RealValue})
		pairs = append(pairs, scrubPair{key: r.Key, val: base64.StdEncoding.EncodeToString([]byte(r.RealValue))})
		if esc := url.QueryEscape(r.RealValue); esc != r.RealValue {
			pairs = append(pairs, scrubPair{key: r.Key, val: esc})
		}
		if j := jsonEscapeInner(r.RealValue); j != r.RealValue {
			pairs = append(pairs, scrubPair{key: r.Key, val: j})
		}
	}
	sort.Slice(pairs, func(i, j int) bool {
		if len(pairs[i].val) != len(pairs[j].val) {
			return len(pairs[i].val) > len(pairs[j].val)
		}
		return pairs[i].key < pairs[j].key
	})
	return pairs
}

func (p *SecretProxy) scrubText(text string) string {
	if text == "" {
		return text
	}
	p.mu.RLock()
	pairs := p.scrubPairs
	if len(pairs) == 0 {
		p.mu.RUnlock()
		return text
	}
	out := text
	for _, item := range pairs {
		if item.val != "" && strings.Contains(out, item.val) {
			out = strings.ReplaceAll(out, item.val, "[REDACTED:"+item.key+"]")
		}
	}
	p.mu.RUnlock()
	return out
}

func (p *SecretProxy) scrubBytes(b []byte) []byte {
	if len(b) == 0 {
		return b
	}
	return []byte(p.scrubText(string(b)))
}

func copyScrubbedHeaders(dst, src http.Header, p *SecretProxy) {
	for k, vals := range src {
		if isHopByHopHeader(k) {
			continue
		}
		for _, v := range vals {
			dst.Add(k, p.scrubText(v))
		}
	}
}

func buildCombinedCABundle(ephemeralPEM []byte) []byte {
	for _, p := range systemCABundlePaths {
		if sysPEM, err := os.ReadFile(p); err == nil && len(bytes.TrimSpace(sysPEM)) > 0 {
			var buf bytes.Buffer
			buf.Write(sysPEM)
			if sysPEM[len(sysPEM)-1] != '\n' {
				buf.WriteByte('\n')
			}
			buf.Write(ephemeralPEM)
			return buf.Bytes()
		}
	}
	return ephemeralPEM
}

func generateEphemeralCA() (*x509.Certificate, *ecdsa.PrivateKey, []byte, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("generate proxy ca key: %w", err)
	}
	serial, err := randomSerial()
	if err != nil {
		return nil, nil, nil, err
	}
	now := time.Now().UTC()
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName:   "Harbor Ephemeral Secret Proxy CA",
			Organization: []string{"Harbor Local"},
		},
		NotBefore:             now.Add(-2 * time.Minute),
		NotAfter:              now.Add(2 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
		MaxPathLenZero:        true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("sign proxy ca cert: %w", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("parse proxy ca cert: %w", err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	return cert, key, pemBytes, nil
}

func (p *SecretProxy) leafForHostPort(hostPort string) (*tls.Certificate, error) {
	p.leafMu.Lock()
	if cached, ok := p.leafCache[hostPort]; ok {
		p.leafMu.Unlock()
		return cached, nil
	}
	p.leafMu.Unlock()

	host, _, err := net.SplitHostPort(hostPort)
	if err != nil {
		host = hostPort
	}
	host = strings.Trim(host, "[]")

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("generate leaf key: %w", err)
	}
	serial, err := randomSerial()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName: host,
		},
		NotBefore:   now.Add(-2 * time.Minute),
		NotAfter:    now.Add(2 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	if ip := net.ParseIP(host); ip != nil {
		tmpl.IPAddresses = []net.IP{ip}
	} else {
		tmpl.DNSNames = []string{host}
	}

	der, err := x509.CreateCertificate(rand.Reader, tmpl, p.caCert, &leafKey.PublicKey, p.caKey)
	if err != nil {
		return nil, fmt.Errorf("sign leaf cert: %w", err)
	}
	cert := &tls.Certificate{
		Certificate: [][]byte{der, p.caCert.Raw},
		PrivateKey:  leafKey,
	}

	p.leafMu.Lock()
	if existing, ok := p.leafCache[hostPort]; ok {
		p.leafMu.Unlock()
		return existing, nil
	}
	p.leafCache[hostPort] = cert
	p.leafMu.Unlock()
	return cert, nil
}

func randomSerial() (*big.Int, error) {
	limit := new(big.Int).Lsh(big.NewInt(1), 128)
	n, err := rand.Int(rand.Reader, limit)
	if err != nil {
		return nil, fmt.Errorf("generate serial: %w", err)
	}
	return n, nil
}

type prefixedConn struct {
	net.Conn
	reader *bufio.Reader
}

func (c *prefixedConn) Read(p []byte) (int, error) {
	return c.reader.Read(p)
}
