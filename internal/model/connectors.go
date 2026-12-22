package model

type HookSourceRef struct {
	HookID     string `json:"hookId"`
	HookName   string `json:"hookName,omitempty"`
	ExternalID string `json:"externalId,omitempty"`
	URL        string `json:"url,omitempty"`
}

type ConnectorHook struct {
	ID                string   `json:"id"`
	Name              string   `json:"name"`
	Enabled           bool     `json:"enabled"`
	DefaultCwd        string   `json:"defaultCwd"`
	DefaultMode       string   `json:"defaultMode"` // "inbox" | "dispatch"
	AutoDispatchMatch []string `json:"autoDispatchMatch,omitempty"`
	Token             string   `json:"token,omitempty"`
	TokenPreview      string   `json:"tokenPreview,omitempty"`
	OutboundType      string   `json:"outboundType"` // "none" | "cli" | "http"
	OutboundTarget    string   `json:"outboundTarget,omitempty"`
	SecretKeys        []string `json:"secretKeys,omitempty"`
	RequireApproval   bool     `json:"requireApproval"`
	CreatedAt         string   `json:"createdAt"`
	LastSeenAt        string   `json:"lastSeenAt,omitempty"`
}

type CreateConnectorInput struct {
	ID                string   `json:"id"`
	Name              string   `json:"name"`
	Enabled           *bool    `json:"enabled,omitempty"`
	DefaultCwd        string   `json:"defaultCwd"`
	DefaultMode       string   `json:"defaultMode,omitempty"`
	AutoDispatchMatch []string `json:"autoDispatchMatch,omitempty"`
	OutboundType      string   `json:"outboundType,omitempty"`
	OutboundTarget    string   `json:"outboundTarget,omitempty"`
	SecretKeys        []string `json:"secretKeys,omitempty"`
	RequireApproval   *bool    `json:"requireApproval,omitempty"`
}

type UpdateConnectorInput struct {
	Name              *string   `json:"name,omitempty"`
	Enabled           *bool     `json:"enabled,omitempty"`
	DefaultCwd        *string   `json:"defaultCwd,omitempty"`
	DefaultMode       *string   `json:"defaultMode,omitempty"`
	AutoDispatchMatch *[]string `json:"autoDispatchMatch,omitempty"`
	OutboundType      *string   `json:"outboundType,omitempty"`
	OutboundTarget    *string   `json:"outboundTarget,omitempty"`
	SecretKeys        *[]string `json:"secretKeys,omitempty"`
	RequireApproval   *bool     `json:"requireApproval,omitempty"`
}

type InboundHookInput struct {
	ExternalID string         `json:"externalId,omitempty"`
	Title      string         `json:"title,omitempty"`
	Sender     string         `json:"sender,omitempty"`
	Body       string         `json:"body"`
	URL        string         `json:"url,omitempty"`
	Cwd        string         `json:"cwd,omitempty"`
	Mode       string         `json:"mode,omitempty"` // "" | "inbox" | "dispatch"
	Metadata   map[string]any `json:"metadata,omitempty"`
}

type ConnectorInboxItem struct {
	ID         string         `json:"id"`
	HookID     string         `json:"hookId"`
	HookName   string         `json:"hookName,omitempty"`
	ExternalID string         `json:"externalId,omitempty"`
	Title      string         `json:"title"`
	Sender     string         `json:"sender,omitempty"`
	Body       string         `json:"body"`
	URL        string         `json:"url,omitempty"`
	Metadata   map[string]any `json:"metadata,omitempty"`
	Status     string         `json:"status"` // "open" | "dispatched" | "dismissed"
	AgentID    string         `json:"agentId,omitempty"`
	AgentName  string         `json:"agentName,omitempty"`
	ReceivedAt string         `json:"receivedAt"`
	UpdatedAt  string         `json:"updatedAt,omitempty"`
}

type ConnectorOutboxItem struct {
	ID         string         `json:"id"`
	HookID     string         `json:"hookId"`
	HookName   string         `json:"hookName,omitempty"`
	AgentID    string         `json:"agentId,omitempty"`
	AgentName  string         `json:"agentName,omitempty"`
	ExternalID string         `json:"externalId,omitempty"`
	Action     string         `json:"action"`
	Payload    map[string]any `json:"payload,omitempty"`
	Status     string         `json:"status"` // "pending" | "sent" | "failed" | "denied"
	Response   string         `json:"response,omitempty"`
	Error      string         `json:"error,omitempty"`
	CreatedAt  string         `json:"createdAt"`
	ResolvedAt string         `json:"resolvedAt,omitempty"`
}

type ConnectorTestResult struct {
	OK         bool   `json:"ok"`
	StatusCode int    `json:"statusCode,omitempty"`
	Output     string `json:"output,omitempty"`
	Error      string `json:"error,omitempty"`
	DurationMs int64  `json:"durationMs"`
}
