package mcp

type toolDefinition struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

func toolDefinitions() []toolDefinition {
	defs := []toolDefinition{
		{
			Name:        "harbor_report_changes",
			Description: "Register files or external git repos modified via Bash/worktrees, and/or flag complex/non-trivial files as mustReview so the user focuses review on them.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"paths": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "Modified file or repository directory paths.",
					},
					"mustReview": map[string]any{
						"type":        "array",
						"description": "Files with complex, risky, security/auth, state-machine, or non-trivial logic that the user MUST review carefully (skip boilerplate/templates/simple edits).",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"path":   map[string]any{"type": "string", "description": "File path."},
								"reason": map[string]any{"type": "string", "description": "Short plain-English reason why this file needs careful human review."},
							},
							"required": []string{"path", "reason"},
						},
					},
					"summary": map[string]any{
						"type":        "string",
						"description": "Optional brief summary.",
					},
				},
			},
		},
		{
			Name:        "harbor_submit_plan",
			Description: "Publish a concise, scannable plan with pointer steps to Harbor's Plan tab.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"title":   map[string]any{"type": "string", "description": "Short descriptive title."},
					"summary": map[string]any{"type": "string", "description": "1-2 sentence overview."},
					"status":  map[string]any{"type": "string", "enum": []string{"draft", "approved", "executing", "completed"}},
					"questions": map[string]any{
						"type":        "array",
						"description": "Every unresolved product decision, edge case, failure/retry behavior, or assumption not verified in code ({ question, options, recommended } or strings). Never silently guess or dump 'Your call' lists in chat — put them here so the user decides in the Plan tab.",
						"items":       map[string]any{},
					},
					"risks": map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Key risks as short bullets."},
					"verification": map[string]any{
						"type":        "array",
						"description": "Verification commands/checks (strings or { label, command, status }).",
						"items":       map[string]any{},
					},
					"steps": map[string]any{
						"type":        "array",
						"description": "Ordered concise pointer steps.",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":     map[string]any{"type": "string"},
								"title":  map[string]any{"type": "string", "description": "Short step title (3-8 words)."},
								"detail": map[string]any{"type": "string", "description": "Scannable markdown bullets (- **Label:** concise point) using backticks for flags, fields, statuses, and endpoints. Keep each bullet short; avoid dense paragraphs."},
								"status": map[string]any{"type": "string", "enum": []string{"pending", "in_progress", "done", "skipped"}},
								"files": map[string]any{
									"type": "array",
									"items": map[string]any{
										"type": "object",
										"properties": map[string]any{
											"targetName": map[string]any{"type": "string"},
											"filePath":   map[string]any{"type": "string"},
											"lineNumber": map[string]any{"type": "integer"},
										},
									},
								},
							},
							"required": []string{"title", "detail"},
						},
					},
				},
				"required": []string{"title", "summary", "steps"},
			},
		},
		{
			Name:        "harbor_update_plan_step",
			Description: "Update the status of a step in the active Harbor plan.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"stepId": map[string]any{"type": "string"},
					"status": map[string]any{"type": "string", "enum": []string{"pending", "in_progress", "done", "skipped"}},
				},
				"required": []string{"stepId", "status"},
			},
		},
		{
			Name:        "harbor_update_verification",
			Description: "Update one or more verification items on the active Harbor plan.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"id":     map[string]any{"type": "string", "description": "Verification ID (e.g. verify-1)."},
					"label":  map[string]any{"type": "string", "description": "Label/command match when id is omitted."},
					"status": map[string]any{"type": "string", "enum": []string{"pending", "passed", "failed"}},
					"note":   map[string]any{"type": "string", "description": "Short result note (<120 chars)."},
					"updates": map[string]any{
						"type":        "array",
						"description": "Batch updates.",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":     map[string]any{"type": "string"},
								"label":  map[string]any{"type": "string"},
								"status": map[string]any{"type": "string", "enum": []string{"pending", "passed", "failed"}},
								"note":   map[string]any{"type": "string"},
							},
							"required": []string{"status"},
						},
					},
				},
			},
		},
		{
			Name:        "harbor_get_deployments",
			Description: "Get Harbor's cached GitHub environment deployments and recent workflow runs for touched repos.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"environment":      map[string]any{"type": "string", "description": "Filter by environment (e.g. dev1, dev2)."},
					"refresh":          map[string]any{"type": "boolean", "description": "Bypass 30s cache."},
					"includeWorkflows": map[string]any{"type": "boolean", "description": "Include dispatchable workflows."},
					"includeLogs":      map[string]any{"type": "boolean", "description": "Include failed run log snippets."},
				},
			},
		},
		{
			Name:        "harbor_raise_issues",
			Description: "Publish review findings to Harbor's Issues tab and inline diff view (merges with existing issues unless replaceAll: true).",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"pr": map[string]any{
						"type":        "object",
						"description": "GitHub PR metadata for inline comments.",
						"properties": map[string]any{
							"repo":    map[string]any{"type": "string", "description": "owner/repo"},
							"number":  map[string]any{"type": "integer"},
							"url":     map[string]any{"type": "string"},
							"headSha": map[string]any{"type": "string"},
						},
					},
					"replaceAll": map[string]any{
						"type":        "boolean",
						"description": "Replace all existing issues (default false appends/merges).",
					},
					"issues": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":         map[string]any{"type": "string", "description": "Existing issue ID to update."},
								"targetName": map[string]any{"type": "string"},
								"filePath":   map[string]any{"type": "string", "description": "Repo-relative file path."},
								"lineNumber": map[string]any{"type": "integer", "description": "Diff line (or range start)."},
								"endLine":    map[string]any{"type": "integer", "description": "Inclusive range end line."},
								"diffSide":   map[string]any{"type": "string", "enum": []string{"RIGHT", "LEFT"}, "description": "PR diff side (default RIGHT)."},
								"severity":   map[string]any{"type": "string", "enum": []string{"critical", "high", "medium", "low"}},
								"category":   map[string]any{"type": "string", "enum": []string{"bug", "security", "race", "edge-case", "perf", "quality"}},
								"title":      map[string]any{"type": "string", "description": "Plain-English summary of what goes wrong (no jargon or status prefixes)."},
								"detail":     map[string]any{"type": "string", "description": "Easy-to-understand explanation in plain English: what scenario triggers it and what breaks if left unfixed."},
								"status":     map[string]any{"type": "string", "enum": []string{"open", "fixed", "dismissed"}},
								"resolution": map[string]any{"type": "string", "description": "Short reason (e.g. deferred, ignored, accepted)."},
								"suggestion": map[string]any{"type": "string", "description": "Concrete, concise fix or code snippet."},
								"prComment":  map[string]any{"type": "string", "description": "Optional markdown PR comment."},
								"prRepo":     map[string]any{"type": "string"},
								"prNumber":   map[string]any{"type": "integer"},
								"prUrl":      map[string]any{"type": "string"},
								"commitSha":  map[string]any{"type": "string"},
							},
							"required": []string{"filePath", "lineNumber", "severity", "title", "detail"},
						},
					},
				},
				"required": []string{"issues"},
			},
		},
		{
			Name:        "harbor_update_issue",
			Description: "Mark one or more Harbor issues as fixed, dismissed, or open.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"issueId":    map[string]any{"type": "string"},
					"filePath":   map[string]any{"type": "string", "description": "Match when issueId is omitted."},
					"lineNumber": map[string]any{"type": "integer"},
					"title":      map[string]any{"type": "string", "description": "Title match fallback."},
					"status":     map[string]any{"type": "string", "description": "fixed | dismissed | open"},
					"resolution": map[string]any{"type": "string", "description": "Short reason (e.g. deferred, ignored, accepted)."},
					"updates": map[string]any{
						"type":        "array",
						"description": "Batch updates.",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"issueId":    map[string]any{"type": "string"},
								"filePath":   map[string]any{"type": "string"},
								"lineNumber": map[string]any{"type": "integer"},
								"title":      map[string]any{"type": "string"},
								"status":     map[string]any{"type": "string"},
								"resolution": map[string]any{"type": "string"},
							},
							"required": []string{"status"},
						},
					},
				},
			},
		},
		{
			Name:        "harbor_set_status",
			Description: "Update session status and detail in Harbor's sidebar.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"status": map[string]any{"type": "string", "enum": []string{"working", "needs_attention", "idle"}},
					"detail": map[string]any{"type": "string"},
				},
				"required": []string{"detail"},
			},
		},
		{
			Name:        "harbor_rename_session",
			Description: "Auto-rename this Harbor session to a ticket ID or short task title (no-op if user set a custom title).",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"name": map[string]any{"type": "string", "description": "Concise title, e.g. JUNO-3466 or JUNO-3466 rate limits (max 48 chars)."},
				},
				"required": []string{"name"},
			},
		},
		{
			Name:        "harbor_upsert_tests",
			Description: "Publish or update QA test cases in Harbor's Tests tab, split by owner (agent vs user) and stage (local vs post_deploy).",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"replace": map[string]any{
						"type":        "boolean",
						"description": "Replace all existing tests (default false merges by id/title).",
					},
					"tests": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":       map[string]any{"type": "string"},
								"title":    map[string]any{"type": "string"},
								"owner":    map[string]any{"type": "string", "enum": []string{"agent", "user"}},
								"stage":    map[string]any{"type": "string", "enum": []string{"local", "post_deploy"}},
								"status":   map[string]any{"type": "string", "enum": []string{"pending", "running", "passed", "failed", "skipped"}},
								"steps":    map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
								"expected": map[string]any{"type": "string"},
								"command":  map[string]any{"type": "string", "description": "Shell command for agent-runnable tests."},
								"evidence": map[string]any{"type": "string", "description": "Short observed output/result."},
								"filePath": map[string]any{"type": "string"},
								"source":   map[string]any{"type": "string"},
							},
							"required": []string{"title"},
						},
					},
				},
				"required": []string{"tests"},
			},
		},
		{
			Name:        "harbor_update_test",
			Description: "Update status and evidence for one or more Harbor test cases.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"testId":   map[string]any{"type": "string"},
					"title":    map[string]any{"type": "string"},
					"status":   map[string]any{"type": "string", "enum": []string{"pending", "running", "passed", "failed", "skipped"}},
					"evidence": map[string]any{"type": "string"},
					"updates": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"testId":   map[string]any{"type": "string"},
								"title":    map[string]any{"type": "string"},
								"status":   map[string]any{"type": "string", "enum": []string{"pending", "running", "passed", "failed", "skipped"}},
								"evidence": map[string]any{"type": "string"},
							},
							"required": []string{"status"},
						},
					},
				},
			},
		},
		{
			Name:        "harbor_list_secrets",
			Description: "List Harbor Secrets metadata (key, env, url, username, description, allowMcp) without returning secret values.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"env": map[string]any{"type": "string", "description": "Optional env filter (e.g. dev3, staging)."},
				},
			},
		},
		{
			Name:        "harbor_get_secret",
			Description: "Read one MCP-enabled Harbor Secret by key for non-shell tools (e.g. Playwright). Never echo values; prefer harbor_run_with_secrets for shell.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"key": map[string]any{"type": "string", "description": "Secret key name."},
				},
				"required": []string{"key"},
			},
		},
		{
			Name:        "harbor_run_with_secrets",
			Description: `Run a shell command with MCP-enabled Harbor Secrets injected as env vars ($KEY, $KEY_USERNAME, $KEY_URL) and stdout/stderr redaction. If harbor_list_secrets reports valueKind="uri", use $KEY directly as the full URI (do not splice into $KEY_URL); when embedding a password $KEY into a URI, URL-encode $KEY or pass it via client auth options.`,
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"secretKeys": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "Secret keys to inject as env vars.",
					},
					"command":        map[string]any{"type": "string", "description": "Shell command referencing $KEY env vars."},
					"cwd":            map[string]any{"type": "string", "description": "Optional working dir (default: session cwd)."},
					"timeoutSeconds": map[string]any{"type": "integer", "description": "Timeout seconds (default 30, max 120)."},
				},
				"required": []string{"secretKeys", "command"},
			},
		},
	}
	defs = append(defs, connectorToolDefinitions()...)
	return append(defs, sessionToolDefinitions()...)
}
